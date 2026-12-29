/* Editroom for Windows — AI 剪辑（Magic）：自然语言 → 可撤销的剪辑动作
 * 默认用内置离线引擎（规则 + 本地音频分析）；也可在面板里配置 OpenAI 兼容大模型接口生成剪辑计划。
 */
(function () {
  const U = ER.util;
  const $ = (id) => document.getElementById(id);
  const KEY = 'editroom.magic.v1';
  const EPS = 0.002;

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function loadSettings() {
    try { return Object.assign({ provider: 'local', baseUrl: '', apiKey: '', model: '' }, JSON.parse(localStorage.getItem(KEY) || '{}')); }
    catch (_) { return { provider: 'local', baseUrl: '', apiKey: '', model: '' }; }
  }

  const EXAMPLES = [
    ['去掉静音', '去掉静音，把停顿都剪掉'],
    ['剪成 10 秒', '剪成 10 秒'],
    ['电影感 + 淡入淡出', '调成电影感，加淡入淡出'],
    ['慢动作', '给选中的片段加 0.5 倍慢动作'],
    ['按节拍卡点', '按音乐节拍卡点'],
    ['自动字幕', '自动识别语音加字幕'],
    ['竖屏 9:16', '改成竖屏 9:16'],
    ['加片头标题', '加片头标题：我的周末 Vlog'],
  ];

  ER.Magic = {
    open: false,
    running: false,
    prompt: '',
    lastRun: null,
    settings: loadSettings(),
    _historyPushed: false,

    init() {
      const btn = $('btnMagic');
      if (btn) btn.addEventListener('click', () => this.togglePanel());
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.open && !ER.Export.modalOpen) this.closePanel();
      });
    },

    togglePanel() { if (this.open) this.closePanel(); else this.openPanel(); },
    openPanel() {
      if (ER.Export.modalOpen) { ER.toast && ER.toast('先关闭导出窗口'); return; }
      if (ER.Captions && ER.Captions.open) ER.Captions.closePanel();
      this.open = true;
      this.renderPanel();
    },
    closePanel() {
      this.open = false;
      const root = $('modalRoot');
      if (root && !ER.Export.modalOpen) root.innerHTML = '';
    },

    // ---------- 上下文与本地规划 ----------
    context() {
      const p = ER.state.project;
      const sel = ER.selected();
      const clips = [];
      for (const tr of p.tracks) {
        for (const c of tr.clips) {
          clips.push({ track: tr.name, type: c.type, name: c.name, start: Number(c.start.toFixed(2)), duration: Number(ER.effectiveDuration(c).toFixed(2)), speed: c.speed || 1 });
        }
      }
      return {
        name: p.name, width: p.width, height: p.height, fps: p.fps,
        duration: Number(ER.projectDuration().toFixed(2)), clips: clips.slice(0, 40),
        selected: sel ? { type: sel.clip.type, name: sel.clip.name } : null,
        hasTranscripts: Object.keys(p.transcripts || {}).length > 0,
      };
    },

    localPlan(prompt) {
      const text = String(prompt || '').trim();
      const lower = text.toLowerCase();
      const actions = [];
      const has = (re) => re.test(text) || re.test(lower);
      const add = (a) => actions.push(a);

      // 自动字幕
      if (has(/自动字幕|生成字幕|识别语音|识别字幕|加字幕|听写|转写|subtitle|caption/)) add({ type: 'autoCaptions' });
      // 去静音
      if (has(/静音|停顿|跳剪|口误|去掉空白|剪掉空白|空白|空镜|silence/)) add({ type: 'removeSilence' });
      // 卡点
      if (has(/卡点|踩点|卡着?音乐|按节拍|节拍|cut to beat|beat/)) add({ type: 'beatCut' });
      // 目标时长
      const durMatch = /(?:剪成|剪到|压缩到|精简到|压缩成|缩短到|只留|保留|控制在|做成)\s*(\d+(?:\.\d+)?)\s*(秒钟?|秒|s\b|分钟|分|min)?/i.exec(text);
      if (durMatch) {
        let sec = Number(durMatch[1]);
        if (/分钟|分|min/i.test(durMatch[2] || '')) sec *= 60;
        if (sec > 0.5) add({ type: 'trimTo', seconds: sec });
      }
      // 变速
      const speedX = /(\d+(?:\.\d+)?)\s*(?:倍速|倍|x(?![a-z])|×)/i.exec(text);
      if (has(/慢动作|慢放|放慢|慢速|slow.?mo|slow.?motion/)) {
        const sp = speedX ? Number(speedX[1]) : (/半速|一半/.test(text) ? 0.5 : 0.5);
        add({ type: 'setSpeed', speed: clamp(sp > 1 ? sp / 2 : sp, 0.25, 1), scope: /选中|当前|这个/.test(text) ? 'selected' : 'selected' });
      } else if (has(/加速|快进|加快|speed.?up|sped up/)) {
        add({ type: 'setSpeed', speed: speedX ? clamp(Number(speedX[1]), 1, 4) : 1.5, scope: 'selected' });
      } else if (speedX && /倍速|speed|变速|速度/.test(text)) {
        add({ type: 'setSpeed', speed: clamp(Number(speedX[1]), 0.25, 4), scope: /选中|当前|这个/.test(text) ? 'selected' : 'all' });
      }
      // 调色
      if (has(/电影感|电影色|电影调|cinematic/)) add({ type: 'look', look: 'cinema' });
      else if (has(/黑白|mono|black and white/)) add({ type: 'look', look: 'mono' });
      else if (has(/暖色|暖阳|温暖|夕阳|warm/)) add({ type: 'look', look: 'warm' });
      else if (has(/冷色|冷调|清冷|cool/)) add({ type: 'look', look: 'cool' });
      else if (has(/复古|retro|vintage/)) add({ type: 'look', look: 'retro' });
      else if (has(/鲜艳|鲜亮|vivid/)) add({ type: 'look', look: 'vivid' });
      // 淡入淡出
      if (has(/淡入淡出|渐入渐出|淡入|淡出|过渡|fade/)) add({ type: 'fade', seconds: 0.5 });
      // 画面比例
      if (has(/竖屏|竖版|9[:：]16|抖音|小红书/)) add({ type: 'ratio', key: '9:16' });
      else if (has(/方形|正方|1[:：]1/)) add({ type: 'ratio', key: '1:1' });
      else if (has(/横屏|横版|16[:：]9/)) add({ type: 'ratio', key: '16:9' });
      else if (has(/4[:：]5/)) add({ type: 'ratio', key: '4:5' });
      // 标题
      const titleMatch = /(?:片头|开头|标题|加字|写上|打上|文字|title)[^：:]*[：:]\s*([^，。；;,\n]+)/i.exec(text);
      if (titleMatch && titleMatch[1].trim()) add({ type: 'title', text: titleMatch[1].trim().replace(/^["“”'‘’]+|["“”'‘’]+$/g, ''), start: 0, duration: 3 });
      else if (has(/片头标题|加片头|片头字|开头标题|加个?标题|add title/)) add({ type: 'title', text: '精彩片段', start: 0, duration: 3 });
      // 声音
      if (has(/原声.*(静音|去掉|关掉)|静音原声|mute|不要声音|去掉声音/)) add({ type: 'mute' });
      else if (has(/(原声|音量|声音).*(压|降低|调低|小一点|小点|降到|调到)|(?:原声|音量).*(\d{1,3})\s*%/)) {
        const pm = /(\d{1,3})\s*%/.exec(text);
        const v = pm ? clamp(Number(pm[1]) / 100, 0, 1) : 0.4;
        add({ type: 'volume', volume: v, scope: /选中|当前|这个/.test(text) ? 'selected' : 'all' });
      }

      let reply = '';
      if (!actions.length) {
        reply = '我暂时没理解要剪什么。可以试试：去掉静音、剪成 10 秒、慢动作、电影感、淡入淡出、按节拍卡点、自动字幕、改成竖屏 9:16、加片头标题：xxx。';
      } else {
        reply = '好的，我来处理：' + actions.map(a => ({
          removeSilence: '去掉静音', trimTo: `剪到 ${a.seconds} 秒`, setSpeed: `${a.speed}× 变速`,
          look: '调色', fade: '淡入淡出', ratio: `画面比例 ${a.key}`, title: `添加标题「${a.text || ''}」`,
          beatCut: '按节拍卡点', autoCaptions: '自动生成字幕', volume: `音量 ${Math.round((a.volume || 0.4) * 100)}%`, mute: '静音原声',
        }[a.type] || a.type)).join('、');
      }
      return { actions, reply };
    },

    // ---------- 运行 ----------
    async run() {
      if (this.running) return;
      const ta = $('magicPrompt');
      const prompt = (ta ? ta.value : this.prompt || '').trim();
      this.prompt = prompt;
      if (!prompt) { ER.toast && ER.toast('先说一句你想怎么剪', 'error'); return; }
      if (ER.totalClips() === 0) { ER.toast && ER.toast('时间线还是空的，先导入素材', 'error'); return; }
      this.running = true;
      this._historyPushed = false;
      this.lastRun = { prompt, reply: '', steps: [], errors: [], at: Date.now(), running: true };
      this.setRunningUI(true);
      let plan;
      if (this.settings.provider === 'openai') {
        const res = await window.api.magicPlan({
          baseUrl: this.settings.baseUrl, apiKey: this.settings.apiKey, model: this.settings.model,
          prompt, context: this.context(),
        }).catch(e => ({ ok: false, error: e.message || String(e) }));
        if (!res || !res.ok) {
          this.lastRun.errors.push('大模型调用失败：' + ((res && res.error) || '未知错误'));
          this.lastRun.reply = '大模型没有返回可执行的剪辑计划。';
          plan = { actions: [] };
        } else {
          plan = { actions: res.actions || [], reply: res.reply || '' };
          this.lastRun.reply = plan.reply;
        }
      } else {
        plan = this.localPlan(prompt);
        this.lastRun.reply = plan.reply;
      }
      for (const action of plan.actions) {
        try {
          const r = await this.execute(action);
          if (r && r.ok) this.lastRun.steps.push(r.message || action.type);
          else if (r && r.message) this.lastRun.errors.push(r.message);
        } catch (e) {
          this.lastRun.errors.push((action && action.type ? action.type + '：' : '') + (e.message || String(e)));
        }
      }
      if (this._historyPushed) {
        ER.markDirty();
        ER.notifyChanged();
      }
      this.lastRun.running = false;
      this.running = false;
      this._historyPushed = false;
      if (this.open) this.renderPanel();
      else {
        const ok = this.lastRun.steps.length;
        ER.toast && ER.toast(ok ? `AI 剪辑完成：${ok} 步（Ctrl+Z 可撤销）` : (this.lastRun.errors[0] || '没有执行任何剪辑'), ok ? 'success' : 'error', 3200);
      }
    },

    ensureHistory() {
      if (!this._historyPushed) { ER.pushHistory(); this._historyPushed = true; }
    },
    fail(message) { return { ok: false, message }; },

    primaryVideoClips() {
      const p = ER.state.project;
      const vts = p.tracks.filter(t => t.kind === 'video');
      // 最底下的、带视频片段的轨
      for (let i = vts.length - 1; i >= 0; i--) {
        const clips = vts[i].clips.filter(c => c.type === 'video');
        if (clips.length) return clips.slice().sort((a, b) => a.start - b.start);
      }
      return [];
    },
    audioClips() {
      const p = ER.state.project;
      const out = [];
      for (const tr of p.tracks) if (tr.kind === 'audio') for (const c of tr.clips) if (c.type === 'audio') out.push({ clip: c, track: tr });
      return out;
    },

    /** 全局剪掉时间线区间 [a,b]（波纹：后面的片段前移），用于去静音 / 剪短 */
    cutRange(a, b, ripple) {
      const p = ER.state.project;
      const len = b - a;
      if (len <= 0.01) return 0;
      let touched = 0;
      for (const tr of p.tracks) {
        if (tr.locked) continue;
        const out = [];
        for (const c of tr.clips) {
          const cStart = c.start;
          const D = ER.effectiveDuration(c);
          const cEnd = cStart + D;
          if (cEnd <= a + EPS || cStart >= b - EPS) { out.push(c); continue; }
          const speed = Number(c.speed) || 1;
          const timed = c.type === 'video' || c.type === 'audio';
          const leftLen = a - cStart;
          const rightLen = cEnd - b;
          if (leftLen > EPS && rightLen > EPS) {
            const orig = JSON.parse(JSON.stringify(c));
            c.duration = U.round(leftLen, 4);
            c.fadeOut = Math.min(U.num(c.fadeOut), c.duration);
            c.audioFadeOut = Math.min(U.num(c.audioFadeOut), c.duration);
            const right = orig;
            right.id = U.uid('clip');
            right.start = U.round(b, 4);
            right.duration = U.round(rightLen, 4);
            if (timed) right.inPoint = U.round(U.num(orig.inPoint) + (b - cStart) * speed, 4);
            right.fadeIn = Math.min(U.num(orig.fadeIn), right.duration);
            right.audioFadeIn = Math.min(U.num(orig.audioFadeIn), right.duration);
            out.push(c, right);
            touched++;
          } else if (leftLen > EPS) {
            c.duration = U.round(leftLen, 4);
            c.fadeOut = Math.min(U.num(c.fadeOut), c.duration);
            c.audioFadeOut = Math.min(U.num(c.audioFadeOut), c.duration);
            out.push(c);
            touched++;
          } else if (rightLen > EPS) {
            if (timed) c.inPoint = U.round(U.num(c.inPoint) + (b - cStart) * speed, 4);
            c.duration = U.round(rightLen, 4);
            c.start = U.round(b, 4);
            c.fadeIn = Math.min(U.num(c.fadeIn), c.duration);
            c.audioFadeIn = Math.min(U.num(c.audioFadeIn), c.duration);
            out.push(c);
            touched++;
          } else {
            touched++; // 整段删除
          }
        }
        tr.clips = out;
      }
      if (ripple) {
        for (const tr of p.tracks) {
          if (tr.locked) continue;
          for (const c of tr.clips) {
            if (c.start >= b - EPS) c.start = Math.max(0, U.round(c.start - len, 4));
          }
        }
      }
      const s = ER.state;
      if (s.selection && !ER.findClip(s.selection)) s.selection = null;
      s.currentTime = Math.max(0, Math.min(s.currentTime, ER.projectDuration()));
      return touched;
    },

    splitLocal(clip, t) {
      const fps = ER.state.project.fps || 30;
      const minDur = Math.max(1 / fps, 0.04);
      const D = ER.effectiveDuration(clip);
      if (!(t > clip.start + minDur * 0.9 && t < clip.start + D - minDur * 0.9)) return false;
      const leftDur = U.round(t - clip.start, 4);
      const orig = JSON.parse(JSON.stringify(clip));
      const found = ER.findClip(clip.id);
      if (!found) return false;
      clip.duration = leftDur;
      clip.fadeOut = Math.min(U.num(clip.fadeOut), leftDur);
      clip.audioFadeOut = Math.min(U.num(clip.audioFadeOut), leftDur);
      const right = orig;
      right.id = U.uid('clip');
      right.start = U.round(t, 4);
      right.duration = U.round(orig.duration - leftDur, 4);
      if (right.type === 'video' || right.type === 'audio') {
        right.inPoint = U.round(U.num(orig.inPoint) + leftDur * (Number(orig.speed) || 1), 4);
      }
      right.fadeIn = Math.min(U.num(orig.fadeIn), right.duration);
      right.audioFadeIn = Math.min(U.num(orig.audioFadeIn), right.duration);
      found.track.clips.splice(found.ci + 1, 0, right);
      return true;
    },

    async execute(action) {
      const p = ER.state.project;
      const type = action && action.type;
      if (type === 'autoCaptions') {
        await ER.Captions.transcribeAll();
        const n = Object.keys(p.transcripts || {}).length;
        return n ? { ok: true, message: `自动字幕：已识别 ${n} 个素材并开启字幕` } : this.fail('自动字幕：没有可识别的带声音素材');
      }
      if (type === 'removeSilence') {
        const clips = this.primaryVideoClips().filter(c => ER.canHaveAudio(c));
        if (!clips.length) return this.fail('去掉静音：主视频轨上没有带声音的视频片段');
        const intervals = [];
        for (const c of clips) {
          const media = p.media[c.mediaId];
          if (!media || !media.path) continue;
          const res = await window.api.detectSilences({ path: media.path, noiseDb: action.noiseDb === undefined ? -35 : action.noiseDb, minSilence: action.minSilence === undefined ? 0.35 : action.minSilence });
          if (!res || !res.ok) continue;
          const speed = Number(c.speed) || 1;
          const inP = Number(c.inPoint) || 0;
          const cStart = c.start, D = ER.effectiveDuration(c);
          for (const s of res.silences || []) {
            const a = cStart + Math.max(0, (s.start - inP) / speed);
            const b = cStart + Math.min(D, (s.end - inP) / speed);
            if (b - a > 0.12) intervals.push({ a: Math.max(cStart, a), b: Math.min(cStart + D, b) });
          }
        }
        if (!intervals.length) return this.fail('去掉静音：没有检测到明显停顿（可以换个安静环境录的素材再试）');
        // 合并重叠区间，从后往前剪，避免坐标漂移
        intervals.sort((x, y) => x.a - y.a);
        const merged = [];
        for (const it of intervals) {
          const last = merged[merged.length - 1];
          if (last && it.a <= last.b + 0.02) last.b = Math.max(last.b, it.b);
          else merged.push({ a: it.a, b: it.b });
        }
        const before = ER.projectDuration();
        this.ensureHistory();
        merged.sort((x, y) => y.a - x.a);
        let n = 0;
        for (const it of merged) { if (this.cutRange(it.a, it.b, true) > 0) n++; }
        const after = ER.projectDuration();
        return { ok: true, message: `去掉静音：剪掉 ${n} 段停顿，时长 ${U.fmtDur(before)} → ${U.fmtDur(after)}` };
      }
      if (type === 'trimTo') {
        const target = Number(action.seconds);
        if (!(target > 0.3)) return this.fail('剪短时长：秒数不合理');
        const dur = ER.projectDuration();
        if (target >= dur - 0.08) return this.fail(`剪到 ${target} 秒：当前总时长只有 ${U.fmtDur(dur)}，不用再剪`);
        this.ensureHistory();
        this.cutRange(target, dur + 2, false);
        return { ok: true, message: `剪到 ${U.fmtDur(target)}：从 ${U.fmtDur(dur)} 裁掉结尾 ${U.fmtDur(dur - target)}` };
      }
      if (type === 'setSpeed') {
        const speed = clamp(Number(action.speed) || 1, 0.25, 4);
        let targets = [];
        const sel = ER.selected();
        if (sel && (sel.clip.type === 'video' || sel.clip.type === 'audio') && (action.scope === 'selected' || action.scope !== 'all')) targets = [sel.clip];
        else if (action.scope === 'all') targets = p.tracks.flatMap(t => t.clips).filter(c => c.type === 'video' || c.type === 'audio');
        else targets = this.primaryVideoClips().slice(0, 1);
        if (!targets.length) return this.fail('变速：先选中一个视频/音频片段');
        this.ensureHistory();
        targets.forEach(c => ER.setSpeed(c, speed));
        return { ok: true, message: `变速 ${speed}×：${targets.length} 个片段` };
      }
      if (type === 'look') {
        const key = action.look && ER.LOOKS[action.look] ? action.look : 'cinema';
        const sel = ER.selected();
        let targets = [];
        if (sel && (sel.clip.type === 'video' || sel.clip.type === 'image')) targets = [sel.clip];
        else targets = p.tracks.flatMap(t => t.clips).filter(c => c.type === 'video' || c.type === 'image');
        if (!targets.length) return this.fail('调色：时间线上没有可调色的画面片段');
        this.ensureHistory();
        targets.forEach(c => ER.applyLook(c, key));
        return { ok: true, message: `调色：${ER.LOOKS[key].name} × ${targets.length} 个片段` };
      }
      if (type === 'fade') {
        const sec = clamp(Number(action.seconds) || 0.5, 0.1, 3);
        const targets = p.tracks.flatMap(t => t.clips).filter(c => c.type === 'video' || c.type === 'image' || c.type === 'audio');
        if (!targets.length) return this.fail('淡入淡出：没有可用片段');
        this.ensureHistory();
        for (const c of targets) {
          const D = ER.effectiveDuration(c);
          const d = U.round(Math.min(sec, D / 3), 3);
          c.fadeIn = d; c.fadeOut = d;
          if (c.type !== 'image' && ER.canHaveAudio(c)) { c.audioFadeIn = d; c.audioFadeOut = d; }
        }
        return { ok: true, message: `淡入淡出：${sec} 秒 × ${targets.length} 个片段` };
      }
      if (type === 'ratio') {
        const r = ER.RATIOS[action.key];
        if (!r) return this.fail('画面比例：不支持的比例 ' + action.key);
        this.ensureHistory();
        const short = Math.min(p.width, p.height) || 1080;
        if (r.w >= r.h) { p.height = short; p.width = Math.round(short * r.w / r.h); }
        else { p.width = short; p.height = Math.round(short * r.h / r.w); }
        p.width = Math.round(p.width / 2) * 2; p.height = Math.round(p.height / 2) * 2;
        return { ok: true, message: `画面比例：${r.name}（${p.width} × ${p.height}）` };
      }
      if (type === 'title') {
        const content = String(action.text || '精彩片段').trim().slice(0, 80);
        const start = Math.max(0, Number(action.start) || 0);
        const duration = clamp(Number(action.duration) || 3, 0.5, 20);
        this.ensureHistory();
        const videos = p.tracks.filter(t => t.kind === 'video');
        let top = videos[0];
        if (!top) { top = ER.newTrack('video', 'V1'); p.tracks.unshift(top); }
        let s = start;
        const covering = top.clips.find(c => s >= c.start - 0.001 && s < c.start + ER.effectiveDuration(c) - 0.001);
        if (covering) s = U.round(covering.start + ER.effectiveDuration(covering), 3);
        const clip = ER.defaultClip({
          type: 'text', name: '标题文本', start: s, duration,
          text: { content, fontSize: 7.5, color: '#ffffff', bgColor: '#000000', bgOpacity: 0.55, bold: true, fontFamily: 'Microsoft YaHei', posX: 0.5, posY: 0.8 },
        });
        top.clips.push(clip);
        ER.state.selection = clip.id;
        return { ok: true, message: `添加标题：「${content}」 ${U.fmtDur(s)} 起 ${U.fmtDur(duration)}` };
      }
      if (type === 'beatCut') {
        const audios = this.audioClips().filter(a => a.clip.mediaId && p.media[a.clip.mediaId] && p.media[a.clip.mediaId].hasAudio);
        if (!audios.length) return this.fail('按节拍卡点：音频轨（A1/A2）上还没有音乐，先把音乐拖到音频轨');
        const music = audios.slice().sort((a, b) => ER.effectiveDuration(b.clip) - ER.effectiveDuration(a.clip))[0];
        const media = p.media[music.clip.mediaId];
        const res = await window.api.detectBeats({ path: media.path });
        if (!res || !res.ok || !res.beats || res.beats.length < 2) return this.fail('按节拍卡点：' + ((res && res.error) || '没有检测到明显节拍'));
        const { a: clipStart, clip } = { a: music.clip.start, clip: music.clip };
        const speed = Number(clip.speed) || 1;
        const inP = Number(clip.inPoint) || 0;
        const D = ER.effectiveDuration(clip);
        const beats = [];
        for (const bt of res.beats) {
          const t = clipStart + (bt - inP) / speed;
          if (t > clipStart + 0.1 && t < clipStart + D - 0.1) beats.push(U.round(t, 3));
        }
        if (!beats.length) return this.fail('按节拍卡点：音乐里没有落在时间线内的拍点');
        this.ensureHistory();
        const vclips = this.primaryVideoClips();
        let cuts = 0;
        // 对每个视频片段，在覆盖它的拍点处切开
        for (const vc of vclips.slice()) {
          const fps = p.fps || 30;
          const minDur = Math.max(1 / fps, 0.04);
          const vEnd = vc.start + ER.effectiveDuration(vc);
          const inside = beats.filter(t => t > vc.start + minDur && t < vEnd - minDur);
          for (const t of inside) {
            // 重新定位当前包含 t 的片段（前面的切割会产生新片段）
            const found = p.tracks.flatMap(tr => tr.clips).find(c => c.type === 'video' && c.start + minDur < t && c.start + ER.effectiveDuration(c) - minDur > t);
            if (found && this.splitLocal(found, t)) cuts++;
          }
        }
        if (!cuts) return this.fail('按节拍卡点：拍点都在片段边缘，没有产生新的切点');
        return { ok: true, message: `按节拍卡点：检测到约 ${res.bpm} BPM，在 ${cuts} 个拍点处切开视频` };
      }
      if (type === 'volume') {
        const vol = clamp(Number(action.volume), 0, 4);
        const sel = ER.selected();
        let targets = [];
        if (sel && (sel.clip.type === 'video' || sel.clip.type === 'audio') && action.scope === 'selected') targets = [sel.clip];
        else targets = p.tracks.flatMap(t => t.clips).filter(c => c.type === 'video' || c.type === 'audio');
        if (!targets.length) return this.fail('音量：没有可调整的片段');
        this.ensureHistory();
        targets.forEach(c => { c.volume = vol; });
        return { ok: true, message: `音量调到 ${Math.round(vol * 100)}% × ${targets.length} 个片段` };
      }
      if (type === 'mute') {
        const sel = ER.selected();
        const targets = (action.scope === 'selected' && sel && (sel.clip.type === 'video' || sel.clip.type === 'audio')) ? [sel.clip] : p.tracks.flatMap(t => t.clips).filter(c => c.type === 'video' || c.type === 'audio');
        if (!targets.length) return this.fail('静音：没有可静音的片段');
        this.ensureHistory();
        targets.forEach(c => { c.muted = true; });
        return { ok: true, message: `静音原声：${targets.length} 个片段` };
      }
      return this.fail('未知动作：' + type);
    },

    // ---------- 面板 ----------
    setRunningUI(running) {
      const btn = $('magicRun');
      if (btn) { btn.disabled = running; btn.innerHTML = running ? '正在剪辑…' : ER.icon('sparkle', 14) + ' 开始剪辑'; }
      const body = $('magicBody');
      if (body) body.innerHTML = `<div class="magic-run-state">${running ? '正在分析时间线并执行剪辑动作…' : ''}</div>`;
    },

    renderPanel() {
      if (!this.open) return;
      const s = this.settings;
      const lr = this.lastRun;
      const runHtml = lr ? `
        <div class="magic-result">
          ${lr.reply ? `<div class="magic-reply">${ER.icon('sparkle', 13)} <span>${U.esc(lr.reply)}</span></div>` : ''}
          ${lr.steps.length ? `<div class="magic-steps">${lr.steps.map(x => `<div class="magic-step done">${ER.icon('check', 12)} ${U.esc(x)}</div>`).join('')}</div>` : ''}
          ${lr.errors.length ? `<div class="magic-steps">${lr.errors.map(x => `<div class="magic-step err">${ER.icon('x', 12)} ${U.esc(x)}</div>`).join('')}</div>` : ''}
          ${lr.steps.length && !lr.running ? `<button class="btn small" id="magicUndo">${ER.icon('undo', 12)} 撤销这次 AI 剪辑（Ctrl+Z）</button>` : ''}
        </div>` : `<div class="magic-result empty">还没有运行过。说一句你想怎么剪，我直接改时间线，每一步都能 Ctrl+Z 撤销。</div>`;
      const html = `<div class="modal-backdrop" id="magicBackdrop">
        <div class="modal magic-modal">
          <div class="m-head">
            <div><h2>${ER.icon('sparkle', 18)} AI 剪辑 · Magic</h2>
              <div class="m-sub" style="margin:4px 0 0">说出你想怎么剪，自动帮你改时间线 · 每一步可撤销</div></div>
            <button class="m-close" data-magic-close title="关闭">${ER.icon('x', 16)}</button>
          </div>
          <textarea id="magicPrompt" class="inp magic-prompt" placeholder="例如：去掉静音，调成电影感，再加个片头标题：我的周末 Vlog" spellcheck="false">${U.esc(this.prompt || '')}</textarea>
          <div class="magic-examples">${EXAMPLES.map(([label, txt]) => `<button class="magic-chip" data-magic-example="${U.esc(txt)}">${label}</button>`).join('')}</div>
          <div class="magic-provider">
            <select class="inp" id="magicProvider">
              <option value="local" ${s.provider === 'local' ? 'selected' : ''}>本地离线引擎（内置规则 + 本地音频分析，不用联网）</option>
              <option value="openai" ${s.provider === 'openai' ? 'selected' : ''}>OpenAI 兼容大模型（DeepSeek / 通义 / OpenAI / 本机 Ollama…）</option>
            </select>
          </div>
          <div class="magic-api ${s.provider === 'openai' ? '' : 'hidden'}" id="magicApi">
            <div class="row3">
              <input class="inp" id="magicBaseUrl" placeholder="接口地址，如 https://api.deepseek.com/v1" value="${U.esc(s.baseUrl || '')}" spellcheck="false">
              <input class="inp" id="magicModel" placeholder="模型名，如 deepseek-chat" value="${U.esc(s.model || '')}" spellcheck="false">
            </div>
            <input class="inp" id="magicApiKey" type="password" placeholder="API Key（只保存在本机；本机 Ollama 可留空）" value="${U.esc(s.apiKey || '')}" spellcheck="false">
            <div class="field-hint">通过接口把“工程概况 + 你的需求”发给大模型，由它返回剪辑动作；需要电脑能访问该接口。</div>
          </div>
          <div id="magicBody">${runHtml}</div>
          <div class="m-foot">
            <button class="btn" data-magic-close>关闭</button>
            <button class="btn accent" id="magicRun" ${this.running ? 'disabled' : ''}>${this.running ? '正在剪辑…' : ER.icon('sparkle', 14) + ' 开始剪辑'}</button>
          </div>
        </div>
      </div>`;
      const root = $('modalRoot');
      root.innerHTML = html;
      ER.hydrateIcons(root);
      this.bindPanel(root);
    },

    bindPanel(root) {
      root.querySelectorAll('[data-magic-close]').forEach(el => el.addEventListener('click', () => this.closePanel()));
      const backdrop = root.querySelector('#magicBackdrop');
      if (backdrop) backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) this.closePanel(); });
      root.querySelectorAll('[data-magic-example]').forEach(el => el.addEventListener('click', () => {
        const ta = $('magicPrompt');
        if (ta) { ta.value = el.dataset.magicExample; ta.focus(); }
        this.prompt = el.dataset.magicExample;
      }));
      const prov = root.querySelector('#magicProvider');
      if (prov) prov.addEventListener('change', () => {
        this.settings.provider = prov.value;
        this.saveSettings();
        const box = root.querySelector('#magicApi');
        if (box) box.classList.toggle('hidden', prov.value !== 'openai');
      });
      const save = () => {
        const u = root.querySelector('#magicBaseUrl'), m = root.querySelector('#magicModel'), k = root.querySelector('#magicApiKey');
        this.settings.baseUrl = u ? u.value.trim() : this.settings.baseUrl;
        this.settings.model = m ? m.value.trim() : this.settings.model;
        this.settings.apiKey = k ? k.value.trim() : this.settings.apiKey;
        this.saveSettings();
      };
      ['#magicBaseUrl', '#magicModel', '#magicApiKey'].forEach(id => { const el = root.querySelector(id); if (el) el.addEventListener('change', save); });
      const runBtn = root.querySelector('#magicRun');
      if (runBtn) runBtn.addEventListener('click', () => { save(); this.run(); });
      const undoBtn = root.querySelector('#magicUndo');
      if (undoBtn) undoBtn.addEventListener('click', () => {
        if (ER.undo()) {
          ER.toast && ER.toast('已撤销这次 AI 剪辑');
          this.lastRun = null;
          this.renderPanel();
        } else ER.toast && ER.toast('没有可撤销的操作');
      });
    },
    saveSettings() { try { localStorage.setItem(KEY, JSON.stringify(this.settings)); } catch (_) {} },
  };
})();