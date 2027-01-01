mod asr;
mod audio;
mod export;
mod magic;
mod media;
mod server;
mod util;

use asr::{AsrTask, CloudConfig};
use export::ExportTask;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::{DialogExt, FilePath};

pub struct Ctx {
    pub exe_dir: PathBuf,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
    pub whisper_dir: PathBuf,
    pub media_base: String,
    pub variant_online: bool,
    pub active_export: Arc<Mutex<Option<Arc<ExportTask>>>>,
    pub active_asr: Arc<Mutex<Option<Arc<AsrTask>>>>,
}

fn find_tool(exe_dir: &Path, name: &str) -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();
    candidates.push(exe_dir.join("bin").join(name));
    candidates.push(exe_dir.join("resources").join("bin").join(name));
    let mut cur = Some(exe_dir.to_path_buf());
    let mut depth = 0;
    while let Some(dir) = cur {
        if depth > 0 {
            candidates.push(dir.join("bin").join(name));
        }
        depth += 1;
        if depth > 4 {
            break;
        }
        cur = dir.parent().map(|p| p.to_path_buf());
    }
    for c in &candidates {
        if c.exists() {
            return c.clone();
        }
    }
    // 兜底：PATH 里的 ffmpeg/ffprobe
    PathBuf::from(name)
}

fn find_whisper_dir(exe_dir: &Path) -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();
    candidates.push(exe_dir.join("whisper"));
    candidates.push(exe_dir.join("resources").join("whisper"));
    let mut cur = Some(exe_dir.to_path_buf());
    let mut depth = 0;
    while let Some(dir) = cur {
        candidates.push(dir.join("tools").join("whisper"));
        depth += 1;
        if depth > 4 {
            break;
        }
        cur = dir.parent().map(|p| p.to_path_buf());
    }
    for c in &candidates {
        if c.join("whisper-cli.exe").exists() && c.join("models").join("ggml-base.bin").exists() {
            return c.clone();
        }
        // 也兼容 bin/Release 布局
        if c.join("bin").join("Release").join("whisper-cli.exe").exists()
            && c.join("models").join("ggml-base.bin").exists()
        {
            return c.clone();
        }
    }
    candidates.into_iter().next().unwrap_or_else(|| exe_dir.join("whisper"))
}

fn docs_dir() -> PathBuf {
    dirs::document_dir().unwrap_or_else(|| PathBuf::from("."))
}
fn videos_dir() -> PathBuf {
    dirs::video_dir().unwrap_or_else(docs_dir)
}

fn file_path_to_pathbuf(fp: FilePath) -> Option<PathBuf> {
    match fp {
        FilePath::Path(p) => Some(p),
        _ => fp.into_path().ok(),
    }
}

// ---------------- 基础命令 ----------------

#[tauri::command]
fn cmd_info(app: AppHandle, ctx: State<'_, Arc<Ctx>>) -> Value {
    let local_ok = asr::local_asr_available(&ctx.whisper_dir);
    let asr_available = if ctx.variant_online { true } else { local_ok };
    json!({
        "version": app.package_info().version.to_string(),
        "packaged": true,
        "ffmpeg": ctx.ffmpeg.to_string_lossy(),
        "ffprobe": ctx.ffprobe.to_string_lossy(),
        "userData": ctx.data_dir.to_string_lossy(),
        "videos": videos_dir().to_string_lossy(),
        "docs": docs_dir().to_string_lossy(),
        "platform": "win32",
        "asrAvailable": asr_available,
        "asrMode": if ctx.variant_online { "cloud" } else { "local" },
        "variant": if ctx.variant_online { "online" } else { "offline" },
        "mediaBase": ctx.media_base,
    })
}

