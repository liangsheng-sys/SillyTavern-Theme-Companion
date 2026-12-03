// 写字台 · 右栏「设定」页：在写作页面旁边直接查、改世界书
// 接口：mountLore({ root, st, isMobile, toast }) → { cleanup(), search(q) }
//
// 改世界书的规矩（别破）：
// - 每次保存都以酒馆缓存里最新的整本书为底（loadWorldInfo），只把改动过的字段写上去，不拿旧的整本覆盖
// - 用 saveWorldInfo(…, true)：它会先取消酒馆自己编辑器还没存的那次防抖保存（那份已经在缓存里，被我们当底带上了）
// - 存完调 reloadWorldInfoEditor，让酒馆自己的世界书编辑器重新读一遍，免得它拿旧数据盖掉我们的改动
// - 存完再从服务器读一遍核对；对不上就提示「没存上」，改动留着等重试
// - 批量替换、删除、恢复之前，以及每本书每天第一次保存前，整本存一份到浏览器 IndexedDB

const DB_NAME = 'dk-lore-backups';
const BK_MAX = 20;
const LS_MTIME = 'dk-lore-mtime';
const LS_BOOK = 'dk-lore-book';
const LS_DAY = 'dk-lore-bkday';
const LS_SORT = 'dk-lore-sort';

const FIELD_NAME = { comment: '标题', key: '关键词', keysecondary: '次关键词', content: '正文' };

// 改字段时，角色卡内嵌世界书（originalData）对应的路径；照酒馆编辑器的做法同步
const ORIG_PATH = {
    comment: 'comment', content: 'content', key: 'keys', keysecondary: 'secondary_keys',
    constant: 'constant', order: 'insertion_order', depth: 'extensions.depth',
    probability: 'extensions.probability', role: 'extensions.role', selectiveLogic: 'selectiveLogic',
    group: 'extensions.group', scanDepth: 'extensions.scan_depth', outletName: 'extensions.outlet_name',
    vectorized: 'extensions.vectorized',
};

// 酒馆的 newWorldInfoEntryTemplate 拿不到时的后备（照 world-info.js 抄的默认值）
const FALLBACK_TEMPLATE = {
    key: [], keysecondary: [], comment: '', content: '', constant: false, vectorized: false, selective: true,
    selectiveLogic: 0, addMemo: false, order: 100, position: 0, disable: false, ignoreBudget: false,
    excludeRecursion: false, preventRecursion: false, matchPersonaDescription: false, matchCharacterDescription: false,
    matchCharacterPersonality: false, matchCharacterDepthPrompt: false, matchScenario: false, matchCreatorNotes: false,
    delayUntilRecursion: 0, probability: 100, useProbability: true, depth: 4, outletName: '', group: '',
    groupOverride: false, groupWeight: 100, scanDepth: null, caseSensitive: null, matchWholeWords: null,
    useGroupScoring: null, automationId: '', role: 0, sticky: null, cooldown: null, delay: null, triggers: [],
};

// 「更多」里的设置：大白话名字 + 一行小字说明
const MORE = [
    { f: 'keysecondary', type: 'tags', name: '次关键词', tip: '主关键词命中以后，再按下一项的规则看这些词；空着就不看' },
    {
        f: 'selectiveLogic', type: 'select', name: '次关键词怎么算', tip: '只在填了次关键词时才起作用',
        opts: [[0, '再命中其中任意一个才用'], [3, '次关键词全都出现才用'], [2, '次关键词一个都没出现才用'], [1, '次关键词没有全出现才用']],
    },
    {
        f: 'position', type: 'select', name: '放在哪', tip: '这条内容放进发给 AI 的哪个位置',
        opts: [[0, '角色设定前面'], [1, '角色设定后面'], [2, '作者注前面'], [3, '作者注后面'], [4, '插进聊天记录里（按深度）'], [5, '对话示例前面'], [6, '对话示例后面'], [7, '出口（给预设里的宏取用）']],
    },
    { f: 'depth', type: 'num', name: '深度', tip: '插在倒数第几条消息前面，0 = 最末尾，离 AI 的回复最近', show: (e) => Number(e.position) === 4 },
    { f: 'role', type: 'select', name: '算谁说的', tip: '插进聊天记录时，以谁的身份出现', opts: [[0, '系统'], [1, '用户（我）'], [2, 'AI']], show: (e) => Number(e.position) === 4 },
    { f: 'outletName', type: 'text', name: '出口名', tip: '在预设里写 {{outlet::这个名字}} 把这条取出来', show: (e) => Number(e.position) === 7 },
    { f: 'order', type: 'num', name: '顺序', tip: '放在同一个位置的几条，数字大的排在后面、离聊天更近' },
    { f: 'probability', type: 'num', name: '几率（%）', tip: '触发以后真的用上的几率，100 = 每次都用', min: 0, max: 100 },
    { f: 'group', type: 'text', name: '分组', tip: '同组的几条同时触发时只挑一条用；逗号分隔可以进好几个组' },
    { f: 'groupWeight', type: 'num', name: '组内权重', tip: '同组挑一条时，数字越大越容易被挑中', show: (e) => !!String(e.group || '').trim() },
    { f: 'scanDepth', type: 'num', name: '往回看几条', tip: '在最近几条消息里找关键词；空着 = 跟世界书的总设置走', nullable: true },
];

const TRIG = [
    ['always', '一直', '每次都发给 AI，不看关键词'],
    ['keyword', '提到时', '前文或稿纸里出现关键词时才发给 AI'],
    ['off', '关', '先不用，内容留着'],
];

// ---------- 小工具 ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]));
const num = (n) => Number(n || 0).toLocaleString('en-US');
const wan = (n) => (n >= 10000 ? `${(n / 10000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, '')} 万` : num(n));
const wordCount = (s) => String(s || '').replace(/\s+/g, '').length;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const pad = (n) => String(n).padStart(2, '0');
const when = (t) => { const d = new Date(t); return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const keysOf = (e) => (Array.isArray(e?.key) ? e.key : []).map((k) => String(k)).filter((k) => k.trim());
const trigOf = (e) => (e.disable ? 'off' : e.constant ? 'always' : e.vectorized ? 'vector' : 'keyword');
const TRIG_LABEL = { off: '关', always: '一直', keyword: '提到时', vector: '向量' };
const title = (e) => String(e?.comment || '').trim() || '（没有标题）';
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 存不下就算了 */ } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return `${s.length}:${h >>> 0}`; }
function setPath(obj, path, val) {
    const parts = path.split('.'); let o = obj;
    for (let i = 0; i < parts.length - 1; i++) { if (typeof o[parts[i]] !== 'object' || o[parts[i]] === null) o[parts[i]] = {}; o = o[parts[i]]; }
    o[parts[parts.length - 1]] = val;
}

// ---------- 备份（IndexedDB：meta 只放书名时间原因，data 放整本） ----------
let dbPromise = null;
function db() {
    if (!dbPromise) {
        dbPromise = new Promise((res, rej) => {
            const r = indexedDB.open(DB_NAME, 1);
            r.onupgradeneeded = () => {
                const d = r.result;
                const m = d.createObjectStore('meta', { keyPath: 'id', autoIncrement: true });
                m.createIndex('book', 'book');
                d.createObjectStore('data');
            };
            r.onsuccess = () => res(r.result);
            r.onerror = () => { dbPromise = null; rej(r.error); };
        });
    }
    return dbPromise;
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const txDone = (t) => new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('备份被中断')); });
async function bkAdd(book, data, reason) {
    const d = await db();
    const t = d.transaction(['meta', 'data'], 'readwrite');
    const entries = Object.values(data?.entries || {});
    const id = await reqP(t.objectStore('meta').add({
        book, time: Date.now(), reason, count: entries.length,
        chars: entries.reduce((a, e) => a + wordCount(e.content), 0),
    }));
    t.objectStore('data').put(structuredClone(data), id);
    await txDone(t);
    // 每本只留最近 BK_MAX 份
    const list = await bkList(book);
    if (list.length > BK_MAX) {
        const t2 = d.transaction(['meta', 'data'], 'readwrite');
        for (const m of list.slice(BK_MAX)) { t2.objectStore('meta').delete(m.id); t2.objectStore('data').delete(m.id); }
        await txDone(t2);
    }
}
async function bkList(book) {
    const d = await db();
    const s = d.transaction('meta').objectStore('meta');
    const all = book ? await reqP(s.index('book').getAll(book)) : await reqP(s.getAll());
    return all.sort((a, b) => b.time - a.time);
}
async function bkData(id) {
    const d = await db();
    return reqP(d.transaction('data').objectStore('data').get(id));
}

