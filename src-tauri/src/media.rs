//! 媒体探测：ffprobe 元数据 + ffmpeg 缩略图 / 胶片条 / 波形图（对应原 src/main/media.js）
use crate::util::{args, md5_hex, run_cmd};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

pub struct Tools {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
}

fn abs_path(p: &str) -> PathBuf {
    let path = Path::new(p);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf())
    }
}

fn parse_fps(s: &str) -> f64 {
    if s.is_empty() {
        return 0.0;
    }
    if let Some((a, b)) = s.split_once('/') {
        if let (Ok(x), Ok(y)) = (a.trim().parse::<f64>(), b.trim().parse::<f64>()) {
            if y > 0.0 && x > 0.0 {
                return x / y;
            }
            return 0.0;
        }
    }
    s.parse::<f64>().unwrap_or(0.0)
}

fn file_url(media_base: &str, p: Option<&Path>) -> Value {
    match p {
        Some(path) => {
            let encoded: String = utf8_percent_encode(&path.to_string_lossy(), NON_ALPHANUMERIC).to_string();
            Value::String(format!("{}/f/{}", media_base, encoded))
        }
        None => Value::Null,
    }
}

pub struct MediaInfo {
    pub kind: String,
    pub duration: f64,
    pub width: i64,
    pub height: i64,
    pub fps: f64,
    pub has_video: bool,
    pub has_audio: bool,
    pub file_size: i64,
}

fn is_image_ext(ext: &str) -> bool {
    matches!(
        ext,
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "tif" | "tiff" | "avif" | "heic"
    )
}

pub fn probe_file(ffprobe: &Path, file_path: &Path) -> Result<MediaInfo, String> {
    let a = vec![
        "-v".to_string(),
        "error".to_string(),
        "-print_format".to_string(),
        "json".to_string(),
        "-show_format".to_string(),
        "-show_streams".to_string(),
        file_path.to_string_lossy().to_string(),
    ];
    let r = run_cmd(ffprobe, &a, 45000);
    if r.code != 0 {
        let stderr = r.stderr.trim();
        let last = stderr.lines().last().unwrap_or("ffprobe 失败").to_string();
        return Err(last);
    }
    let data: Value = serde_json::from_slice(&r.stdout).unwrap_or_else(|_| json!({}));
    let streams = data["streams"].as_array().cloned().unwrap_or_default();
    let format = &data["format"];
    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let v_stream = streams.iter().find(|s| {
        s["codec_type"].as_str() == Some("video")
            && s["disposition"]["attached_pic"].as_i64() != Some(1)
    });
    let a_stream = streams.iter().find(|s| s["codec_type"].as_str() == Some("audio"));

    let format_dur = format["duration"]
        .as_str()
        .and_then(|x| x.parse::<f64>().ok())
        .or_else(|| format["duration"].as_f64())
        .unwrap_or(f64::NAN);
    let v_dur = v_stream
        .and_then(|s| s["duration"].as_str())
        .and_then(|x| x.parse::<f64>().ok())
        .unwrap_or(f64::NAN);
    let mut duration = if format_dur.is_finite() && format_dur > 0.0 {
        format_dur
    } else if v_dur.is_finite() && v_dur > 0.0 {
        v_dur
    } else {
        0.0
    };

    let mut kind = "video";
    if is_image_ext(&ext)
        || (v_stream.is_some()
            && streams.len() == 1
            && (duration <= 0.0 || duration < 0.08)
            && a_stream.is_none())
    {
        kind = "image";
    } else if v_stream.is_none() && a_stream.is_some() {
        kind = "audio";
    } else if v_stream.is_none() && a_stream.is_none() {
        return Err("文件里没有可用的视频或音频流".to_string());
    }
    if kind == "image" {
        duration = 0.0;
    }

    let mut width = v_stream
        .and_then(|s| s["width"].as_i64())
        .unwrap_or(0);
    let mut height = v_stream
        .and_then(|s| s["height"].as_i64())
        .unwrap_or(0);
    if let Some(vs) = v_stream {
        let mut rot: f64 = 0.0;
        if let Some(list) = vs["side_data_list"].as_array() {
            for sd in list {
                if let Some(r) = sd["rotation"].as_f64() {
                    rot = r;
                }
            }
        }
        if rot == 0.0 {
            if let Some(r) = vs["tags"]["rotate"].as_str().and_then(|x| x.parse::<f64>().ok()) {
                rot = r;
            }
        }
        if (rot.abs() as i64) % 180 == 90 {
            std::mem::swap(&mut width, &mut height);
        }
    }
    let mut fps = if let Some(vs) = v_stream {
        let a1 = parse_fps(vs["avg_frame_rate"].as_str().unwrap_or(""));
        if a1 > 0.0 {
            a1
        } else {
            parse_fps(vs["r_frame_rate"].as_str().unwrap_or(""))
        }
    } else {
        0.0
    };
    if !fps.is_finite() || fps <= 0.0 || fps > 240.0 {
        fps = 30.0;
    }
    let file_size = format["size"]
        .as_str()
        .and_then(|x| x.parse::<i64>().ok())
        .or_else(|| format["size"].as_i64())
        .unwrap_or(0);

    Ok(MediaInfo {
        kind: kind.to_string(),
        duration,
        width,
        height,
        fps: (fps * 1000.0).round() / 1000.0,
        has_video: v_stream.is_some() && kind != "audio",
        has_audio: a_stream.is_some(),
        file_size,
    })
}

