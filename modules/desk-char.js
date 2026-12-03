// 写字台 · 右栏「角色」页：写作时就地看、改当前角色卡的长文本
// 接口：mountChar({ root, st, isMobile, toast }) → { cleanup(), search(q), ready }
//
// 改角色卡的规矩（别破）：
// - 一切按头像文件名（avatar）认人，不按 characters 数组的下标：酒馆重读角色列表后下标会变
// - 保存时酒馆自己的角色表单正好是这个角色（表单 #avatar_url_pole 是它、编辑模式、备用开场白按钮记的下标也对得上）：
//   把字写进表单的输入框、发 input 事件，让酒馆自己防抖保存 —— 和酒馆的编辑器永远是同一份
// - 表单是别的角色（或在「新建角色」）：绝不碰表单，改走酒馆的 /api/characters/merge-attributes（只合并改动的字段），
//   存完 getOneCharacter 把内存里那份换成新的；表单如果其实也是这个角色（下标对不上的怪情况），顺手把表单里的字改成一样，免得之后被旧字盖回去
// - 存完从服务器读回这张卡核对；对不上就提示「没存上」，改动留着等重试
// - 正在打的那一格（有焦点、有没存完的改动、刚打过字）不被酒馆那边的刷新覆盖

const FIELDS = [
    { k: 'description', name: '描述', tip: '每次都会发给 AI 的角色设定', form: '#description_textarea', perm: true },
    { k: 'personality', name: '性格', tip: '性格概要，每次都会发给 AI', form: '#personality_textarea', perm: true },
    { k: 'scenario', name: '场景', tip: '故事在什么环境里发生，每次都会发给 AI', form: '#scenario_pole', perm: true },
    { k: 'first_mes', name: '开场白', tip: '新聊天的第一条消息', form: '#firstmessage_textarea' },
    { k: 'mes_example', name: '对话示例', tip: '示范角色怎么说话，上下文不够时会被先删', form: '#mes_example_textarea' },
    { k: 'depth_prompt', name: '角色备注', tip: '插进聊天记录里的固定位置，每次都会发给 AI', form: '#depth_prompt_prompt', perm: true },
    { k: 'creator_notes', name: '作者备注', tip: '写卡人留给用卡人的话', badge: '不发给 AI', form: '#creator_notes_textarea' },
];
const FORM_SEL = {
    ...Object.fromEntries(FIELDS.map((f) => [f.k, f.form])),
    depth_prompt_depth: '#depth_prompt_depth',
    depth_prompt_role: '#depth_prompt_role',
};
const ROLES = [['system', '系统'], ['user', '用户（我）'], ['assistant', 'AI']];
const FNAME = Object.fromEntries(FIELDS.map((f) => [f.k, f.name]));
FNAME.depth_prompt_depth = '角色备注的深度';
FNAME.depth_prompt_role = '角色备注算谁说的';

// ---------- 小工具 ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]));
const num = (n) => Number(n || 0).toLocaleString('en-US');
const wan = (n) => (n >= 10000 ? `${(n / 10000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, '')} 万` : num(n));
const wordCount = (s) => String(s || '').replace(/\s+/g, '').length;
const norm = (s) => String(s ?? '').replace(/\r\n?/g, '\n');
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return `${s.length}:${h >>> 0}`; }

function readChar(ch) {
    const d = ch?.data || {};
    const dp = d.extensions?.depth_prompt || {};
    return {
        name: String(ch?.name ?? d.name ?? ''),
        description: norm(ch?.description ?? d.description ?? ''),
        personality: norm(ch?.personality ?? d.personality ?? ''),
        scenario: norm(ch?.scenario ?? d.scenario ?? ''),
        first_mes: norm(ch?.first_mes ?? d.first_mes ?? ''),
        mes_example: norm(ch?.mes_example ?? d.mes_example ?? ''),
        creator_notes: norm(d.creator_notes || ch?.creatorcomment || ''),
        depth_prompt: norm(dp.prompt ?? ''),
        depth_prompt_depth: Number.isFinite(Number(dp.depth)) && dp.depth !== '' && dp.depth != null ? Number(dp.depth) : 4,
        depth_prompt_role: dp.role || 'system',
        alt: Array.isArray(d.alternate_greetings) ? d.alternate_greetings.map((x) => norm(x)) : [],
    };
}

