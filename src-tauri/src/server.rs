//! 本地媒体 HTTP 服务：127.0.0.1 随机端口 + 随机令牌前缀，支持 Range / ETag 缓存与 CORS，
//! 让 WebView 里的 <video>/<img>/<audio> 能加载本地路径（含中文路径），同时阻止本机其它网页/进程随意读取文件。
use percent_encoding::percent_decode_str;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

static TOKEN_SEQ: AtomicU64 = AtomicU64::new(1);

struct ServerCfg {
    prefix: String, // "/<token>/f/"
    cache_dir: PathBuf,
}

fn new_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let stack_addr = &nanos as *const u128 as usize;
    let seq = TOKEN_SEQ.fetch_add(1, Ordering::Relaxed);
    let seed = format!(
        "{}|{}|{}|{}|{:?}",
        nanos,
        std::process::id(),
        seq,
        stack_addr,
        std::thread::current().id()
    );
    format!("{:x}{:x}", md5::compute(seed.as_bytes()), md5::compute(format!("er|{}|{}", seed, nanos)))
}

/// 返回 (端口, 令牌)。外部访问必须带 `/<令牌>/f/<编码后的路径>`。
pub fn start_media_server(cache_dir: &Path) -> io::Result<(u16, String)> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    let token = new_token();
    let cfg = Arc::new(ServerCfg {
        prefix: format!("/{}/f/", token),
        cache_dir: cache_dir.to_path_buf(),
    });
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let cfg = Arc::clone(&cfg);
            std::thread::spawn(move || {
                let _ = handle_client(stream, &cfg);
            });
        }
    });
    Ok((port, token))
}

fn content_type(path: &Path) -> &'static str {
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

fn simple_response(status: &str, extra: &str) -> Vec<u8> {
    format!(
        "HTTP/1.1 {}\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\n{}Connection: close\r\n\r\n",
        status, extra
    )
    .into_bytes()
}

/// 解析单段 Range。返回 None 表示无 Range 头；Some(Err(())) 表示非法/越界，应回 416。
fn parse_range(header: &str, len: u64) -> Option<Result<(u64, u64), ()>> {
    let lower = header.trim();
    if lower.len() < 6 || !lower[..6].eq_ignore_ascii_case("bytes=") {
        return Some(Err(()));
    }
    let spec = lower[6..].split(',').next().unwrap_or("").trim();
    let (a, b) = match spec.split_once('-') {
        Some(x) => x,
        None => return Some(Err(())),
    };
    let a = a.trim();
    let b = b.trim();
    if len == 0 {
        return Some(Err(()));
    }
    if a.is_empty() {
        let suffix = match b.parse::<u64>() {
            Ok(v) if v > 0 => v,
            _ => return Some(Err(())),
        };
        let start = len.saturating_sub(suffix);
        return Some(Ok((start, len - 1)));
    }
    let start = match a.parse::<u64>() {
        Ok(v) => v,
        Err(_) => return Some(Err(())),
    };
    let mut end = if b.is_empty() {
        len - 1
    } else {
        match b.parse::<u64>() {
            Ok(v) => v.min(len - 1),
            Err(_) => return Some(Err(())),
        }
    };
    if start >= len || end < start {
        return Some(Err(()));
    }
    end = end.min(len - 1);
    Some(Ok((start, end)))
}

fn etag_of(path: &Path, len: u64) -> String {
    let mt = std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("\"{:x}-{:x}\"", len, mt)
}

