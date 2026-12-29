// 本地模拟 OpenAI 兼容 /audio/transcriptions 接口，用于在线版云端识别回归测试
const http = require('http');
const PORT = Number(process.argv[2] || 18099);
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    if (req.method !== 'POST' || !/\/audio\/transcriptions$/.test(req.url)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    if (req.headers.authorization !== 'Bearer test-key') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
      return;
    }
    const text = body.toString('latin1');
    const hasModel = /name="model"\r\n\r\nwhisper-1/.test(text);
    const hasFormat = /name="response_format"\r\n\r\nverbose_json/.test(text);
    const hasFile = /name="file"; filename="audio\.mp3"/.test(text);
    if (!hasModel || !hasFormat || !hasFile) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'bad multipart: model=' + hasModel + ' format=' + hasFormat + ' file=' + hasFile } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      text: '你好世界 测试云端字幕',
      language: 'zh',
      duration: 3.2,
      segments: [
        { start: 0.0, end: 1.5, text: '你好世界' },
        { start: 1.6, end: 3.0, text: '测试云端字幕' },
      ],
    }));
  });
});
server.listen(PORT, '127.0.0.1', () => {
  console.log('mock-asr listening on ' + PORT);
});