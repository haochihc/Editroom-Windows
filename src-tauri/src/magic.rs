//! AI 剪辑：OpenAI 兼容 chat/completions（对应原 src/main/magic.js）
use serde_json::{json, Value};

const SYSTEM_PROMPT: &str = "你是 Editroom 视频剪辑器的 AI 剪辑师。用户会用自然语言描述想怎么剪，你要把它翻译成可执行的剪辑动作。
只回复一个 JSON 对象，不要 markdown 代码块，不要多余文字：
{\"reply\":\"一句简短中文说明你做了什么\",\"actions\":[ ... ]}
可用动作（type 必须严格是以下之一）：
- {\"type\":\"removeSilence\",\"noiseDb\":-35,\"minSilence\":0.35} 去掉所有静音/停顿，做跳剪
- {\"type\":\"trimTo\",\"seconds\":10} 把整个项目剪到 N 秒以内
- {\"type\":\"setSpeed\",\"speed\":0.5,\"scope\":\"selected|all\"} 变速（0.25~4），scope=selected 只改选中片段
- {\"type\":\"look\",\"look\":\"cinema|warm|cool|mono|retro|vivid|none\"} 调色/套滤镜（电影感 cinema，黑白 mono）
- {\"type\":\"fade\",\"seconds\":0.5} 给画面与声音加淡入淡出
- {\"type\":\"ratio\",\"key\":\"16:9|9:16|1:1|4:5\"} 修改画面比例（竖屏 9:16）
- {\"type\":\"title\",\"text\":\"标题文字\",\"start\":0,\"duration\":3} 添加标题文字
- {\"type\":\"beatCut\"} 按音乐节拍把视频切开（卡点）
- {\"type\":\"autoCaptions\"} 自动识别语音并生成字幕
- {\"type\":\"volume\",\"volume\":0.5,\"scope\":\"selected|all\"} 调整音量
- {\"type\":\"mute\"} 静音原声
如果用户的话无法对应任何动作，返回 {\"reply\":\"说明原因\",\"actions\":[]}。动作不要凭空编造参数，没提到的用默认值。";

pub async fn request_plan(payload: Value) -> Value {
    let base = payload["baseUrl"]
        .as_str()
        .unwrap_or("")
        .trim()
        .trim_end_matches('/')
        .to_string();
    if base.is_empty() {
        return json!({"ok": false, "error": "还没有填写接口地址（Base URL）"});
    }
    let url = if base.to_ascii_lowercase().ends_with("/chat/completions") {
        base.clone()
    } else {
        format!("{}/chat/completions", base)
    };
    let model = {
        let m = payload["model"].as_str().unwrap_or("").trim();
        if m.is_empty() {
            "gpt-4o-mini".to_string()
        } else {
            m.to_string()
        }
    };
    let prompt = payload["prompt"].as_str().unwrap_or("").trim();
    let context = payload
        .get("context")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let context_str = serde_json::to_string(&context).unwrap_or_else(|_| "{}".to_string());
    let body = json!({
        "model": model,
        "temperature": 0.2,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": format!("工程概况：{}\n\n用户需求：{}", context_str, prompt)},
        ],
    });
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
    {
        Ok(c) => c,
        Err(e) => return json!({"ok": false, "error": format!("调用大模型失败：{}", e)}),
    };
    let mut req = client.post(&url).json(&body);
    let key = payload["apiKey"].as_str().unwrap_or("").trim();
    if !key.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", key));
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            let msg = if e.is_timeout() {
                "请求超时（60 秒）".to_string()
            } else {
                e.to_string()
            };
            return json!({"ok": false, "error": format!("调用大模型失败：{}", msg)});
        }
    };
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let snippet: String = text.chars().take(200).collect();
        return json!({"ok": false, "error": format!("接口返回 {}：{}", status.as_u16(), snippet)});
    }
    let data: Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(_) => {
            let snippet: String = text.chars().take(160).collect();
            return json!({"ok": false, "error": format!("接口返回的不是 JSON：{}", snippet)});
        }
    };
    let content_val = &data["choices"][0]["message"]["content"];
    let content = if let Some(s) = content_val.as_str() {
        s.to_string()
    } else if let Some(arr) = content_val.as_array() {
        arr.iter()
            .filter_map(|c| c["text"].as_str())
            .collect::<Vec<_>>()
            .join("")
    } else {
        String::new()
    };
    if content.trim().is_empty() {
        return json!({"ok": false, "error": "大模型没有返回内容"});
    }
    let mut cleaned = content.trim().to_string();
    let lower = cleaned.to_ascii_lowercase();
    if lower.starts_with("```") {
        if let Some(nl) = cleaned.find('\n') {
            cleaned = cleaned[nl + 1..].to_string();
        }
    }
    if cleaned.trim_end().ends_with("```") {
        let t = cleaned.trim_end().to_string();
        cleaned = t[..t.len() - 3].to_string();
    }
    let cleaned = cleaned.trim().to_string();
    let cleaned = if let (Some(first), Some(last)) = (cleaned.find('{'), cleaned.rfind('}')) {
        if last > first {
            cleaned[first..=last].to_string()
        } else {
            cleaned
        }
    } else {
        cleaned
    };
    let plan: Value = match serde_json::from_str(&cleaned) {
        Ok(v) => v,
        Err(_) => {
            let snippet: String = cleaned.chars().take(200).collect();
            return json!({"ok": false, "error": format!("大模型返回的动作不是合法 JSON：{}", snippet)});
        }
    };
    let allowed = [
        "removeSilence",
        "trimTo",
        "setSpeed",
        "look",
        "fade",
        "ratio",
        "title",
        "beatCut",
        "autoCaptions",
        "volume",
        "mute",
    ];
    let actions: Vec<Value> = plan["actions"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|a| {
            a["type"]
                .as_str()
                .map(|t| allowed.contains(&t))
                .unwrap_or(false)
        })
        .collect();
    let reply: String = plan["reply"]
        .as_str()
        .unwrap_or("")
        .chars()
        .take(300)
        .collect();
    json!({"ok": true, "reply": reply, "actions": actions, "raw": plan})
}