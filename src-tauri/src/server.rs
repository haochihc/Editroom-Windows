//! 本地媒体 HTTP 服务：127.0.0.1 随机端口，支持 Range 请求与 CORS，
//! 让 WebView 里的 <video>/<img>/<audio> 能加载任意本地路径（含中文路径），且画布取像素不跨域污染。
use percent_encoding::percent_decode_str;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;

pub fn start_media_server() -> std::io::Result<u16> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            if let Ok(s) = stream {
                std::thread::spawn(move || {
                    let _ = handle_client(s);
                });
            }
        }
    });
    Ok(port)
}

fn content_type(path: &PathBuf) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "ts" | "mts" => "video/mp2t",
        "mpg" | "mpeg" => "video/mpeg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" | "aac" => "audio/mp4",
        "flac" => "audio/flac",
        "ogg" | "opus" => "audio/ogg",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "gif" => "image/gif",
        "ass" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn handle_client(mut stream: TcpStream) -> std::io::Result<()> {
    stream.set_read_timeout(Some(std::time::Duration::from_secs(10)))?;
    {
        let mut reader = BufReader::new(stream.try_clone()?);
        let mut req_line = String::new();
        if reader.read_line(&mut req_line)? == 0 {
            return Ok(());
        }
        let parts: Vec<&str> = req_line.split_whitespace().collect();
        if parts.len() < 2 {
            return Ok(());
        }
        let method = parts[0].to_string();
        let target = parts[1].to_string();
        let mut range_header: Option<String> = None;
        loop {
            let mut line = String::new();
            let n = reader.read_line(&mut line)?;
            if n == 0 {
                break;
            }
            let trimmed = line.trim_end_matches(['\r', '\n']);
            if trimmed.is_empty() {
                break;
            }
            let lower = trimmed.to_ascii_lowercase();
            if lower.starts_with("range:") {
                range_header = Some(trimmed[6..].trim().to_string());
            }
        }
        if method == "OPTIONS" {
            let resp = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range, Content-Type\r\nAccess-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(resp.as_bytes());
            return Ok(());
        }
        if !target.starts_with("/f/") {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            return Ok(());
        }
        let enc = &target[3..];
        let enc = enc.split('?').next().unwrap_or(enc);
        let decoded = percent_decode_str(enc).decode_utf8_lossy().to_string();
        let path = PathBuf::from(&decoded);
        let mut file = match File::open(&path) {
            Ok(f) => f,
            Err(_) => {
                let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                return Ok(());
            }
        };
        let len = file.metadata().map(|m| m.len()).unwrap_or(0);
        let ctype = content_type(&path);
        let mut start: u64 = 0;
        let mut end: u64 = len.saturating_sub(1);
        let mut status = "200 OK";
        let mut partial = false;
        if let Some(rh) = range_header {
            if let Some(spec) = rh.strip_prefix("bytes=") {
                let first = spec.split(',').next().unwrap_or("").trim();
                let mut it = first.splitn(2, '-');
                let a = it.next().unwrap_or("").trim();
                let b = it.next().unwrap_or("").trim();
                if a.is_empty() {
                    if let Ok(suffix) = b.parse::<u64>() {
                        start = len.saturating_sub(suffix);
                        end = len.saturating_sub(1);
                    }
                } else {
                    start = a.parse::<u64>().unwrap_or(0);
                    if !b.is_empty() {
                        end = b.parse::<u64>().unwrap_or(end);
                    }
                }
                if len == 0 || start >= len {
                    let resp = format!(
                        "HTTP/1.1 416 Range Not Satisfiable\r\nAccess-Control-Allow-Origin: *\r\nContent-Range: bytes */{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        len
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    return Ok(());
                }
                if end >= len {
                    end = len - 1;
                }
                if end < start {
                    end = start;
                }
                status = "206 Partial Content";
                partial = true;
            }
        }
        let body_len = if len == 0 { 0 } else { end - start + 1 };
        let mut head = format!(
            "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length\r\nCache-Control: no-store\r\nConnection: close\r\n",
            status, ctype, body_len
        );
        if partial {
            head.push_str(&format!("Content-Range: bytes {}-{}/{}\r\n", start, end, len));
        }
        head.push_str("\r\n");
        stream.write_all(head.as_bytes())?;
        if method == "HEAD" || body_len == 0 {
            return Ok(());
        }
        file.seek(SeekFrom::Start(start))?;
        let mut remaining = body_len;
        let mut buf = vec![0u8; 256 * 1024];
        while remaining > 0 {
            let want = remaining.min(buf.len() as u64) as usize;
            let n = file.read(&mut buf[..want])?;
            if n == 0 {
                break;
            }
            stream.write_all(&buf[..n])?;
            remaining -= n as u64;
        }
    }
    Ok(())
}