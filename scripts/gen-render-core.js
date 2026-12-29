'use strict';
/**
 * 从 src/main/render.js 生成 src/renderer/js/render-core.js（浏览器版，供 Tauri 壳导出算 FFmpeg 参数用）。
 * 规则：抽取 render.js 中「clamp … buildFFmpegArgs 结束」这一段纯逻辑代码（不含 runExport / module.exports），
 * 把 fs.existsSync(...) 换成可注入的 exists(...)，并把结果挂到 root.EditroomRenderCore。
 * 这样 Electron 版与 Tauri 版永远共用同一套参数计算逻辑。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'main', 'render.js');
const OUT = path.join(ROOT, 'src', 'renderer', 'js', 'render-core.js');

let lines = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n').split('\n');

const start = lines.findIndex((l) => l.startsWith('function clamp('));
const endMarker = lines.findIndex((l) => l.trim().startsWith('* 运行导出。'));
if (start < 0 || endMarker < 0) throw new Error('render.js 结构变化：找不到 clamp 或 runExport 注释，请更新 gen-render-core.js');
let end = endMarker;
while (end > start && lines[end].trim() !== '/**') end--;
end -= 1; // 不包含 runExport 的 JSDoc 注释块
while (end > start && lines[end].trim() === '') end--;

const body = lines.slice(start, end + 1).join('\n')
  .replace(/\bfs\.existsSync\(/g, 'exists(');

const target = 'function buildFFmpegArgs(project, opts, paths) {';
if (!body.includes(target)) throw new Error('render.js 里找不到 buildFFmpegArgs 函数头');
const patched = body.replace(
  target,
  target + '\n  paths = paths || {};\n  const exists = typeof paths.exists === "function" ? paths.exists : function () { return true; };'
);

const out = `/* Editroom — 渲染参数构建（浏览器版，供 Tauri 壳导出使用；由 scripts/gen-render-core.js 从 src/main/render.js 生成，勿手改） */
(function (root) {
  const Transitions = root.EditroomTransitions;
${patched}
  root.EditroomRenderCore = { buildFFmpegArgs, computeDuration, resolveClips, effectiveDuration, atempoChain, ffColor };
})(typeof window !== 'undefined' ? window : globalThis);
`;

fs.writeFileSync(OUT, out, 'utf8');
console.log('generated', path.relative(ROOT, OUT), '(' + out.split('\n').length + ' lines)');