fn non_empty_file(p: &Path) -> bool {
    fs::metadata(p).map(|m| m.len() > 0).unwrap_or(false)
}

fn make_thumb(ffmpeg: &Path, file_path: &Path, out_path: &Path, kind: &str, duration: f64) -> bool {
    if non_empty_file(out_path) {
        return true;
    }
    let seek = if kind == "video" && duration > 0.5 {
        (duration * 0.15).min(2.0)
    } else {
        0.0
    };
    let mut a: Vec<String> = vec!["-y", "-hide_banner", "-loglevel", "error"]
        .iter()
        .map(|x| x.to_string())
        .collect();
    if kind == "video" && seek > 0.0 {
        a.push("-ss".to_string());
        a.push(format!("{}", seek));
    }
    let fp = file_path.to_string_lossy().to_string();
    let op = out_path.to_string_lossy().to_string();
    for x in ["-i", fp.as_str(), "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "4", op.as_str()] {
        a.push(x.to_string());
    }
    let r = run_cmd(ffmpeg, &a, 30000);
    if r.code != 0 && seek > 0.0 {
        let mut a2: Vec<String> = vec!["-y", "-hide_banner", "-loglevel", "error"]
            .iter()
            .map(|x| x.to_string())
            .collect();
        for x in ["-i", fp.as_str(), "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "4", op.as_str()] {
            a2.push(x.to_string());
        }
        let r2 = run_cmd(ffmpeg, &a2, 30000);
        return r2.code == 0 && out_path.exists();
    }
    r.code == 0 && out_path.exists()
}

fn make_strip(ffmpeg: &Path, file_path: &Path, out_path: &Path, kind: &str, duration: f64) -> bool {
    if non_empty_file(out_path) {
        return true;
    }
    if kind == "image" || kind == "audio" {
        return false;
    }
    let d = duration.max(0.2);
    let rate = 8.0 / d;
    let vf = format!(
        "fps={:.6},scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2:color=black,tile=8x1",
        rate
    );
    let a = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        file_path.to_string_lossy().to_string(),
        "-vf".into(),
        vf,
        "-frames:v".into(),
        "1".into(),
        "-q:v".into(),
        "5".into(),
        out_path.to_string_lossy().to_string(),
    ];
    let r = run_cmd(ffmpeg, &a, 45000);
    r.code == 0 && non_empty_file(out_path)
}

fn make_waveform(ffmpeg: &Path, file_path: &Path, out_path: &Path, duration: f64) -> bool {
    if non_empty_file(out_path) {
        return true;
    }
    let limit = if duration > 0.0 { duration.min(300.0) } else { 300.0 };
    let a = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-t".into(),
        format!("{}", limit),
        "-i".into(),
        file_path.to_string_lossy().to_string(),
        "-filter_complex".into(),
        "aformat=channel_layouts=mono,showwavespic=s=600x96:colors=0xf2f2f0".into(),
        "-frames:v".into(),
        "1".into(),
        out_path.to_string_lossy().to_string(),
    ];
    let r = run_cmd(ffmpeg, &a, 45000);
    r.code == 0 && non_empty_file(out_path)
}

