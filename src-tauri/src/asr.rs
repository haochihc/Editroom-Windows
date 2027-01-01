//! 自动字幕语音识别：离线版 = 本地 whisper.cpp；在线版 = 云端 OpenAI 兼容 /audio/transcriptions 接口
use crate::util::run_cmd;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

pub const RUNTIME_VERSION: &str = "whisper.cpp-v1.7.6+ggml-base";

static RUNTIME_LOCK: Mutex<()> = Mutex::new(());
static WORK_SEQ: AtomicU64 = AtomicU64::new(1);

pub struct AsrTask {
    pub cancelled: AtomicBool,
    pub pid: AtomicU32,
}

impl AsrTask {
    pub fn new() -> Self {
        AsrTask {
            cancelled: AtomicBool::new(false),
            pid: AtomicU32::new(0),
        }
    }
}

fn kill_pid(pid: u32) {
    if pid == 0 {
        return;
    }
    let mut c = Command::new("taskkill");
    c.args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    let _ = c.status();
}

impl AsrTask {
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let pid = self.pid.load(Ordering::SeqCst);
        kill_pid(pid);
    }
    pub fn set_pid(&self, pid: u32) {
        self.pid.store(pid, Ordering::SeqCst);
    }
    pub fn clear_pid(&self) {
        self.pid.store(0, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudConfig {
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub model: String,
}

pub fn load_cloud_config(data_dir: &Path) -> CloudConfig {
    let p = data_dir.join("asr-cloud.json");
    fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str::<CloudConfig>(&s).ok())
        .unwrap_or_default()
}

pub fn save_cloud_config(data_dir: &Path, cfg: &CloudConfig) -> Result<(), String> {
    fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let p = data_dir.join("asr-cloud.json");
    let text = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(&p, text).map_err(|e| e.to_string())
}

fn emit_progress(app: &AppHandle, media_path: &str, stage: &str, percent: f64) {
    let _ = app.emit(
        "asr:progress",
        json!({"mediaPath": media_path, "stage": stage, "percent": percent}),
    );
}

// ---------------- 离线版：本地 whisper.cpp ----------------

fn public_root() -> PathBuf {
    let base = std::env::var("PUBLIC")
        .ok()
        .filter(|p| {
            p.len() >= 3
                && p.as_bytes()[1] == b':'
                && p.as_bytes()[2] == b'\\'
                && p.is_ascii()
        })
        .unwrap_or_else(|| "C:\\Users\\Public".to_string());
    PathBuf::from(base).join("Editroom").join("asr")
}

fn runtime_bin_dir(whisper_dir: &Path) -> PathBuf {
    if whisper_dir.join("whisper-cli.exe").exists() {
        whisper_dir.to_path_buf()
    } else {
        whisper_dir.join("bin").join("Release")
    }
}

pub fn local_asr_available(whisper_dir: &Path) -> bool {
    runtime_bin_dir(whisper_dir).join("whisper-cli.exe").exists()
        && whisper_dir.join("models").join("ggml-base.bin").exists()
}

fn copy_atomic(src: &Path, dst: &Path) -> Result<(), String> {
    if let (Ok(a), Ok(b)) = (fs::metadata(src), fs::metadata(dst)) {
        if a.len() == b.len() {
            return Ok(());
        }
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let seq = WORK_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = dst.with_file_name(format!(
        "{}.tmp{}-{}",
        dst.file_name().map(|x| x.to_string_lossy().to_string()).unwrap_or_default(),
        std::process::id(),
        seq
    ));
    fs::copy(src, &tmp).map_err(|e| format!("复制 {} 失败：{}", src.display(), e))?;
    if dst.exists() {
        if let Ok(md) = fs::metadata(dst) {
            let mut perms = md.permissions();
            perms.set_readonly(false);
            let _ = fs::set_permissions(dst, perms);
        }
        let _ = fs::remove_file(dst);
    }
    if let Err(e) = fs::rename(&tmp, dst) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("替换 {} 失败：{}", dst.display(), e));
    }
    Ok(())
}

