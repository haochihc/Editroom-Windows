/* Editroom for Windows — 字幕核心（渲染进程与主进程共用）
 * 字幕不单独存一份时间线，而是由 project.transcripts[mediaId] 的识别结果 + 时间线片段的
 * inPoint / speed / start 实时推导：裁剪、分割、移动、变速片段后字幕自动跟随。
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  if (root) root.EditroomCaptions = mod;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const DEFAULT_STYLE = {
    size: 5.5, y: 0.84, color: '#ffffff', bgColor: '#000000', bgOpacity: 0.55, bold: true, fontFamily: 'Microsoft YaHei',
  };

  function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function effectiveDuration(clip, media) {
    const dur = Math.max(0, num(clip.duration, 0));
    const speed = clamp(num(clip.speed, 1) || 1, 0.1, 16);
    if ((clip.type === 'video' || clip.type === 'audio') && media && num(media.duration, 0) > 0) {
      const remain = Math.max(0, num(media.duration, 0) - num(clip.inPoint, 0));
      return Math.max(0, Math.min(dur, remain / speed));
    }
    return dur;
  }

  function charWeight(ch) {
    const code = ch.codePointAt(0);
    if (code > 0x2e80) return 1;      // 中日韩全角字符
    if (ch === ' ') return 0.32;
    return 0.56;
  }
  function textWeight(s) {
    let w = 0;
    for (const ch of Array.from(String(s || ''))) w += charWeight(ch);
    return w;
  }

  /** 把一句转录切到适合一屏字幕的短句（优先按标点，过长再按长度硬切） */
  function splitSegmentText(text, maxWeight) {
    const limit = maxWeight || 19;
    const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return [];
    const parts = cleaned.match(/[^，。！？；：,.!?;:]+[，。！？；：,.!?;:]*/g) || [cleaned];
    const out = [];
    let cur = '';
    const flush = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
    for (const part of parts) {
      if (textWeight(cur + part) <= limit) { cur += part; continue; }
      flush();
      if (textWeight(part) <= limit) { cur = part; continue; }
      // 单句太长：按字符切，英文尽量在空格处断
      for (const ch of Array.from(part)) {
        if (textWeight(cur + ch) > limit) {
          if (ch !== ' ' && ch !== '，' && ch !== ',' && ch !== '。' && ch !== '.') {
            const sp = cur.lastIndexOf(' ');
            if (sp > cur.length * 0.55 && /[A-Za-z0-9]/.test(ch)) {
              const rest = cur.slice(sp + 1); cur = cur.slice(0, sp); flush(); cur = rest;
            } else flush();
          } else flush();
        }
        if (!cur && ch === ' ') continue;
        cur += ch;
      }
    }
    flush();
    return out;
  }

  /** 把一段媒体的识别结果切成带时间的小单元（源素材时间） */
  function transcriptUnits(transcript) {
    const units = [];
    const segs = (transcript && transcript.segments) || [];
    for (const seg of segs) {
      const start = num(seg.start, 0), end = num(seg.end, 0);
      const text = String(seg.text || '').trim();
      if (!text || !(end > start)) continue;
      const pieces = splitSegmentText(text);
      if (!pieces.length) continue;
      const total = pieces.reduce((n, p) => n + Math.max(1, textWeight(p)), 0);
      let t = start;
      for (const piece of pieces) {
        const frac = Math.max(1, textWeight(piece)) / total;
        const dur = Math.max(0.05, (end - start) * frac);
        units.push({ start: t, end: Math.min(end, t + dur), text: piece });
        t += dur;
      }
    }
    return units;
  }

  /** 根据工程（片段 + 转录）推导当前时间线上的字幕条目 */
  function buildCues(project) {
    const out = [];
    if (!project || !project.captions || !project.captions.enabled || project.captions.hidden) return out;
    const transcripts = project.transcripts || {};
    const mediaMap = project.media || {};
    const unitCache = {};
    const seen = new Set();
    for (const tr of (project.tracks || [])) {
      if (tr.kind === 'video' && tr.hidden) continue;
      if (tr.kind === 'audio' && (tr.hidden || tr.muted)) continue;
      for (const clip of (tr.clips || [])) {
        if (!clip || (clip.type !== 'video' && clip.type !== 'audio') || !clip.mediaId) continue;
        const transcript = transcripts[clip.mediaId];
        if (!transcript || !Array.isArray(transcript.segments) || !transcript.segments.length) continue;
        const media = mediaMap[clip.mediaId];
        const speed = clamp(num(clip.speed, 1) || 1, 0.1, 16);
        const D = effectiveDuration(clip, media);
        if (D <= 0.02) continue;
        const inP = Math.max(0, num(clip.inPoint, 0));
        const outP = inP + D * speed;
        if (!unitCache[clip.mediaId]) unitCache[clip.mediaId] = transcriptUnits(transcript);
        for (const u of unitCache[clip.mediaId]) {
          const s = Math.max(u.start, inP);
          const e = Math.min(u.end, outP);
          if (e - s < 0.04) continue;
          const ts = num(clip.start, 0) + (s - inP) / speed;
          const te = num(clip.start, 0) + (e - inP) / speed;
          const key = Math.round(ts * 20) + '|' + u.text;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({
            start: ts, end: Math.max(te, ts + 0.04), text: u.text,
            mediaId: clip.mediaId, clipId: clip.id, srcStart: s, srcEnd: e, trackKind: tr.kind,
          });
        }
      }
    }
    out.sort((a, b) => a.start - b.start);
    return out;
  }

  function cueAt(cues, t) {
    if (!cues || !cues.length) return null;
    // buildCues 已按 start 排序；字幕一般很短，线性扫描足够
    for (const c of cues) {
      if (t >= c.start - 0.0005 && t < c.end - 0.0005) return c;
      if (c.start > t + 0.001) break;
    }
    return null;
  }

  /** 把一段文字折成最多两行（按视觉宽度） */
  function wrapCueLines(text, maxWeight) {
    const limit = maxWeight || 14;
    let total = textWeight(text);
    if (total <= limit) return [text];
    const chars = Array.from(text);
    const lines = [];
    let i = 0;
    while (i < chars.length) {
      let cur = '', w = 0;
      while (i < chars.length && w + charWeight(chars[i]) <= limit) { cur += chars[i]; w += charWeight(chars[i]); i++; }
      if (!cur) { cur = chars[i]; i++; }
      // 标点不另起一行：紧跟的标点全部并入当前行
      while (i < chars.length && /[，。！？；：、,.!?;:）)】」』”’]/.test(chars[i])) { cur += chars[i]; i++; }
      // 英文优先在空格处断
      if (i < chars.length && /[A-Za-z0-9]/.test(chars[i]) && cur.includes(' ')) {
        const sp = cur.lastIndexOf(' ');
        if (sp > cur.length * 0.45) {
          const tail = cur.slice(sp + 1);
          cur = cur.slice(0, sp);
          chars.splice(i, 0, ...Array.from(tail + ' '));
        }
      }
      lines.push(cur.trim());
      if (lines.length >= 2) {
        const rest = chars.slice(i).join('').trim();
        if (rest) lines[1] = (lines[1] + rest).trim();
        break;
      }
    }
    return lines.filter(Boolean);
  }

  // ---------- ASS 字幕 ----------
  function hexToAss(hex, alpha) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || '#ffffff').trim());
    const r = m ? m[1].toUpperCase() : 'FF';
    const g = m ? m[2].toUpperCase() : 'FF';
    const b = m ? m[3].toUpperCase() : 'FF';
    const a = Math.round(clamp(alpha === undefined ? 0 : alpha, 0, 1) * 255).toString(16).toUpperCase().padStart(2, '0');
    return `&H${a}${b}${g}${r}`;
  }
  function assTime(sec) {
    const cs = Math.max(0, Math.round(num(sec, 0) * 100));
    const h = Math.floor(cs / 360000);
    const m = Math.floor(cs / 6000) % 60;
    const s = Math.floor(cs / 100) % 60;
    const c = cs % 100;
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
  }
  function escAss(text) {
    return String(text || '')
      .replace(/\\/g, '＼').replace(/\{/g, '｛').replace(/\}/g, '｝')
      .replace(/\r?\n/g, ' ').trim();
  }

  /**
   * 生成 ASS 字幕文件内容（给 FFmpeg 烧录）。W/H 为输出画面尺寸。
   * 没有任何字幕时返回 null。
   */
  function buildAss(project, W, H) {
    const cues = buildCues(project);
    if (!cues.length) return null;
    const st = Object.assign({}, DEFAULT_STYLE, (project.captions && project.captions.style) || {});
    const fontPx = Math.max(12, Math.round(num(st.size, 5.5) / 100 * H));
    const useBox = num(st.bgOpacity, 0.55) > 0.02;
    const primary = hexToAss(st.color || '#ffffff', 0);
    const outlineColour = useBox ? hexToAss(st.bgColor || '#000000', 1 - num(st.bgOpacity, 0.55)) : hexToAss('#000000', 0);
    const backColour = hexToAss('#000000', 0.5);
    const borderStyle = useBox ? 3 : 1;
    const outline = useBox ? Math.max(2, Math.round(fontPx * 0.26)) : Math.max(2, Math.round(fontPx * 0.055));
    const shadow = useBox ? 0 : Math.max(1, Math.round(fontPx * 0.035));
    const boldFlag = st.bold === false ? 0 : -1;
    const fontName = String(st.fontFamily || 'Microsoft YaHei').replace(/,/g, ' ');
    const cx = Math.round(W / 2);
    const cy = Math.round(clamp(num(st.y, 0.84), 0.05, 0.97) * H);
    const lines = [
      '[Script Info]',
      'ScriptType: v4.00+',
      `PlayResX: ${W}`,
      `PlayResY: ${H}`,
      'WrapStyle: 2',
      'ScaledBorderAndShadow: yes',
      'YCbCr Matrix: TV.709',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      `Style: Default,${fontName},${fontPx},${primary},${primary},${outlineColour},${backColour},${boldFlag},0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},5,40,40,40,1`,
      '',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ];
    for (const c of cues) {
      const wrapped = wrapCueLines(escAss(c.text), 14).join('\\N');
      if (!wrapped) continue;
      lines.push(`Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Default,,0,0,0,,{\\an5\\pos(${cx},${cy})}${wrapped}`);
    }
    if (lines.length <= 11) return null;
    return lines.join('\r\n') + '\r\n';
  }

  /** 将 text 转成 SRT（备用/调试） */
  function buildSrt(project) {
    const cues = buildCues(project);
    const fmt = (sec) => {
      const cs = Math.max(0, Math.round(sec * 1000));
      const h = String(Math.floor(cs / 3600000)).padStart(2, '0');
      const m = String(Math.floor(cs / 60000) % 60).padStart(2, '0');
      const s = String(Math.floor(cs / 1000) % 60).padStart(2, '0');
      return `${h}:${m}:${s},${String(cs % 1000).padStart(3, '0')}`;
    };
    return cues.map((c, i) => `${i + 1}\r\n${fmt(c.start)} --> ${fmt(c.end)}\r\n${c.text}\r\n`).join('\r\n');
  }

  return {
    DEFAULT_STYLE, effectiveDuration, textWeight, splitSegmentText, transcriptUnits,
    buildCues, cueAt, wrapCueLines, buildAss, buildSrt, hexToAss, assTime, escAss,
  };
});