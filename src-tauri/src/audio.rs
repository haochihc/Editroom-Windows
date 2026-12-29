//! 音频分析（AI 剪辑用）：静音检测、节拍检测（对应原 src/main/audio.js）
use crate::util::run_cmd;
use serde_json::{json, Value};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};

pub fn detect_silences(ffmpeg: &Path, file_path: &str, noise_db: f64, min_silence: f64) -> Value {
    let a: Vec<String> = vec![
        "-hide_banner".into(),
        "-nostats".into(),
        "-i".into(),
        file_path.into(),
        "-vn".into(),
        "-af".into(),
        format!("silencedetect=noise={}dB:d={}", noise_db, min_silence),
        "-f".into(),
        "null".into(),
        "-".into(),
    ];
    let r = run_cmd(ffmpeg, &a, 300000);
    let stderr = r.stderr;
    let mut silences: Vec<Value> = Vec::new();
    let mut cur_start: Option<f64> = None;
    let mut duration: f64 = 0.0;
    struct Parser;
    fn find_num_after(line: &str, key: &str) -> Option<f64> {
        if let Some(i) = line.find(key) {
            let rest = line[i + key.len()..].trim_start();
            let end = rest
                .find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-'))
                .unwrap_or(rest.len());
            rest[..end].parse::<f64>().ok()
        } else {
            None
        }
    }
    for line in stderr.lines() {
        if let Some(i) = line.find("time=") {
            let rest = &line[i + 5..];
            let parts: Vec<&str> = rest.split(':').collect();
            if parts.len() >= 3 {
                if let (Ok(h), Ok(m)) = (parts[0].parse::<f64>(), parts[1].parse::<f64>()) {
                    let sec_str: String = parts[2]
                        .chars()
                        .take_while(|c| c.is_ascii_digit() || *c == '.')
                        .collect();
                    if let Ok(ssec) = sec_str.parse::<f64>() {
                        duration = duration.max(h * 3600.0 + m * 60.0 + ssec);
                    }
                }
            }
        }
        if let Some(v) = find_num_after(line, "silence_start:") {
            cur_start = Some(v);
            continue;
        }
        if let Some(end) = find_num_after(line, "silence_end:") {
            if let Some(cs) = cur_start {
                if end > cs + 0.05 {
                    silences.push(json!({
                        "start": (cs * 1000.0).round() / 1000.0,
                        "end": (end * 1000.0).round() / 1000.0,
                    }));
                }
                cur_start = None;
            }
        }
    }
    if let Some(cs) = cur_start {
        if duration > cs + 0.05 {
            silences.push(json!({
                "start": (cs * 1000.0).round() / 1000.0,
                "end": (duration * 1000.0).round() / 1000.0,
            }));
        }
    }
    let _ = Parser;
    json!({"ok": r.code == 0, "silences": silences, "duration": duration})
}