fn runtime_files(rt: &Path, bin_dir: &Path, model_src: &Path) -> bool {
    let cli = bin_dir.join("whisper-cli.exe");
    let same_size = |src: &Path, dst: &Path| -> bool {
        match (fs::metadata(src), fs::metadata(dst)) {
            (Ok(a), Ok(b)) => a.len() == b.len(),
            _ => false,
        }
    };
    if !same_size(&cli, &rt.join("whisper-cli.exe")) {
        return false;
    }
    if !same_size(model_src, &rt.join("ggml-base.bin")) {
        return false;
    }
    // 逐个核对 bin 目录下的 DLL：只靠 marker + exe 判断时，DLL 丢失或被杀软隔离会一直启动失败
    let mut need_whisper_dll = false;
    if let Ok(entries) = fs::read_dir(bin_dir) {
        for ent in entries.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            let lower = name.to_ascii_lowercase();
            if lower.ends_with(".dll") {
                if lower.starts_with("whisper") {
                    need_whisper_dll = true;
                }
                if !same_size(&ent.path(), &rt.join(&name)) {
                    return false;
                }
            }
        }
    }
    if need_whisper_dll && !read_dir_has_dll(rt, "whisper") {
        return false;
    }
    true
}

fn read_dir_has_dll(dir: &Path, prefix: &str) -> bool {
    fs::read_dir(dir)
        .map(|it| {
            it.flatten().any(|e| {
                let n = e.file_name().to_string_lossy().to_ascii_lowercase();
                n.starts_with(prefix) && n.ends_with(".dll")
            })
        })
        .unwrap_or(false)
}

fn ensure_runtime(whisper_dir: &Path) -> Result<PathBuf, String> {
    let _guard = RUNTIME_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let rt = public_root();
    fs::create_dir_all(&rt).map_err(|e| e.to_string())?;
    let bin_dir = runtime_bin_dir(whisper_dir);
    let model_src = whisper_dir.join("models").join("ggml-base.bin");
    if !model_src.exists() {
        return Err(format!("缺少语音识别模型（{}）", model_src.display()));
    }
    let cli_src = bin_dir.join("whisper-cli.exe");
    if !cli_src.exists() {
        return Err(format!("缺少语音识别程序（{}）", cli_src.display()));
    }
    let marker = rt.join(".ready.json");
    let marker_ok = fs::read_to_string(&marker)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .map(|v| v["version"].as_str() == Some(RUNTIME_VERSION))
        .unwrap_or(false);
    // 除版本号外逐文件比对大小，任何 DLL/模型缺失或损坏都会触发自愈重拷
    if marker_ok && runtime_files(&rt, &bin_dir, &model_src) {
        return Ok(rt);
    }
    copy_atomic(&cli_src, &rt.join("whisper-cli.exe"))?;
    if let Ok(entries) = fs::read_dir(&bin_dir) {
        for ent in entries.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            if name.to_ascii_lowercase().ends_with(".dll") {
                copy_atomic(&ent.path(), &rt.join(&name))?;
            }
        }
    }
    copy_atomic(&model_src, &rt.join("ggml-base.bin"))?;
    if !runtime_files(&rt, &bin_dir, &model_src) {
        return Err("语音识别运行时不完整，请检查程序目录下的 whisper 文件是否被杀毒软件隔离".to_string());
    }
    let marker_text =
        serde_json::to_string(&json!({"version": RUNTIME_VERSION, "at": crate::util::now_ms()}))
            .unwrap_or_default();
    let marker_tmp = rt.join(format!(".ready.json.tmp{}", std::process::id()));
    fs::write(&marker_tmp, marker_text).map_err(|e| e.to_string())?;
    let _ = fs::rename(&marker_tmp, &marker);
    Ok(rt)
}

fn spawn_no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
}