fn handle_client(mut stream: TcpStream, cfg: &ServerCfg) -> io::Result<()> {
    let _ = stream.set_nodelay(true);
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;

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
    let raw_target = parts[1].to_string();
    let mut range_header: Option<String> = None;
    let mut if_none_match: Option<String> = None;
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
        } else if lower.starts_with("if-none-match:") {
            if_none_match = Some(trimmed[14..].trim().to_string());
        }
    }
    if method == "OPTIONS" {
        let resp = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range, Content-Type, If-None-Match\r\nAccess-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length, ETag\r\nConnection: close\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes());
        return Ok(());
    }
    if method != "GET" && method != "HEAD" {
        let _ = stream.write_all(&simple_response("405 Method Not Allowed", "Access-Control-Allow-Origin: *\r\n"));
        return Ok(());
    }
    let target = raw_target.split('?').next().unwrap_or(&raw_target);
    if !target.starts_with(&cfg.prefix) {
        let _ = stream.write_all(&simple_response("404 Not Found", "Access-Control-Allow-Origin: *\r\n"));
        return Ok(());
    }
    let enc = &target[cfg.prefix.len()..];
    let decoded = match percent_decode_str(enc).decode_utf8() {
        Ok(d) => d.to_string(),
        Err(_) => {
            let _ = stream.write_all(&simple_response(
                "400 Bad Request",
                "Access-Control-Allow-Origin: *\r\n",
            ));
            return Ok(());
        }
    };
    let path = PathBuf::from(&decoded);
    let mut file = match File::open(&path) {
        Ok(f) => f,
        Err(_) => {
            let _ = stream.write_all(&simple_response("404 Not Found", "Access-Control-Allow-Origin: *\r\n"));
            return Ok(());
        }
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let etag = etag_of(&path, len);
    let is_cache = path.starts_with(&cfg.cache_dir);
    let cache_ctl = if is_cache {
        "Cache-Control: public, max-age=31536000, immutable\r\n"
    } else {
        "Cache-Control: no-cache\r\n"
    };
    let cors = "Access-Control-Allow-Origin: *\r\nAccess-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length, ETag\r\n";

    let mut start: u64 = 0;
    let mut end: u64 = len.saturating_sub(1);
    let mut partial = false;
    if let Some(rh) = range_header.as_deref() {
        match parse_range(rh, len) {
            Some(Ok((s, e))) => {
                start = s;
                end = e;
                partial = true;
            }
            Some(Err(())) => {
                let _ = stream.write_all(&simple_response(
                    "416 Range Not Satisfiable",
                    &format!("Access-Control-Allow-Origin: *\r\nContent-Range: bytes */{}\r\n", len),
                ));
                return Ok(());
            }
            None => {}
        }
    } else if let Some(inm) = if_none_match.as_deref() {
        if inm.split(',').any(|t| t.trim() == etag || t.trim() == "*") {
            let head = format!(
                "HTTP/1.1 304 Not Modified\r\nETag: {}\r\n{}{}Connection: close\r\n\r\n",
                etag, cache_ctl, cors
            );
            let _ = stream.write_all(head.as_bytes());
            return Ok(());
        }
    }

    let body_len = if len == 0 { 0 } else { end - start + 1 };
    let status = if partial { "206 Partial Content" } else { "200 OK" };
    let mut head = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nETag: {}\r\n{}{}",
        status, content_type(&path), body_len, etag, cors, cache_ctl
    );
    if partial {
        head.push_str(&format!("Content-Range: bytes {}-{}/{}\r\n", start, end, len));
    }
    head.push_str("Connection: close\r\n\r\n");
    stream.write_all(head.as_bytes())?;
    if method == "HEAD" || body_len == 0 {
        return Ok(());
    }
    file.seek(SeekFrom::Start(start))?;
    let mut limited = file.take(body_len);
    io::copy(&mut limited, &mut stream)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
    use std::sync::atomic::AtomicU32;

    static TEST_SEQ: AtomicU32 = AtomicU32::new(1);

    fn raw_request(port: u16, req: &str) -> Vec<u8> {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_nodelay(true).unwrap();
        s.write_all(req.as_bytes()).unwrap();
        let mut buf = Vec::new();
        s.read_to_end(&mut buf).unwrap();
        buf
    }

    fn split_head_body(raw: &[u8]) -> (String, Vec<u8>) {
        let pos = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        (
            String::from_utf8_lossy(&raw[..pos]).to_string(),
            raw[pos + 4..].to_vec(),
        )
    }

    #[test]
    fn range_parser_contract() {
        assert_eq!(parse_range("bytes=0-9", 100), Some(Ok((0, 9))));
        assert_eq!(parse_range("bytes=5-", 100), Some(Ok((5, 99))));
        assert_eq!(parse_range("bytes=-10", 100), Some(Ok((90, 99))));
        assert_eq!(parse_range("bytes=0-999", 100), Some(Ok((0, 99))));
        assert_eq!(parse_range("bytes=abc", 100), Some(Err(())));
        assert_eq!(parse_range("bytes=5-2", 100), Some(Err(())));
        assert_eq!(parse_range("bytes=-0", 100), Some(Err(())));
        assert_eq!(parse_range("bytes=100-", 100), Some(Err(())));
        assert_eq!(parse_range("bytes=0-9", 0), Some(Err(())));
        assert_eq!(parse_range("items=0-1", 100), Some(Err(())));
    }

    #[test]
    fn http_server_contract() {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!("editroom-server-test-{}-{}", std::process::id(), seq));
        let cache = root.join("cache");
        std::fs::create_dir_all(&cache).unwrap();
        let media = root.join("媒体 测试.bin");
        std::fs::write(&media, b"0123456789abcdefghij").unwrap();
        let cached = cache.join("thumb.jpg");
        std::fs::write(&cached, b"cached-image-bytes").unwrap();

        let (port, token) = start_media_server(&cache).unwrap();
        assert_eq!(token.len(), 64);
        let enc_media = utf8_percent_encode(&media.to_string_lossy(), NON_ALPHANUMERIC).to_string();
        let enc_cached = utf8_percent_encode(&cached.to_string_lossy(), NON_ALPHANUMERIC).to_string();
        let url_media = format!("/{}/f/{}", token, enc_media);
        let url_cached = format!("/{}/f/{}", token, enc_cached);

        // 无令牌 / 错令牌 / 无此路径都不能读到文件
        let (head, body) = split_head_body(&raw_request(
            port,
            &format!("GET /f/{} HTTP/1.1\r\nHost: x\r\n\r\n", enc_media),
        ));
        assert!(head.starts_with("HTTP/1.1 404"), "{}", head);
        assert!(body.is_empty());
        let (head, _) = split_head_body(&raw_request(
            port,
            &format!("GET /{}/f/{} HTTP/1.1\r\nHost: x\r\n\r\n", "0".repeat(64), enc_media),
        ));
        assert!(head.starts_with("HTTP/1.1 404"));

        // 正常 GET + 缓存头
        let (head, body) = split_head_body(&raw_request(
            port,
            &format!("GET {} HTTP/1.1\r\nHost: x\r\n\r\n", url_media),
        ));
        assert!(head.starts_with("HTTP/1.1 200"), "{}", head);
        assert!(head.to_ascii_lowercase().contains("cache-control: no-cache"));
        assert_eq!(body, b"0123456789abcdefghij");

        // Range 206 / 非法 Range 416
        let (head, body) = split_head_body(&raw_request(
            port,
            &format!("GET {} HTTP/1.1\r\nHost: x\r\nRange: bytes=2-5\r\n\r\n", url_media),
        ));
        assert!(head.starts_with("HTTP/1.1 206"), "{}", head);
        assert!(head.contains("content-range: bytes 2-5/20") || head.contains("Content-Range: bytes 2-5/20"));
        assert_eq!(body, b"2345");
        let (head, body) = split_head_body(&raw_request(
            port,
            &format!("GET {} HTTP/1.1\r\nHost: x\r\nRange: bytes=abc\r\n\r\n", url_media),
        ));
        assert!(head.starts_with("HTTP/1.1 416"), "{}", head);
        assert!(body.is_empty());

        // 缓存目录里的文件带 immutable + ETag 304
        let (head, _) = split_head_body(&raw_request(
            port,
            &format!("GET {} HTTP/1.1\r\nHost: x\r\n\r\n", url_cached),
        ));
        assert!(head.starts_with("HTTP/1.1 200"));
        assert!(head.to_ascii_lowercase().contains("immutable"));
        let cached_etag = head
            .lines()
            .find(|l| l.to_ascii_lowercase().starts_with("etag:"))
            .map(|l| l[5..].trim().to_string())
            .unwrap();
        let (head, body) = split_head_body(&raw_request(
            port,
            &format!("GET {} HTTP/1.1\r\nHost: x\r\nIf-None-Match: {}\r\n\r\n", url_cached, cached_etag),
        ));
        assert!(head.starts_with("HTTP/1.1 304"), "{}", head);
        assert!(body.is_empty());

        // 只允许读取
        let (head, _) = split_head_body(&raw_request(
            port,
            &format!("POST {} HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n", url_cached),
        ));
        assert!(head.starts_with("HTTP/1.1 405"));
        let _ = std::fs::remove_dir_all(&root);
    }
}