pub fn detect_beats(ffmpeg: &Path, file_path: &str, max_seconds: f64) -> Value {
    let sr: usize = 22050;
    let max_samples = (sr as f64 * max_seconds) as usize;
    let mut c = Command::new(ffmpeg);
    c.args([
        "-v",
        "error",
        "-i",
        file_path,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "22050",
        "-f",
        "s16le",
        "pipe:1",
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    let mut child = match c.spawn() {
        Ok(ch) => ch,
        Err(e) => {
            return json!({"ok": false, "bpm": 0, "beats": [], "duration": 0, "error": format!("无法启动 ffmpeg：{}", e)})
        }
    };
    let stderr_handle = child.stderr.take().map(|mut err| {
        std::thread::spawn(move || {
            let mut s = String::new();
            let _ = err.read_to_string(&mut s);
            s
        })
    });
    let mut raw: Vec<u8> = Vec::new();
    if let Some(mut out) = child.stdout.take() {
        let mut buf = [0u8; 65536];
        loop {
            match out.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    raw.extend_from_slice(&buf[..n]);
                    if raw.len() >= max_samples * 2 {
                        let _ = child.kill();
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    }
    let _ = child.wait();
    let stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    if raw.len() < 2 {
        return json!({"ok": false, "bpm": 0, "beats": [], "duration": 0, "error": format!("无法解码音频：{}", stderr.chars().rev().take(200).collect::<String>().chars().rev().collect::<String>())});
    }
    let n = ((raw.len() / 2).min(max_samples)) as usize;
    let mut samples = vec![0f32; n];
    for i in 0..n {
        let v = i16::from_le_bytes([raw[i * 2], raw[i * 2 + 1]]) as f32 / 32768.0;
        samples[i] = v;
    }
    let duration = n as f64 / sr as f64;
    let hop = 256usize;
    let win = 1024usize;
    let frames = if n > win { (n - win) / hop } else { 0 };
    if frames < 40 {
        return json!({"ok": false, "bpm": 0, "beats": [], "duration": duration, "error": "音频太短，无法检测节拍"});
    }
    let mut energy = vec![0f32; frames];
    for f in 0..frames {
        let mut sum = 0f64;
        let off = f * hop;
        for i in 0..win {
            let v = samples[off + i] as f64;
            sum += v * v;
        }
        energy[f] = (sum / win as f64).sqrt() as f32;
    }
    let mut onset = vec![0f32; frames];
    for f in 2..frames {
        let d = energy[f] - energy[f - 1];
        onset[f] = if d > 0.0 { d } else { 0.0 };
    }
    let mut mean = 0f64;
    for f in 0..frames {
        mean += onset[f] as f64;
    }
    mean /= frames as f64;
    let thr = (mean * 0.35) as f32;
    for f in 0..frames {
        onset[f] = if onset[f] > thr { onset[f] - thr } else { 0.0 };
    }
    let frame_dur = hop as f64 / sr as f64;
    let min_lag = std::cmp::max(2, ((60.0 / 185.0) / frame_dur).floor() as usize);
    let max_lag = std::cmp::min(frames - 2, ((60.0 / 65.0) / frame_dur).ceil() as usize);
    let mut best_lag = 0usize;
    let mut best_score = -1f64;
    let mut ac = vec![0f64; max_lag + 1];
    for lag in min_lag..=max_lag {
        let mut sum = 0f64;
        for f in 0..(frames - lag) {
            sum += onset[f] as f64 * onset[f + lag] as f64;
        }
        let bpm = 60.0 / (lag as f64 * frame_dur);
        let w = if (85.0..=150.0).contains(&bpm) { 1.0 } else { 0.72 };
        ac[lag] = sum * w;
        if ac[lag] > best_score {
            best_score = ac[lag];
            best_lag = lag;
        }
    }
    let mut bpm = if best_lag > 0 {
        60.0 / (best_lag as f64 * frame_dur)
    } else {
        0.0
    };
    if bpm <= 0.0 || !bpm.is_finite() {
        return json!({"ok": false, "bpm": 0, "beats": [], "duration": duration, "error": "未检测到明显节拍"});
    }
    while bpm < 70.0 {
        bpm *= 2.0;
    }
    while bpm > 180.0 {
        bpm /= 2.0;
    }
    let period = 60.0 / bpm;
    let lag_frames = period / frame_dur;
    let mut best_phase = 0usize;
    let mut best_phase_score = -1f64;
    let phase_steps = std::cmp::max(1, lag_frames.round() as i64);
    for ph in 0..phase_steps {
        let mut sum = 0f64;
        let mut k = 0i64;
        loop {
            let f = (ph as f64 + k as f64 * lag_frames).round() as i64;
            if f >= frames as i64 {
                break;
            }
            let fi = f as isize;
            let mut best = *onset.get(fi as usize).unwrap_or(&0.0) as f64;
            if fi - 1 >= 0 && fi - 1 < frames as isize {
                best = best.max(onset[(fi - 1) as usize] as f64);
            }
            if fi + 1 >= 0 && fi + 1 < frames as isize {
                best = best.max(onset[(fi + 1) as usize] as f64);
            }
            sum += best;
            k += 1;
        }
        if sum > best_phase_score {
            best_phase_score = sum;
            best_phase = ph as usize;
        }
    }
    let mut beats: Vec<f64> = Vec::new();
    let mut prev = -1.0f64;
    let mut k = 0i64;
    loop {
        let center = best_phase as f64 + k as f64 * lag_frames;
        if center > (frames - 1) as f64 {
            break;
        }
        let rc = center.round() as i64;
        let mut bi = rc;
        let mut bv = -1f32;
        let lo = std::cmp::max(1, rc - 2);
        let hi = std::cmp::min(frames as i64 - 1, rc + 2);
        for f in lo..=hi {
            let v = onset[f as usize];
            if v >= bv {
                bv = v;
                bi = f;
            }
        }
        let t = bi as f64 * frame_dur;
        if prev < 0.0 || t - prev > period * 0.45 {
            beats.push((t * 1000.0).round() / 1000.0);
            prev = t;
        }
        k += 1;
    }
    let energies: Vec<f32> = beats
        .iter()
        .map(|t| {
            let f = ((t / frame_dur).round() as usize).min(frames - 1);
            energy[f]
        })
        .collect();
    let max_e = energies
        .iter()
        .fold(0f32, |a, b| a.max(*b))
        .max(1e-9);
    let mut filtered: Vec<f64> = Vec::new();
    let mut energy_out: Vec<f64> = Vec::new();
    for (i, t) in beats.iter().enumerate() {
        energy_out.push(((energies[i] / max_e) as f64 * 1000.0).round() / 1000.0);
        if energies[i] > max_e * 0.18 {
            filtered.push(*t);
        }
    }
    json!({
        "ok": true,
        "bpm": (bpm * 10.0).round() / 10.0,
        "beats": filtered,
        "duration": duration,
        "energy": energy_out,
    })
}