#[tauri::command]
async fn cmd_import_media_dialog(app: AppHandle) -> Result<Vec<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("导入媒体")
        .add_filter(
            "所有支持的媒体",
            &[
                "mp4", "mov", "m4v", "mkv", "webm", "avi", "ts", "mts", "mxf", "mpg", "mpeg",
                "mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "png", "jpg", "jpeg", "webp",
                "bmp", "tif", "tiff", "gif",
            ],
        )
        .add_filter(
            "视频",
            &[
                "mp4", "mov", "m4v", "mkv", "webm", "avi", "ts", "mts", "mxf", "mpg", "mpeg", "gif",
            ],
        )
        .add_filter("音频", &["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus"])
        .add_filter("图片", &["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"])
        .add_filter("所有文件", &["*"])
        .pick_files(move |files| {
            let _ = tx.send(files);
        });
    let picked = rx.await.map_err(|e| e.to_string())?;
    Ok(picked
        .unwrap_or_default()
        .into_iter()
        .filter_map(file_path_to_pathbuf)
        .map(|p| p.to_string_lossy().to_string())
        .collect())
}

#[tauri::command]
async fn cmd_media_probe(
    state: State<'_, Arc<Ctx>>,
    files: Vec<String>,
) -> Result<Vec<Value>, String> {
    let ctx = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if files.is_empty() {
            return Vec::new();
        }
        let tools = media::Tools {
            ffmpeg: ctx.ffmpeg.clone(),
            ffprobe: ctx.ffprobe.clone(),
        };
        media::inspect_files(&tools, &ctx.cache_dir, &ctx.media_base, &files)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_extract_frame(state: State<'_, Arc<Ctx>>, payload: Value) -> Result<Value, String> {
    let ctx = state.inner().clone();
    let file_path = payload["path"].as_str().unwrap_or("").to_string();
    let time = payload["time"].as_f64().unwrap_or(0.0);
    let width = payload["width"].as_f64().unwrap_or(0.0);
    tauri::async_runtime::spawn_blocking(move || {
        let tools = media::Tools {
            ffmpeg: ctx.ffmpeg.clone(),
            ffprobe: ctx.ffprobe.clone(),
        };
        let out = media::extract_frame(&tools, &ctx.cache_dir, &file_path, time, width)?;
        media::inspect_file(&tools, &ctx.cache_dir, &ctx.media_base, &out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn cmd_save_project(
    app: AppHandle,
    json: String,
    current_path: Option<String>,
    save_as: Option<bool>,
) -> Result<Value, String> {
    let mut target = if save_as.unwrap_or(false) {
        None
    } else {
        current_path.clone()
    };
    let save_as_flag = save_as.unwrap_or(false);
    if target.is_none() {
        let mut default_name = "未命名项目.editroom".to_string();
        if let Ok(v) = serde_json::from_str::<Value>(&json) {
            if let Some(n) = v["name"].as_str() {
                default_name = format!(
                    "{}.editroom",
                    n.replace(['\\', '/', ':', '*', '?', '"', '<', '>', '|'], "_")
                );
            }
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.dialog()
            .file()
            .set_title(if save_as_flag { "项目另存为" } else { "保存项目" })
            .set_file_name(&default_name)
            .set_directory(&docs_dir())
            .add_filter("Editroom 项目", &["editroom"])
            .save_file(move |f| {
                let _ = tx.send(f);
            });
        let picked = rx.await.map_err(|e| e.to_string())?;
        let p = match picked.and_then(file_path_to_pathbuf) {
            Some(p) => p,
            None => return Ok(json!({"canceled": true})),
        };
        target = Some(p.to_string_lossy().to_string());
    }
    let mut t = target.unwrap();
    if !t.to_ascii_lowercase().ends_with(".editroom") {
        t.push_str(".editroom");
    }
    let path_for_res = t.clone();
    tauri::async_runtime::spawn_blocking(move || fs::write(&t, json.as_bytes()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(json!({"path": path_for_res}))
}

#[tauri::command]
async fn cmd_open_project(app: AppHandle) -> Result<Value, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("打开项目")
        .add_filter("Editroom 项目", &["editroom", "json"])
        .pick_file(move |f| {
            let _ = tx.send(f);
        });
    let picked = rx.await.map_err(|e| e.to_string())?;
    let p = match picked.and_then(file_path_to_pathbuf) {
        Some(p) => p,
        None => return Ok(Value::Null),
    };
    let p_str = p.to_string_lossy().to_string();
    let json = tauri::async_runtime::spawn_blocking(move || fs::read_to_string(&p))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    serde_json::from_str::<Value>(&json).map_err(|e| format!("项目文件不是合法 JSON：{}", e))?;
    Ok(json!({"path": p_str, "json": json}))
}

#[tauri::command]
fn cmd_default_export_path(name: Option<String>) -> Result<String, String> {
    let raw = name.unwrap_or_else(|| "我的视频".to_string());
    let mut safe: String = raw
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c })
        .collect();
    if safe.chars().count() > 60 {
        safe = safe.chars().take(60).collect();
    }
    if safe.is_empty() {
        safe = "我的视频".to_string();
    }
    Ok(videos_dir()
        .join(format!("{}.mp4", safe))
        .to_string_lossy()
        .to_string())
}

#[tauri::command]
async fn cmd_choose_export_path(app: AppHandle, default_path: Option<String>) -> Result<Option<String>, String> {
    let default_dir = videos_dir();
    let default_file = Path::new(default_path.as_deref().unwrap_or("我的视频.mp4"))
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "我的视频.mp4".to_string());
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("选择导出位置")
        .set_directory(&default_dir)
        .set_file_name(&default_file)
        .add_filter("MP4 视频", &["mp4"])
        .add_filter("MOV 视频", &["mov"])
        .save_file(move |f| {
            let _ = tx.send(f);
        });
    let picked = rx.await.map_err(|e| e.to_string())?;
    Ok(picked.and_then(file_path_to_pathbuf).map(|p| {
        let mut s = p.to_string_lossy().to_string();
        let lower = s.to_ascii_lowercase();
        if !(lower.ends_with(".mp4") || lower.ends_with(".mov")) {
            s.push_str(".mp4");
        }
        s
    }))
}

// ---------------- 导出 ----------------

#[tauri::command]
async fn cmd_export_prepare(
    state: State<'_, Arc<Ctx>>,
    project: Value,
    text_pngs: Option<Value>,
) -> Result<Value, String> {
    let _ = state;
    let pngs = text_pngs.unwrap_or_else(|| json!({}));
    tauri::async_runtime::spawn_blocking(move || export::export_prepare(&project, &pngs))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cmd_write_text_file(path: String, text: String) -> Result<(), String> {
    export::write_text_file(&path, &text)
}

#[tauri::command]
fn cmd_cleanup_dir(path: String) {
    export::cleanup_dir(&path);
}

#[tauri::command]
async fn cmd_export_run(
    app: AppHandle,
    state: State<'_, Arc<Ctx>>,
    args: Vec<String>,
    output_path: String,
    duration: f64,
    tmp_dir: String,
    work_dir: Option<String>,
    filter_graph: Option<String>,
) -> Result<Value, String> {
    let ctx = state.inner().clone();
    {
        let mut guard = ctx.active_export.lock().map_err(|e| e.to_string())?;
        if guard.is_some() {
            return Ok(json!({"ok": false, "error": "已有导出任务正在进行"}));
        }
        *guard = Some(Arc::new(ExportTask::new()));
    }
    let task = ctx
        .active_export
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap();
    let ffmpeg = ctx.ffmpeg.clone();
    let data_dir = ctx.data_dir.clone();
    let active = ctx.active_export.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let r = export::export_run(
            &app,
            &ffmpeg,
            &data_dir,
            task,
            args,
            output_path,
            duration,
            tmp_dir,
            work_dir,
            filter_graph.unwrap_or_default(),
        );
        if let Ok(mut g) = active.lock() {
            *g = None;
        }
        r
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(res)
}

#[tauri::command]
fn cmd_export_cancel(state: State<'_, Arc<Ctx>>) -> bool {
    if let Ok(mut g) = state.active_export.lock() {
        if let Some(task) = g.take() {
            task.cancel();
            return true;
        }
    }
    false
}

// ---------------- 语音识别 ----------------

#[tauri::command]
async fn cmd_asr_transcribe(
    app: AppHandle,
    state: State<'_, Arc<Ctx>>,
    payload: Value,
) -> Result<Value, String> {
    let ctx = state.inner().clone();
    let media_path = payload["mediaPath"].as_str().unwrap_or("").to_string();
    let language = payload["language"]
        .as_str()
        .unwrap_or("auto")
        .to_string();
    if media_path.is_empty() {
        return Ok(json!({"ok": false, "error": "缺少媒体路径"}));
    }
    {
        let mut g = ctx.active_asr.lock().map_err(|e| e.to_string())?;
        if g.is_some() {
            return Ok(json!({"ok": false, "error": "正在识别另一个素材，请稍候完成后再试"}));
        }
        *g = Some(Arc::new(AsrTask::new()));
    }
    let task = ctx.active_asr.lock().ok().and_then(|g| g.clone()).unwrap();
    let ffmpeg = ctx.ffmpeg.clone();
    let ffprobe = ctx.ffprobe.clone();
    let data_dir = ctx.data_dir.clone();
    let whisper_dir = ctx.whisper_dir.clone();
    let online = ctx.variant_online;
    let active = ctx.active_asr.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let r = if online {
            asr::transcribe_cloud(&app, &ffmpeg, &ffprobe, &data_dir, &media_path, &language, task)
        } else {
            asr::transcribe_local(&app, &ffmpeg, &whisper_dir, &media_path, &language, task)
        };
        if let Ok(mut g) = active.lock() {
            *g = None;
        }
        r
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(res)
}

#[tauri::command]
fn cmd_asr_cancel(state: State<'_, Arc<Ctx>>) -> bool {
    if let Ok(g) = state.active_asr.lock() {
        if let Some(task) = g.as_ref() {
            task.cancel();
            return true;
        }
    }
    false
}

#[tauri::command]
fn cmd_asr_get_config(state: State<'_, Arc<Ctx>>) -> CloudConfig {
    asr::load_cloud_config(&state.data_dir)
}

#[tauri::command]
fn cmd_asr_set_config(state: State<'_, Arc<Ctx>>, config: CloudConfig) -> Result<(), String> {
    asr::save_cloud_config(&state.data_dir, &config)
}

// ---------------- 音频分析 / AI 剪辑 ----------------

#[tauri::command]
async fn cmd_audio_silences(state: State<'_, Arc<Ctx>>, payload: Value) -> Result<Value, String> {
    let ctx = state.inner().clone();
    let file_path = payload["path"].as_str().unwrap_or("").to_string();
    let noise_db = payload["noiseDb"].as_f64().unwrap_or(-35.0);
    let min_silence = payload["minSilence"].as_f64().unwrap_or(0.35);
    if file_path.is_empty() || !Path::new(&file_path).exists() {
        return Ok(json!({"ok": false, "silences": [], "error": "音频文件不存在"}));
    }
    tauri::async_runtime::spawn_blocking(move || {
        audio::detect_silences(&ctx.ffmpeg, &file_path, noise_db, min_silence)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_audio_beats(state: State<'_, Arc<Ctx>>, payload: Value) -> Result<Value, String> {
    let ctx = state.inner().clone();
    let file_path = payload["path"].as_str().unwrap_or("").to_string();
    let max_seconds = payload["maxSeconds"].as_f64().unwrap_or(180.0);
    if file_path.is_empty() || !Path::new(&file_path).exists() {
        return Ok(json!({"ok": false, "beats": [], "error": "音频文件不存在"}));
    }
    tauri::async_runtime::spawn_blocking(move || {
        audio::detect_beats(&ctx.ffmpeg, &file_path, max_seconds)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_magic_plan(payload: Option<Value>) -> Result<Value, String> {
    Ok(magic::request_plan(payload.unwrap_or_else(|| json!({}))).await)
}

// ---------------- 其他 ----------------

#[tauri::command]
fn cmd_show_item(path: String) {
    if !path.is_empty() && Path::new(&path).exists() {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let mut c = std::process::Command::new("explorer");
            c.raw_arg(format!("/select,\"{}\"", path));
            let _ = c.spawn();
        }
    }
}

#[tauri::command]
fn cmd_open_path(path: String) -> Result<Value, String> {
    if path.is_empty() {
        return Ok(Value::Null);
    }
    #[cfg(windows)]
    {
        if path.to_ascii_lowercase().starts_with("http://") || path.to_ascii_lowercase().starts_with("https://") {
            let _ = std::process::Command::new("rundll32")
                .args(["url.dll,FileProtocolHandler", &path])
                .spawn();
        } else {
            let _ = std::process::Command::new("explorer").arg(&path).spawn();
        }
    }
    Ok(Value::Null)
}

#[tauri::command]
fn cmd_clipboard_write(text: String) -> bool {
    if let Ok(mut cb) = arboard::Clipboard::new() {
        return cb.set_text(text).is_ok();
    }
    false
}

#[tauri::command]
fn cmd_media_stat(path: String) -> Value {
    let p = Path::new(&path);
    match fs::metadata(p) {
        Ok(m) => {
            let mtime = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs_f64() * 1000.0)
                .unwrap_or(0.0);
            json!({"exists": true, "size": m.len(), "mtimeMs": mtime, "isFile": m.is_file()})
        }
        Err(e) => json!({"exists": false, "error": e.to_string()}),
    }
}

#[tauri::command]
async fn cmd_media_save_copy(
    app: AppHandle,
    path: String,
    default_name: Option<String>,
) -> Result<Value, String> {
    let src = PathBuf::from(&path);
    if !src.exists() {
        return Ok(json!({"ok": false, "error": "源文件不存在"}));
    }
    let name = default_name.unwrap_or_else(|| {
        src.file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "media.mp4".to_string())
    });
    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dlg = app
        .dialog()
        .file()
        .set_title("保存素材副本")
        .set_directory(&videos_dir())
        .set_file_name(&name);
    if !ext.is_empty() {
        dlg = dlg
            .add_filter(&format!("{} 文件", ext.to_ascii_uppercase()), &[ext.as_str()])
            .add_filter("所有文件", &["*"]);
    }
    dlg.save_file(move |f| {
        let _ = tx.send(f);
    });
    let picked = rx.await.map_err(|e| e.to_string())?;
    let target = match picked.and_then(file_path_to_pathbuf) {
        Some(p) => p,
        None => return Ok(json!({"ok": false, "canceled": true})),
    };
    let src_norm = src.to_string_lossy().to_ascii_lowercase();
    let dst_norm = target.to_string_lossy().to_ascii_lowercase();
    if src_norm == dst_norm {
        return Ok(json!({"ok": false, "error": "目标位置和原文件相同，请换个文件名或文件夹"}));
    }
    let dst_str = target.to_string_lossy().to_string();
    match tauri::async_runtime::spawn_blocking(move || fs::copy(&src, &target)).await {
        Ok(Ok(_)) => Ok(json!({"ok": true, "path": dst_str})),
        Ok(Err(e)) => Ok(json!({"ok": false, "error": e.to_string()})),
        Err(e) => Ok(json!({"ok": false, "error": e.to_string()})),
    }
}

#[tauri::command]
async fn cmd_media_reverse(state: State<'_, Arc<Ctx>>, path: String) -> Result<Value, String> {
    let ctx = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let tools = media::Tools {
            ffmpeg: ctx.ffmpeg.clone(),
            ffprobe: ctx.ffprobe.clone(),
        };
        let r = media::reverse_media(&tools, &ctx.cache_dir, &path);
        match r {
            Ok(v) => v,
            Err(e) => json!({"ok": false, "error": e}),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_set_title(app: AppHandle, title: Option<String>) {
    if let Some(w) = app.get_webview_window("main") {
        let t = match title {
            Some(s) if !s.is_empty() => format!("{} — Editroom", s),
            _ => "Editroom".to_string(),
        };
        let _ = w.set_title(&t);
    }
}

#[tauri::command]
fn cmd_autotest_result(app: AppHandle, json: String) {
    println!("AUTOTEST_RESULT:{}", json);
    if let Ok(out) = std::env::var("EDITROOM_AUTOTEST_OUT") {
        if !out.is_empty() {
            let _ = fs::write(&out, &json);
        }
    }
    let _ = app.emit("autotest:done", json);
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(150));
        app.exit(0);
    });
}

// ---------------- 启动 ----------------

fn maybe_autotest(app: &AppHandle) {
    let mode = match std::env::var("EDITROOM_AUTOTEST") {
        Ok(m) if !m.is_empty() => m,
        _ => return,
    };
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1500));
        if let Ok(script_path) = std::env::var("EDITROOM_AUTOTEST_SCRIPT") {
            if !script_path.is_empty() {
                if let Ok(script) = fs::read_to_string(&script_path) {
                    let js = format!(
                        "(async()=>{{let res;try{{res=await (async()=>{{ {} }})();}}catch(e){{res={{error:(e&&e.stack)||String(e)}};}}await window.__TAURI__.core.invoke('cmd_autotest_result',{{json:JSON.stringify(res)}});}})();",
                        script
                    );
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.eval(&js);
                    }
                    return;
                }
            }
        }
        let cfg = std::env::var("EDITROOM_AUTOTEST_CONFIG").unwrap_or_else(|_| "{}".into());
        let media = std::env::var("EDITROOM_SMOKE_MEDIA").unwrap_or_default();
        let outmp4 = std::env::var("EDITROOM_SMOKE_EXPORT").unwrap_or_default();
        let call = match mode.as_str() {
            "smoke" => format!(
                "window.__smoke({},{})",
                serde_json::to_string(&media).unwrap(),
                serde_json::to_string(&outmp4).unwrap()
            ),
            "feature" => format!("window.__featureTest({})", cfg),
            "libtest" => format!("window.__v12Test({})", cfg),
            "mactest" => format!("window.__macTest({})", cfg),
            "transtest" => format!("window.__transTest({})", cfg),
            "scrolltest" => format!("window.__scrollTest({})", cfg),
            other => format!("Promise.resolve({{error:'unknown autotest mode {}'}})", other),
        };
        let js = format!(
            "(async()=>{{let res;try{{res=await {};}}catch(e){{res={{error:(e&&e.stack)||String(e)}};}}await window.__TAURI__.core.invoke('cmd_autotest_result',{{json:JSON.stringify(res)}});}})();",
            call
        );
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.eval(&js);
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()))
                .unwrap_or_else(|| PathBuf::from("."));
            let data_dir = std::env::var("EDITROOM_DATA_DIR")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| {
                    dirs::data_dir()
                        .unwrap_or_else(|| exe_dir.clone())
                        .join("Editroom")
                });
            let cache_dir = data_dir.join("cache");
            let _ = fs::create_dir_all(&data_dir);
            let (port, token) = server::start_media_server(&cache_dir).map_err(|e| format!("本地媒体服务启动失败：{}", e))?;
            let media_base = format!("http://127.0.0.1:{}/{}", port, token);
            let ffmpeg = find_tool(&exe_dir, "ffmpeg.exe");
            let ffprobe = find_tool(&exe_dir, "ffprobe.exe");
            let whisper_dir = find_whisper_dir(&exe_dir);
            let variant_online = cfg!(feature = "online");
            let ctx = Arc::new(Ctx {
                exe_dir,
                data_dir,
                cache_dir,
                ffmpeg,
                ffprobe,
                whisper_dir,
                media_base,
                variant_online,
                active_export: Arc::new(Mutex::new(None)),
                active_asr: Arc::new(Mutex::new(None)),
            });
            app.manage(ctx);
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if let tauri::webview::PageLoadEvent::Finished = payload.event() {
                maybe_autotest(webview.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            cmd_info,
            cmd_import_media_dialog,
            cmd_media_probe,
            cmd_extract_frame,
            cmd_save_project,
            cmd_open_project,
            cmd_default_export_path,
            cmd_choose_export_path,
            cmd_export_prepare,
            cmd_write_text_file,
            cmd_cleanup_dir,
            cmd_export_run,
            cmd_export_cancel,
            cmd_asr_transcribe,
            cmd_asr_cancel,
            cmd_asr_get_config,
            cmd_asr_set_config,
            cmd_audio_silences,
            cmd_audio_beats,
            cmd_magic_plan,
            cmd_show_item,
            cmd_open_path,
            cmd_clipboard_write,
            cmd_media_stat,
            cmd_media_save_copy,
            cmd_media_reverse,
            cmd_set_title,
            cmd_autotest_result
        ])
        .run(tauri::generate_context!())
        .expect("error while running Editroom");
}