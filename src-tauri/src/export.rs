//! 导出：临时文件准备 + 运行 ffmpeg（参数由前端原 render.js 同款逻辑生成）+ 进度事件
use crate::util::now_ms;
use base64::Engine;
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

pub struct ExportTask {
    pub cancelled: AtomicBool,
    pub pid: AtomicU32,
}

impl ExportTask {
    pub fn new() -> Self {
        ExportTask {
            cancelled: AtomicBool::new(false),
            pid: AtomicU32::new(0),
        }
    }
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let pid = self.pid.load(Ordering::SeqCst);
        if pid != 0 {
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
    }
}

pub fn export_prepare(project: &Value, text_pngs: &Value) -> Result<Value, String> {
    let tmp_dir = std::env::temp_dir().join(format!(
        "editroom-export-{}-{}",
        std::process::id(),
        now_ms()
    ));
    fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
    let mut png_map = serde_json::Map::new();
    if let Some(obj) = text_pngs.as_object() {
        for (clip_id, data_url) in obj {
            let s = match data_url.as_str() {
                Some(s) => s,
                None => continue,
            };
            let b64 = match s.strip_prefix("data:image/png;base64,") {
                Some(b) => b,
                None => continue,
            };
            let safe_id: String = clip_id
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .collect();
            if safe_id.is_empty() {
                continue;
            }
            let bytes = match base64::engine::general_purpose::STANDARD.decode(b64) {
                Ok(b) => b,
                Err(_) => continue,
            };
            let p = tmp_dir.join(format!("{}.png", safe_id));
            if fs::write(&p, bytes).is_ok() {
                png_map.insert(clip_id.clone(), json!(p.to_string_lossy()));
            }
        }
    }
    let mut existing: Vec<Value> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if let Some(media) = project["media"].as_object() {
        for (_id, m) in media {
            for key in ["path", "reversedPath"] {
                if let Some(p) = m[key].as_str() {
                    if !p.is_empty() && !seen.contains(p) {
                        seen.insert(p.to_string());
                        if Path::new(p).exists() {
                            existing.push(json!(p));
                        }
                    }
                }
            }
        }
    }
    Ok(json!({
        "tmpDir": tmp_dir.to_string_lossy(),
        "pngMap": Value::Object(png_map),
        "existing": existing,
    }))
}

pub fn write_text_file(path: &str, text: &str) -> Result<(), String> {
    if let Some(parent) = Path::new(path).parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(path, text).map_err(|e| e.to_string())
}

pub fn export_run(
    app: &AppHandle,
    ffmpeg: &Path,
    data_dir: &Path,
    task: Arc<ExportTask>,
    args: Vec<String>,
    output_path: String,
    duration: f64,
    tmp_dir: String,
    work_dir: Option<String>,
    filter_graph: String,
) -> Value {
    let mut c = Command::new(ffmpeg);
    c.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());
    if let Some(wd) = work_dir.as_ref() {
        if !wd.is_empty() {
            c.current_dir(wd);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    let mut child = match c.spawn() {
        Ok(ch) => ch,
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp_dir);
            return json!({
                "ok": false,
                "code": -1,
                "outputPath": output_path,
                "duration": duration,
                "error": format!("无法启动 ffmpeg：{}", e),
                "logTail": "",
                "filterGraph": filter_graph,
            });
        }
    };
    task.pid.store(child.id(), Ordering::SeqCst);
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let app2 = app.clone();
    let dur = duration.max(0.001);
    let out_thread = std::thread::spawn(move || {
        let mut last_pct = -1.0f64;
        if let Some(o) = stdout {
            let mut reader = BufReader::new(o);
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match reader.read_until(b'\n', &mut buf) {
                    Ok(0) => break,
                    Ok(_) => {
                        let line = String::from_utf8_lossy(&buf).trim().to_string();
                        let t = line
                            .strip_prefix("out_time_us=")
                            .or_else(|| line.strip_prefix("out_time_ms="))
                            .and_then(|v| v.trim().parse::<f64>().ok())
                            .map(|v| v / 1_000_000.0);
                        if let Some(t) = t {
                            let pct = ((t / dur) * 100.0).clamp(0.0, 99.9);
                            if pct - last_pct > 0.15 || pct >= 99.9 {
                                last_pct = pct;
                                let _ = app2.emit(
                                    "export:progress",
                                    json!({"percent": pct, "time": t, "duration": duration}),
                                );
                            }
                        } else if line == "progress=end" {
                            last_pct = 100.0;
                            let _ = app2.emit(
                                "export:progress",
                                json!({"percent": 100.0, "time": duration, "duration": duration}),
                            );
                        }
                    }
                    Err(_) => break,
                }
            }
        }
    });
    let err_thread = std::thread::spawn(move || {
        let mut all = String::new();
        if let Some(e) = stderr {
            let mut reader = BufReader::new(e);
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        all.push_str(&String::from_utf8_lossy(&buf[..n]));
                        if all.len() > 60000 {
                            let keep: String = {
                                let chars: Vec<char> = all.chars().collect();
                                let start = chars.len().saturating_sub(40000);
                                chars[start..].iter().collect()
                            };
                            all = keep;
                        }
                    }
                    Err(_) => break,
                }
            }
        }
        all
    });
    let status = child.wait();
    task.pid.store(0, Ordering::SeqCst);
    let _ = out_thread.join();
    let stderr_text = err_thread.join().unwrap_or_default();
    let code = status.as_ref().map(|s| s.code().unwrap_or(-1)).unwrap_or(-1);
    let cancelled = task.cancelled.load(Ordering::SeqCst);
    let out_meta = fs::metadata(&output_path).ok();
    let ok = !cancelled
        && code == 0
        && out_meta.as_ref().map(|m| m.len() > 0).unwrap_or(false);
    if !ok {
        let _ = fs::remove_file(&output_path);
    }
    let _ = fs::write(data_dir.join("last-export.log"), &stderr_text);
    let _ = fs::remove_dir_all(&tmp_dir);
    let err_msg = if ok {
        Value::Null
    } else if cancelled {
        Value::String("已取消导出".to_string())
    } else {
        let last = stderr_text
            .trim()
            .lines()
            .last()
            .unwrap_or("")
            .to_string();
        let msg = if last.is_empty() {
            format!("导出失败：ffmpeg 退出码 {}", code)
        } else {
            format!("导出失败：{}", last)
        };
        Value::String(msg)
    };
    let tail: String = {
        let chars: Vec<char> = stderr_text.chars().collect();
        let start = chars.len().saturating_sub(4000);
        chars[start..].iter().collect()
    };
    json!({
        "ok": ok,
        "code": code,
        "outputPath": output_path,
        "duration": duration,
        "error": err_msg,
        "logTail": tail,
        "filterGraph": filter_graph,
        "size": if ok { out_meta.as_ref().map(|m| m.len()).unwrap_or(0) } else { 0 },
    })
}

pub fn cleanup_dir(path: &str) {
    if !path.is_empty() {
        let _ = fs::remove_dir_all(path);
    }
}