pub fn transcribe_local(
    app: &AppHandle,
    ffmpeg: &Path,
    whisper_dir: &Path,
    media_path: &str,
    language: &str,
    task: Arc<AsrTask>,
) -> Value {
    emit_progress(app, media_path, "prepare", 0.0);
    let rt = match ensure_runtime(whisper_dir) {
        Ok(r) => r,
        Err(e) => return json!({"ok": false, "error": e}),
    };
    let work_dir = rt.join(format!(
        "work-{}-{}-{}",
        crate::util::now_ms(),
        std::process::id(),
        WORK_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    if let Err(e) = fs::create_dir_all(&work_dir) {
        return json!({"ok": false, "error": e.to_string()});
    }
    let result = (|| -> Value {
        emit_progress(app, media_path, "extract", 0.0);
        let wav = work_dir.join("audio.wav");
        let ff_args = vec![
            "-y".to_string(),
            "-hide_banner".to_string(),
            "-loglevel".to_string(),
            "error".to_string(),
            "-i".to_string(),
            media_path.to_string(),
            "-vn".to_string(),
            "-ac".to_string(),
            "1".to_string(),
            "-ar".to_string(),
            "16000".to_string(),
            "-c:a".to_string(),
            "pcm_s16le".to_string(),
            wav.to_string_lossy().to_string(),
        ];
        // 提取音频也支持取消：长视频不会再等 ffmpeg 完整跑完才响应取消按钮
        let out = crate::util::run_cmd_cancellable(ffmpeg, &ff_args, 300000, &|| task.is_cancelled());
        if task.is_cancelled() {
            return json!({"ok": false, "error": "已取消识别"});
        }
        if out.code != 0 || !wav.exists() {
            return json!({"ok": false, "error": format!("提取音频失败：{}", tail_chars(out.stderr.trim(), 260))});
        }
        let lang = if language.is_empty() { "auto" } else { language };
        let out_base = work_dir.join("out");
        let out_json = work_dir.join("out.json");
        let model = rt.join("ggml-base.bin");
        let cli = rt.join("whisper-cli.exe");
        let mut wc = Command::new(&cli);
        wc.current_dir(&rt)
            .arg("-m")
            .arg(&model)
            .arg("-f")
            .arg(&wav)
            .arg("-l")
            .arg(lang)
            .arg("-oj")
            .arg("-of")
            .arg(&out_base)
            .arg("-pp");
        if lang == "zh" {
            wc.arg("--prompt").arg("以下是普通话的句子，请使用简体中文。");
        }
        wc.stdout(Stdio::piped()).stderr(Stdio::piped());
        spawn_no_window(&mut wc);
        emit_progress(app, media_path, "transcribe", 3.0);
        let mut child = match wc.spawn() {
            Ok(ch) => ch,
            Err(e) => return json!({"ok": false, "error": format!("启动语音识别失败：{}", e)}),
        };
        task.set_pid(child.id());
        let stderr_pipe = child.stderr.take();
        let stdout_pipe = child.stdout.take();
        let app2 = app.clone();
        let mp = media_path.to_string();
        let err_thread = std::thread::spawn(move || {
            let mut all = String::new();
            if let Some(mut e) = stderr_pipe {
                let mut buf = [0u8; 4096];
                let mut line_buf = String::new();
                loop {
                    match e.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            let s = String::from_utf8_lossy(&buf[..n]).to_string();
                            all.push_str(&s);
                            line_buf.push_str(&s);
                            while let Some(pos) = line_buf.find(['\n', '\r']) {
                                let line: String = line_buf.drain(..=pos).collect();
                                if let Some(p) = parse_progress_line(&line) {
                                    let pct = p.clamp(3.0, 99.0);
                                    emit_progress(&app2, &mp, "transcribe", pct);
                                }
                            }
                            if all.len() > 200000 {
                                all = tail_chars(&all, 100000).to_string();
                            }
                        }
                        Err(_) => break,
                    }
                }
                if let Some(p) = parse_progress_line(&line_buf) {
                    emit_progress(&app2, &mp, "transcribe", p.clamp(3.0, 99.0));
                }
            }
            all
        });
        let out_thread = std::thread::spawn(move || {
            let mut s = String::new();
            if let Some(mut o) = stdout_pipe {
                let _ = o.read_to_string(&mut s);
            }
            s
        });
        let status = child.wait();
        task.clear_pid();
        let stderr = err_thread.join().unwrap_or_default();
        let _stdout = out_thread.join().unwrap_or_default();
        if task.is_cancelled() {
            return json!({"ok": false, "error": "已取消识别"});
        }
        let code = status.map(|s| s.code().unwrap_or(-1)).unwrap_or(-1);
        if code != 0 || !out_json.exists() {
            return json!({"ok": false, "error": format!("语音识别失败：{}", tail_chars(stderr.trim(), 400))});
        }
        let data: Value = match fs::read_to_string(&out_json)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
        {
            Some(v) => v,
            None => return json!({"ok": false, "error": "解析识别结果失败"}),
        };
        let mut segments: Vec<Value> = Vec::new();
        if let Some(arr) = data["transcription"].as_array() {
            for it in arr {
                let from = it["offsets"]["from"].as_f64().unwrap_or(0.0) / 1000.0;
                let to = it["offsets"]["to"].as_f64().unwrap_or(0.0) / 1000.0;
                let text = it["text"].as_str().unwrap_or("").trim().to_string();
                if text.is_empty() || !(to > from) {
                    continue;
                }
                segments.push(json!({
                    "start": round3(from.max(0.0)),
                    "end": round3(to),
                    "text": text,
                }));
            }
        }
        let mut merged: Vec<Value> = Vec::new();
        for seg in segments {
            let dup = if let Some(prev) = merged.last() {
                prev["text"].as_str() == seg["text"].as_str()
                    && (prev["start"].as_f64().unwrap_or(0.0) - seg["start"].as_f64().unwrap_or(0.0)).abs() < 0.2
            } else {
                false
            };
            if dup {
                let prev_end = merged.last().unwrap()["end"].as_f64().unwrap_or(0.0);
                let new_end = prev_end.max(seg["end"].as_f64().unwrap_or(0.0));
                let last = merged.last_mut().unwrap();
                last["end"] = json!(round3(new_end));
                continue;
            }
            merged.push(seg);
        }
        let detected_lang = data["result"]["language"]
            .as_str()
            .map(|s| s.to_string())
            .unwrap_or_else(|| if lang == "auto" { String::new() } else { lang.to_string() });
        let duration = merged
            .last()
            .and_then(|s| s["end"].as_f64())
            .unwrap_or(0.0);
        emit_progress(app, media_path, "done", 100.0);
        json!({
            "ok": true,
            "language": detected_lang,
            "segments": merged,
            "duration": duration,
            "runtime": rt.to_string_lossy(),
        })
    })();
    let _ = fs::remove_dir_all(&work_dir);
    result
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

fn tail_chars(s: &str, n: usize) -> String {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= n {
        s.to_string()
    } else {
        chars[chars.len() - n..].iter().collect()
    }
}

fn parse_progress_line(line: &str) -> Option<f64> {
    let idx = line.find("progress")?;
    let rest = &line[idx + 8..];
    let eq = rest.find('=')?;
    let after = rest[eq + 1..].trim_start();
    let pct_idx = after.find('%')?;
    after[..pct_idx].trim().parse::<f64>().ok()
}

// ---------------- 在线版：云端 ASR ----------------

pub fn transcribe_cloud(
    app: &AppHandle,
    ffmpeg: &Path,
    ffprobe: &Path,
    data_dir: &Path,
    media_path: &str,
    language: &str,
    task: Arc<AsrTask>,
) -> Value {
    emit_progress(app, media_path, "prepare", 0.0);
    let cfg = load_cloud_config(data_dir);
    let base = cfg.base_url.trim().trim_end_matches('/').to_string();
    if base.is_empty() {
        return json!({"ok": false, "error": "还没有配置云端识别接口：请点顶部“字幕”，在“云端语音识别设置”里填写接口地址、模型和 API Key"});
    }
    let url = if base.to_ascii_lowercase().ends_with("/audio/transcriptions") {
        base.clone()
    } else {
        format!("{}/audio/transcriptions", base)
    };
    let tmp_dir = std::env::temp_dir().join(format!(
        "editroom-cloud-asr-{}-{}",
        std::process::id(),
        crate::util::now_ms()
    ));
    if let Err(e) = fs::create_dir_all(&tmp_dir) {
        return json!({"ok": false, "error": e.to_string()});
    }
    let res = (|| -> Value {
        emit_progress(app, media_path, "extract", 0.0);
        // 先探测原素材时长（只有 text、没有 segments 时兜底用）
        let probe = run_cmd(
            ffprobe,
            &vec![
                "-v".into(),
                "error".into(),
                "-show_entries".into(),
                "format=duration".into(),
                "-of".into(),
                "csv=p=0".into(),
                media_path.into(),
            ],
            20000,
        );
        let media_dur = String::from_utf8_lossy(&probe.stdout)
            .trim()
            .parse::<f64>()
            .unwrap_or(0.0);
        let mp3 = tmp_dir.join("audio.mp3");
        let wav = tmp_dir.join("audio.wav");
        let mut c = Command::new(ffmpeg);
        c.args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            media_path,
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "64k",
        ])
        .arg(&mp3)
        .stdout(Stdio::null())
        .stderr(Stdio::null());
        spawn_no_window(&mut c);
        let ok_mp3 = c.status().map(|s| s.success()).unwrap_or(false) && mp3.exists();
        let (audio_file, filename, mime) = if ok_mp3 {
            (mp3.clone(), "audio.mp3".to_string(), "audio/mpeg".to_string())
        } else {
            let mut c2 = Command::new(ffmpeg);
            c2.args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                media_path,
                "-vn",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-c:a",
                "pcm_s16le",
            ])
            .arg(&wav)
            .stdout(Stdio::null())
            .stderr(Stdio::null());
            spawn_no_window(&mut c2);
            let ok_wav = c2.status().map(|s| s.success()).unwrap_or(false) && wav.exists();
            if !ok_wav {
                return json!({"ok": false, "error": "提取音频失败：ffmpeg 无法解码该素材的音频"});
            }
            (wav.clone(), "audio.wav".to_string(), "audio/wav".to_string())
        };
        if task.is_cancelled() {
            return json!({"ok": false, "error": "已取消识别"});
        }
        let bytes = match fs::read(&audio_file) {
            Ok(b) => b,
            Err(e) => return json!({"ok": false, "error": format!("读取音频失败：{}", e)}),
        };
        if bytes.len() > 24 * 1024 * 1024 {
            return json!({"ok": false, "error": "音频超过 24MB，云端接口通常限制 25MB；请先剪短或拆分素材"});
        }
        emit_progress(app, media_path, "transcribe", 20.0);
        let client = match reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(300))
            .build()
        {
            Ok(c) => c,
            Err(e) => return json!({"ok": false, "error": format!("网络客户端初始化失败：{}", e)}),
        };
        let model = if cfg.model.trim().is_empty() {
            "whisper-1".to_string()
        } else {
            cfg.model.trim().to_string()
        };
        let part = match reqwest::blocking::multipart::Part::bytes(bytes)
            .file_name(filename)
            .mime_str(&mime)
        {
            Ok(p) => p,
            Err(_) => reqwest::blocking::multipart::Part::bytes(Vec::new()),
        };
        let mut form = reqwest::blocking::multipart::Form::new()
            .text("model", model.clone())
            .text("response_format", "verbose_json")
            .part("file", part);
        let lang = if language.is_empty() || language == "auto" {
            String::new()
        } else {
            language.to_string()
        };
        if !lang.is_empty() {
            form = form.text("language", lang.clone());
        }
        let mut req = client.post(&url).multipart(form);
        if !cfg.api_key.trim().is_empty() {
            req = req.header("Authorization", format!("Bearer {}", cfg.api_key.trim()));
        }
        let resp = match req.send() {
            Ok(r) => r,
            Err(e) => return json!({"ok": false, "error": format!("调用云端识别失败：{}", e)}),
        };
        let status = resp.status();
        let text = resp.text().unwrap_or_default();
        if !status.is_success() {
            return json!({"ok": false, "error": format!("接口返回 {}：{}", status.as_u16(), tail_chars(&text, 240))});
        }
        let data: Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(_) => return json!({"ok": false, "error": format!("接口返回的不是 JSON：{}", tail_chars(&text, 160))}),
        };
        emit_progress(app, media_path, "transcribe", 90.0);
        let mut segments: Vec<Value> = Vec::new();
        if let Some(arr) = data["segments"].as_array() {
            for it in arr {
                let start = it["start"].as_f64().unwrap_or(0.0);
                let end = it["end"].as_f64().unwrap_or(0.0);
                let text = it["text"].as_str().unwrap_or("").trim().to_string();
                if text.is_empty() || !(end > start) {
                    continue;
                }
                segments.push(json!({
                    "start": round3(start.max(0.0)),
                    "end": round3(end),
                    "text": text,
                }));
            }
        }
        if segments.is_empty() {
            let full = data["text"].as_str().unwrap_or("").trim().to_string();
            if !full.is_empty() {
                let dur = data["duration"].as_f64().unwrap_or(media_dur).max(1.0);
                segments.push(json!({"start": 0.0, "end": round3(dur), "text": full}));
            }
        }
        if task.is_cancelled() {
            return json!({"ok": false, "error": "已取消识别"});
        }
        let detected = data["language"]
            .as_str()
            .map(|s| s.to_string())
            .unwrap_or_else(|| if lang.is_empty() { String::new() } else { lang.clone() });
        let duration = segments
            .last()
            .and_then(|s| s["end"].as_f64())
            .unwrap_or(0.0);
        emit_progress(app, media_path, "done", 100.0);
        json!({
            "ok": true,
            "language": detected,
            "segments": segments,
            "duration": duration,
            "runtime": "cloud",
        })
    })();
    let _ = fs::remove_dir_all(&tmp_dir);
    res
}