pub fn inspect_file(
    tools: &Tools,
    cache_dir: &Path,
    media_base: &str,
    file_path: &Path,
) -> Result<Value, String> {
    let abs = abs_path(&file_path.to_string_lossy());
    if !abs.exists() {
        return Err("文件不存在".to_string());
    }
    fs::create_dir_all(cache_dir).map_err(|e| e.to_string())?;
    let st = fs::metadata(&abs).map_err(|e| e.to_string())?;
    let name = abs
        .file_name()
        .map(|x| x.to_string_lossy().to_string())
        .unwrap_or_default();
    let mtime_ms = st
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let key_src = format!("{}|{}|{}", abs.to_string_lossy(), st.len(), mtime_ms);
    let key: String = md5_hex(&key_src).chars().take(16).collect();
    let info = probe_file(&tools.ffprobe, &abs)?;
    let cache_path = |suffix: &str| cache_dir.join(format!("{}_{}", key, suffix));
    let want_thumb = info.kind == "video" || info.kind == "image";
    let want_strip = info.kind == "video";
    let want_wave = info.has_audio;
    let thumb_kind = info.kind.clone();
    let duration = info.duration;
    let abs_ref = &abs;
    let (thumb, strip, wave) = std::thread::scope(|scope| {
        let th = want_thumb.then(|| {
            let p = cache_path("thumb.jpg");
            let out = p.clone();
            scope.spawn(move || {
                if make_thumb(&tools.ffmpeg, abs_ref, &p, &thumb_kind, duration) {
                    Some(out)
                } else {
                    None
                }
            })
        });
        let sp = want_strip.then(|| {
            let p = cache_path("strip.jpg");
            let out = p.clone();
            scope.spawn(move || {
                if make_strip(&tools.ffmpeg, abs_ref, &p, "video", duration) {
                    Some(out)
                } else {
                    None
                }
            })
        });
        let wv = want_wave.then(|| {
            let p = cache_path("wave.png");
            let out = p.clone();
            scope.spawn(move || {
                if make_waveform(&tools.ffmpeg, abs_ref, &p, duration) {
                    Some(out)
                } else {
                    None
                }
            })
        });
        let join = |h: Option<std::thread::ScopedJoinHandle<'_, Option<PathBuf>>>| {
            h.and_then(|x| x.join().ok()).flatten()
        };
        (join(th), join(sp), join(wv))
    });
    let strip_path = strip.clone().or_else(|| thumb.clone());
    Ok(json!({
        "id": key,
        "path": abs.to_string_lossy(),
        "name": name,
        "kind": info.kind,
        "duration": info.duration,
        "width": info.width,
        "height": info.height,
        "fps": info.fps,
        "hasVideo": info.has_video,
        "hasAudio": info.has_audio,
        "fileSize": info.file_size,
        "thumbnail": file_url(media_base, thumb.as_deref()),
        "strip": file_url(media_base, strip_path.as_deref()),
        "waveform": file_url(media_base, wave.as_deref()),
        "thumbPath": thumb.as_ref().map(|p| p.to_string_lossy().to_string()),
        "stripPath": strip_path.as_ref().map(|p| p.to_string_lossy().to_string()),
        "wavePath": wave.as_ref().map(|p| p.to_string_lossy().to_string()),
    }))
}

fn inspect_one(tools: &Tools, cache_dir: &Path, media_base: &str, f: &str) -> Value {
    match inspect_file(tools, cache_dir, media_base, Path::new(f)) {
        Ok(v) => v,
        Err(e) => {
            let abs = abs_path(f);
            let name = abs
                .file_name()
                .map(|x| x.to_string_lossy().to_string())
                .unwrap_or_else(|| f.to_string());
            json!({
                "path": abs.to_string_lossy(),
                "name": name,
                "error": e,
                "kind": "unknown",
            })
        }
    }
}

/// 批量探测：按文件并行（每个文件内部缩略图/胶片条/波形也已并行），保持输入顺序。
pub fn inspect_files(tools: &Tools, cache_dir: &Path, media_base: &str, files: &[String]) -> Vec<Value> {
    if files.is_empty() {
        return Vec::new();
    }
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2);
    // 每个文件内部最多 3 个 ffmpeg 并行；批量再并发时按核数收敛，避免把 CPU 挤爆
    let workers = files.len().min((cores / 2).max(1).min(4));
    if workers <= 1 {
        return files
            .iter()
            .map(|f| inspect_one(tools, cache_dir, media_base, f))
            .collect();
    }
    let next = AtomicUsize::new(0);
    let results: Mutex<Vec<(usize, Value)>> = Mutex::new(Vec::with_capacity(files.len()));
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                if i >= files.len() {
                    break;
                }
                let v = inspect_one(tools, cache_dir, media_base, &files[i]);
                let mut guard = results.lock().unwrap_or_else(|e| e.into_inner());
                guard.push((i, v));
            });
        }
    });
    let mut pairs = results.into_inner().unwrap_or_else(|e| e.into_inner());
    pairs.sort_by_key(|(i, _)| *i);
    pairs.into_iter().map(|(_, v)| v).collect()
}

