use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

pub fn md5_hex(s: &str) -> String {
    format!("{:x}", md5::compute(s.as_bytes()))
}

pub struct CmdOut {
    pub code: i32,
    pub stdout: Vec<u8>,
    pub stderr: String,
}

/// 运行命令并收集 stdout/stderr；超时或 cancel() 返回 true 时杀掉进程。windows 下隐藏控制台窗口。
pub fn run_cmd_cancellable(
    cmd: &Path,
    args: &[String],
    timeout_ms: u64,
    cancel: &dyn Fn() -> bool,
) -> CmdOut {
    let mut c = Command::new(cmd);
    c.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = match c.spawn() {
        Ok(ch) => ch,
        Err(e) => {
            return CmdOut {
                code: -1,
                stdout: Vec::new(),
                stderr: format!("无法启动 {}: {}", cmd.display(), e),
            }
        }
    };
    let mut out = child.stdout.take();
    let mut err = child.stderr.take();
    let t_out = std::thread::spawn(move || {
        let mut v = Vec::new();
        if let Some(o) = out.as_mut() {
            let _ = o.read_to_end(&mut v);
        }
        v
    });
    let t_err = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(e) = err.as_mut() {
            let mut buf = Vec::new();
            let _ = e.read_to_end(&mut buf);
            s = String::from_utf8_lossy(&buf).to_string();
        }
        s
    });
    let start = Instant::now();
    let code: i32;
    let mut cancelled = false;
    loop {
        match child.try_wait() {
            Ok(Some(st)) => {
                code = st.code().unwrap_or(-1);
                break;
            }
            Ok(None) => {
                if cancel() {
                    let _ = child.kill();
                    let _ = child.wait();
                    code = -1;
                    cancelled = true;
                    break;
                }
                if start.elapsed().as_millis() as u64 > timeout_ms {
                    let _ = child.kill();
                    let _ = child.wait();
                    code = -1;
                    break;
                }
                // 自适应轮询：短命令（ffprobe/缩略图）最快 1ms 响应，长任务逐步降到 15ms 省 CPU
                let elapsed = start.elapsed();
                let nap = if elapsed < Duration::from_millis(120) {
                    1
                } else if elapsed < Duration::from_secs(1) {
                    5
                } else {
                    15
                };
                std::thread::sleep(Duration::from_millis(nap));
            }
            Err(_) => {
                code = -1;
                break;
            }
        }
    }
    let stdout = t_out.join().unwrap_or_default();
    let mut stderr = t_err.join().unwrap_or_default();
    if cancelled && stderr.is_empty() {
        stderr = "已取消".to_string();
    } else if code == -1 && stderr.is_empty() {
        stderr = "命令执行超时或被终止".to_string();
    }
    CmdOut { code, stdout, stderr }
}

pub fn run_cmd(cmd: &Path, args: &[String], timeout_ms: u64) -> CmdOut {
    run_cmd_cancellable(cmd, args, timeout_ms, &|| false)
}

pub fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|x| x.to_string()).collect()
}