// =====================================================================
export function mountChar({ root, st, isMobile, toast } = {}) {
    const ctx = () => globalThis.SillyTavern?.getContext?.() ?? st;
    const mobile = () => (typeof isMobile === 'function' ? !!isMobile() : !!isMobile);
    const jq = () => globalThis.jQuery || globalThis.$;
    // 元素 id 带上实例号：放大编辑按 id 找回小框，同一页面里挂了两份也不会找错
    const IID = Math.random().toString(36).slice(2, 8);
    const fid = (k) => `dk_ch_f_${k}_${IID}`;
    const tid = (k) => `dk_ch_ta_${k}_${IID}`;
    let SC = {};
    let dead = false;
    const offs = [];
    const timers = new Set();
    const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (!dead) fn(); }, ms); timers.add(t); return t; };
    const cancel = (t) => { if (t) { clearTimeout(t); timers.delete(t); } };

    const S = {
        mode: 'none',      // none | single | group
        groupId: null,
        avatar: null,      // 正在看 / 改的那张卡（头像文件名）
        member: null,      // 群聊里点开的成员
        alt: 0,            // 开场白翻到第几个（0 = 主开场白）
        opened: new Set(), // 空字段里点了「＋」展开的
        tok: null,         // { total, perm }
    };
    const pending = new Map();    // avatar → { f: {字段: 值}, alt: Map(下标 → 值) }
    const inflight = new Map();   // avatar → 正在存的那份（同样的结构）
    const saveTimers = new Map();
    const chains = new Map();
    const status = new Map();     // avatar → dirty | saving | saved | error
    const typedAt = new Map();    // 字段键 → 最后一次在这边打字的时间
    const tokCache = new Map();
    let selfWriting = 0;

    const el = document.createElement('div');
    el.className = 'dk-ch';
    el.innerHTML = `
        <div class="dk-ch-scroll">
            <div class="dk-ch-top"></div>
            <div class="dk-ch-body"></div>
        </div>
        <button type="button" class="dk-ch-status" data-act="retry" data-s="" hidden></button>
        <div class="dk-ch-note" role="status" hidden></div>`;
    root.append(el);
    const $ = (s) => el.querySelector(s);
    const applyMobile = () => el.classList.toggle('dk-ch-m', mobile());
    applyMobile();

    // ---------- 提示条 ----------
    let noteTimer = null;
    function note(msg, { action, onAction, error = false, ms } = {}) {
        if (dead) return;
        const n = $('.dk-ch-note');
        cancel(noteTimer);
        n.classList.toggle('is-error', !!error);
        n.innerHTML = `<span class="dk-ch-notemsg">${esc(msg)}</span>${action ? `<button type="button" class="dk-ch-noteact">${esc(action)}</button>` : ''}<button type="button" class="dk-ch-noteclose" aria-label="关掉提示">×</button>`;
        n.hidden = false;
        n.querySelector('.dk-ch-noteclose').onclick = () => { n.hidden = true; };
        if (action) n.querySelector('.dk-ch-noteact').onclick = () => { n.hidden = true; onAction?.(); };
        if (error) { try { toast?.(msg, 'error'); } catch { /* 没有就算了 */ } }
        const life = ms ?? (error ? 0 : action ? 60000 : 4000);
        if (life) noteTimer = later(() => { n.hidden = true; }, life);
    }

    // ---------- 角色在哪 ----------
    const chars = () => SC.characters || ctx().characters || [];
    const chidOf = (avatar) => (avatar ? chars().findIndex((c) => c?.avatar === avatar) : -1);
    const charOf = (avatar) => chars()[chidOf(avatar)] || null;
    // 酒馆的角色表单现在是不是这个角色、而且是「编辑」模式（不是新建）
    function formHolds(avatar) {
        const J = jq();
        const form = document.getElementById('form_create');
        if (!J || !form || !avatar) return false;
        const chid = chidOf(avatar);
        if (chid < 0) return false;
        if (form.getAttribute('actiontype') !== 'editcharacter') return false;
        if (SC.menu_type === 'create') return false;
        if (document.getElementById('avatar_url_pole')?.value !== avatar) return false;
        return String(J('.open_alternate_greetings').data('chid')) === String(chid);
    }
    const formHasAvatar = (avatar) => !!avatar && document.getElementById('avatar_url_pole')?.value === avatar
        && document.getElementById('form_create')?.getAttribute('actiontype') === 'editcharacter';

    // 这张卡现在的样子：酒馆内存里那份 →（表单正好是它时）表单里还没存的字 → 正在存的 → 还没存的
    function model(avatar) {
        const ch = charOf(avatar);
        if (!ch) return null;
        const m = readChar(ch);
        if (formHolds(avatar)) {
            for (const [k, sel] of Object.entries(FORM_SEL)) {
                const n = document.querySelector(sel);
                if (!n) continue;
                if (k === 'depth_prompt_depth') { if (n.value !== '' && Number.isFinite(Number(n.value))) m[k] = Number(n.value); } else m[k] = norm(n.value);
            }
        }
        for (const p of [inflight.get(avatar), pending.get(avatar)]) {
            if (!p) continue;
            Object.assign(m, p.f);
            for (const [i, v] of p.alt) if (i < m.alt.length) m.alt[i] = v;
        }
        return m;
    }

    // ---------- 保存 ----------
    function queue(avatar, key, value, altIndex) {
        if (!avatar) return;
        if (!pending.has(avatar)) pending.set(avatar, { f: {}, alt: new Map() });
        const p = pending.get(avatar);
        if (key === 'alt') p.alt.set(altIndex, value); else p.f[key] = value;
        setStatus(avatar, 'dirty');
        cancel(saveTimers.get(avatar));
        saveTimers.set(avatar, later(() => flush(avatar), 700));
    }
    function flush(avatar) {
        cancel(saveTimers.get(avatar));
        saveTimers.delete(avatar);
        const prev = chains.get(avatar) || Promise.resolve();
        const run = prev.then(() => doFlush(avatar)).catch(() => {});
        chains.set(avatar, run);
        return run;
    }
    async function getCard(avatar) {
        const c = ctx();
        const r = await fetch('/api/characters/get', {
            method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar }), cache: 'no-cache',
        });
        if (!r.ok) throw new Error(`读不到这张卡（${r.status}）`);
        return r.json();
    }
    function waitEdited(avatar, ms) {
        return new Promise((res) => {
            const es = ctx().eventSource; const ev = ctx().event_types?.CHARACTER_EDITED;
            let t = null;
            const fn = (arg) => {
                const a = arg?.detail?.character?.avatar;
                if (a && a !== avatar) return;
                done();
            };
            const done = () => { if (!t) return; clearTimeout(t); timers.delete(t); t = null; try { es?.removeListener?.(ev, fn); } catch { /* 已经没了 */ } res(); };
            t = setTimeout(done, ms); timers.add(t);
            if (es && ev) es.on(ev, fn);
            // 表单在等保存的时候换成了别的角色（换角色、新建）：酒馆那次保存存的是别人，不用再等
            const poll = () => { if (!formHolds(avatar)) { done(); return; } const pt = setTimeout(() => { timers.delete(pt); if (t) poll(); }, 400); timers.add(pt); };
            poll();
        });
    }
    async function viaForm(avatar, p) {
        const chid = chidOf(avatar);
        const edited = waitEdited(avatar, 9000);
        let touched = false;
        selfWriting++;
        try {
            for (const [k, v] of Object.entries(p.f)) {
                const n = document.querySelector(FORM_SEL[k]);
                if (!n) throw new Error(`酒馆的角色表单里没找到「${FNAME[k]}」`);
                n.value = String(v);
                n.dispatchEvent(new Event('input', { bubbles: true }));
                touched = true;
            }
        } finally { selfWriting--; }
        if (p.alt.size) {
            // 酒馆自己的备用开场白编辑器也是直接改内存里这份、再叫它保存
            const ch = chars()[chid];
            if (!ch.data) ch.data = {};
            if (!Array.isArray(ch.data.alternate_greetings)) ch.data.alternate_greetings = [];
            for (const [i, v] of p.alt) if (i < ch.data.alternate_greetings.length) ch.data.alternate_greetings[i] = v;
            SC.saveCharacterDebounced?.();
            touched = true;
        }
        if (touched) await edited;
    }
    async function viaMerge(avatar, p) {
        const c = ctx();
        const fresh = await getCard(avatar);
        const cur = readChar(fresh);
        const upd = { avatar, data: {} };
        for (const [k, v] of Object.entries(p.f)) {
            if (['description', 'personality', 'scenario', 'first_mes', 'mes_example'].includes(k)) { upd[k] = v; upd.data[k] = v; }
            else if (k === 'creator_notes') { upd.creatorcomment = v; upd.data.creator_notes = v; }
        }
        if (['depth_prompt', 'depth_prompt_depth', 'depth_prompt_role'].some((k) => k in p.f)) {
            upd.data.extensions = {
                depth_prompt: {
                    prompt: p.f.depth_prompt ?? cur.depth_prompt,
                    depth: p.f.depth_prompt_depth ?? cur.depth_prompt_depth,
                    role: p.f.depth_prompt_role ?? cur.depth_prompt_role,
                },
            };
        }
        if (p.alt.size) {
            const arr = Array.isArray(fresh.data?.alternate_greetings) ? [...fresh.data.alternate_greetings] : [];
            for (const [i, v] of p.alt) { if (i >= arr.length) throw new Error('备用开场白在别处被删了，这一个没地方存'); arr[i] = v; }
            upd.data.alternate_greetings = arr;
        }
        const r = await fetch('/api/characters/merge-attributes', { method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify(upd) });
        if (!r.ok) throw new Error(`酒馆没接受（${r.status}）`);
        await SC.getOneCharacter?.(avatar);
        // 表单如果也挂着这个角色（但下标对不上，没走表单），把表单里的字也改成一样，免得之后酒馆拿旧字盖回去
        if (formHasAvatar(avatar)) {
            selfWriting++;
            try { for (const [k, v] of Object.entries(p.f)) { const n = document.querySelector(FORM_SEL[k]); if (n) n.value = String(v); } } finally { selfWriting--; }
        }
    }
    function matches(card, p) {
        const m = readChar(card);
        for (const [k, v] of Object.entries(p.f)) {
            if (k === 'depth_prompt_depth') { if (Number(m[k]) !== Number(v)) return k; } else if (norm(m[k]) !== norm(v)) return k;
            // 顶层和 data 里两份都要对
            if (['description', 'personality', 'scenario', 'first_mes', 'mes_example'].includes(k) && card.data && norm(card.data[k] ?? '') !== norm(v)) return k;
        }
        for (const [i, v] of p.alt) if (norm(m.alt[i]) !== norm(v)) return 'alt';
        return null;
    }
    async function doFlush(avatar) {
        const p = pending.get(avatar);
        if (!p || (!Object.keys(p.f).length && !p.alt.size)) return;
        pending.delete(avatar);
        inflight.set(avatar, p);
        setStatus(avatar, 'saving');
        try {
            if (chidOf(avatar) < 0) throw new Error('找不到这张角色卡（可能被删了或改了名）');
            const useForm = formHolds(avatar);
            if (useForm) await viaForm(avatar, p); else await viaMerge(avatar, p);
            let bad = matches(await getCard(avatar), p);
            if (bad && useForm && formHolds(avatar)) {
                // 酒馆的防抖保存可能还没轮到（比如刚好又打了字），再等一会儿读一次
                await new Promise((r) => { const t = setTimeout(() => { timers.delete(t); r(); }, 2500); timers.add(t); });
                bad = matches(await getCard(avatar), p);
            }
            if (bad && useForm) {
                // 走表单没存上（多半是保存前表单换成了别的角色）：改走合并接口再存一次
                console.warn('[写字台] 角色表单没存上，改走 merge-attributes', bad);
                await viaMerge(avatar, p);
                bad = matches(await getCard(avatar), p);
            }
            if (bad) throw new Error(`存到硬盘上的「${FNAME[bad] || '备用开场白'}」和改的对不上`);
            inflight.delete(avatar);
            setStatus(avatar, pending.get(avatar) ? 'dirty' : 'saved');
            if (avatar === S.avatar && !dead) { syncFields(); countTokens(); }
        } catch (err) {
            console.error('[写字台] 保存角色卡失败', err);
            inflight.delete(avatar);
            const now = pending.get(avatar) || { f: {}, alt: new Map() };
            now.f = { ...p.f, ...now.f };
            for (const [i, v] of p.alt) if (!now.alt.has(i)) now.alt.set(i, v);
            pending.set(avatar, now);
            setStatus(avatar, 'error');
            const nm = charOf(avatar)?.name || avatar;
            if (dead) { try { toast?.(`「${nm}」的卡没存上：${err.message || err}`, 'error'); } catch { /* 没有就算了 */ } return; }
            note(`「${nm}」的卡没存上：${err.message || err}。改动还在，点「重试」再存一次`, { error: true, action: '重试', onAction: () => flush(avatar) });
        }
    }
    function setStatus(avatar, s) {
        status.set(avatar, s);
        if (avatar !== S.avatar || dead) return;
        const node = $('.dk-ch-status');
        const nm = charOf(avatar)?.name || '';
        node.hidden = false;
        node.textContent = { dirty: '有改动，马上存', saving: '保存中…', saved: `已保存到「${nm}」的卡`, error: '没存上，点这里重试' }[s] || `改的是「${nm}」的卡`;
        node.dataset.s = s || '';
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
    let tokGen = 0;
    async function countTokens() {
        const gen = ++tokGen;
        const avatar = S.avatar;
        const m = avatar && model(avatar);
        if (!m) return;
        try {
            const part = {};
            for (const k of ['name', 'description', 'personality', 'scenario', 'depth_prompt', 'first_mes', 'mes_example']) part[k] = await tokens(m[k]);
            if (gen !== tokGen || dead || avatar !== S.avatar) return;
            const perm = part.name + part.description + part.personality + part.scenario + part.depth_prompt;
            S.tok = { perm, total: perm + part.first_mes + part.mes_example };
            renderTokLine();
        } catch (e) { console.warn('[写字台] 算 tokens 失败', e); }
    }
    let tokTimer = null;
    const countSoon = () => { cancel(tokTimer); tokTimer = later(countTokens, 1200); };

    // ---------- 现在该看哪张卡 ----------
    async function refresh({ chatChanged = false } = {}) {
        if (dead) return;
        const c = ctx();
        let mode = 'none'; let avatar = null; const gid = c.groupId ?? null;
        if (gid != null && gid !== '') {
            mode = 'group';
            const g = (c.groups || []).find((x) => String(x.id) === String(gid));
            if (String(gid) !== String(S.groupId) || (S.member && !(g?.members || []).includes(S.member))) S.member = null;
            avatar = S.member;
        } else {
            S.member = null;
            const id = c.characterId;
            if (id !== undefined && id !== null && id !== '' && chars()[id]) { mode = 'single'; avatar = chars()[id].avatar; }
        }
        const changed = mode !== S.mode || avatar !== S.avatar || String(gid) !== String(S.groupId);
        if (changed) {
            if (S.avatar && S.avatar !== avatar && pending.has(S.avatar)) flush(S.avatar);
            S.mode = mode; S.avatar = avatar; S.groupId = gid; S.alt = 0; S.opened = new Set(); S.tok = null;
            if (avatar) await ensureFull(avatar);
            if (dead) return;
            renderAll();
            countTokens();
        } else if (chatChanged || mode === 'group') {
            renderTop();
            // 换了聊天（同一个角色）：「聊天场景覆盖」这类提示可能变了，没人在打字就整块重画
            if (!avatar) renderBody();
            else if (!chatChanged || el.contains(document.activeElement) || pending.has(avatar) || inflight.has(avatar)) { syncFields(); countSoon(); }
            else renderBody();
        } else {
            renderTop();
            syncFields();
            countSoon();
        }
    }
    async function ensureFull(avatar) {
        const chid = chidOf(avatar);
        if (chid >= 0 && chars()[chid]?.shallow) {
            try { await ctx().unshallowCharacter?.(chid); } catch (e) { console.warn('[写字台] 读整张卡失败', e); }
        }
    }

    // ---------- 画 ----------
    const thumb = (avatar) => { try { return SC.getThumbnailUrl ? SC.getThumbnailUrl('avatar', avatar) : `/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}`; } catch { return ''; } };
    function renderAll() { renderTop(); renderBody(); }
    function renderTop() {
        if (dead) return;
        const top = $('.dk-ch-top');
        const c = ctx();
        if (S.mode === 'none') { top.innerHTML = ''; return; }
        if (S.mode === 'group' && !S.avatar) {
            const g = (c.groups || []).find((x) => String(x.id) === String(S.groupId));
            top.innerHTML = `<div class="dk-ch-head"><div class="dk-ch-hmain"><div class="dk-ch-name">${esc(g?.name || '群聊')}</div><div class="dk-ch-sub">群聊 · ${num((g?.members || []).length)} 位成员</div></div></div>`;
            return;
        }
        const ch = charOf(S.avatar);
        const back = S.mode === 'group' ? '<button type="button" class="dk-ch-link dk-ch-back" data-act="members">‹ 全部成员</button>' : '';
        top.innerHTML = `${back}<div class="dk-ch-head">
                <img class="dk-ch-ava" src="${esc(thumb(S.avatar))}" alt="" loading="lazy">
                <div class="dk-ch-hmain"><div class="dk-ch-name">${esc(ch?.name || '')}</div><div class="dk-ch-sub dk-ch-tok" title="永久的 = 每次都会发给 AI 的部分：名字、描述、性格、场景、角色备注"></div></div>
            </div>
            <div class="dk-ch-hbtns"><button type="button" class="dk-ch-btn" data-act="openst">在酒馆里完整打开</button></div>`;
        renderTokLine();
    }
    function renderTokLine() {
        const n = el.querySelector('.dk-ch-tok');
        if (!n) return;
        n.innerHTML = S.tok ? `这张卡一共约 ${esc(wan(S.tok.total))} tokens（永久的 ${esc(wan(S.tok.perm))}）` : '<span class="dk-ch-dim">正在算 tokens…</span>';
    }
    function isEmpty(m, k) {
        if (k === 'first_mes') return !m.first_mes.trim() && !m.alt.some((x) => x.trim());
        return !String(m[k] || '').trim();
    }
    function renderBody() {
        if (dead) return;
        const body = $('.dk-ch-body');
        const c = ctx();
        $('.dk-ch-status').hidden = !S.avatar;
        if (S.mode === 'none') {
            body.innerHTML = '<div class="dk-ch-empty"><p>还没打开聊天。</p><p>先打开一个和角色的聊天，这里就会显示那张角色卡，可以直接改。</p></div>';
            return;
        }
        if (S.mode === 'group' && !S.avatar) {
            const g = (c.groups || []).find((x) => String(x.id) === String(S.groupId));
            const off = new Set(g?.disabled_members || []);
            const rows = (g?.members || []).map((av) => {
                const ch = charOf(av);
                if (!ch) return `<div class="dk-ch-mem is-missing"><span class="dk-ch-mname">${esc(av)}</span><span class="dk-ch-msub">这张卡找不到了</span></div>`;
                const sub = String(ch.description || '').replace(/\s+/g, ' ').slice(0, 40);
                return `<button type="button" class="dk-ch-mem" data-act="member" data-av="${esc(av)}">
                    <img class="dk-ch-ava" src="${esc(thumb(av))}" alt="" loading="lazy">
                    <span class="dk-ch-mmain"><span class="dk-ch-mname">${esc(ch.name)}${off.has(av) ? '<span class="dk-ch-tag">先不发言</span>' : ''}</span><span class="dk-ch-msub">${esc(sub) || '（点开看）'}</span></span>
                    <span class="dk-ch-chev" aria-hidden="true">›</span></button>`;
            }).join('');
            body.innerHTML = `<p class="dk-ch-intro">群聊里每个成员有自己的卡。点一个成员，看或改他的卡。</p><div class="dk-ch-mems">${rows || '<div class="dk-ch-empty">这个群聊还没有成员</div>'}</div>`;
            return;
        }
        const m = model(S.avatar);
        if (!m) { body.innerHTML = '<div class="dk-ch-empty">找不到这张角色卡（可能被删了或改了名）</div>'; return; }
        const shown = FIELDS.filter((f) => !isEmpty(m, f.k) || S.opened.has(f.k));
        const empty = FIELDS.filter((f) => !shown.includes(f));
        body.innerHTML = shown.map((f) => fieldHtml(f, m)).join('')
            + (empty.length ? `<div class="dk-ch-adds"><span class="dk-ch-addsl">还空着：</span>${empty.map((f) => `<button type="button" class="dk-ch-add" data-act="add" data-k="${f.k}">＋ 写${esc(f.name)}</button>`).join('')}</div>` : '')
            + '<p class="dk-ch-foot">这里只放长文本。头像、名字、标签、绑定的世界书等，点上面「在酒馆里完整打开」去改。</p>';
        body.querySelectorAll('.dk-ch-ta').forEach((ta) => { autosize(ta); });
        FIELDS.forEach((f) => updateMeta(f.k, m));
        setStatus(S.avatar, status.get(S.avatar) || '');
    }
    function overrideNote(k) {
        const c = ctx();
        if (S.mode !== 'single') return '';
        const md = c.chatMetadata || {};
        if (k === 'scenario' && md.scenario) return '这个聊天另外设了场景（酒馆的「聊天场景覆盖」），发给 AI 的是那一份，不是这里';
        if (k === 'mes_example' && md.mes_example) return '这个聊天另外设了对话示例，发给 AI 的是那一份，不是这里';
        return '';
    }
    function fieldHtml(f, m) {
        const k = f.k;
        const isFirst = k === 'first_mes';
        const total = isFirst ? 1 + m.alt.length : 0;
        const idx = isFirst ? Math.min(S.alt, total - 1) : 0;
        const val = isFirst ? (idx === 0 ? m.first_mes : m.alt[idx - 1]) : m[k];
        const over = overrideNote(k);
        let extra = '';
        if (isFirst && total > 1) {
            extra = `<div class="dk-ch-pager">
                <button type="button" class="dk-ch-pbtn" data-act="altprev" aria-label="上一个开场白"${idx === 0 ? ' disabled' : ''}>‹</button>
                <span class="dk-ch-pnum">${idx === 0 ? '主开场白' : `备用 ${idx}`} · ${idx + 1} / ${total}</span>
                <button type="button" class="dk-ch-pbtn" data-act="altnext" aria-label="下一个开场白"${idx >= total - 1 ? ' disabled' : ''}>›</button>
            </div>`;
        }
        if (k === 'depth_prompt') {
            extra = `<div class="dk-ch-dp">
                <label class="dk-ch-dpi"><span>深度</span><input type="number" class="dk-ch-in" data-k="depth_prompt_depth" min="0" max="9999" inputmode="numeric" value="${esc(m.depth_prompt_depth)}"></label>
                <label class="dk-ch-dpi"><span>算谁说的</span><select class="dk-ch-in" data-k="depth_prompt_role">${ROLES.map(([v, l]) => `<option value="${v}"${m.depth_prompt_role === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
            </div><div class="dk-ch-tip">深度 = 插在倒数第几条消息前面，0 是最末尾、离 AI 的回复最近</div>`;
        }
        return `<section class="dk-ch-f" data-k="${k}" id="${fid(k)}">
            <div class="dk-ch-fh"><span class="dk-ch-fname">${esc(f.name)}</span>${f.badge ? `<span class="dk-ch-badge">${esc(f.badge)}</span>` : ''}<span class="dk-ch-meta" data-meta="${k}"></span><button type="button" class="dk-max fa-solid fa-maximize" data-maxsel="#${tid(k)}" title="放大编辑" aria-label="放大编辑${esc(f.name)}"></button></div>
            <div class="dk-ch-tip">${esc(f.tip)}${isFirst && total > 1 ? '；备用开场白开新聊天时可以左右翻' : ''}</div>
            ${over ? `<div class="dk-ch-warn">${esc(over)}</div>` : ''}
            ${isFirst ? extra : ''}
            <textarea class="dk-ch-ta" id="${tid(k)}" data-k="${k}"${isFirst ? ` data-alt="${idx}"` : ''} rows="3" aria-label="${esc(f.name)}" spellcheck="false">${esc(val)}</textarea>
            ${isFirst ? '' : extra}
        </section>`;
    }
    function autosize(ta) {
        if (!ta) return;
        ta.style.height = 'auto';
        ta.style.height = `${Math.min(ta.scrollHeight + 2, Math.max(260, window.innerHeight * 0.6))}px`;
    }
    const metaTimers = new Map();
    function updateMeta(k, m) {
        const node = el.querySelector(`[data-meta="${k}"]`);
        if (!node) return;
        let text = m[k];
        if (k === 'first_mes') { const ta = el.querySelector(`#${tid('first_mes')}`); const i = Number(ta?.dataset.alt || 0); text = i === 0 ? m.first_mes : m.alt[i - 1]; }
        text = text || '';
        node.textContent = `${num(wordCount(text))} 字`;
        cancel(metaTimers.get(k));
        metaTimers.set(k, later(async () => {
            const tk = await tokens(text).catch(() => null);
            if (tk != null && node.isConnected) node.textContent = `${num(wordCount(text))} 字 · 约 ${num(tk)} tokens`;
        }, 350));
    }
    // 酒馆那边变了：把没在打字的格子换成新的
    function isProtected(k, altIdx) {
        const a = document.activeElement;
        if (a && el.contains(a) && a.dataset?.k === k) return true;
        if (a?.classList?.contains('dk-bigedit') && document.querySelector('.dk-bigedit')) return true; // 正在放大编辑
        const key = k === 'first_mes' && altIdx > 0 ? `alt:${altIdx - 1}` : k;
        if (Date.now() - (typedAt.get(`${S.avatar}|${key}`) || 0) < 1500) return true;
        for (const p of [pending.get(S.avatar), inflight.get(S.avatar)]) {
            if (!p) continue;
            if (k === 'first_mes' && altIdx > 0 ? p.alt.has(altIdx - 1) : (k in p.f)) return true;
        }
        return false;
    }
    function syncFields() {
        if (dead || !S.avatar) return;
        const m = model(S.avatar);
        if (!m) { renderBody(); return; }
        // 有空字段被填上了（或者反过来）：没人在打字就整块重画
        const shownNow = [...el.querySelectorAll('.dk-ch-f')].map((n) => n.dataset.k);
        const want = FIELDS.filter((f) => !isEmpty(m, f.k) || S.opened.has(f.k) || shownNow.includes(f.k)).map((f) => f.k);
        if (want.length !== shownNow.length && !el.contains(document.activeElement)) { renderBody(); return; }
        el.querySelectorAll('.dk-ch-ta').forEach((ta) => {
            const k = ta.dataset.k;
            const ai = Number(ta.dataset.alt || 0);
            if (isProtected(k, ai)) return;
            const v = k === 'first_mes' && ai > 0 ? (m.alt[ai - 1] ?? '') : (m[k] ?? '');
            if (norm(ta.value) !== norm(v)) { ta.value = v; autosize(ta); }
        });
        el.querySelectorAll('.dk-ch-in').forEach((n) => {
            const k = n.dataset.k;
            if (isProtected(k, 0)) return;
            if (String(n.value) !== String(m[k])) n.value = String(m[k]);
        });
        FIELDS.forEach((f) => updateMeta(f.k, m));
    }

    // ---------- 动作 ----------
    function openInST() {
        const icon = document.getElementById('rightNavDrawerIcon');
        if (icon?.classList.contains('closedIcon')) icon.click();
        const btn = document.getElementById('rm_button_selected_ch');
        if (S.mode === 'single') { btn?.click(); return; }
        if (S.mode === 'group' && S.avatar) {
            btn?.click(); // 酒馆的群聊面板
            const chid = chidOf(S.avatar);
            later(() => {
                const v = document.querySelector(`#rm_group_members .group_member[data-chid="${chid}"] [data-action="view"]`);
                if (v) v.click(); else note('在酒馆的群聊面板里，点这个成员右边的「查看」打开他的卡');
            }, 400);
        }
    }
    function onClick(ev) {
        const b = ev.target.closest('[data-act]');
        if (!b || !el.contains(b)) return;
        switch (b.dataset.act) {
            case 'openst': openInST(); break;
            case 'retry': if (status.get(S.avatar) === 'error') flush(S.avatar); break;
            case 'add': {
                const k = b.dataset.k;
                S.opened.add(k);
                renderBody();
                const ta = el.querySelector(`#${tid(k)}`);
                ta?.focus();
                ta?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                break;
            }
            case 'altprev': case 'altnext': {
                const m = model(S.avatar); if (!m) break;
                const total = 1 + m.alt.length;
                S.alt = Math.max(0, Math.min(total - 1, S.alt + (b.dataset.act === 'altnext' ? 1 : -1)));
                const sec = el.querySelector(`#${fid('first_mes')}`);
                if (sec) { const t = document.createElement('div'); t.innerHTML = fieldHtml(FIELDS.find((f) => f.k === 'first_mes'), m); sec.replaceWith(t.firstElementChild); autosize(el.querySelector(`#${tid('first_mes')}`)); updateMeta('first_mes', m); }
                el.querySelector(`[data-act="${b.dataset.act}"]:not([disabled])`)?.focus();
                break;
            }
            case 'member': goMember(b.dataset.av); break;
            case 'members': {
                if (S.avatar && pending.has(S.avatar)) flush(S.avatar);
                S.member = null; S.avatar = null; S.alt = 0; S.opened = new Set(); S.tok = null;
                renderAll();
                break;
            }
            default: break;
        }
    }
    async function goMember(av) {
        if (S.avatar && S.avatar !== av && pending.has(S.avatar)) flush(S.avatar);
        S.member = av; S.avatar = av; S.alt = 0; S.opened = new Set(); S.tok = null;
        await ensureFull(av);
        if (dead) return;
        renderAll(); countTokens();
        $('.dk-ch-scroll').scrollTop = 0;
    }
    function onInput(ev) {
        const t = ev.target;
        const k = t.dataset?.k;
        if (!k || !S.avatar || !el.contains(t)) return;
        if (t.tagName === 'SELECT') return; // 走 change
        if (k === 'depth_prompt_depth') {
            const v = Number(t.value);
            if (t.value === '' || !Number.isFinite(v)) return;
            typedAt.set(`${S.avatar}|${k}`, Date.now());
            queue(S.avatar, k, Math.max(0, Math.round(v)));
            return;
        }
        const v = norm(t.value);
        if (k === 'first_mes' && Number(t.dataset.alt) > 0) {
            const i = Number(t.dataset.alt) - 1;
            typedAt.set(`${S.avatar}|alt:${i}`, Date.now());
            queue(S.avatar, 'alt', v, i);
        } else {
            typedAt.set(`${S.avatar}|${k}`, Date.now());
            queue(S.avatar, k, v);
        }
        if (t.tagName === 'TEXTAREA') autosize(t);
        const m = model(S.avatar);
        if (m) updateMeta(k, m);
        countSoon();
    }
    function onChange(ev) {
        const t = ev.target;
        if (t.tagName === 'SELECT' && t.dataset.k === 'depth_prompt_role' && S.avatar) queue(S.avatar, 'depth_prompt_role', t.value);
    }
    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    window.addEventListener('resize', applyMobile);

    // 酒馆的角色表单里打字：表单正好是这张卡，就跟着更新（没在这边打字的格子）
    const FORM_IDS = new Set(Object.values(FORM_SEL).map((s) => s.slice(1)));
    let formTimer = null;
    function onFormInput(ev) {
        if (selfWriting || dead) return;
        if (!FORM_IDS.has(ev.target?.id)) return;
        if (!S.avatar || !formHolds(S.avatar)) return;
        cancel(formTimer);
        formTimer = later(() => { syncFields(); countSoon(); }, 150);
    }
    document.addEventListener('input', onFormInput, true);

    // ---------- 启动 ----------
    let refTimer = null;
    const refreshSoon = (o) => () => { cancel(refTimer); refTimer = later(() => refresh(o), 200); };
    const ready = (async () => {
        try {
            SC = await import('/script.js').catch((e) => { console.error('[写字台] 载入酒馆主模块失败', e); return {}; });
            if (dead) return;
            const c = ctx();
            const es = c.eventSource; const et = c.event_types || {};
            const on = (evName, fn) => { if (!evName || !es) return; es.on(evName, fn); offs.push(() => es.removeListener(evName, fn)); };
            on(et.CHAT_CHANGED, refreshSoon({ chatChanged: true }));
            on(et.CHARACTER_EDITED, refreshSoon());
            on(et.CHARACTER_PAGE_LOADED, refreshSoon());
            on(et.CHARACTER_EDITOR_OPENED, refreshSoon());
            on(et.GROUP_UPDATED, refreshSoon());
            on(et.CHARACTER_DELETED, refreshSoon());
            on(et.CHARACTER_RENAMED, (oldAv, newAv) => {
                for (const mp of [pending, status]) if (mp.has(oldAv)) { mp.set(newAv, mp.get(oldAv)); mp.delete(oldAv); }
                if (S.member === oldAv) S.member = newAv;
                if (S.avatar === oldAv) S.avatar = newAv;
                refreshSoon()();
            });
            await refresh({ chatChanged: true });
        } catch (err) {
            console.error('[写字台] 角色页启动失败', err);
            note(`角色页没能启动：${err.message || err}`, { error: true });
        }
    })();

    // ---------- Ctrl+K ----------
    async function search(q) {
        await ready;
        q = String(q || '').trim().toLowerCase();
        if (!q) return [];
        const words = q.split(/\s+/);
        const c = ctx();
        let avs = [];
        if (S.mode === 'single') avs = [S.avatar];
        else if (S.mode === 'group') avs = ((c.groups || []).find((x) => String(x.id) === String(S.groupId))?.members || []);
        const out = [];
        for (const av of avs) {
            const m = model(av);
            if (!m) continue;
            const items = FIELDS.map((f) => [f.k, f.name, m[f.k], 0]);
            m.alt.forEach((t, i) => items.push(['first_mes', `备用开场白 ${i + 1}`, t, i + 1]));
            for (const [k, label, text, alt] of items) {
                const low = String(text || '').toLowerCase();
                if (!low || !words.every((w) => low.includes(w))) continue;
                const i = low.indexOf(words[0]);
                const sub = `${i > 14 ? '…' : ''}${String(text).slice(Math.max(0, i - 14), i + 34).replace(/\s+/g, ' ')}…`;
                out.push({ title: `${m.name} · ${label}`, sub, open: () => goTo(av, k, alt, words[0]) });
                if (out.length >= 30) return out;
            }
        }
        return out;
    }
    async function goTo(av, k, alt = 0, word = '') {
        await ready;
        if (S.mode === 'group' && S.avatar !== av) await goMember(av);
        if (S.avatar !== av) return;
        S.opened.add(k);
        if (k === 'first_mes') S.alt = alt;
        renderBody();
        const ta = el.querySelector(`#${tid(k)}`);
        if (!ta) return;
        ta.scrollIntoView({ block: 'center', behavior: 'smooth' });
        const i = word ? ta.value.toLowerCase().indexOf(word) : -1;
        ta.focus({ preventScroll: true });
        if (i >= 0) ta.setSelectionRange(i, i + word.length);
    }

    function cleanup() {
        // 没存的先存（不等）
        for (const a of pending.keys()) flush(a);
        dead = true;
        for (const t of timers) clearTimeout(t);
        timers.clear();
        offs.forEach((f) => { try { f(); } catch { /* 已经没了 */ } });
        offs.length = 0;
        document.removeEventListener('input', onFormInput, true);
        window.removeEventListener('resize', applyMobile);
        el.remove();
    }

    return { cleanup, search, ready };
}