pub fn extract_frame(
    tools: &Tools,
    cache_dir: &Path,
    file_path: &str,
    time: f64,
    width: f64,
) -> Result<PathBuf, String> {
    fs::create_dir_all(cache_dir).map_err(|e| e.to_string())?;
    let abs = abs_path(file_path);
    let st = fs::metadata(&abs).map_err(|_| "源文件不存在".to_string())?;
    let mtime_ms = st
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let t = time.max(0.0);
    let w = width.max(0.0);
    // 确定性缓存键：同素材同时间点同宽度复用同一个文件，不再每次新建导致缓存无限膨胀
    let key_src = format!(
        "{}|{:.3}|{:.1}|{}|{}",
        abs.to_string_lossy(),
        t,
        w,
        st.len(),
        mtime_ms
    );
    let key: String = md5_hex(&key_src).chars().take(16).collect();
    let out = cache_dir.join(format!("frame_{}.jpg", key));
    if non_empty_file(&out) {
        return Ok(out);
    }
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = cache_dir.join(format!("frame_{}.tmp{}-{}.jpg", key, std::process::id(), seq));
    let mut a: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-ss".into(),
        format!("{}", t),
        "-i".into(),
        abs.to_string_lossy().to_string(),
        "-frames:v".into(),
        "1".into(),
    ];
    if w > 0.0 {
        a.push("-vf".into());
        a.push(format!("scale={}:-2", w.round()));
    }
    a.push("-q:v".into());
    a.push("2".into());
    a.push(tmp.to_string_lossy().to_string());
    let r = run_cmd(&tools.ffmpeg, &a, 30000);
    if r.code != 0 || !non_empty_file(&tmp) {
        let _ = fs::remove_file(&tmp);
        let tail = r.stderr.trim().lines().last().unwrap_or("").to_string();
        return Err(format!("提取画面失败：{}", tail));
    }
    if fs::rename(&tmp, &out).is_err() {
        let _ = fs::remove_file(&out);
        if let Err(e) = fs::rename(&tmp, &out) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("保存画面失败：{}", e));
        }
    }
    Ok(out)
}

pub fn reverse_media(
    tools: &Tools,
    cache_dir: &Path,
    src_path: &str,
) -> Result<Value, String> {
    let src = Path::new(src_path);
    if !src.exists() {
        return Err("源文件不存在".to_string());
    }
    let cache = cache_dir.join("reversed");
    fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
    let st = fs::metadata(src).map_err(|e| e.to_string())?;
    let mtime_ms = st
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let key: String = md5_hex(&format!(
        "{}|{}|{}",
        src.to_string_lossy(),
        st.len(),
        mtime_ms
    ))
    .chars()
    .take(20)
    .collect();
    let out_path = cache.join(format!("{}.mp4", key));
    if out_path.exists() && fs::metadata(&out_path).map(|m| m.len() > 1000).unwrap_or(false) {
        return Ok(json!({"ok": true, "path": out_path.to_string_lossy(), "cached": true}));
    }
    let probe = run_cmd(
        &tools.ffprobe,
        &args(&["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", src_path]),
        30000,
    );
    let has_audio = String::from_utf8_lossy(&probe.stdout).contains("audio");
    let mut a: Vec<String> = vec!["-hide_banner", "-y", "-i", src_path, "-vf", "reverse"]
        .iter()
        .map(|x| x.to_string())
        .collect();
    if has_audio {
        a.push("-af".into());
        a.push("areverse".into());
    }
    for x in [
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
    ] {
        a.push(x.into());
    }
    if has_audio {
        a.push("-c:a".into());
        a.push("aac".into());
        a.push("-b:a".into());
        a.push("160k".into());
    } else {
        a.push("-an".into());
    }
    a.push("-movflags".into());
    a.push("+faststart".into());
    // 先写临时文件再原子改名：中途被杀/断电不会留下看似完成的半截视频被当成缓存复用
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = cache.join(format!("{}.tmp{}-{}.mp4", key, std::process::id(), seq));
    a.push(tmp_path.to_string_lossy().to_string());
    let r = run_cmd(&tools.ffmpeg, &a, 180000);
    let ok = r.code == 0
        && tmp_path.exists()
        && fs::metadata(&tmp_path).map(|m| m.len() >= 1000).unwrap_or(false);
    if !ok {
        let _ = fs::remove_file(&tmp_path);
        let lines: Vec<&str> = r.stderr.lines().collect();
        let tail: String = lines
            .iter()
            .rev()
            .take(2)
            .rev()
            .cloned()
            .collect::<Vec<&str>>()
            .join(" ");
        return Ok(json!({
            "ok": false,
            "error": format!("ffmpeg 倒放失败：{}", tail.chars().take(240).collect::<String>()),
        }));
    }
    if fs::rename(&tmp_path, &out_path).is_err() {
        let _ = fs::remove_file(&out_path);
        if let Err(e) = fs::rename(&tmp_path, &out_path) {
            let _ = fs::remove_file(&tmp_path);
            return Ok(json!({"ok": false, "error": format!("保存倒放缓存失败：{}", e)}));
        }
    }
    Ok(json!({"ok": true, "path": out_path.to_string_lossy(), "cached": false}))
}