// =====================================================================
export function mountLore({ root, st, isMobile, toast } = {}) {
    const ctx = () => globalThis.SillyTavern?.getContext?.() ?? st;
    const mobile = () => (typeof isMobile === 'function' ? !!isMobile() : !!isMobile);
    let WI = {}; let UT = {};
    let dead = false;
    const offs = [];
    const timers = new Set();
    const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (!dead) fn(); }, ms); timers.add(t); return t; };
    const cancel = (t) => { if (t) { clearTimeout(t); timers.delete(t); } };

    const S = {
        book: null, data: null, active: [], all: [],
        filter: 'all', sort: lsGet(LS_SORT, 'order'), q: '',
        open: null, menu: false, health: false, sheet: null,
        used: [], usedTok: null, bookTok: null, chatId: null,
    };
    const pending = new Map();      // book → Map(uid → {字段: 值})
    const saveTimers = new Map();   // book → timer
    const chains = new Map();       // book → 正在进行的保存（串起来，一本书同时只存一次）
    const status = new Map();       // book → 'dirty' | 'saving' | 'saved' | 'error'
    const tokCache = new Map();
    const idx = new Map();          // uid → 搜索用的小写文本
    let selfSaving = 0;
    let fr = null;                  // 查找替换的状态
    let undo = null;                // 最近一次可撤销的操作

    const el = document.createElement('div');
    el.className = 'dk-lore';
    el.innerHTML = `
        <div class="dk-lr-scroll">
        <div class="dk-lr-top">
            <div class="dk-lr-bookwrap">
                <button type="button" class="dk-lr-book" data-act="menu" aria-haspopup="listbox" aria-expanded="false">
                    <span class="dk-lr-bookname">世界书</span><span class="dk-lr-bookact"></span><span class="dk-lr-caret" aria-hidden="true"></span>
                </button>
                <div class="dk-lr-menu" role="listbox" hidden></div>
            </div>
            <div class="dk-lr-stats"></div>
            <div class="dk-lr-health" hidden></div>
            <label class="dk-lr-search"><span class="dk-lr-ico-search" aria-hidden="true"></span><input type="search" class="dk-lr-q" placeholder="搜索标题、关键词、正文" aria-label="搜索设定"></label>
            <div class="dk-lr-filters">
                <div class="dk-lr-chips" role="tablist"></div>
                <select class="dk-lr-sort" aria-label="排序">
                    <option value="order">按顺序</option><option value="title">按标题</option>
                    <option value="chars">按字数</option><option value="recent">最近改过</option>
                </select>
            </div>
            <div class="dk-lr-usednote" hidden></div>
        </div>
        <div class="dk-lr-list" role="list"></div>
        </div>
        <button type="button" class="dk-lr-btn dk-lr-findback" data-act="findback" hidden>搜索</button>
        <div class="dk-lr-foot">
            <button type="button" class="dk-lr-btn" data-act="new">＋ 新条目</button>
            <button type="button" class="dk-lr-btn" data-act="fr">查找替换</button>
            <span class="dk-lr-sp"></span>
            <div class="dk-lr-morewrap">
                <button type="button" class="dk-lr-btn dk-lr-iconbtn" data-act="kebab" aria-label="更多操作" aria-expanded="false">⋯</button>
                <div class="dk-lr-pop" hidden>
                    <button type="button" data-act="backups">查看备份</button>
                    <button type="button" data-act="openst">在酒馆里完整打开</button>
                    <button type="button" data-act="reload">重新读取这本书</button>
                </div>
            </div>
        </div>
        <div class="dk-lr-sheet" hidden></div>
        <div class="dk-lr-note" role="status" hidden></div>`;
    root.append(el);
    const $ = (s) => el.querySelector(s);
    const $list = $('.dk-lr-list');
    $('.dk-lr-sort').value = S.sort;
    const applyMobile = () => el.classList.toggle('dk-lr-m', mobile());
    applyMobile();
    // 手机上顶部那块跟着列表一起滚走；搜索框滚出去以后，右上角出一个「搜索」小按钮，点了回到顶上
    const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((list) => {
        const off = !list[list.length - 1].isIntersecting;
        $('.dk-lr-findback').hidden = !(off && el.classList.contains('dk-lr-m'));
    }, { root: $('.dk-lr-scroll') }) : null;
    io?.observe($('.dk-lr-search'));

    // ---------- 提示条 ----------
    let noteTimer = null;
    function note(msg, { action, onAction, error = false, ms } = {}) {
        if (dead) return;
        const n = $('.dk-lr-note');
        cancel(noteTimer);
        n.classList.toggle('is-error', !!error);
        n.innerHTML = `<span class="dk-lr-notemsg">${esc(msg)}</span>${action ? `<button type="button" class="dk-lr-noteact">${esc(action)}</button>` : ''}<button type="button" class="dk-lr-noteclose" aria-label="关掉提示">×</button>`;
        n.hidden = false;
        n.querySelector('.dk-lr-noteclose').onclick = () => { n.hidden = true; };
        if (action) n.querySelector('.dk-lr-noteact').onclick = () => { n.hidden = true; onAction?.(); };
        if (error) { try { toast?.(msg, 'error'); } catch { /* 没有就算了 */ } }
        const life = ms ?? (error ? 0 : action ? 60000 : 4000);
        if (life) noteTimer = later(() => { n.hidden = true; }, life);
    }

    // ---------- 读写 ----------
    async function loadFresh(book) {
        // 缓存里有的，酒馆取出来就是一份拷贝；没有的会把刚读的原件放进缓存再给我们，得自己拷一份
        const cached = !!WI.worldInfoCache?.has?.(book);
        const d = await ctx().loadWorldInfo(book);
        if (!d) return null;
        return cached ? d : structuredClone(d);
    }
    // 写整本：saveWorldInfo 立即存 → 从服务器读回核对 → 让酒馆编辑器重读
    async function writeBook(book, data, check) {
        const c = ctx();
        selfSaving++;
        try {
            await c.saveWorldInfo(book, structuredClone(data), true);
        } finally {
            selfSaving--;
        }
        const r = await fetch('/api/worldinfo/get', {
            method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify({ name: book }), cache: 'no-cache',
        });
        if (!r.ok) throw new Error(`读回失败（${r.status}）`);
        const disk = await r.json();
        const ok = check ? check(disk) : same(disk.entries, data.entries);
        if (!ok) throw new Error('存到硬盘上的和改的对不上');
        try { c.reloadWorldInfoEditor?.(book); } catch (e) { console.warn('[写字台] 刷新酒馆世界书编辑器失败', e); }
    }
    function applyFields(data, uid, fields) {
        const e = data.entries[uid];
        Object.assign(e, fields);
        if (!WI.setWIOriginalDataValue || !data.originalData) return;
        for (const [f, v] of Object.entries(fields)) {
            if (f === 'disable') WI.setWIOriginalDataValue(data, Number(uid), 'enabled', !v);
            else if (f === 'position') {
                WI.setWIOriginalDataValue(data, Number(uid), 'position', Number(v) === 0 ? 'before_char' : 'after_char');
                WI.setWIOriginalDataValue(data, Number(uid), 'extensions.position', v);
            } else if (ORIG_PATH[f]) WI.setWIOriginalDataValue(data, Number(uid), ORIG_PATH[f], v);
        }
    }
    async function backup(book, data, reason) {
        await bkAdd(book, data, reason);
    }
    async function dailyBackup(book, data) {
        const days = lsGet(LS_DAY, {});
        if (days[book] === today()) return;
        try {
            await backup(book, data, '今天第一次改之前');
            days[book] = today();
            lsSet(LS_DAY, days);
        } catch (e) {
            console.warn('[写字台] 每日备份失败', e);
            note('这个浏览器存不了备份（可能是无痕模式），改动照常保存', { ms: 8000 });
        }
    }
    function touch(book, uids) {
        const m = lsGet(LS_MTIME, {});
        const t = Date.now();
        for (const u of uids) m[`${book}|${u}`] = t;
        const keys = Object.keys(m);
        if (keys.length > 3000) keys.sort((a, b) => m[a] - m[b]).slice(0, keys.length - 3000).forEach((k) => delete m[k]);
        lsSet(LS_MTIME, m);
    }

    // ---------- 自动保存 ----------
    function setField(uid, fields) {
        const book = S.book;
        const e = S.data?.entries?.[uid];
        if (!e) return;
        Object.assign(e, fields);
        idx.delete(String(uid));
        if (!pending.has(book)) pending.set(book, new Map());
        const p = pending.get(book);
        p.set(String(uid), { ...(p.get(String(uid)) || {}), ...fields });
        setStatus(book, 'dirty');
        cancel(saveTimers.get(book));
        saveTimers.set(book, later(() => flush(book), 700));
    }
    function flush(book) {
        cancel(saveTimers.get(book));
        saveTimers.delete(book);
        const prev = chains.get(book) || Promise.resolve();
        const run = prev.then(() => doFlush(book)).catch(() => {});
        chains.set(book, run);
        return run;
    }
    async function flushAll() {
        await Promise.all([...pending.keys()].map((b) => flush(b)));
    }
    async function doFlush(book) {
        const p = pending.get(book);
        if (!p || !p.size) return;
        pending.delete(book);
        setStatus(book, 'saving');
        try {
            const fresh = await loadFresh(book);
            if (!fresh) throw new Error('读不到这本书（可能被删了或改了名）');
            await dailyBackup(book, fresh);
            const gone = [];
            for (const [uid, f] of p) {
                if (!fresh.entries[uid]) { gone.push(uid); continue; }
                applyFields(fresh, uid, f);
            }
            const uids = [...p.keys()].filter((u) => !gone.includes(u));
            if (uids.length) {
                await writeBook(book, fresh, (disk) => uids.every((u) => same(disk.entries?.[u], fresh.entries[u])));
                touch(book, uids);
            }
            if (book === S.book) { adoptModel(fresh); syncEditorFields(); renderList(); } // 底本里可能有酒馆那边刚改的
            setStatus(book, pending.get(book)?.size ? 'dirty' : 'saved');
            if (gone.length) note(`有 ${gone.length} 条在别处被删掉了，那几条的改动没地方存`, { error: true });
            renderTop();
        } catch (err) {
            console.error('[写字台] 保存世界书失败', err);
            // 改动放回去（之后又改的优先），等重试
            const now = pending.get(book) || new Map();
            for (const [uid, f] of p) now.set(uid, { ...f, ...(now.get(uid) || {}) });
            pending.set(book, now);
            setStatus(book, 'error');
            note(`《${book}》没存上：${err.message || err}。改动还在，点「重试」再存一次`, { error: true, action: '重试', onAction: () => flush(book) });
        }
    }
    // 拿到最新整本以后，把还没存的改动叠上去
    function adoptModel(fresh) {
        const p = pending.get(S.book);
        if (p) for (const [uid, f] of p) if (fresh.entries[uid]) Object.assign(fresh.entries[uid], f);
        S.data = fresh;
        idx.clear();
    }
    function setStatus(book, s) {
        status.set(book, s);
        const node = el.querySelector('.dk-lr-status');
        if (!node || book !== S.book) return;
        const txt = { dirty: '有改动，马上存', saving: '保存中…', saved: `已保存到《${book}》`, error: '没存上，点这里重试' }[s] || `改的是《${book}》`;
        node.textContent = txt;
        node.dataset.s = s;
    }

    // ---------- 哪些书 ----------
    function activeBooks() {
        const c = ctx();
        const names = WI.world_names || [];
        const out = new Map();
        const add = (n, src) => { if (!n || !names.includes(n)) return; if (!out.has(n)) out.set(n, []); if (!out.get(n).includes(src)) out.get(n).push(src); };
        add(c.chatMetadata?.[WI.METADATA_KEY || 'world_info'], '聊天书');
        let chids = [];
        if (c.groupId) {
            const g = (c.groups || []).find((x) => x.id === c.groupId);
            chids = (g?.members || []).map((av) => (c.characters || []).findIndex((ch) => ch.avatar === av)).filter((i) => i >= 0);
        } else if (c.characterId !== undefined && c.characterId !== null && c.characterId !== '') chids = [Number(c.characterId)];
        for (const id of chids) add(c.characters?.[id]?.data?.extensions?.world, '角色书');
        for (const id of chids) {
            let fname = null;
            try { fname = UT.getCharaFilename?.(id); } catch { /* 拿不到就跳过 */ }
            const extra = fname ? WI.world_info?.charLore?.find((e) => e.name === fname)?.extraBooks : null;
            for (const n of extra || []) add(n, '角色附加');
        }
        add(c.powerUserSettings?.persona_description_lorebook, '用户设定');
        for (const n of WI.selected_world_info || []) add(n, '全局');
        return [...out].map(([name, src]) => ({ name, src }));
    }
    function chatKey() { try { return ctx().getCurrentChatId?.() || ''; } catch { return ''; } }

    async function refreshContext({ chatChanged = false } = {}) {
        S.active = activeBooks();
        S.all = [...(WI.world_names || [])];
        const key = chatKey();
        if (chatChanged || key !== S.chatId) {
            if (key !== S.chatId) { S.used = []; S.usedTok = null; }
            S.chatId = key;
            const saved = lsGet(LS_BOOK, {})[key];
            const want = (saved && S.all.includes(saved)) ? saved : (S.active[0]?.name || (S.all.includes(S.book) ? S.book : null));
            if (want !== S.book || !S.data) { await switchBook(want, { remember: false }); return; }
        }
        renderTop();
    }
    async function switchBook(name, { remember = true } = {}) {
        if (S.book && S.book !== name) await flush(S.book);
        S.book = name; S.open = null; S.health = false; S.bookTok = null;
        S.data = name ? await loadFresh(name) : null;
        if (name && !S.data) note(`读不到《${name}》`, { error: true });
        idx.clear();
        if (remember && S.chatId != null) { const m = lsGet(LS_BOOK, {}); m[S.chatId] = name; lsSet(LS_BOOK, m); }
        renderAll();
        countBookTokens();
    }

    // ---------- tokens（异步、缓存） ----------
    async function tokens(text) {
        if (!text) return 0;
        const k = hash(text);
        if (tokCache.has(k)) return tokCache.get(k);
        const n = await ctx().getTokenCountAsync(text);
        tokCache.set(k, n);
        return n;
    }
    let tokGen = 0;
    async function countBookTokens() {
        const gen = ++tokGen;
        if (!S.data) return;
        const text = Object.values(S.data.entries).map((e) => e.content || '').join('\n');
        try {
            const n = await tokens(text);
            if (gen !== tokGen || dead) return;
            S.bookTok = n;
            renderTop();
        } catch (e) { console.warn('[写字台] 算 tokens 失败', e); }
    }
    let bookTokTimer = null;
    const recountSoon = () => { cancel(bookTokTimer); bookTokTimer = later(countBookTokens, 1500); };

    // ---------- 数据视图 ----------
    const entries = () => (S.data ? Object.values(S.data.entries) : []);
    function searchText(e) {
        const k = String(e.uid);
        let s = idx.get(k);
        if (s == null) {
            s = [e.comment, keysOf(e).join(' '), (e.keysecondary || []).join(' '), e.content].join('\n').toLowerCase();
            idx.set(k, s);
        }
        return s;
    }
    const usedKey = (book, uid) => `${book}\u0001${uid}`;
    function usedSet() { return new Set(S.used.map((u) => usedKey(u.world, u.uid))); }
    function visible() {
        let list = entries();
        if (S.filter === 'on') list = list.filter((e) => !e.disable);
        else if (S.filter === 'used') { const u = usedSet(); list = list.filter((e) => u.has(usedKey(S.book, e.uid))); }
        const q = S.q.trim().toLowerCase();
        if (q) { const words = q.split(/\s+/); list = list.filter((e) => { const s = searchText(e); return words.every((w) => s.includes(w)); }); }
        const m = S.sort === 'recent' ? lsGet(LS_MTIME, {}) : null;
        const byOrder = (a, b) => (b.constant - a.constant) || ((b.order ?? 100) - (a.order ?? 100)) || (a.uid - b.uid);
        const sorters = {
            order: byOrder,
            title: (a, b) => String(a.comment || '￿').localeCompare(String(b.comment || '￿'), 'zh') || byOrder(a, b),
            chars: (a, b) => wordCount(b.content) - wordCount(a.content) || byOrder(a, b),
            recent: (a, b) => (m[`${S.book}|${b.uid}`] || 0) - (m[`${S.book}|${a.uid}`] || 0) || byOrder(a, b),
        };
        return list.sort(sorters[S.sort] || byOrder);
    }
    function health() {
        const out = [];
        const titles = new Map();
        for (const e of entries()) {
            if (!e.disable && !e.constant && !e.vectorized && !keysOf(e).length) out.push({ uid: e.uid, text: '开着、要靠关键词触发，却一个关键词都没有' });
            if (!String(e.content || '').trim()) out.push({ uid: e.uid, text: '正文是空的' });
            const t = String(e.comment || '').trim();
            if (t) { if (!titles.has(t)) titles.set(t, []); titles.get(t).push(e.uid); }
        }
        for (const [, uids] of titles) if (uids.length > 1) for (const u of uids) out.push({ uid: u, text: `标题和另外 ${uids.length - 1} 条重复` });
        return out;
    }

    // ---------- 画 ----------
    function renderAll() { renderTop(); renderList(); }
    function renderTop() {
        if (dead) return;
        const act = S.active.find((a) => a.name === S.book);
        $('.dk-lr-bookname').textContent = S.book ? `《${S.book}》` : '还没选世界书';
        $('.dk-lr-bookact').textContent = S.active.length ? `这个聊天启用了 ${S.active.length} 本` : '这个聊天没启用';
        $('.dk-lr-book').title = act ? `来源：${act.src.join('、')}` : (S.book ? '这本没在这个聊天里启用，改了也不会发给 AI' : '');
        const list = entries();
        const chars = list.reduce((a, e) => a + wordCount(e.content), 0);
        $('.dk-lr-stats').innerHTML = S.book ? `${esc(list.length)} 条 · ${wan(chars)}字 · ${S.bookTok == null ? '<span class="dk-lr-dim">正在算 tokens…</span>' : `约 ${wan(S.bookTok)} tokens`}${act ? '' : ' · <span class="dk-lr-warn">没启用</span>'}` : '';
        const h = health();
        const hb = $('.dk-lr-health');
        hb.hidden = !h.length;
        if (h.length) {
            hb.innerHTML = `<button type="button" class="dk-lr-healthbtn" data-act="health" aria-expanded="${S.health}"><span class="dk-lr-mark" aria-hidden="true">!</span>${h.length} 处要注意<span class="dk-lr-caret" aria-hidden="true"></span></button>`
                + (S.health ? `<div class="dk-lr-healthlist">${h.map((x) => `<button type="button" class="dk-lr-hitem" data-act="goto" data-uid="${x.uid}"><b>${esc(title(S.data.entries[x.uid]))}</b><span>${esc(x.text)}</span></button>`).join('')}</div>` : '');
        }
        const u = usedSet();
        const usedHere = list.filter((e) => u.has(usedKey(S.book, e.uid)));
        const on = list.filter((e) => !e.disable).length;
        $('.dk-lr-chips').innerHTML = [['all', '全部', list.length], ['on', '已开', on], ['used', '上一轮用到', usedHere.length]]
            .map(([k, n, c]) => `<button type="button" class="dk-lr-chip${S.filter === k ? ' is-on' : ''}" data-act="filter" data-v="${k}" role="tab" aria-selected="${S.filter === k}">${n} ${c}</button>`).join('');
        const un = $('.dk-lr-usednote');
        un.hidden = S.filter !== 'used';
        if (S.filter === 'used') {
            const other = S.used.length - usedHere.length;
            if (!S.used.length) un.textContent = '还没有记录。让 AI 回一次，这里会列出那一轮发出去的条目';
            else {
                const by = {};
                for (const x of S.used) if (x.world !== S.book) by[x.world] = (by[x.world] || 0) + 1;
                const others = Object.entries(by).map(([w, n]) => `《${w}》${n} 条`).join('、');
                un.textContent = (usedHere.length ? `这 ${usedHere.length} 条${S.usedTok == null ? '' : `约 ${num(S.usedTok.here)} tokens`}` : '这本上一轮没用到')
                    + (other > 0 ? ` · 别的书：${others}` : '');
            }
        }
    }
    function rowHtml(e, u) {
        const t = trigOf(e);
        const keys = keysOf(e);
        const sub = keys.length ? keys.join(' · ') : String(e.content || '').replace(/\s+/g, ' ').slice(0, 60);
        const used = u.has(usedKey(S.book, e.uid));
        return `<div class="dk-lr-row${e.disable ? ' is-off' : ''}" data-uid="${e.uid}" role="listitem">
            <button type="button" class="dk-lr-dot" data-act="toggle" aria-pressed="${!e.disable}" aria-label="${e.disable ? '打开这条' : '关掉这条'}"></button>
            <div class="dk-lr-rowmain" data-act="open" role="button" tabindex="0" aria-expanded="false">
                <span class="dk-lr-l1"><span class="dk-lr-ttl">${esc(title(e))}</span><span class="dk-lr-trig" data-t="${t}">${TRIG_LABEL[t]}</span>${used ? '<span class="dk-lr-usedmark" title="上一轮用到">用过</span>' : ''}<span class="dk-lr-wc">${wan(wordCount(e.content))}字</span></span>
                <span class="dk-lr-l2">${esc(sub) || '<i>（空）</i>'}</span>
            </div>
        </div>`;
    }
    let editorNode = null;
    function renderList() {
        if (dead) return;
        if (!S.book) {
            $list.innerHTML = `<div class="dk-lr-empty"><p>这个聊天还没启用世界书。</p><p>点上面的书名，挑一本来看或改。</p></div>`;
            return;
        }
        const vis = visible();
        const u = usedSet();
        if (S.open != null && !vis.some((e) => String(e.uid) === String(S.open)) && S.data?.entries[S.open]) vis.unshift(S.data.entries[S.open]);
        if (!vis.length) {
            $list.innerHTML = `<div class="dk-lr-empty">${S.q ? '没搜到。换个词试试' : S.filter === 'used' ? '上一轮没用到这本里的条目' : '这本还是空的，点下面「＋ 新条目」'}</div>`;
            return;
        }
        $list.innerHTML = vis.map((e) => (String(e.uid) === String(S.open) ? '<div class="dk-lr-edslot"></div>' : rowHtml(e, u))).join('');
        const slot = $list.querySelector('.dk-lr-edslot');
        if (slot) {
            if (!editorNode || editorNode.dataset.uid !== String(S.open)) editorNode = buildEditor(S.data.entries[S.open]);
            slot.replaceWith(editorNode);
        } else editorNode = null;
    }

    // ---------- 编辑器 ----------
    function tagsHtml(f, arr) {
        return `<div class="dk-lr-tags" data-f="${f}">${(arr || []).map((k, i) => `<span class="dk-lr-tag">${esc(k)}<button type="button" data-act="untag" data-f="${f}" data-i="${i}" aria-label="删掉 ${esc(k)}">×</button></span>`).join('')}<input type="text" class="dk-lr-taginput" data-tagfor="${f}" placeholder="${f === 'key' ? '加关键词，回车' : '加次关键词，回车'}" enterkeyhint="done"></div>`;
    }
    function moreHtml(e) {
        return MORE.filter((m) => !m.show || m.show(e)).map((m) => {
            let ctl = '';
            const v = e[m.f];
            if (m.type === 'tags') ctl = tagsHtml(m.f, e[m.f]);
            else if (m.type === 'select') ctl = `<select class="dk-lr-in" data-f="${m.f}" data-num="1">${m.opts.map(([k, l]) => `<option value="${k}"${Number(v ?? 0) === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
            else if (m.type === 'num') ctl = `<input class="dk-lr-in" type="number" inputmode="numeric" data-f="${m.f}" data-num="1"${m.nullable ? ' data-null="1" placeholder="跟总设置"' : ''}${m.min != null ? ` min="${m.min}"` : ''}${m.max != null ? ` max="${m.max}"` : ''} value="${v == null ? '' : esc(v)}">`;
            else ctl = `<input class="dk-lr-in" type="text" data-f="${m.f}" value="${esc(v ?? '')}">`;
            return `<div class="dk-lr-field"><div class="dk-lr-fname">${esc(m.name)}</div>${ctl}<div class="dk-lr-tip">${esc(m.tip)}</div></div>`;
        }).join('');
    }
    function buildEditor(e) {
        const n = document.createElement('div');
        n.className = 'dk-lr-ed';
        n.dataset.uid = String(e.uid);
        n.setAttribute('role', 'listitem');
        const t = trigOf(e);
        n.innerHTML = `
            <div class="dk-lr-edhead">
                <button type="button" class="dk-lr-dot" data-act="toggle" aria-pressed="${!e.disable}" aria-label="${e.disable ? '打开这条' : '关掉这条'}"></button>
                <input type="text" class="dk-lr-title" data-f="comment" value="${esc(e.comment || '')}" placeholder="标题（只给你看，不发给 AI）" aria-label="标题">
                <button type="button" class="dk-lr-link" data-act="close">收起</button>
            </div>
            <div class="dk-lr-field"><div class="dk-lr-fname">关键词<span class="dk-lr-tip-in">写到这些字时带上这条</span></div>${tagsHtml('key', e.key)}</div>
            <div class="dk-lr-field"><div class="dk-lr-fname">内容<span class="dk-lr-tip-in dk-lr-meta"></span><button type="button" class="dk-max fa-solid fa-maximize" data-maxsel=".dk-lr-ed[data-uid=&quot;${esc(String(e.uid))}&quot;] .dk-lr-content" title="放大编辑" aria-label="放大编辑"></button></div><textarea class="dk-lr-content" data-f="content" rows="4" aria-label="内容">${esc(e.content || '')}</textarea></div>
            <div class="dk-lr-field dk-lr-when"><div class="dk-lr-fname">什么时候用</div>
                <div class="dk-lr-seg" role="radiogroup" aria-label="什么时候用">${TRIG.map(([k, l]) => `<button type="button" role="radio" data-act="trig" data-v="${k}" aria-checked="${t === k}" class="${t === k ? 'is-on' : ''}">${l}</button>`).join('')}</div>
                <div class="dk-lr-tip dk-lr-trigtip">${esc(t === 'vector' ? '现在是「向量」触发（酒馆的高级设置），点上面三个之一会改掉它' : TRIG.find((x) => x[0] === t)[2])}</div>
            </div>
            <details class="dk-lr-more"${S.moreOpen ? ' open' : ''}><summary>更多：次关键词、放在哪、顺序、几率…</summary><div class="dk-lr-morebody">${moreHtml(e)}</div></details>
            <div class="dk-lr-edfoot">
                <button type="button" class="dk-lr-btn" data-act="dup">复制</button>
                <button type="button" class="dk-lr-btn" data-act="del">删除</button>
                <button type="button" class="dk-lr-link" data-act="openst">在酒馆里完整打开</button>
                <span class="dk-lr-sp"></span>
            </div>
            <div class="dk-lr-confirm" hidden></div>
            <button type="button" class="dk-lr-status" data-act="retry" data-s="">改的是《${esc(S.book)}》</button>`;
        const ta = n.querySelector('.dk-lr-content');
        requestAnimationFrame(() => autosize(ta));
        setStatus(S.book, status.get(S.book) || '');
        updateMeta(n, e);
        return n;
    }
    function autosize(ta) {
        if (!ta) return;
        ta.style.height = 'auto';
        ta.style.height = `${Math.min(ta.scrollHeight + 2, Math.max(240, window.innerHeight * 0.6))}px`;
    }
    let metaTimer = null;
    function updateMeta(n, e) {
        const m = n.querySelector('.dk-lr-meta');
        if (!m) return;
        const wc = wordCount(e.content);
        m.textContent = `${num(wc)} 字`;
        cancel(metaTimer);
        metaTimer = later(async () => {
            const content = e.content || '';
            const tk = await tokens(content).catch(() => null);
            if (tk != null && m.isConnected) m.textContent = `${num(wordCount(content))} 字 · 约 ${num(tk)} tokens`;
        }, 400);
    }
    function refreshEditorBits() {
        const n = editorNode; if (!n) return;
        const e = S.data?.entries?.[n.dataset.uid]; if (!e) return;
        const t = trigOf(e);
        const dot = n.querySelector('.dk-lr-dot');
        dot.setAttribute('aria-pressed', String(!e.disable));
        dot.setAttribute('aria-label', e.disable ? '打开这条' : '关掉这条');
        n.classList.toggle('is-off', !!e.disable);
        n.querySelectorAll('.dk-lr-seg button').forEach((b) => { const on = b.dataset.v === t; b.classList.toggle('is-on', on); b.setAttribute('aria-checked', String(on)); });
        const tip = TRIG.find((x) => x[0] === t);
        n.querySelector('.dk-lr-trigtip').textContent = tip ? tip[2] : '';
    }
    // 只把展开的那一行换成编辑器（和换回去），不重画整张列表：条目上百条时整张重画要好几百毫秒
    function swapOpen(key) {
        if (!$list.querySelector('.dk-lr-row, .dk-lr-ed')) return false;
        const u = usedSet();
        if (editorNode?.isConnected) {
            const e = S.data?.entries?.[editorNode.dataset.uid];
            if (e) { const t = document.createElement('div'); t.innerHTML = rowHtml(e, u); editorNode.replaceWith(t.firstElementChild); } else editorNode.remove();
        }
        editorNode = null;
        if (key == null) return true;
        const row = $list.querySelector(`.dk-lr-row[data-uid="${key}"]`);
        if (!row || !S.data?.entries?.[key]) return false;
        editorNode = buildEditor(S.data.entries[key]);
        row.replaceWith(editorNode);
        return true;
    }
    function syncEditorFields() {
        const n = editorNode; if (!n) return;
        const e = S.data?.entries?.[n.dataset.uid]; if (!e) return;
        const act = document.activeElement;
        n.querySelectorAll('[data-f]').forEach((x) => {
            if (x === act || x.classList.contains('dk-lr-tags')) return;
            const v = e[x.dataset.f];
            const str = v == null ? '' : String(v);
            if (x.value !== str) { x.value = str; if (x.tagName === 'TEXTAREA') autosize(x); }
        });
        n.querySelectorAll('.dk-lr-tags').forEach((box) => { if (!box.contains(act)) rerenderTags(box.dataset.f, false); });
        refreshEditorBits();
    }
    async function openEntry(uid, { scroll = true, focus = false } = {}) {
        const key = uid == null ? null : String(uid);
        if (S.book && key != null) {
            // 展开时把这一条重新读一次，拿到酒馆那边可能改过、还没存的
            const fresh = await loadFresh(S.book);
            const fe = fresh?.entries?.[key];
            if (fe && S.data?.entries) {
                const p = pending.get(S.book)?.get(key);
                S.data.entries[key] = p ? Object.assign(fe, p) : fe;
                idx.delete(key);
            }
        }
        S.open = key;
        if (!swapOpen(key)) { editorNode = null; renderAll(); } else renderTop();
        if (S.open != null && editorNode) {
            if (scroll) editorNode.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            if (focus) editorNode.querySelector('.dk-lr-title')?.focus();
        }
    }
    function addTags(f, raw, focus = true) {
        const uid = editorNode?.dataset.uid; if (uid == null) return;
        const e = S.data.entries[uid];
        const parts = String(raw).split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean);
        if (!parts.length) return;
        const cur = Array.isArray(e[f]) ? [...e[f]] : [];
        for (const p of parts) if (!cur.includes(p)) cur.push(p);
        setField(uid, { [f]: cur });
        rerenderTags(f, focus);
    }
    function rerenderTags(f, focus = true) {
        const box = editorNode?.querySelector(`.dk-lr-tags[data-f="${f}"]`); if (!box) return;
        const e = S.data.entries[editorNode.dataset.uid];
        const tmp = document.createElement('div');
        tmp.innerHTML = tagsHtml(f, e[f]);
        box.replaceWith(tmp.firstElementChild);
        if (focus) editorNode.querySelector(`.dk-lr-taginput[data-tagfor="${f}"]`)?.focus();
    }

    // ---------- 条目操作 ----------
    async function newEntry() {
        if (!S.book) { note('先在上面挑一本书'); return; }
        await flush(S.book);
        try {
            const fresh = await loadFresh(S.book);
            if (!fresh) throw new Error('读不到这本书');
            let uid = WI.getFreeWorldEntryUid?.(fresh);
            if (!Number.isInteger(uid)) { uid = 0; while (fresh.entries[uid]) uid++; }
            const tpl = WI.newWorldInfoEntryTemplate || FALLBACK_TEMPLATE;
            fresh.entries[uid] = { uid, ...structuredClone(tpl) };
            await dailyBackup(S.book, fresh);
            await writeBook(S.book, fresh, (d) => !!d.entries?.[uid]);
            touch(S.book, [uid]);
            adoptModel(fresh);
            S.filter = 'all'; S.q = ''; $('.dk-lr-q').value = ''; S.open = null; editorNode = null; renderAll();
            await openEntry(uid, { focus: true });
        } catch (err) { note(`新条目没建成：${err.message || err}`, { error: true }); }
    }
    async function dupEntry(uid) {
        const book = S.book;
        await flush(book);
        try {
            const fresh = await loadFresh(book);
            if (!fresh?.entries[uid]) throw new Error('这条已经不在了');
            let n;
            if (WI.duplicateWorldInfoEntry) n = WI.duplicateWorldInfoEntry(fresh, Number(uid));
            if (!n) {
                let id = 0; while (fresh.entries[id]) id++;
                n = { ...structuredClone(fresh.entries[uid]), uid: id };
                fresh.entries[id] = n;
            }
            n.comment = `${String(fresh.entries[uid].comment || '').trim() || '没有标题'}（副本）`;
            await writeBook(book, fresh, (d) => !!d.entries?.[n.uid]);
            touch(book, [n.uid]);
            adoptModel(fresh);
            S.open = null; editorNode = null; renderAll();
            await openEntry(n.uid, { focus: true });
            note(`已复制，新的叫「${n.comment}」`);
        } catch (err) { note(`没复制成：${err.message || err}`, { error: true }); }
    }
    function askDelete(uid) {
        const box = editorNode?.querySelector('.dk-lr-confirm'); if (!box) return;
        const e = S.data.entries[uid];
        box.hidden = false;
        box.innerHTML = `<span>删掉「${esc(title(e))}」？删之前会自动备份整本书。</span><span class="dk-lr-confirmbtns"><button type="button" class="dk-lr-btn dk-lr-danger" data-act="delyes">删掉</button><button type="button" class="dk-lr-btn" data-act="delno">算了</button></span>`;
        box.querySelector('[data-act="delno"]').focus();
    }
    async function delEntry(uid) {
        const book = S.book;
        pending.get(book)?.delete(String(uid));
        await flush(book);
        try {
            const fresh = await loadFresh(book);
            if (!fresh?.entries[uid]) throw new Error('这条已经不在了');
            const removed = structuredClone(fresh.entries[uid]);
            const origIdx = Array.isArray(fresh.originalData?.entries) ? fresh.originalData.entries.findIndex((x) => x.uid == uid) : -1; // eslint-disable-line eqeqeq
            const removedOrig = origIdx >= 0 ? structuredClone(fresh.originalData.entries[origIdx]) : null;
            try { await backup(book, fresh, `删除「${title(removed)}」之前`); } catch (e) { throw new Error(`备份没存上（${e.message || e}），先不删`); }
            delete fresh.entries[uid];
            WI.deleteWIOriginalDataValue?.(fresh, uid);
            await writeBook(book, fresh, (d) => !d.entries?.[uid]);
            adoptModel(fresh);
            S.open = null; editorNode = null;
            renderAll(); recountSoon();
            undo = { kind: 'del', book, uid, removed, removedOrig };
            note(`已删掉「${title(removed)}」`, { action: '撤销', onAction: undoDelete });
        } catch (err) { note(`没删成：${err.message || err}`, { error: true }); }
    }
    async function undoDelete() {
        const u = undo; if (!u || u.kind !== 'del') return;
        undo = null;
        try {
            const fresh = await loadFresh(u.book);
            if (!fresh) throw new Error('读不到这本书');
            if (fresh.entries[u.uid]) throw new Error('这个位置已经有别的条目了，去「查看备份」里恢复');
            fresh.entries[u.uid] = u.removed;
            if (u.removedOrig && Array.isArray(fresh.originalData?.entries)) fresh.originalData.entries.push(u.removedOrig);
            await writeBook(u.book, fresh, (d) => !!d.entries?.[u.uid]);
            if (u.book === S.book) { adoptModel(fresh); renderAll(); recountSoon(); }
            note('已恢复这一条');
        } catch (err) { note(`撤销没成：${err.message || err}`, { error: true }); }
    }
    function openInST(book = S.book) {
        try {
            if (!book) document.getElementById('WIDrawerIcon')?.click();   // 没选书也打开酒馆的世界书面板
            else if (WI.openWorldInfoEditor) WI.openWorldInfoEditor(book);
            else document.getElementById('WIDrawerIcon')?.click();
        } catch (e) { note('没打开酒馆的世界书面板', { error: true }); }
    }

    // ---------- 查找替换 ----------
    function openFR() {
        closePops();
        fr = fr || { find: '', repl: '', scope: 'book', fields: { comment: true, key: true, content: true }, cs: false, hits: [] };
        S.sheet = 'fr';
        const sh = $('.dk-lr-sheet');
        sh.hidden = false;
        sh.innerHTML = `
            <div class="dk-lr-shhead"><b>查找替换</b><span class="dk-lr-sp"></span><button type="button" class="dk-lr-btn" data-act="sheetclose">关掉</button></div>
            <div class="dk-lr-shbody">
                <label class="dk-lr-field"><span class="dk-lr-fname">查找</span><input type="text" class="dk-lr-in" data-fr="find" value="${esc(fr.find)}" placeholder="要找的字"></label>
                <label class="dk-lr-field"><span class="dk-lr-fname">替换为</span><input type="text" class="dk-lr-in" data-fr="repl" value="${esc(fr.repl)}" placeholder="空着 = 删掉找到的字"></label>
                <div class="dk-lr-field"><div class="dk-lr-fname">范围</div>
                    <div class="dk-lr-seg" role="radiogroup">
                        <button type="button" role="radio" data-act="frscope" data-v="book" class="${fr.scope === 'book' ? 'is-on' : ''}" aria-checked="${fr.scope === 'book'}">当前这本</button>
                        <button type="button" role="radio" data-act="frscope" data-v="active" class="${fr.scope === 'active' ? 'is-on' : ''}" aria-checked="${fr.scope === 'active'}">这个聊天启用的 ${S.active.length} 本</button>
                    </div></div>
                <div class="dk-lr-field"><div class="dk-lr-fname">查哪里</div>
                    <div class="dk-lr-checks">${Object.entries({ comment: '标题', key: '关键词', content: '正文' }).map(([k, l]) => `<label class="dk-lr-check"><input type="checkbox" data-frf="${k}"${fr.fields[k] ? ' checked' : ''}><span>${l}</span></label>`).join('')}
                    <label class="dk-lr-check"><input type="checkbox" data-frcs="1"${fr.cs ? ' checked' : ''}><span>区分大小写</span></label></div></div>
                <div class="dk-lr-frsum"></div>
                <div class="dk-lr-frlist"></div>
            </div>
            <div class="dk-lr-shfoot"><button type="button" class="dk-lr-btn dk-lr-pri" data-act="frapply" disabled>替换选中的 0 处</button></div>`;
        sh.querySelector('[data-fr="find"]').focus();
        runFR();
    }
    let frTimer = null;
    const runFRSoon = () => { cancel(frTimer); frTimer = later(runFR, 250); };
    async function frBooks() {
        const names = fr.scope === 'book' ? (S.book ? [S.book] : []) : S.active.map((a) => a.name);
        const out = [];
        for (const n of names) {
            const d = n === S.book && S.data ? S.data : await loadFresh(n);
            if (d) out.push([n, d]);
        }
        return out;
    }
    async function runFR() {
        if (!fr || S.sheet !== 'fr') return;
        const gen = (fr.gen = (fr.gen || 0) + 1);
        fr.hits = [];
        if (fr.find) {
            await flushAll();
            const books = await frBooks();
            if (gen !== fr.gen) return;
            const re = new RegExp(reEsc(fr.find), fr.cs ? 'gu' : 'giu');
            let id = 0;
            for (const [book, d] of books) {
                for (const e of Object.values(d.entries)) {
                    const scan = (field, ki, text) => {
                        re.lastIndex = 0;
                        let m;
                        while ((m = re.exec(text))) {
                            fr.hits.push({ id: id++, book, uid: e.uid, ttl: title(e), field, ki, text, pos: m.index, len: m[0].length, on: true });
                            if (!m[0].length) re.lastIndex++;
                        }
                    };
                    if (fr.fields.comment) scan('comment', -1, String(e.comment || ''));
                    if (fr.fields.key) {
                        (e.key || []).forEach((k, i) => scan('key', i, String(k)));
                        (e.keysecondary || []).forEach((k, i) => scan('keysecondary', i, String(k)));
                    }
                    if (fr.fields.content) scan('content', -1, String(e.content || ''));
                }
            }
        }
        renderFR();
    }
    function renderFR() {
        const sh = $('.dk-lr-sheet'); if (!fr || S.sheet !== 'fr') return;
        const hits = fr.hits;
        const sel = hits.filter((h) => h.on).length;
        const entriesN = new Set(hits.map((h) => `${h.book}|${h.uid}`)).size;
        sh.querySelector('.dk-lr-frsum').innerHTML = !fr.find ? '<span class="dk-lr-dim">输入要找的字，下面会一处一处列出来，勾上的才会换</span>'
            : !hits.length ? '没找到'
                : `找到 ${num(hits.length)} 处，在 ${entriesN} 条里 <span class="dk-lr-sp"></span><button type="button" class="dk-lr-link" data-act="frall">全选</button><button type="button" class="dk-lr-link" data-act="frnone">全不选</button>`;
        const CAP = 1500;
        const ctxLen = 18;
        const clip = (s) => s.replace(/\s+/g, ' ');
        sh.querySelector('.dk-lr-frlist').innerHTML = hits.slice(0, CAP).map((h) => {
            const a = Math.max(0, h.pos - ctxLen), b = Math.min(h.text.length, h.pos + h.len + ctxLen);
            const pre = (a > 0 ? '…' : '') + clip(h.text.slice(a, h.pos));
            const post = clip(h.text.slice(h.pos + h.len, b)) + (b < h.text.length ? '…' : '');
            return `<label class="dk-lr-hit"><input type="checkbox" data-hit="${h.id}"${h.on ? ' checked' : ''}><span class="dk-lr-hitbody"><span class="dk-lr-hitmeta">${fr.scope === 'active' ? `《${esc(h.book)}》 · ` : ''}${esc(h.ttl)} · ${FIELD_NAME[h.field]}</span><span class="dk-lr-hittext">${esc(pre)}<del>${esc(h.text.slice(h.pos, h.pos + h.len))}</del>${fr.repl ? `<ins>${esc(fr.repl)}</ins>` : ''}${esc(post)}</span></span></label>`;
        }).join('') + (hits.length > CAP ? `<div class="dk-lr-dim dk-lr-pad">还有 ${num(hits.length - CAP)} 处没列出来，替换时会一起换（按勾选状态，默认都勾）</div>` : '');
        const btn = sh.querySelector('[data-act="frapply"]');
        btn.textContent = `替换选中的 ${num(sel)} 处`;
        btn.disabled = !sel || fr.repl === fr.find;
    }
    async function applyFR() {
        const sel = fr.hits.filter((h) => h.on);
        if (!sel.length) return;
        const btn = $('.dk-lr-sheet [data-act="frapply"]'); if (btn) { btn.disabled = true; btn.textContent = '正在替换…'; }
        await flushAll();
        const byBook = new Map();
        for (const h of sel) { if (!byBook.has(h.book)) byBook.set(h.book, []); byBook.get(h.book).push(h); }
        const changes = []; let done = 0; let skipped = 0; const failed = [];
        for (const [book, hs] of byBook) {
            try {
                const fresh = await loadFresh(book);
                if (!fresh) throw new Error('读不到这本书');
                // 按 条目+字段（关键词按第几个）分组，从后往前换，位置才不会乱
                const groups = new Map();
                for (const h of hs) { const k = `${h.uid}|${h.field}|${h.ki}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(h); }
                const touched = new Map(); // uid|field → before
                const work = structuredClone(fresh);
                let n = 0;
                for (const [, g] of groups) {
                    const { uid, field, ki } = g[0];
                    const e = work.entries[uid];
                    if (!e) { skipped += g.length; continue; }
                    const cur = ki >= 0 ? String(e[field]?.[ki] ?? '') : String(e[field] ?? '');
                    if (cur !== g[0].text) { skipped += g.length; continue; } // 找完以后这里又被改过，不动
                    let s = cur;
                    for (const h of [...g].sort((x, y) => y.pos - x.pos)) { s = s.slice(0, h.pos) + fr.repl + s.slice(h.pos + h.len); n++; }
                    const tk = `${uid}|${field}`;
                    if (!touched.has(tk)) touched.set(tk, structuredClone(e[field]));
                    if (ki >= 0) { const arr = [...e[field]]; arr[ki] = s; e[field] = arr; } else e[field] = s;
                }
                if (!touched.size) continue;
                for (const [tk] of touched) {
                    const [uid, field] = tk.split('|');
                    const e = work.entries[uid];
                    if (Array.isArray(e[field])) e[field] = e[field].filter((k) => String(k).trim()); // 换成空的关键词去掉
                }
                try { await backup(book, fresh, `查找替换之前：「${fr.find}」→「${fr.repl}」`); } catch (e) { throw new Error(`备份没存上（${e.message || e}），这本先不换`); }
                const out = fresh;
                for (const [tk, before] of touched) {
                    const [uid, field] = tk.split('|');
                    applyFields(out, uid, { [field]: work.entries[uid][field] });
                    changes.push({ book, uid, field, before, after: structuredClone(work.entries[uid][field]) });
                }
                await writeBook(book, out);
                touch(book, [...new Set([...touched.keys()].map((k) => k.split('|')[0]))]);
                if (book === S.book) adoptModel(out);
                done += n;
            } catch (err) { failed.push(`《${book}》：${err.message || err}`); }
        }
        renderAll(); recountSoon();
        await runFR();
        if (failed.length) note(`有的没换成——${failed.join('；')}`, { error: true });
        if (done) {
            undo = { kind: 'fr', changes };
            note(`已替换 ${num(done)} 处${skipped ? `（${skipped} 处刚被改过，没动）` : ''}`, { action: '撤销', onAction: undoFR });
        } else if (!failed.length) note(skipped ? '找到的地方刚被改过，没动。重新查一次再换' : '没有要换的');
    }
    async function undoFR() {
        const u = undo; if (!u || u.kind !== 'fr') return;
        undo = null;
        await flushAll();
        const byBook = new Map();
        for (const c of u.changes) { if (!byBook.has(c.book)) byBook.set(c.book, []); byBook.get(c.book).push(c); }
        let back = 0; let conflict = 0; const failed = [];
        for (const [book, cs] of byBook) {
            try {
                const fresh = await loadFresh(book);
                if (!fresh) throw new Error('读不到这本书');
                const pre = structuredClone(fresh);
                let n = 0;
                for (const c of cs) {
                    const e = fresh.entries[c.uid];
                    if (!e || !same(e[c.field], c.after)) { conflict++; continue; } // 替换以后又改过，不动
                    applyFields(fresh, c.uid, { [c.field]: structuredClone(c.before) });
                    n++;
                }
                if (!n) continue;
                try { await backup(book, pre, '撤销替换之前'); } catch { /* 撤销本身就是回到旧的，备份失败不拦 */ }
                await writeBook(book, fresh);
                if (book === S.book) adoptModel(fresh);
                back += n;
            } catch (err) { failed.push(`《${book}》：${err.message || err}`); }
        }
        renderAll(); recountSoon();
        if (S.sheet === 'fr') await runFR();
        if (failed.length) note(`撤销没全成——${failed.join('；')}`, { error: true });
        else note(`已撤销${conflict ? `（${conflict} 个地方替换后又改过，没动）` : ''}`);
        void back;
    }

    // ---------- 备份列表 ----------
    async function openBackups() {
        closePops();
        S.sheet = 'bk';
        const sh = $('.dk-lr-sheet');
        sh.hidden = false;
        sh.innerHTML = `<div class="dk-lr-shhead"><b>备份</b><span class="dk-lr-sp"></span><button type="button" class="dk-lr-btn" data-act="sheetclose">关掉</button></div>
            <div class="dk-lr-shbody"><p class="dk-lr-tip">存在这个浏览器里，不占酒馆的世界书列表。批量替换前、删条目前、每本书每天第一次改之前会自动存一份，每本最多留 ${BK_MAX} 份。</p>
            ${S.book ? `<button type="button" class="dk-lr-btn" data-act="bknow">现在给《${esc(S.book)}》存一份</button>` : ''}
            <div class="dk-lr-bklist"><span class="dk-lr-dim">读取中…</span></div></div>`;
        await renderBackups();
    }
    async function renderBackups() {
        const box = $('.dk-lr-sheet .dk-lr-bklist'); if (!box) return;
        let all;
        try { all = await bkList(); } catch (e) { box.innerHTML = `<p class="dk-lr-warn">读不了备份：${esc(e.message || e)}</p>`; return; }
        if (!all.length) { box.innerHTML = '<p class="dk-lr-dim">还没有备份。</p>'; return; }
        const by = new Map();
        for (const m of all) { if (!by.has(m.book)) by.set(m.book, []); by.get(m.book).push(m); }
        const books = [...by.keys()].sort((a, b) => (b === S.book) - (a === S.book));
        box.innerHTML = books.map((b) => `<div class="dk-lr-bkbook"><div class="dk-lr-bkname">《${esc(b)}》<span class="dk-lr-dim">${by.get(b).length} 份</span></div>${by.get(b).map((m) => `
            <div class="dk-lr-bk" data-id="${m.id}"><div class="dk-lr-bkinfo"><span class="dk-lr-bktime">${when(m.time)}</span><span class="dk-lr-bkwhy">${esc(m.reason)}</span><span class="dk-lr-dim">${m.count} 条 · ${wan(m.chars || 0)}字</span></div>
            <button type="button" class="dk-lr-btn" data-act="bkask" data-id="${m.id}">恢复成这一份</button></div>`).join('')}</div>`).join('');
    }
    function askRestore(id) {
        const row = $(`.dk-lr-sheet .dk-lr-bk[data-id="${id}"]`); if (!row) return;
        $('.dk-lr-sheet .dk-lr-bkconfirm')?.remove();
        const t = row.querySelector('.dk-lr-bktime').textContent;
        const box = document.createElement('div');
        box.className = 'dk-lr-confirm dk-lr-bkconfirm';
        box.innerHTML = `<span>整本换回 ${esc(t)} 那份？换之前会先把现在的存一份备份。</span><span class="dk-lr-confirmbtns"><button type="button" class="dk-lr-btn dk-lr-danger" data-act="bkyes" data-id="${id}">确定恢复</button><button type="button" class="dk-lr-btn" data-act="bkno">算了</button></span>`;
        row.after(box);
        box.querySelector('[data-act="bkno"]').focus();
    }
    async function restore(id) {
        try {
            const list = await bkList();
            const m = list.find((x) => x.id === id);
            const data = await bkData(id);
            if (!m || !data) throw new Error('这份备份读不到了');
            const book = m.book;
            pending.delete(book);
            await (chains.get(book) || Promise.resolve());
            const cur = (WI.world_names || []).includes(book) ? await loadFresh(book) : null;
            if (cur) { try { await backup(book, cur, `恢复 ${when(m.time)} 那份之前`); } catch (e) { throw new Error(`现在这份没备份上（${e.message || e}），先不恢复`); } }
            await writeBook(book, data);
            if (!(WI.world_names || []).includes(book)) await ctx().updateWorldInfoList?.();
            if (book === S.book) { adoptModel(structuredClone(data)); S.open = null; editorNode = null; renderAll(); recountSoon(); }
            await refreshContext();
            note(`《${book}》已换回 ${when(m.time)} 那份`);
            await renderBackups();
        } catch (err) { note(`没恢复成：${err.message || err}`, { error: true }); }
    }

    // ---------- 书菜单 ----------
    function renderMenu() {
        S.active = activeBooks();
        S.all = [...(WI.world_names || [])];
        const actNames = new Set(S.active.map((a) => a.name));
        const others = S.all.filter((n) => !actNames.has(n)).sort((a, b) => a.localeCompare(b, 'zh'));
        const item = (n, src) => `<button type="button" role="option" class="dk-lr-mitem${n === S.book ? ' is-on' : ''}" aria-selected="${n === S.book}" data-act="pick" data-book="${esc(n)}"><span class="dk-lr-mname">${esc(n)}</span>${src ? `<span class="dk-lr-msrc">${esc(src)}</span>` : ''}</button>`;
        $('.dk-lr-menu').innerHTML = (S.active.length ? `<div class="dk-lr-mhead">这个聊天启用的</div>${S.active.map((a) => item(a.name, a.src.join('、'))).join('')}` : '<div class="dk-lr-mhead">这个聊天没启用世界书</div>')
            + (others.length ? `<div class="dk-lr-mhead">其他书（没启用，改了也不会发给 AI）</div>${others.map((n) => item(n)).join('')}` : '');
    }
    function closePops() {
        S.menu = false;
        $('.dk-lr-menu').hidden = true;
        $('.dk-lr-book').setAttribute('aria-expanded', 'false');
        $('.dk-lr-pop').hidden = true;
        $('[data-act="kebab"]').setAttribute('aria-expanded', 'false');
    }

    // ---------- 事件（全部委托在 el 上） ----------
    function onClick(ev) {
        const b = ev.target.closest('[data-act]');
        if (!b || !el.contains(b)) return;
        const act = b.dataset.act;
        const uidOf = () => b.closest('[data-uid]')?.dataset.uid;
        switch (act) {
            case 'menu': {
                const open = $('.dk-lr-menu').hidden;
                closePops();
                if (open) { renderMenu(); $('.dk-lr-menu').hidden = false; b.setAttribute('aria-expanded', 'true'); S.menu = true; }
                break;
            }
            case 'pick': closePops(); switchBook(b.dataset.book); break;
            case 'kebab': { const p = $('.dk-lr-pop'); const open = p.hidden; closePops(); p.hidden = !open; b.setAttribute('aria-expanded', String(open)); break; }
            case 'backups': openBackups(); break;
            case 'openst': closePops(); openInST(); break;
            case 'reload': closePops(); (async () => { await flush(S.book); await switchBook(S.book, { remember: false }); note('已重新读取'); })(); break;
            case 'health': S.health = !S.health; renderTop(); break;
            case 'goto': S.filter = 'all'; S.q = ''; $('.dk-lr-q').value = ''; S.open = null; editorNode = null; renderAll(); openEntry(b.dataset.uid); break;
            case 'filter': S.filter = b.dataset.v; S.open = null; editorNode = null; renderAll(); break;
            case 'toggle': {
                const uid = uidOf(); const e = S.data?.entries[uid]; if (!e) break;
                setField(uid, { disable: !e.disable });
                if (editorNode && editorNode.dataset.uid === uid) refreshEditorBits(); else renderList();
                renderTop();
                break;
            }
            case 'open': openEntry(uidOf()); break;
            case 'close': S.open = null; if (!swapOpen(null)) renderAll(); break;
            case 'trig': {
                const uid = uidOf(); const v = b.dataset.v;
                const f = v === 'always' ? { constant: true, disable: false, vectorized: false } : v === 'keyword' ? { constant: false, disable: false, vectorized: false } : { disable: true };
                setField(uid, f); refreshEditorBits(); renderTop();
                break;
            }
            case 'untag': {
                const uid = uidOf(); const f = b.dataset.f; const e = S.data.entries[uid];
                const arr = [...(e[f] || [])]; arr.splice(Number(b.dataset.i), 1);
                setField(uid, { [f]: arr }); rerenderTags(f); renderTop();
                break;
            }
            case 'dup': dupEntry(uidOf()); break;
            case 'del': askDelete(uidOf()); break;
            case 'delno': { const c = b.closest('.dk-lr-confirm'); c.hidden = true; c.innerHTML = ''; break; }
            case 'delyes': delEntry(uidOf()); break;
            case 'retry': if (status.get(S.book) === 'error') flush(S.book); break;
            case 'new': newEntry(); break;
            case 'findback': $('.dk-lr-scroll').scrollTo({ top: 0, behavior: 'smooth' }); $('.dk-lr-q').focus({ preventScroll: true }); break;
            case 'fr': openFR(); break;
            case 'sheetclose': S.sheet = null; $('.dk-lr-sheet').hidden = true; $('.dk-lr-sheet').innerHTML = ''; break;
            case 'frscope': fr.scope = b.dataset.v; b.parentElement.querySelectorAll('button').forEach((x) => { x.classList.toggle('is-on', x === b); x.setAttribute('aria-checked', String(x === b)); }); runFR(); break;
            case 'frall': fr.hits.forEach((h) => { h.on = true; }); renderFR(); break;
            case 'frnone': fr.hits.forEach((h) => { h.on = false; }); renderFR(); break;
            case 'frapply': applyFR(); break;
            case 'bknow': (async () => { try { await flush(S.book); const d = await loadFresh(S.book); await backup(S.book, d, '手动存的'); await renderBackups(); note('已存一份'); } catch (e) { note(`没存上：${e.message || e}`, { error: true }); } })(); break;
            case 'bkask': askRestore(Number(b.dataset.id)); break;
            case 'bkno': b.closest('.dk-lr-confirm')?.remove(); break;
            case 'bkyes': restore(Number(b.dataset.id)); break;
            default: break;
        }
    }
    function onInput(ev) {
        const t = ev.target;
        if (t.classList.contains('dk-lr-q')) { S.q = t.value; cancel(qTimer); qTimer = later(() => { S.open = null; editorNode = null; renderList(); }, 180); return; }
        if (t.dataset.fr) { fr[t.dataset.fr] = t.value; if (t.dataset.fr === 'repl') renderFR(); else runFRSoon(); return; }
        const f = t.dataset.f;
        const ed = t.closest('.dk-lr-ed');
        if (!f || !ed || t.type === 'checkbox') return;
        const uid = ed.dataset.uid;
        if (t.tagName === 'SELECT') return; // select 走 change
        let v = t.value;
        if (t.dataset.num) {
            if (v === '' && t.dataset.null) v = null;
            else { v = Number(v); if (!Number.isFinite(v)) return; }
        }
        setField(uid, { [f]: v });
        if (f === 'content') { autosize(t); updateMeta(ed, S.data.entries[uid]); recountSoon(); renderTopSoon(); }
        if (f === 'comment') renderTopSoon();
        if (f === 'group') { /* 组内权重是否显示，等失焦再刷新 */ }
    }
    let qTimer = null;
    let topTimer = null;
    const renderTopSoon = () => { cancel(topTimer); topTimer = later(renderTop, 400); };
    function onChange(ev) {
        const t = ev.target;
        if (t.classList.contains('dk-lr-sort')) { S.sort = t.value; lsSet(LS_SORT, S.sort); renderList(); return; }
        if (t.dataset.frf) { fr.fields[t.dataset.frf] = t.checked; runFR(); return; }
        if (t.dataset.frcs) { fr.cs = t.checked; runFR(); return; }
        if (t.dataset.hit) { const h = fr.hits.find((x) => x.id === Number(t.dataset.hit)); if (h) h.on = t.checked; renderFRCount(); return; }
        const ed = t.closest('.dk-lr-ed');
        if (!ed) return;
        if (t.tagName === 'SELECT' && t.dataset.f) {
            setField(ed.dataset.uid, { [t.dataset.f]: Number(t.value) });
            if (t.dataset.f === 'position') rerenderMore();
        }
        if (t.dataset.f === 'group') rerenderMore();
    }
    function renderFRCount() {
        const sel = fr.hits.filter((h) => h.on).length;
        const btn = $('.dk-lr-sheet [data-act="frapply"]');
        if (btn) { btn.textContent = `替换选中的 ${num(sel)} 处`; btn.disabled = !sel || fr.repl === fr.find; }
    }
    function rerenderMore() {
        const body = editorNode?.querySelector('.dk-lr-morebody'); if (!body) return;
        body.innerHTML = moreHtml(S.data.entries[editorNode.dataset.uid]);
    }
    function onKey(ev) {
        const t = ev.target;
        if (t.classList?.contains('dk-lr-taginput')) {
            if ((ev.key === 'Enter' || ev.key === ',' || ev.key === '，') && !ev.isComposing) {
                ev.preventDefault();
                const v = t.value; t.value = ''; addTags(t.dataset.tagfor, v);
            } else if (ev.key === 'Backspace' && !t.value) {
                const uid = editorNode?.dataset.uid; const f = t.dataset.tagfor; const arr = [...(S.data.entries[uid]?.[f] || [])];
                if (arr.length) { arr.pop(); setField(uid, { [f]: arr }); rerenderTags(f); }
            }
        }
        if ((ev.key === 'Enter' || ev.key === ' ') && t.classList?.contains('dk-lr-rowmain')) { ev.preventDefault(); t.click(); return; }
        if (ev.key === 'Escape' && (S.menu || !$('.dk-lr-pop').hidden)) { closePops(); ev.stopPropagation(); }
    }
    function onTagBlur(ev) {
        const t = ev.target;
        if (t.classList?.contains('dk-lr-taginput') && t.value.trim()) { const v = t.value; const f = t.dataset.tagfor; t.value = ''; later(() => addTags(f, v, false), 0); }
    }
    function onPaste(ev) {
        const t = ev.target;
        if (!t.classList?.contains('dk-lr-taginput')) return;
        const txt = ev.clipboardData?.getData('text') || '';
        if (/[,，、\n]/.test(txt)) { ev.preventDefault(); addTags(t.dataset.tagfor, txt); }
    }
    function onDocDown(ev) {
        if (!el.contains(ev.target) || (!ev.target.closest('.dk-lr-bookwrap') && !ev.target.closest('.dk-lr-morewrap'))) {
            if (S.menu || !$('.dk-lr-pop').hidden) closePops();
        }
    }
    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    el.addEventListener('keydown', onKey);
    el.addEventListener('focusout', onTagBlur);
    el.addEventListener('paste', onPaste);
    el.addEventListener('toggle', (ev) => { if (ev.target.classList?.contains('dk-lr-more')) S.moreOpen = ev.target.open; }, true);
    document.addEventListener('pointerdown', onDocDown, true);
    window.addEventListener('resize', applyMobile);

    // ---------- 酒馆事件 ----------
    function onWIUpdated(name, data) {
        if (selfSaving || dead) return;
        if (name !== S.book || !data?.entries) return;
        // 酒馆那边改了这本：换成新的，叠上我们还没存的改动
        adoptModel(structuredClone(data));
        const openE = S.open != null ? S.data.entries[S.open] : null;
        if (S.open != null && !openE) { S.open = null; editorNode = null; }
        else if (editorNode && !editorNode.contains(document.activeElement)) editorNode = null; // 没在打字就重画编辑器
        else if (editorNode) syncEditorFields(); // 正在打字：别的格子换成新的，正在打的那格不动
        renderAll(); recountSoon();
    }
    async function onActivated(list) {
        if (!Array.isArray(list)) return;
        S.used = list.map((e) => ({ world: e.world, uid: e.uid, content: e.content || '' }));
        S.usedTok = null;
        renderTop();
        if (S.filter === 'used') renderList();
        try {
            const here = S.used.filter((u) => u.world === S.book).map((u) => u.content).join('\n');
            const n = await tokens(here);
            S.usedTok = { here: n };
            renderTop();
        } catch { /* 算不出就不显示 */ }
    }
    let ctxTimer = null;
    const onCtx = (chatChanged) => () => { cancel(ctxTimer); ctxTimer = later(() => refreshContext({ chatChanged }), 250); };

    // ---------- 启动 ----------
    const ready = (async () => {
        try {
            [WI, UT] = await Promise.all([
                import('/scripts/world-info.js').catch((e) => { console.error('[写字台] 载入酒馆世界书模块失败', e); return {}; }),
                import('/scripts/utils.js').catch(() => ({})),
            ]);
            if (dead) return;
            const c = ctx();
            const es = c.eventSource; const et = c.event_types || {};
            const on = (evName, fn) => { if (!evName || !es) return; es.on(evName, fn); offs.push(() => es.removeListener(evName, fn)); };
            on(et.WORLDINFO_UPDATED, onWIUpdated);
            on(et.WORLD_INFO_ACTIVATED, onActivated);
            on(et.CHAT_CHANGED, onCtx(true));
            on(et.WORLDINFO_SETTINGS_UPDATED, onCtx(false));
            on(et.CHARACTER_EDITED, onCtx(false));
            on(et.SETTINGS_UPDATED, onCtx(false));
            await refreshContext({ chatChanged: true });
        } catch (err) {
            console.error('[写字台] 设定栏启动失败', err);
            note(`设定栏没能启动：${err.message || err}`, { error: true });
        }
    })();

    // Ctrl+K 用：在这个聊天启用的书（和当前这本）里找
    async function search(q) {
        await ready;
        q = String(q || '').trim().toLowerCase();
        if (!q) return [];
        const words = q.split(/\s+/);
        const names = [...new Set([S.book, ...S.active.map((a) => a.name)].filter(Boolean))];
        const out = [];
        for (const book of names) {
            const d = book === S.book && S.data ? S.data : await ctx().loadWorldInfo(book);
            if (!d) continue;
            for (const e of Object.values(d.entries)) {
                const ttl = String(e.comment || '').toLowerCase();
                const keys = keysOf(e).join(' ').toLowerCase();
                const body = String(e.content || '');
                const all = `${ttl}\n${keys}\n${body.toLowerCase()}`;
                if (!words.every((w) => all.includes(w))) continue;
                const score = (words.every((w) => ttl.includes(w)) ? 0 : words.every((w) => keys.includes(w)) ? 1 : 2);
                let sub = keysOf(e).join(' · ');
                if (score === 2) { const i = body.toLowerCase().indexOf(words[0]); sub = `${i > 12 ? '…' : ''}${body.slice(Math.max(0, i - 12), i + 30).replace(/\s+/g, ' ')}…`; }
                out.push({ score, title: title(e), sub: `《${book}》${sub ? ` · ${sub}` : ''}`, open: () => goTo(book, e.uid) });
                if (out.length > 200) break;
            }
        }
        return out.sort((a, b) => a.score - b.score).slice(0, 30).map(({ title: t, sub, open }) => ({ title: t, sub, open }));
    }
    async function goTo(book, uid) {
        await ready;
        if (book !== S.book) await switchBook(book);
        S.filter = 'all'; S.q = ''; $('.dk-lr-q').value = '';
        if (S.sheet) { S.sheet = null; $('.dk-lr-sheet').hidden = true; }
        S.open = null; editorNode = null; renderAll();
        await openEntry(uid);
    }

    function cleanup() {
        // 没存的先存（不等）
        for (const b of pending.keys()) flush(b);
        dead = true;
        for (const t of timers) clearTimeout(t);
        timers.clear();
        offs.forEach((f) => { try { f(); } catch { /* 已经没了 */ } });
        offs.length = 0;
        io?.disconnect();
        document.removeEventListener('pointerdown', onDocDown, true);
        window.removeEventListener('resize', applyMobile);
        el.remove();
    }

    return { cleanup, search, ready };
}
