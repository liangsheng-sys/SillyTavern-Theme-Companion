// 写字台 · 左栏「预设」页：写作时不用打开酒馆的 AI 设置抽屉，就能换预设、调常用参数、开关和改提示词条目
// 接口：mountPreset({ root, st, isMobile, toast }) → { cleanup(), search(q), ready }
//
// 改预设的规矩（别破）：
// - 不自己存一份数据：读写的都是酒馆内存里那份（oai_settings / 酒馆自己的输入框），改完让酒馆自己存（saveServiceSettings / 原生 input 事件）
// - 提示词条目只按 identifier 找到那一个对象、改那几个字段；开关只改当前角色那份 prompt order 里的那一项。数组不整个替换，别的角色的 order 不碰
// - 存完调 promptManager.render()，让酒馆自己的提示词列表同步；主提示词等「快速编辑」框、酒馆的条目编辑弹窗开着同一条时也同步过去
// - 改动存进的是酒馆的「当前设置」；要写进预设文件得点「存进预设」（酒馆自己的「更新预设」）。换预设前有没存进去的改动，先问
// - 存不上（酒馆没回话）就提示，改动留着等重试

const LS_PARAMS = 'dk-pr-params';   // 「常用参数」展开没有
const LS_MORE = 'dk-pr-more';       // 编辑框里「更多」展开没有

// 占位条目（marker）：发给 AI 时换成别的内容，这里不能改内容
const MARKER = {
    chatHistory: ['聊天记录', '发给 AI 时，这里放前文（聊天记录）'],
    dialogueExamples: ['对话示例', '这里放角色卡里的对话示例'],
    worldInfoBefore: ['世界书（角色前）', '这里放这一轮触发的世界书条目（位置是「角色设定前面」的那些）'],
    worldInfoAfter: ['世界书（角色后）', '这里放这一轮触发的世界书条目（位置是「角色设定后面」的那些）'],
    charDescription: ['角色描述', '这里放角色卡的描述，在右栏「角色」页改'],
    charPersonality: ['角色性格', '这里放角色卡的性格，在右栏「角色」页改'],
    scenario: ['场景', '这里放角色卡的场景，在右栏「角色」页改'],
    personaDescription: ['我的人设', '这里放你的用户角色描述，在酒馆的「用户角色」面板改'],
};
// 酒馆自带的几条系统条目：名字还是默认英文时换成中文
const SYS_NAME = {
    main: [['Main Prompt'], '主提示词'],
    nsfw: [['Auxiliary Prompt', 'NSFW Prompt'], '辅助提示词'],
    jailbreak: [['Post-History Instructions', 'Jailbreak Prompt'], '聊天记录后的指令'],
    enhanceDefinitions: [['Enhance Definitions'], '加强角色设定'],
};
const QUICK = ['main', 'nsfw', 'jailbreak'];   // 酒馆面板里有「快速编辑」框的几条
const ROLES = [['system', '系统', '以系统的身份发给 AI'], ['user', '用户', '算是你说的话'], ['assistant', 'AI', '算是 AI 自己说过的话']];
const ROLE_LABEL = { system: '系统', user: '用户', assistant: 'AI' };
const API_NAME = {
    openai: '对话补全', textgenerationwebui: '文本补全', kobold: '文本补全 · KoboldAI', koboldhorde: '文本补全 · AI Horde', novel: '文本补全 · NovelAI',
};
const TEMP_SEL = { openai: '#temp_openai', textgenerationwebui: '#temp_textgenerationwebui', kobold: '#temp', koboldhorde: '#temp', novel: '#temp_novel' };
const PARAMS = [
    { k: 'temp', name: '温度', tip: '越高越放飞、越低越稳；常用 0.7～1.2', fix: 2 },
    { k: 'len', name: '回复长度', unit: 'tokens', tip: 'AI 一次最多写多长，写到这里会被截断' },
    { k: 'ctx', name: '上下文长度', unit: 'tokens', tip: 'AI 一次能看多少：预设、设定和前文一起算，装不下的最早的前文不发' },
];
const paramSel = (api, k) => (k === 'temp' ? TEMP_SEL[api] : api === 'openai' ? (k === 'len' ? '#openai_max_tokens' : '#openai_max_context') : (k === 'len' ? '#amount_gen' : '#max_context'));

// ---------- 小工具 ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]));
const num = (n) => Number(n || 0).toLocaleString('en-US');
const wordCount = (s) => String(s || '').replace(/\s+/g, '').length;
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 存不下就算了 */ } };
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return `${s.length}:${h >>> 0}`; }
const cssId = (s) => (globalThis.CSS?.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));

