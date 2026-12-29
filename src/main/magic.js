'use strict';
/**
 * AI 剪辑：把自然语言描述交给 OpenAI 兼容的大模型，返回结构化的剪辑动作列表。
 * 用户自己在设置里填接口地址 / 模型 / API Key（也支持本机 Ollama 等），不填就用内置离线引擎。
 */
const SYSTEM_PROMPT = `你是 Editroom 视频剪辑器的 AI 剪辑师。用户会用自然语言描述想怎么剪，你要把它翻译成可执行的剪辑动作。
只回复一个 JSON 对象，不要 markdown 代码块，不要多余文字：
{"reply":"一句简短中文说明你做了什么","actions":[ ... ]}
可用动作（type 必须严格是以下之一）：
- {"type":"removeSilence","noiseDb":-35,"minSilence":0.35} 去掉所有静音/停顿，做跳剪
- {"type":"trimTo","seconds":10} 把整个项目剪到 N 秒以内
- {"type":"setSpeed","speed":0.5,"scope":"selected|all"} 变速（0.25~4），scope=selected 只改选中片段
- {"type":"look","look":"cinema|warm|cool|mono|retro|vivid|none"} 调色/套滤镜（电影感 cinema，黑白 mono）
- {"type":"fade","seconds":0.5} 给画面与声音加淡入淡出
- {"type":"ratio","key":"16:9|9:16|1:1|4:5"} 修改画面比例（竖屏 9:16）
- {"type":"title","text":"标题文字","start":0,"duration":3} 添加标题文字
- {"type":"beatCut"} 按音乐节拍把视频切开（卡点）
- {"type":"autoCaptions"} 自动识别语音并生成字幕
- {"type":"volume","volume":0.5,"scope":"selected|all"} 调整音量
- {"type":"mute"} 静音原声
如果用户的话无法对应任何动作，返回 {"reply":"说明原因","actions":[]}。动作不要凭空编造参数，没提到的用默认值。`;

async function requestPlan({ baseUrl, apiKey, model, prompt, context }) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return { ok: false, error: '还没有填写接口地址（Base URL）' };
  const url = /\/chat\/completions$/i.test(base) ? base : base + '/chat/completions';
  const body = {
    model: String(model || '').trim() || 'gpt-4o-mini',
    temperature: 0.2,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: `工程概况：${JSON.stringify(context || {})}\n\n用户需求：${String(prompt || '').trim()}` },
    ],
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey && String(apiKey).trim()) headers.Authorization = 'Bearer ' + String(apiKey).trim();
    const resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    const text = await resp.text();
    if (!resp.ok) return { ok: false, error: `接口返回 ${resp.status}：${text.slice(0, 200)}` };
    let data;
    try { data = JSON.parse(text); } catch (_) { return { ok: false, error: '接口返回的不是 JSON：' + text.slice(0, 160) }; }
    let content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (Array.isArray(content)) content = content.map(c => c.text || '').join('');
    if (!content) return { ok: false, error: '大模型没有返回内容' };
    let cleaned = String(content).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    const first = cleaned.indexOf('{'), last = cleaned.lastIndexOf('}');
    if (first >= 0 && last > first) cleaned = cleaned.slice(first, last + 1);
    let plan;
    try { plan = JSON.parse(cleaned); } catch (e) { return { ok: false, error: '大模型返回的动作不是合法 JSON：' + cleaned.slice(0, 200) }; }
    const allowed = ['removeSilence', 'trimTo', 'setSpeed', 'look', 'fade', 'ratio', 'title', 'beatCut', 'autoCaptions', 'volume', 'mute'];
    const actions = Array.isArray(plan.actions) ? plan.actions.filter(a => a && allowed.includes(a.type)) : [];
    return { ok: true, reply: String(plan.reply || '').slice(0, 300), actions, raw: plan };
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? '请求超时（60 秒）' : (e && e.message) || String(e);
    return { ok: false, error: '调用大模型失败：' + msg };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { requestPlan, SYSTEM_PROMPT };