// =====================================================================
export function mountPreset({ root, st, isMobile, toast } = {}) {
    const ctx = () => globalThis.SillyTavern?.getContext?.() ?? st;
    const mobile = () => (typeof isMobile === 'function' ? !!isMobile() : !!isMobile);
    let OAI = {};
    let dead = false;
    const offs = [];
    const waits = new Set();     // 还在等「存好了」的监听
    const timers = new Set();
    const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (!dead) fn(); }, ms); timers.add(t); return t; };
    const cancel = (t) => { if (t) { clearTimeout(t); timers.delete(t); } };

    const S = {
        api: null, open: null, moreOpen: !!lsGet(LS_MORE, false), paramsOpen: lsGet(LS_PARAMS, true),
        confirm: null,          // 换预设前的确认：{ value, name }
        textDirty: false,       // 文本补全：这次改过参数，还没存进预设
        storyUnlocked: false,
        status: '',
    };
    const dirtyIds = new Set();  // 改了、还没存的提示词条目
    let saveTimer = null;
    let chain = Promise.resolve();
    let selfSwitch = false;      // 换预设是我们这边发起的
    const tokCache = new Map();

    const el = document.createElement('div');
    el.className = 'dk-preset';
    el.innerHTML = `
        <div class="dk-pr-scroll">
            <div class="dk-pr-top">
                <div class="dk-pr-api"></div>
                <label class="dk-pr-pselwrap"><span class="dk-pr-sr">预设</span><select class="dk-pr-psel" aria-label="预设"></select></label>
                <div class="dk-pr-dirty" hidden></div>
                <div class="dk-pr-confirm" hidden></div>
            </div>
            <details class="dk-pr-params"${S.paramsOpen ? ' open' : ''}>
                <summary><span class="dk-pr-sectitle">常用参数</span><span class="dk-pr-psum"></span></summary>
                <div class="dk-pr-pbody"></div>
            </details>
            <div class="dk-pr-body"></div>
        </div>
        <div class="dk-pr-foot">
            <span class="dk-pr-status dk-pr-footstatus" data-s=""></span>
            <span class="dk-pr-sp"></span>
            <button type="button" class="dk-pr-link" data-act="openst">在酒馆里完整打开</button>
        </div>
        <div class="dk-pr-note" role="status" hidden></div>`;
    root.append(el);
    const $ = (s) => el.querySelector(s);
    const applyMobile = () => el.classList.toggle('dk-pr-m', mobile());
    applyMobile();

    // ---------- 提示条 ----------
    let noteTimer = null;
    function note(msg, { action, onAction, error = false, ms } = {}) {
        if (dead) return;
        const n = $('.dk-pr-note');
        cancel(noteTimer);
        n.classList.toggle('is-error', !!error);
        n.innerHTML = `<span class="dk-pr-notemsg">${esc(msg)}</span>${action ? `<button type="button" class="dk-pr-noteact">${esc(action)}</button>` : ''}<button type="button" class="dk-pr-noteclose" aria-label="关掉提示">×</button>`;
        n.hidden = false;
        n.querySelector('.dk-pr-noteclose').onclick = () => { n.hidden = true; };
        if (action) n.querySelector('.dk-pr-noteact').onclick = () => { n.hidden = true; onAction?.(); };
        if (error) { try { toast?.(msg, 'error'); } catch { /* 没有就算了 */ } }
        const life = ms ?? (error ? 0 : action ? 60000 : 4000);
        if (life) noteTimer = later(() => { n.hidden = true; }, life);
    }

    // ---------- 酒馆那边的东西 ----------
    const api = () => { try { return String(ctx().mainApi || globalThis.main_api || 'openai'); } catch { return 'openai'; } };
    const isChat = () => api() === 'openai';
    const PM = () => OAI.promptManager || null;
    const settings = () => PM()?.serviceSettings || ctx().chatCompletionSettings || null;
    const presetMgr = (id) => { try { return ctx().getPresetManager?.(id) || null; } catch { return null; } };
    const presetSelect = () => {
        const m = presetMgr(isChat() ? 'openai' : undefined);
        const s = m?.select;
        return (s && (s[0] || s)) || document.getElementById(isChat() ? 'settings_preset_openai' : { textgenerationwebui: 'settings_preset_textgenerationwebui', kobold: 'settings_preset', koboldhorde: 'settings_preset', novel: 'settings_preset_novel' }[api()]) || null;
    };
    const selectedName = (sel) => sel?.selectedOptions?.[0]?.textContent || '';
    function orderList() {
        const pm = PM();
        if (!pm?.activeCharacter) return [];
        try { return pm.getPromptOrderForCharacter(pm.activeCharacter) || []; } catch { return []; }
    }
    function rows() {
        const pm = PM(); if (!pm) return [];
        return orderList().map((o) => ({ o, p: pm.getPromptById(o.identifier) })).filter((x) => x.p);
    }
    const isMarker = (p) => !!p?.marker;
    function nameOf(p) {
        if (!p) return '';
        if (isMarker(p) && MARKER[p.identifier]) return MARKER[p.identifier][0];
        const sys = SYS_NAME[p.identifier];
        const n = String(p.name || '').trim();
        if (sys && (!n || sys[0].includes(n))) return sys[1];
        return n || '（没有名字）';
    }
    const canToggle = (p) => { try { return PM()?.isPromptToggleAllowed(p) !== false; } catch { return true; } };
    const isSysPrompt = (p) => (PM()?.systemPrompts || ['main', 'nsfw', 'jailbreak', 'enhanceDefinitions']).includes(p?.identifier);
    function typeOf(p) {
        if (isMarker(p)) return { t: 'marker', label: '占位' };
        const r = p.role || 'system';
        return { t: r, label: ROLE_LABEL[r] || r };
    }

    // ---------- tokens ----------
    async function tokens(text) {
        if (!text) return 0;
        const k = hash(text);
        if (tokCache.has(k)) return tokCache.get(k);
        const n = await ctx().getTokenCountAsync(text);
        tokCache.set(k, n);
        if (tokCache.size > 400) tokCache.delete(tokCache.keys().next().value);
        return n;
    }
    function markerTokens(id) {
        try { const n = PM()?.tokenHandler?.getCounts?.()?.[id]; return Number.isFinite(n) && n > 0 ? n : null; } catch { return null; }
    }
    let tokGen = 0;
    async function fillTokens() {
        const gen = ++tokGen;
        let total = 0;
        for (const { o, p } of rows()) {
            if (dead || gen !== tokGen) return;
            const n = isMarker(p) ? markerTokens(p.identifier) : await tokens(p.content || '').catch(() => null);
            if (n != null && o.enabled && !isMarker(p)) total += n;
            const node = el.querySelector(`.dk-pr-row[data-id="${cssId(p.identifier)}"] .dk-pr-tk`);
            if (node) node.textContent = n == null ? '' : num(n);
        }
        if (dead || gen !== tokGen) return;
        const sum = $('.dk-pr-listsum');
        if (sum) sum.dataset.tok = String(total);
        renderListHead();
    }

    // ---------- 和预设文件比（对话补全）：有没有改了没存进预设 ----------
    function presetDiff() {
        if (!isChat()) return S.textDirty;
        const s = settings(); const pm = PM();
        const m = presetMgr('openai');
        if (!s || !pm || !m) return false;
        let p;
        try {
            const names = m.getPresetList?.()?.preset_names;
            const name = s.preset_settings_openai;
            if (!names || names[name] === undefined) return false;
            p = m.getCompletionPresetByName(name);
        } catch { return false; }
        if (!p) return false;
        const n = (v, d) => (v === undefined || v === null || v === '' ? d : Number(v));
        if (p.temperature !== undefined && n(p.temperature) !== n(s.temp_openai)) return true;
        if (p.openai_max_tokens !== undefined && n(p.openai_max_tokens) !== n(s.openai_max_tokens)) return true;
        if (p.openai_max_context !== undefined && n(p.openai_max_context) !== n(s.openai_max_context)) return true;
        if (Array.isArray(p.prompt_order)) {
            const id = String(pm.activeCharacter?.id);
            const po = p.prompt_order.find((x) => String(x?.character_id) === id)?.order;
            if (po) {
                const a = po.map((x) => `${x.identifier}:${!!x.enabled}`).join('|');
                const b = orderList().map((x) => `${x.identifier}:${!!x.enabled}`).join('|');
                if (a !== b) return true;
            }
        }
        if (Array.isArray(p.prompts)) {
            const map = new Map(p.prompts.filter(Boolean).map((x) => [x.identifier, x]));
            for (const { p: cur } of rows()) {
                const old = map.get(cur.identifier);
                if (!old) { if (!cur.system_prompt && !cur.marker) return true; continue; }
                if (String(old.name ?? '') !== String(cur.name ?? '') || String(old.content ?? '') !== String(cur.content ?? '')
                    || String(old.role || 'system') !== String(cur.role || 'system')
                    || n(old.injection_position, 0) !== n(cur.injection_position, 0)
                    || n(old.injection_depth, 4) !== n(cur.injection_depth, 4)
                    || n(old.injection_order, 100) !== n(cur.injection_order, 100)) return true;
            }
        }
        return false;
    }

    // ---------- 保存 ----------
    function waitSettingsSaved(ms = 8000) {
        const c = ctx(); const es = c.eventSource; const ev = c.event_types?.SETTINGS_UPDATED;
        if (!es || !ev) return Promise.resolve(true);
        return new Promise((res) => {
            let done = false; let t = null;
            const off = () => { try { es.removeListener(ev, f); } catch { /* 已经没了 */ } waits.delete(off); };
            const end = (v) => { if (done) return; done = true; cancel(t); off(); res(v); };
            function f() { end(true); }
            es.on(ev, f);
            waits.add(off);
            t = later(() => end(false), ms);
        });
    }
    function setStatus(s) {
        S.status = s;
        const txt = {
            dirty: '有改动，马上存', saving: '保存中…', saved: '已保存',
            error: '没存上，点这里重试',
        }[s] || '';
        el.querySelectorAll('.dk-pr-status').forEach((node) => { node.textContent = txt; node.dataset.s = s; });
    }
    function markDirty(id) {
        if (id) dirtyIds.add(id);
        setStatus('dirty');
        cancel(saveTimer);
        saveTimer = later(flush, 700);
    }
    function flush() {
        cancel(saveTimer); saveTimer = null;
        chain = chain.then(doSave).catch(() => {});
        return chain;
    }
    async function doSave() {
        if (!dirtyIds.size && S.status !== 'dirty' && S.status !== 'error') return;
        const ids = [...dirtyIds];
        dirtyIds.clear();
        setStatus('saving');
        try {
            const pm = PM();
            if (!pm) throw new Error('酒馆的提示词管理器还没准备好');
            for (const id of ids) syncSTEditors(id);
            try { pm.render(); } catch (e) { console.warn('[写字台] 刷新酒馆提示词列表失败', e); }
            const saved = waitSettingsSaved();
            const pmSave = pm.saveServiceSettings?.();
            if (!pmSave) ctx().saveSettingsDebounced?.();
            const ok = await saved;
            if (!ok) throw new Error('酒馆没回话，可能连不上服务器');
            if (dead) return;
            setStatus(dirtyIds.size ? 'dirty' : 'saved');
            renderDirty();
        } catch (err) {
            console.error('[写字台] 保存预设改动失败', err);
            for (const id of ids) dirtyIds.add(id);
            setStatus('error');
            note(`没存上：${err.message || err}。改动还在，点「重试」再存一次`, { error: true, action: '重试', onAction: () => { setStatus('dirty'); flush(); } });
        }
    }
    // 酒馆面板里开着同一条（快速编辑框 / 条目编辑弹窗）时，把我们的改动同步过去，免得它之后用旧的盖回来
    function syncSTEditors(id) {
        const pm = PM(); const p = pm?.getPromptById(id);
        if (!p) return;
        const act = document.activeElement;
        if (QUICK.includes(id)) {
            const q = document.getElementById(`${id}_prompt_quick_edit_textarea`);
            if (q && q !== act && q.value !== (p.content ?? '')) q.value = p.content ?? '';
        }
        const pre = pm.configuration?.prefix || 'completion_';
        const save = document.getElementById(`${pre}prompt_manager_popup_entry_form_save`);
        const popup = document.getElementById(`${pre}prompt_manager_popup`);
        if (save?.dataset.pmPrompt === id && popup && popup.offsetParent !== null && getComputedStyle(popup).display !== 'none') {
            const set = (suffix, v) => { const f = document.getElementById(`${pre}prompt_manager_popup_entry_form_${suffix}`); if (f && f !== act && v !== undefined) f.value = String(v); };
            set('name', p.name ?? '');
            if (!p.marker) set('prompt', p.content ?? '');
            set('role', p.role || 'system');
            set('injection_position', p.injection_position ?? 0);
            set('injection_depth', p.injection_depth ?? 4);
            set('injection_order', p.injection_order ?? 100);
        }
    }
    function setField(id, fields) {
        const p = PM()?.getPromptById(id);
        if (!p) { note('这一条已经不在了（可能换了预设）', { error: true }); closeEditor(); return; }
        Object.assign(p, fields);
        markDirty(id);
    }
    function toggle(id) {
        const pm = PM(); const p = pm?.getPromptById(id);
        if (!p) return;
        if (!canToggle(p)) { note('酒馆规定这一条不能关'); return; }
        const entry = pm.getPromptOrderEntry(pm.activeCharacter, id);
        if (!entry) { note('这一条不在当前的条目列表里', { error: true }); return; }
        entry.enabled = !entry.enabled;
        try { const counts = pm.tokenHandler?.getCounts?.(); if (counts) counts[id] = null; } catch { /* 没有就算了 */ }
        refreshRow(id);
        renderListHead();
        markDirty(id);
        flush();
    }

    // ---------- 常用参数 ----------
    function readParam(k) {
        const node = document.querySelector(paramSel(api(), k));
        if (!node) return null;
        return { node, v: node.value, min: node.min !== '' ? Number(node.min) : null, max: node.max !== '' ? Number(node.max) : null, step: node.step };
    }
    const fmtParam = (p, v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? '' : p.fix ? Number(v).toFixed(p.fix) : String(Math.round(Number(v))));
    function setParam(k, raw) {
        const p = PARAMS.find((x) => x.k === k);
        const r = readParam(k);
        if (!r) { note('在酒馆里找不到这个设置', { error: true }); return; }
        let v = Number(raw);
        if (raw === '' || !Number.isFinite(v)) { renderParams(); return; }
        let clamped = null;
        if (r.min != null && v < r.min) { v = r.min; clamped = `最小 ${fmtParam(p, r.min)}`; }
        if (r.max != null && v > r.max) { v = r.max; clamped = `酒馆这里最多 ${fmtParam(p, r.max)}`; }
        if (!p.fix) v = Math.round(v);
        if (String(r.node.value) === String(v)) { renderParams(); return; }
        r.node.value = String(v);
        r.node.dispatchEvent(new Event('input', { bubbles: true }));
        r.node.dispatchEvent(new Event('change', { bubbles: true }));
        if (!isChat()) S.textDirty = true;
        renderParams();
        if (clamped) note(clamped + (k === 'ctx' ? '（酒馆的 AI 设置里勾「解锁」可以更大）' : ''));
        setStatus('saving');
        waitSettingsSaved().then((ok) => {
            if (dead) return;
            if (ok) { setStatus(dirtyIds.size ? 'dirty' : 'saved'); renderDirty(); } else { setStatus('error'); note('参数可能没存上：酒馆没回话', { error: true }); }
        });
    }

    // ---------- 画 ----------
    function renderAll() {
        if (dead) return;
        S.api = api();
        renderTop();
        renderParams();
        renderBody();
    }
    function renderTop() {
        const a = api();
        const chat = a === 'openai';
        $('.dk-pr-api').innerHTML = `<span class="dk-pr-apiname">${esc(API_NAME[a] || a)}</span><span class="dk-pr-apitip">${chat ? '下面是预设里的提示词条目' : '下面是系统提示词和故事串'}</span>`;
        const sel = presetSelect();
        const mine = $('.dk-pr-psel');
        if (!sel || !sel.options.length) {
            mine.innerHTML = '<option>（这个接口没有预设）</option>'; mine.disabled = true;
        } else {
            mine.disabled = false;
            const html = [...sel.options].map((o) => `<option value="${esc(o.value)}"${o.selected ? ' selected' : ''}>${esc(o.textContent)}</option>`).join('');
            if (mine.dataset.h !== html) { mine.innerHTML = html; mine.dataset.h = html; }
            if (!S.confirm) mine.value = sel.value;
        }
        renderDirty();
    }
    function renderDirty() {
        if (dead) return;
        const box = $('.dk-pr-dirty');
        const d = presetDiff();
        const name = selectedName(presetSelect());
        box.hidden = !d || !!S.confirm;
        if (d) {
            box.innerHTML = `<span class="dk-pr-dirtymsg">有改动还没存进「${esc(name)}」</span> · <button type="button" class="dk-pr-link dk-pr-inline" data-act="savepreset">存进预设</button>`;
            box.title = '改动已经生效，但还没写进预设文件；换预设会丢';
        }
    }
    function renderConfirm() {
        const box = $('.dk-pr-confirm');
        box.hidden = !S.confirm;
        if (!S.confirm) { box.innerHTML = ''; renderDirty(); return; }
        const cur = selectedName(presetSelect());
        box.innerHTML = `<p>「${esc(cur)}」里有改动还没存进预设文件。换到「${esc(S.confirm.name)}」，这些改动就没了。</p>
            <div class="dk-pr-confirmbtns">
                <button type="button" class="dk-pr-btn dk-pr-pri" data-act="saveswitch">先存再换</button>
                <button type="button" class="dk-pr-btn" data-act="justswitch">不存，直接换</button>
                <button type="button" class="dk-pr-btn" data-act="noswitch">取消</button>
            </div>`;
        renderDirty();
    }
    function renderParams() {
        if (dead) return;
        const body = $('.dk-pr-pbody');
        const act = document.activeElement;
        const vals = [];
        const html = PARAMS.map((p) => {
            const r = readParam(p.k);
            const v = r ? fmtParam(p, r.v) : '';
            vals.push(`${p.name} ${v || '—'}`);
            return `<div class="dk-pr-param" data-k="${p.k}">
                <label class="dk-pr-pline"><span class="dk-pr-pname">${esc(p.name)}</span>
                <input type="number" class="dk-pr-pin" data-param="${p.k}" inputmode="decimal" value="${esc(v)}"${r?.min != null ? ` min="${r.min}"` : ''}${r?.max != null ? ` max="${r.max}"` : ''} step="${p.fix ? '0.01' : '1'}"${r ? '' : ' disabled'} aria-label="${esc(p.name)}">
                ${p.unit ? `<span class="dk-pr-unit">${p.unit}</span>` : ''}</label>
                <div class="dk-pr-tip">${esc(r ? p.tip : '酒馆里找不到这个设置')}</div>
            </div>`;
        }).join('');
        // 正在改的那格不重画，只更新别的
        if (body.contains(act) && act.dataset.param) {
            for (const p of PARAMS) {
                if (p.k === act.dataset.param) continue;
                const inp = body.querySelector(`[data-param="${p.k}"]`); const r = readParam(p.k);
                if (inp && r) inp.value = fmtParam(p, r.v);
            }
        } else body.innerHTML = html;
        $('.dk-pr-psum').textContent = vals.join(' · ');
    }
    function renderBody() {
        const body = $('.dk-pr-body');
        if (isChat()) {
            if (!body.querySelector('.dk-pr-list')) {
                body.innerHTML = `<div class="dk-pr-sechead"><span class="dk-pr-sectitle">提示词条目</span><span class="dk-pr-listsum"></span></div>
                    <div class="dk-pr-hint">点圆点开关，点名字展开改。右边的数字是 tokens</div>
                    <div class="dk-pr-list" role="list"></div>`;
                editorNode = null;
            }
            renderList();
        } else {
            editorNode = null; S.open = null;
            renderText(body);
        }
    }
    function renderListHead() {
        const sum = $('.dk-pr-listsum'); if (!sum) return;
        const r = rows();
        const on = r.filter((x) => x.o.enabled).length;
        const tok = sum.dataset.tok;
        sum.textContent = `开 ${on} / ${r.length}${tok ? ` · 约 ${num(tok)} tokens` : ''}`;
        sum.title = '开着的、有内容的条目一共多少 tokens（不算聊天记录、世界书、角色卡这些占位）';
    }
    function rowHtml({ o, p }) {
        const ty = typeOf(p);
        const off = !o.enabled;
        const lock = !canToggle(p);
        const sub = isMarker(p) ? (MARKER[p.identifier]?.[1] || '占位：发给 AI 时换成别的内容') : String(p.content || '').replace(/\s+/g, ' ').slice(0, 80);
        const inChat = !isMarker(p) && Number(p.injection_position) === 1;
        return `<div class="dk-pr-row${off ? ' is-off' : ''}" data-id="${esc(p.identifier)}" role="listitem">
            ${dotHtml(o, p, lock)}
            <div class="dk-pr-rowmain" data-act="open" role="button" tabindex="0" aria-expanded="false" title="${esc(p.name || '')}">
                <span class="dk-pr-l1"><span class="dk-pr-ttl">${esc(nameOf(p))}</span>${off ? '<span class="dk-pr-off">关</span>' : ''}<span class="dk-pr-type" data-t="${ty.t}">${ty.label}</span>${inChat ? `<span class="dk-pr-type" data-t="depth" title="插在聊天记录里，倒数第 ${esc(p.injection_depth ?? 4)} 条前面">插@${esc(p.injection_depth ?? 4)}</span>` : ''}<span class="dk-pr-tk"></span></span>
                <span class="dk-pr-l2">${esc(sub) || '<i>（空）</i>'}</span>
            </div>
        </div>`;
    }
    function dotHtml(o, p, lock) {
        if (lock) return `<span class="dk-pr-dot is-lock" aria-disabled="true" role="img" aria-label="${o.enabled ? '开着' : '关着'}，酒馆规定这一条不能开关" title="酒馆规定这一条不能开关" data-on="${!!o.enabled}"></span>`;
        return `<button type="button" class="dk-pr-dot" data-act="toggle" aria-pressed="${!!o.enabled}" aria-label="${o.enabled ? '关掉这条' : '打开这条'}"></button>`;
    }
    let editorNode = null;
    function renderList() {
        const list = $('.dk-pr-list'); if (!list) return;
        const pm = PM();
        if (!pm) { list.innerHTML = '<div class="dk-pr-empty">酒馆的提示词管理器还没准备好。稍等一下，或者在酒馆里打开一次 AI 设置</div>'; return; }
        const r = rows();
        if (!r.length) { list.innerHTML = '<div class="dk-pr-empty">这个预设没有提示词条目</div>'; renderListHead(); return; }
        if (S.open != null && !r.some((x) => x.p.identifier === S.open)) { S.open = null; editorNode = null; }
        // 正在编辑的那一条留着原来的节点、不从页面上拿下来（不然光标就丢了），别的行重画
        const keep = editorNode;
        const at = r.findIndex((x) => x.p.identifier === S.open);
        if (keep?.isConnected && keep.parentNode === list && keep.dataset.id === S.open && at >= 0) {
            [...list.children].forEach((c) => { if (c !== keep) c.remove(); });
            keep.insertAdjacentHTML('beforebegin', r.slice(0, at).map(rowHtml).join(''));
            keep.insertAdjacentHTML('afterend', r.slice(at + 1).map(rowHtml).join(''));
            syncEditorFields();
            renderListHead();
            fillTokens();
            return;
        }
        list.innerHTML = r.map((x) => (x.p.identifier === S.open ? '<div class="dk-pr-edslot"></div>' : rowHtml(x))).join('');
        const slot = list.querySelector('.dk-pr-edslot');
        if (slot) {
            if (!keep || keep.dataset.id !== S.open) editorNode = buildEditor(S.open);
            else { editorNode = keep; syncEditorFields(); }
            slot.replaceWith(editorNode);
        } else editorNode = null;
        renderListHead();
        fillTokens();
    }
    function refreshRow(id) {
        const row = el.querySelector(`.dk-pr-row[data-id="${cssId(id)}"]`);
        const x = rows().find((y) => y.p.identifier === id);
        if (row && x) { const t = document.createElement('div'); t.innerHTML = rowHtml(x); row.replaceWith(t.firstElementChild); fillTokens(); }
        if (editorNode?.dataset.id === id) refreshEditorBits();
    }

    // ---------- 编辑 ----------
    function moreHtml(p) {
        const sys = isSysPrompt(p);
        const pos = Number(p.injection_position ?? 0);
        let h = `<div class="dk-pr-field"><div class="dk-pr-fname">放在哪</div>
            <select class="dk-pr-in" data-f="injection_position" data-num="1"${sys ? ' disabled' : ''}>
                <option value="0"${pos !== 1 ? ' selected' : ''}>按列表里的顺序</option>
                <option value="1"${pos === 1 ? ' selected' : ''}>插进聊天记录里（按深度）</option>
            </select>
            <div class="dk-pr-tip">${sys ? '主提示词这类酒馆自带的条目只能按列表顺序放' : '按列表顺序：排在列表里的这个位置；插进聊天记录：夹在前文中间，离 AI 回复越近越管用'}</div></div>`;
        if (pos === 1 && !sys) {
            h += `<div class="dk-pr-field"><div class="dk-pr-fname">深度</div>
                <input class="dk-pr-in" type="number" inputmode="numeric" min="0" max="9999" data-f="injection_depth" data-num="1" value="${esc(p.injection_depth ?? 4)}">
                <div class="dk-pr-tip">插在倒数第几条消息前面：0 = 最后一条后面，离 AI 的回复最近</div></div>
                <div class="dk-pr-field"><div class="dk-pr-fname">同一深度的顺序</div>
                <input class="dk-pr-in" type="number" inputmode="numeric" min="0" max="9999" data-f="injection_order" data-num="1" value="${esc(p.injection_order ?? 100)}">
                <div class="dk-pr-tip">同一深度有好几条时，数字大的排在前面；世界书、作者注都算 100</div></div>`;
        }
        return h;
    }
    function buildEditor(id) {
        const x = rows().find((y) => y.p.identifier === id);
        const n = document.createElement('div');
        n.className = 'dk-pr-ed';
        n.dataset.id = id;
        n.setAttribute('role', 'listitem');
        if (!x) return n;
        const { o, p } = x;
        const marker = isMarker(p);
        const lock = !canToggle(p);
        n.classList.toggle('is-off', !o.enabled);
        const role = p.role || 'system';
        n.innerHTML = `
            <div class="dk-pr-edhead">
                ${dotHtml(o, p, lock)}
                ${marker ? `<span class="dk-pr-title is-static">${esc(nameOf(p))}</span>` : `<input type="text" class="dk-pr-title" data-f="name" value="${esc(p.name ?? '')}" placeholder="名字（只给你看）" aria-label="名字">`}
                <button type="button" class="dk-pr-link" data-act="close">收起</button>
            </div>
            ${!marker && SYS_NAME[p.identifier] && nameOf(p) !== String(p.name || '').trim() ? '<div class="dk-pr-tip dk-pr-nametip">列表里显示的是中文名，这里是它在酒馆里的真名</div>' : ''}
            ${lock ? '<div class="dk-pr-tip dk-pr-locktip">这一条酒馆规定不能开关</div>' : ''}
            ${marker ? `<div class="dk-pr-markertip"><b>占位</b>${esc(MARKER[p.identifier]?.[1] || '发给 AI 时，这里换成别的内容')}。内容不在这里改，只能开关</div>` : `
            <div class="dk-pr-field"><div class="dk-pr-fname">内容<span class="dk-pr-meta"></span><button type="button" class="dk-max fa-solid fa-maximize" data-for="dk_pr_content" title="放大编辑" aria-label="放大编辑"></button></div>
                <textarea id="dk_pr_content" class="dk-pr-content" data-f="content" rows="4" aria-label="内容">${esc(p.content ?? '')}</textarea></div>
            <div class="dk-pr-field"><div class="dk-pr-fname">算谁说的</div>
                <div class="dk-pr-seg" role="radiogroup" aria-label="算谁说的">${ROLES.map(([k, l]) => `<button type="button" role="radio" data-act="role" data-v="${k}" aria-checked="${role === k}" class="${role === k ? 'is-on' : ''}">${l}</button>`).join('')}</div>
                <div class="dk-pr-tip dk-pr-roletip">${esc(ROLES.find((r) => r[0] === role)?.[2] || '')}</div></div>
            <details class="dk-pr-more"${S.moreOpen ? ' open' : ''}><summary>更多：放在哪、深度</summary><div class="dk-pr-morebody">${moreHtml(p)}</div></details>`}
            <span class="dk-pr-status" data-s=""></span>`;
        const ta = n.querySelector('.dk-pr-content');
        if (ta) requestAnimationFrame(() => autosize(ta));
        setStatus(S.status);
        updateMeta(n);
        return n;
    }
    function autosize(ta) {
        if (!ta) return;
        ta.style.height = 'auto';
        ta.style.height = `${Math.min(ta.scrollHeight + 2, Math.max(220, window.innerHeight * 0.55))}px`;
    }
    let metaTimer = null;
    function updateMeta(n) {
        const m = n?.querySelector('.dk-pr-meta'); if (!m) return;
        const p = PM()?.getPromptById(n.dataset.id); if (!p) return;
        const content = p.content || '';
        m.textContent = `${num(wordCount(content))} 字`;
        cancel(metaTimer);
        metaTimer = later(async () => {
            const tk = await tokens(content).catch(() => null);
            if (tk && m.isConnected) m.textContent = `${num(wordCount(content))} 字 · 约 ${num(tk)} tokens`;
        }, 400);
    }
    function refreshEditorBits() {
        const n = editorNode; if (!n) return;
        const x = rows().find((y) => y.p.identifier === n.dataset.id); if (!x) return;
        n.classList.toggle('is-off', !x.o.enabled);
        const dot = n.querySelector('.dk-pr-dot');
        if (dot && dot.tagName === 'BUTTON') { dot.setAttribute('aria-pressed', String(!!x.o.enabled)); dot.setAttribute('aria-label', x.o.enabled ? '关掉这条' : '打开这条'); }
        const role = x.p.role || 'system';
        n.querySelectorAll('.dk-pr-seg button').forEach((b) => { const on = b.dataset.v === role; b.classList.toggle('is-on', on); b.setAttribute('aria-checked', String(on)); });
        const rt = n.querySelector('.dk-pr-roletip'); if (rt) rt.textContent = ROLES.find((r) => r[0] === role)?.[2] || '';
    }
    // 酒馆那边改了：把编辑框里的格子换成新的。正在打、还没存的那格不动
    function syncEditorFields() {
        const n = editorNode; if (!n) return;
        const p = PM()?.getPromptById(n.dataset.id); if (!p) return;
        const act = document.activeElement;
        const busy = dirtyIds.has(p.identifier) || S.status === 'saving';
        n.querySelectorAll('[data-f]').forEach((f) => {
            const v = p[f.dataset.f];
            const str = v == null ? (f.dataset.f === 'injection_position' ? '0' : '') : String(v);
            if (f.value === str) return;
            if (f === act && busy) return;
            const sel = f === act ? [f.selectionStart, f.selectionEnd] : null;
            f.value = str;
            if (sel) try { f.setSelectionRange(...sel); } catch { /* number 框没有选区 */ }
            if (f.tagName === 'TEXTAREA') autosize(f);
        });
        refreshEditorBits();
        updateMeta(n);
    }
    function openPrompt(id, { scroll = true, focus = false } = {}) {
        if (!isChat()) return;
        S.open = id;
        // 只把这一行换成编辑框，其余不动
        const list = $('.dk-pr-list');
        if (editorNode?.isConnected) {
            const old = rows().find((y) => y.p.identifier === editorNode.dataset.id);
            if (old) { const t = document.createElement('div'); t.innerHTML = rowHtml(old); editorNode.replaceWith(t.firstElementChild); } else editorNode.remove();
        }
        editorNode = null;
        if (id == null) { fillTokens(); return; }
        const row = list?.querySelector(`.dk-pr-row[data-id="${cssId(id)}"]`);
        if (!row) { renderList(); } else { editorNode = buildEditor(id); row.replaceWith(editorNode); }
        if (editorNode) {
            if (scroll) editorNode.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            if (focus) (editorNode.querySelector('.dk-pr-content') || editorNode.querySelector('.dk-pr-title'))?.focus();
        }
        fillTokens();
    }
    function closeEditor() {
        if (S.open == null) return;
        if (dirtyIds.size) flush();
        openPrompt(null);
        S.open = null;
    }

    // ---------- 文本补全 ----------
    function renderText(body) {
        const act = document.activeElement;
        const sys = document.getElementById('sysprompt_content');
        const sysOn = document.getElementById('sysprompt_enabled');
        const sysName = document.getElementById('sysprompt_select')?.value || '';
        const story = document.getElementById('context_story_string');
        const ctxName = selectedName(document.getElementById('context_presets')) || '';
        if (body.querySelector('.dk-pr-text')) {
            // 只同步值，不重画（不打断打字）
            const a = body.querySelector('#dk_pr_sys'); if (a && sys && a !== act && a.value !== sys.value) { a.value = sys.value; autosize(a); }
            const b = body.querySelector('#dk_pr_story'); if (b && story && b !== act && b.value !== story.value) { b.value = story.value; autosize(b); }
            const dot = body.querySelector('[data-act="sysonoff"]');
            if (dot && sysOn) { dot.setAttribute('aria-pressed', String(!!sysOn.checked)); dot.setAttribute('aria-label', sysOn.checked ? '关掉系统提示词' : '打开系统提示词'); body.querySelector('.dk-pr-sysbox')?.classList.toggle('is-off', !sysOn.checked); }
            const sn = body.querySelector('.dk-pr-sysname'); if (sn) sn.textContent = sysName ? `「${sysName}」` : '';
            const cn = body.querySelector('.dk-pr-ctxname'); if (cn) cn.textContent = ctxName ? `「${ctxName}」` : '';
            textMeta();
            return;
        }
        body.innerHTML = `<div class="dk-pr-text">
            <div class="dk-pr-hint dk-pr-textnote">文本补全没有提示词条目，完整设置在酒馆的格式面板。<button type="button" class="dk-pr-link dk-pr-inline" data-act="openfmt">打开格式面板</button></div>
            <div class="dk-pr-sysbox${sysOn && !sysOn.checked ? ' is-off' : ''}">
                <div class="dk-pr-sechead">
                    ${sysOn ? `<button type="button" class="dk-pr-dot" data-act="sysonoff" aria-pressed="${!!sysOn.checked}" aria-label="${sysOn.checked ? '关掉系统提示词' : '打开系统提示词'}"></button>` : ''}
                    <span class="dk-pr-sectitle">系统提示词</span><span class="dk-pr-sysname dk-pr-dim">${sysName ? `「${esc(sysName)}」` : ''}</span><span class="dk-pr-off">关</span>
                </div>
                ${sys ? `<div class="dk-pr-field"><div class="dk-pr-fname">内容<span class="dk-pr-meta" data-meta="sys"></span><button type="button" class="dk-max fa-solid fa-maximize" data-for="dk_pr_sys" title="放大编辑" aria-label="放大编辑"></button></div>
                    <textarea id="dk_pr_sys" class="dk-pr-content" data-st="sysprompt_content" rows="4" aria-label="系统提示词">${esc(sys.value)}</textarea>
                    <div class="dk-pr-tip">改的是当前设置；要存进系统提示词预设，去格式面板点保存</div></div>` : '<div class="dk-pr-empty">酒馆里找不到系统提示词的设置</div>'}
            </div>
            <div class="dk-pr-storybox">
                <div class="dk-pr-sechead"><span class="dk-pr-sectitle">故事串</span><span class="dk-pr-ctxname dk-pr-dim">${ctxName ? `「${esc(ctxName)}」` : ''}</span><span class="dk-pr-sp"></span>
                    ${story ? `<button type="button" class="dk-pr-link" data-act="unlockstory">${S.storyUnlocked ? '改完了' : '我要改'}</button>` : ''}</div>
                ${story ? `<div class="dk-pr-field"><div class="dk-pr-fname">角色卡、设定怎么拼进去<span class="dk-pr-meta" data-meta="story"></span>${S.storyUnlocked ? '<button type="button" class="dk-max fa-solid fa-maximize" data-for="dk_pr_story" title="放大编辑" aria-label="放大编辑"></button>' : ''}</div>
                    <textarea id="dk_pr_story" class="dk-pr-content dk-pr-code" data-st="context_story_string" rows="4" aria-label="故事串"${S.storyUnlocked ? '' : ' readonly'}>${esc(story.value)}</textarea>
                    <div class="dk-pr-tip">这是模板：{{ }} 里的会换成角色描述、世界书这些。删错了，AI 就看不到它们了${S.storyUnlocked ? '' : '。现在只能看，点「我要改」再改'}</div></div>` : '<div class="dk-pr-empty">酒馆里找不到故事串的设置</div>'}
            </div>
        </div>`;
        body.querySelectorAll('textarea').forEach((t) => requestAnimationFrame(() => autosize(t)));
        textMeta();
    }
    let textMetaTimer = null;
    function textMeta() {
        cancel(textMetaTimer);
        textMetaTimer = later(async () => {
            for (const [k, id] of [['sys', 'dk_pr_sys'], ['story', 'dk_pr_story']]) {
                const t = el.querySelector(`#${id}`); const m = el.querySelector(`[data-meta="${k}"]`);
                if (!t || !m) continue;
                const n = await tokens(t.value).catch(() => null);
                if (m.isConnected) m.textContent = `${num(wordCount(t.value))} 字${n ? ` · 约 ${num(n)} tokens` : ''}`;
            }
        }, 300);
    }
    function writeST(id, value, evName = 'input') {
        const node = document.getElementById(id);
        if (!node) { note('在酒馆里找不到这个设置', { error: true }); return false; }
        if (node.type === 'checkbox') node.checked = !!value; else node.value = value;
        node.dispatchEvent(new Event(evName, { bubbles: true }));
        setStatus('saving');
        waitSettingsSaved().then((ok) => { if (dead) return; if (ok) setStatus('saved'); else { setStatus('error'); note('可能没存上：酒馆没回话', { error: true }); } });
        return true;
    }

    // ---------- 换预设、存进预设 ----------
    function switchPreset(value) {
        const sel = presetSelect(); if (!sel) return;
        const opt = [...sel.options].find((o) => o.value === value); if (!opt) return;
        if (sel.value === value) return;
        selfSwitch = true;
        closeEditor();
        S.textDirty = false;
        if (globalThis.$) globalThis.$(sel).val(value).trigger('change');
        else { sel.value = value; sel.dispatchEvent(new Event('change', { bubbles: true })); }
        later(() => { selfSwitch = false; }, 1500);
        later(renderAll, 300);
    }
    async function saveToPreset() {
        const name = selectedName(presetSelect());
        try {
            if (dirtyIds.size || saveTimer) await flush();
            if (isChat()) {
                const btn = document.getElementById('update_oai_preset');
                if (!btn) throw new Error('找不到酒馆的「更新预设」按钮');
                btn.click();
                // 酒馆存好以后会把内存里的预设换成新的：等到和当前一致
                const t0 = Date.now();
                while (presetDiff()) {
                    if (dead) return false;
                    if (Date.now() - t0 > 8000) throw new Error('酒馆没回话，可能连不上服务器');
                    await new Promise((r) => setTimeout(r, 150));
                }
            } else {
                const m = presetMgr();
                if (!m?.updatePreset) throw new Error('这个接口不能存预设');
                await m.updatePreset();
                S.textDirty = false;
            }
            renderDirty();
            note(`已存进预设「${name}」`);
            return true;
        } catch (err) {
            console.error('[写字台] 存进预设失败', err);
            note(`没存进预设：${err.message || err}`, { error: true });
            return false;
        }
    }
    function openInST(which = 'ai') {
        try {
            const id = which === 'fmt' ? 'advanced-formatting-button' : 'ai-config-button';
            const icon = document.querySelector(`#${id} .drawer-icon`);
            if (!icon) throw new Error('no drawer');
            if (icon.classList.contains('closedIcon')) icon.closest('.drawer-toggle')?.click() ?? icon.click();
            if (which === 'ai' && isChat()) later(() => document.getElementById('completion_prompt_manager')?.scrollIntoView({ block: 'start' }), 400);
        } catch { note('没打开酒馆的设置面板', { error: true }); }
    }

    // ---------- 放大编辑（desk.js 没接管时自己弹） ----------
    async function maximize(btn) {
        const c = ctx();
        const src = document.getElementById(btn.dataset.for);
        if (!src || !c.callGenericPopup) return;
        const wrap = document.createElement('div');
        wrap.className = 'height100p wide100p flex-container flexFlowColumn justifyCenter alignitemscenter';
        const big = document.createElement('textarea');
        big.className = 'height100p wide100p maximized_textarea dk-bigedit';
        big.value = src.value;
        big.addEventListener('input', () => {
            const t = document.getElementById(btn.dataset.for);
            if (!t || t.readOnly || t.value === big.value) return;
            t.value = big.value;
            t.dispatchEvent(new Event('input', { bubbles: true }));
        });
        wrap.append(big);
        setTimeout(() => big.focus(), 60);
        await c.callGenericPopup(wrap, c.POPUP_TYPE?.TEXT ?? 1, '', { wide: true, large: true });
    }

    // ---------- 交互 ----------
    function onClick(ev) {
        const b = ev.target.closest('[data-act], .dk-max');
        if (!b || !el.contains(b)) return;
        if (b.classList.contains('dk-max')) { ev.preventDefault(); maximize(b); return; }
        const id = b.closest('[data-id]')?.dataset.id;
        switch (b.dataset.act) {
            case 'toggle': if (id) toggle(id); break;
            case 'open': if (id) openPrompt(id); break;
            case 'close': closeEditor(); break;
            case 'role': if (id) { setField(id, { role: b.dataset.v }); refreshEditorBits(); } break;
            case 'openst': openInST('ai'); break;
            case 'openfmt': openInST('fmt'); break;
            case 'savepreset': saveToPreset(); break;
            case 'saveswitch': { const v = S.confirm?.value; S.confirm = null; renderConfirm(); saveToPreset().then((ok) => { if (ok && v != null) switchPreset(v); else renderTop(); }); break; }
            case 'justswitch': { const v = S.confirm?.value; S.confirm = null; renderConfirm(); dirtyIds.clear(); cancel(saveTimer); switchPreset(v); break; }
            case 'noswitch': S.confirm = null; renderConfirm(); renderTop(); break;
            case 'sysonoff': { const cb = document.getElementById('sysprompt_enabled'); if (cb) { writeST('sysprompt_enabled', !cb.checked); renderText($('.dk-pr-body')); } break; }
            case 'unlockstory': S.storyUnlocked = !S.storyUnlocked; $('.dk-pr-body').innerHTML = ''; renderText($('.dk-pr-body')); if (S.storyUnlocked) el.querySelector('#dk_pr_story')?.focus(); break;
            default: break;
        }
    }
    let paramTimer = null;
    function onInput(ev) {
        const t = ev.target;
        if (t.dataset.param) { cancel(paramTimer); paramTimer = later(() => setParam(t.dataset.param, t.value), 600); return; }
        if (t.dataset.st) {
            if (t.readOnly) return;
            writeST(t.dataset.st, t.value);
            autosize(t); textMeta();
            return;
        }
        const f = t.dataset.f;
        const ed = t.closest('.dk-pr-ed');
        if (!f || !ed || t.tagName === 'SELECT') return;
        let v = t.value;
        if (t.dataset.num) { if (v === '') return; v = Number(v); if (!Number.isFinite(v)) return; v = Math.max(0, Math.round(v)); }
        setField(ed.dataset.id, { [f]: v });
        if (f === 'content') { autosize(t); updateMeta(ed); }
    }
    function onChange(ev) {
        const t = ev.target;
        if (t.classList.contains('dk-pr-psel')) {
            const v = t.value;
            const sel = presetSelect();
            if (!sel || v === sel.value) return;
            if (presetDiff() || dirtyIds.size) {
                S.confirm = { value: v, name: [...sel.options].find((o) => o.value === v)?.textContent || v };
                t.value = sel.value;
                renderConfirm();
                return;
            }
            switchPreset(v);
            return;
        }
        if (t.dataset.param) { cancel(paramTimer); setParam(t.dataset.param, t.value); return; }
        const ed = t.closest('.dk-pr-ed');
        if (ed && t.tagName === 'SELECT' && t.dataset.f) {
            setField(ed.dataset.id, { [t.dataset.f]: Number(t.value) });
            const body = ed.querySelector('.dk-pr-morebody');
            const p = PM()?.getPromptById(ed.dataset.id);
            if (body && p) body.innerHTML = moreHtml(p);
        }
    }
    function onKey(ev) {
        const t = ev.target;
        if ((ev.key === 'Enter' || ev.key === ' ') && t.classList?.contains('dk-pr-rowmain')) { ev.preventDefault(); t.click(); return; }
        if (ev.key === 'Escape' && S.open != null && el.contains(t) && t.tagName !== 'TEXTAREA') { closeEditor(); ev.stopPropagation(); }
        if (ev.key === 'Enter' && t.dataset?.param) { cancel(paramTimer); setParam(t.dataset.param, t.value); }
    }
    function onToggleDetails(ev) {
        const d = ev.target;
        if (d.classList?.contains('dk-pr-params')) { S.paramsOpen = d.open; lsSet(LS_PARAMS, d.open); }
        if (d.classList?.contains('dk-pr-more')) { S.moreOpen = d.open; lsSet(LS_MORE, d.open); }
    }
    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    el.addEventListener('keydown', onKey);
    el.addEventListener('toggle', onToggleDetails, true);
    window.addEventListener('resize', applyMobile);

    // ---------- 酒馆事件 ----------
    let refreshTimer = null;
    function refresh({ reset = false } = {}) {
        if (dead) return;
        if (api() !== S.api) reset = true;
        if (reset) {
            if (S.open != null) { S.open = null; editorNode = null; }
            if (S.confirm) { S.confirm = null; renderConfirm(); }
            $('.dk-pr-body').innerHTML = '';
        }
        renderAll();
    }
    const refreshSoon = (opts) => () => { cancel(refreshTimer); refreshTimer = later(() => refresh(opts), 200); };
    function onPresetChanged() {
        dirtyIds.clear(); cancel(saveTimer); saveTimer = null;
        if (dirtyIds.size === 0 && S.status === 'dirty') setStatus('');
        if (!selfSwitch && S.open != null) note('酒馆那边换了预设，编辑框收起了');
        S.textDirty = false;
        refreshSoon({ reset: true })();
    }

    const ready = (async () => {
        try {
            OAI = await import('/scripts/openai.js').catch((e) => { console.error('[写字台] 载入酒馆 openai 模块失败', e); return {}; });
            if (dead) return;
            const c = ctx();
            const es = c.eventSource; const et = c.event_types || {};
            const on = (evName, fn) => { if (!evName || !es) return; es.on(evName, fn); offs.push(() => es.removeListener(evName, fn)); };
            on(et.SETTINGS_UPDATED, refreshSoon());
            on(et.OAI_PRESET_CHANGED_AFTER, onPresetChanged);
            on(et.PRESET_CHANGED, refreshSoon());
            on(et.MAIN_API_CHANGED, refreshSoon({ reset: true }));
            on(et.CHAT_CHANGED, refreshSoon());
            on(et.CHATCOMPLETION_SOURCE_CHANGED, refreshSoon());
            on(et.CHARACTER_EDITED, refreshSoon());
            renderAll();
        } catch (err) {
            console.error('[写字台] 预设页启动失败', err);
            note(`预设页没能启动：${err.message || err}`, { error: true });
        }
    })();

    // Ctrl+K 用：搜提示词条目（文本补全时搜系统提示词、故事串）
    async function search(q) {
        await ready;
        q = String(q || '').trim().toLowerCase();
        if (!q || dead) return [];
        const words = q.split(/\s+/);
        const preset = selectedName(presetSelect());
        const snip = (body, w) => { const i = body.toLowerCase().indexOf(w); return i < 0 ? body.slice(0, 40).replace(/\s+/g, ' ') : `${i > 12 ? '…' : ''}${body.slice(Math.max(0, i - 12), i + 30).replace(/\s+/g, ' ')}…`; };
        const out = [];
        if (isChat()) {
            for (const { o, p } of rows()) {
                const ttl = `${nameOf(p)} ${p.name || ''}`.toLowerCase();
                const body = isMarker(p) ? '' : String(p.content || '');
                const all = `${ttl}\n${body.toLowerCase()}`;
                if (!words.every((w) => all.includes(w))) continue;
                const inTitle = words.every((w) => ttl.includes(w));
                out.push({ score: inTitle ? 0 : 1, title: nameOf(p), sub: `预设「${preset}」${o.enabled ? '' : ' · 关'}${!inTitle && body ? ` · ${snip(body, words[0])}` : ''}`, open: () => openPrompt(p.identifier, { focus: !isMarker(p) }) });
            }
        } else {
            for (const [id, label] of [['sysprompt_content', '系统提示词'], ['context_story_string', '故事串']]) {
                const v = document.getElementById(id)?.value || '';
                const all = `${label}\n${v.toLowerCase()}`;
                if (!words.every((w) => all.includes(w))) continue;
                out.push({ score: 1, title: label, sub: `文本补全 · ${snip(v, words[0])}`, open: () => { const t = el.querySelector(id === 'sysprompt_content' ? '#dk_pr_sys' : '#dk_pr_story'); t?.scrollIntoView({ block: 'nearest' }); t?.focus(); } });
            }
        }
        return out.sort((a, b) => a.score - b.score).slice(0, 30).map(({ title, sub, open }) => ({ title, sub, open }));
    }

    function cleanup() {
        // 没存的先存（不等）
        if (dirtyIds.size) { try { flush(); } catch { /* 尽力 */ } }
        dead = true;
        for (const t of timers) clearTimeout(t);
        timers.clear();
        offs.forEach((f) => { try { f(); } catch { /* 已经没了 */ } });
        offs.length = 0;
        [...waits].forEach((f) => f());
        el.removeEventListener('click', onClick);
        el.removeEventListener('input', onInput);
        el.removeEventListener('change', onChange);
        el.removeEventListener('keydown', onKey);
        el.removeEventListener('toggle', onToggleDetails, true);
        window.removeEventListener('resize', applyMobile);
        el.remove();
    }

    return { cleanup, search, ready };
}
