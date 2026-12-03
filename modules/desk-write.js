// 写字台 · 写作功能（desk.js 载入，放进工具面板）
// 1. 稿纸历史：发出去、清空、整段删掉之前，以及有改动时每 3 分钟，存一份到浏览器（IndexedDB，按聊天分，每个聊天最多 50 份）
// 2. 一键排版：段首缩进、空行、段首段尾空格、中文标点和引号；先看改前改后，确认才改，能撤销
// 3. 成对符号：打「『“（【《‘ 自动补右半边；选中文字再打左半边就包起来；空的一对中间按退格两边一起删
// 4. 导出成稿：把这个聊天整理成一篇文章，复制或下载 txt
// 5. 每日统计：最近 30 天柱状图、今天 / 本周 / 本月、连续写了几天、最多的一天
// 6. 写作时屏幕常亮（手机）：稿纸有光标时申请 wakeLock
//
// 接口（desk.js 用）：
//   import(new URL('./desk-write.js' + new URL(import.meta.url).search, import.meta.url).href)
//   const w = mountWrite({ st, api, textarea, isMobile, toast, chatKey })
//     st        SillyTavern.getContext() 的结果（只作后备，用时总是重新取）
//     api       伴侣给主题脚本的 api（读 api.get('pairs') / api.get('wakelock') / api.get('--dk-goal-day')；没登记的开关当作开）
//     textarea  稿纸（#send_textarea）
//     isMobile  函数或布尔，手机 = true
//     toast     (msg, type) => void，可省
//     chatKey   () => 当前聊天的 id（可省，默认 getCurrentChatId）
//   返回 { cleanup(), tools, onBeforeSend(), onChatChanged() }
//     tools = [{ id, label, icon, run() }]：hist 稿纸历史 / clear 清空稿纸 / format 一键排版 / export 导出成稿 / stats 每日统计
//     onBeforeSend / onChatChanged 可以不调：发送时酒馆会清空稿纸并发 input 事件，这里看到「一下子清空」就先存一份；
//     换聊天时也是看 chatKey() 变了没有。desk.js 调了也没坏处（内容一样的不会重复存）。
// 样子在 write.css（类名 dk-wr-*，id dk_wr_*）。

const PAIRS = { '「': '」', '『': '』', '“': '”', '（': '）', '【': '】', '《': '》', '‘': '’' };
const RIGHTS = new Set(Object.values(PAIRS));
// 光标后面是这些（或空白、行尾）才自动补右半边
const AFTER_OK = /[\s，。！？、；：,.!?;:」』”’）)】》…—~～]/;
const HIST_MAX = 50;
const AUTO_MS = 3 * 60 * 1000;
const LS_FMT = 'dk_wr_fmt', LS_EXP = 'dk_wr_export';

const lsGet = (k, d = null) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 存不了就算了 */ } };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = n => Number(n || 0).toLocaleString('en-US');
const plain = s => String(s ?? '').replace(/<[^>]*>/g, '').replace(/[*_`#>~|]/g, '');
const count = s => plain(s).replace(/\s+/g, '').length;
const firstLine = s => { for (const l of String(s ?? '').split('\n')) { const t = l.trim(); if (t) return t.slice(0, 60); } return ''; };
const pad2 = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
function when(t) {
    const d = new Date(t), now = new Date();
    const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    if (dayKey(d) === dayKey(now)) return `今天 ${hm}`;
    const y = new Date(now); y.setDate(y.getDate() - 1);
    if (dayKey(d) === dayKey(y)) return `昨天 ${hm}`;
    return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

// ================================================================
// 一键排版（纯函数，测试也用）
// ================================================================
const HAN = /[㐀-鿿豈-﫿]/;
const ZH_PUNCT = /[　-〿！-～“”‘’…—「」『』]/;
const zhish = c => !!c && (HAN.test(c) || ZH_PUNCT.test(c));
const HALF2FULL = { ',': '，', '.': '。', '?': '？', '!': '！', ':': '：', ';': '；' };
// 不缩进的行：分隔线、章节标题、Markdown 标题、HTML、表格
const NO_INDENT = /^(?:[-*＊=_~—·]{3,}$|第[〇零一二三四五六七八九十百千万\d]+[章节回卷部]|chapter\s*\d|ch\.\s*\d|#|<|\|)/i;

function fixPunct(line) {
    // 省略号：中文里的 ... / 。。。 / 单个 … → ……
    line = line.replace(/(\S?)(\.{3,}|。{2,}|…+)(\S?)/g, (m, a, dots, b) => (zhish(a) || zhish(b) || (!a && !b)) ? `${a}……${b}` : m);
    const ch = [...line];
    const out = [];
    for (let i = 0; i < ch.length; i++) {
        const c = ch[i];
        const full = HALF2FULL[c];
        if (!full) { out.push(c); continue; }
        let p = i - 1; while (p >= 0 && /[ \t]/.test(ch[p])) p--;
        let n = i + 1; while (n < ch.length && /[ \t]/.test(ch[n])) n++;
        const prev = ch[p], next = ch[n];
        // 前面是中文就换；逗号、问号、叹号、冒号、分号后面是中文、前面不是英文字母也换（「好 , 走」「12:30,好吗」；冒号前是数字不换，免得动到时间）
        const ok = zhish(prev) || (c !== '.' && zhish(next) && !/[A-Za-z]/.test(prev || '') && !(c === ':' && /\d/.test(prev || '')));
        // 连着的 ?! 之类：前一个已经换成全角了，也跟着换
        const chain = !ok && out.length && /[？！]/.test(out[out.length - 1]) && /[?!]/.test(c);
        if (ok || chain) {
            while (out.length && /[ \t]/.test(out[out.length - 1])) out.pop();   // 去掉标点前的空格
            out.push(full);
            if (n < ch.length && zhish(next)) i = n - 1;                            // 去掉标点后、中文前的空格
        } else out.push(c);
    }
    return out.join('');
}
function fixQuotes(line, style) {
    if (style === 'corner') {
        line = line.replace(/“([^“”]*)”/g, (m, s) => HAN.test(s) ? `「${s}」` : m)
            .replace(/‘([^‘’]*)’/g, (m, s) => HAN.test(s) ? `『${s}』` : m)
            .replace(/"([^"\n]*)"/g, (m, s) => HAN.test(s) ? `「${s}」` : m);
    } else if (style === 'curly') {
        line = line.replace(/「([^「」]*)」/g, '“$1”').replace(/『([^『』]*)』/g, '‘$1’')
            .replace(/"([^"\n]*)"/g, (m, s) => HAN.test(s) ? `“${s}”` : m);
        // 「」里套着「」的，外层再换一次
        line = line.replace(/「([^「」]*)」/g, '“$1”');
    }
    return line;
}
export function formatText(src, o = {}) {
    const opt = { indent: 'add', skipReq: true, blank: 'one', punct: true, quotes: 'corner', ...o };
    const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
    const res = [];
    let fence = false;
    for (const raw of lines) {
        if (/^\s*```/.test(raw)) { fence = !fence; res.push(raw.trimEnd()); continue; }
        if (fence) { res.push(raw); continue; }
        let t = raw.replace(/[ \t　 ]+$/, '');
        const lead = t.match(/^[ \t　 ]*/)[0];
        let body = t.slice(lead.length);
        if (!body) { res.push(''); continue; }
        if (opt.punct && !/https?:\/\//.test(body)) body = fixPunct(body);
        if (opt.quotes !== 'keep') body = fixQuotes(body, opt.quotes);
        const noInd = NO_INDENT.test(body) || (opt.skipReq && body.startsWith('【'));
        if (opt.indent === 'add') t = (noInd ? '' : '　　') + body;
        else if (opt.indent === 'remove') t = body;
        else t = lead + body;
        res.push(t);
    }
    // 空行
    const out = [];
    for (const l of res) {
        const blank = l === '';
        if (opt.blank === 'none' && blank) continue;
        if (opt.blank !== 'none' && blank && (out.length === 0 || out[out.length - 1] === '')) continue;
        if (opt.blank === 'all' && !blank && out.length && out[out.length - 1] !== '') out.push('');
        out.push(l);
    }
    while (out.length && out[out.length - 1] === '') out.pop();
    return out.join('\n');
}

// 逐字对比（短的用 LCS，太长就只比头尾）
function charDiff(a, b) {
    let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) s++;
    let e = 0; while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
    const A = a.slice(s, a.length - e), B = b.slice(s, b.length - e);
    const head = a.slice(0, s), tail = a.slice(a.length - e);
    let da = '', db = '';
    if (A.length * B.length <= 40000 && A.length && B.length) {
        const n = A.length, m = B.length;
        const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
        for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        let i = 0, j = 0, bufA = '', bufB = '';
        const flushA = () => { if (bufA) { da += `<del class="dk-wr-del">${esc(bufA)}</del>`; bufA = ''; } };
        const flushB = () => { if (bufB) { db += `<ins class="dk-wr-ins">${esc(bufB)}</ins>`; bufB = ''; } };
        while (i < n || j < m) {
            if (i < n && j < m && A[i] === B[j]) { flushA(); flushB(); da += esc(A[i]); db += esc(B[j]); i++; j++; }
            else if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) { bufB += B[j++]; }
            else { bufA += A[i++]; }
        }
        flushA(); flushB();
    } else {
        if (A) da = `<del class="dk-wr-del">${esc(A)}</del>`;
        if (B) db = `<ins class="dk-wr-ins">${esc(B)}</ins>`;
    }
    const vis = s => s.replace(/　/g, '<span class="dk-wr-sp">□</span>');
    return { a: vis(esc(head) + da + esc(tail)), b: vis(esc(head) + db + esc(tail)) };
}

// ================================================================
// 导出成稿（纯函数）
// ================================================================
function cleanMarkup(s) {
    return String(s ?? '')
        .replace(/<(style|script|think|thinking)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
        .replace(/```[^\n]*\n?/g, '')
        .replace(/(\*\*|__|~~)(.+?)\1/g, '$2').replace(/(^|[^*])\*(?!\s)([^*\n]+?)\*/g, '$1$2').replace(/(^|\s)_([^_\n]+?)_(?=\s|$)/g, '$1$2')
        .replace(/^#{1,6}\s+/gm, '');
}
export function buildManuscript(chat, o = {}, title = '') {
    const opt = { ai: true, mine: true, req: false, hidden: false, strip: true, gap: true, indent: true, title: true, ...o };
    const blocks = [];
    (chat || []).forEach(m => {
        if (!m || m.is_system && !opt.hidden) return;
        if (m.extra?.isSmallSys || (m.is_system && !m.is_user && m.name === 'SillyTavern System')) return;
        let text = String(m.mes ?? '');
        if (opt.strip) text = cleanMarkup(text);
        if (!text.trim()) return;
        let paras = text.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/^[ \t　 ]+|[ \t　 ]+$/g, ''));
        if (m.is_user) {
            const wholeReq = text.trimStart().startsWith('【');
            if (wholeReq) { if (!opt.req) return; }
            else paras = paras.filter(p => p.startsWith('【') ? opt.req : opt.mine);
        } else if (!opt.ai) return;
        // 楼里的空行压成一个
        const keep = [];
        for (const p of paras) { if (!p && (!keep.length || keep[keep.length - 1] === '')) continue; keep.push(p); }
        while (keep.length && keep[keep.length - 1] === '') keep.pop();
        if (!keep.some(Boolean)) return;
        blocks.push(keep.map(p => p && opt.indent && !NO_INDENT.test(p) ? '　　' + p : p).join('\n'));
    });
    let out = blocks.join(opt.gap ? '\n\n' : '\n');
    if (opt.title && title) out = `${title}\n\n${out}`;
    return out;
}

// ================================================================
// 稿纸历史：IndexedDB
// ================================================================
let dbP = null;
function db() {
    return dbP ||= new Promise((ok, no) => {
        const r = indexedDB.open('dk_write', 1);
        r.onupgradeneeded = () => {
            const s = r.result.createObjectStore('snaps', { keyPath: 'id', autoIncrement: true });
            s.createIndex('chat', 'chat');
        };
        r.onsuccess = () => ok(r.result);
        r.onerror = () => { dbP = null; no(r.error); };
    });
}
const req2p = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function snapsOf(chat) {
    const d = await db();
    const list = await req2p(d.transaction('snaps').objectStore('snaps').index('chat').getAll(chat));
    return list.sort((a, b) => b.t - a.t);
}
async function addSnap(chat, text, why) {
    const d = await db();
    const list = await snapsOf(chat);
    if (list[0]?.text === text) return false;
    const tx = d.transaction('snaps', 'readwrite');
    const s = tx.objectStore('snaps');
    s.add({ chat, text, why, t: Date.now(), n: count(text) });
    for (const old of list.slice(HIST_MAX - 1)) s.delete(old.id);
    await new Promise((ok, no) => { tx.oncomplete = ok; tx.onerror = () => no(tx.error); });
    return true;
}
async function delSnap(id) {
    const d = await db();
    const tx = d.transaction('snaps', 'readwrite');
    tx.objectStore('snaps').delete(id);
    await new Promise(ok => { tx.oncomplete = ok; tx.onerror = ok; });
}

// ================================================================
export function mountWrite({ st, api = {}, textarea, isMobile, toast, chatKey } = {}) {
    const ta = textarea || document.getElementById('send_textarea');
    const ctx = () => window.SillyTavern?.getContext?.() || st || {};
    const mob = () => (typeof isMobile === 'function' ? !!isMobile() : !!isMobile);
    const say = (m, k = 'info') => { try { (toast || ((x, y) => window.toastr?.[y]?.(x)))(m, k); } catch { /* 忽略 */ } };
    const opt = (k, d) => { try { const v = api.get?.(k); return v === undefined || v === null || v === '' ? d : v; } catch { return d; } };
    const on = k => { const v = opt(k, true); return !(v === false || v === 'off' || v === 0 || v === '0' || v === 'false'); };
    const chatOf = () => { try { return (chatKey ? chatKey() : ctx().getCurrentChatId?.()) ?? null; } catch { return null; } };
    let dead = false;
    const offs = [];
    const listen = (t, type, fn, o) => { t.addEventListener(type, fn, o); offs.push(() => t.removeEventListener(type, fn, o)); };
    if (!ta) return { cleanup() {}, tools: [], onBeforeSend() {}, onChatChanged() {} };

    // ---------- 改稿纸：电脑上走 execCommand（Ctrl+Z 能撤回），手机上直接改值（不弹键盘） ----------
    let self = false;
    function setAll(v) {
        self = true;
        try {
            let ok = false;
            if (!mob()) {
                ta.focus({ preventScroll: true });
                ta.setSelectionRange(0, ta.value.length);
                try { ok = v ? document.execCommand('insertText', false, v) : document.execCommand('delete'); } catch { ok = false; }
                if (ok && ta.value !== v) ok = false;
            }
            if (!ok) { ta.value = v; ta.dispatchEvent(new Event('input', { bubbles: true })); }
            ta.setSelectionRange(v.length, v.length);
        } finally { self = false; }
        prevVal = ta.value;
    }

    // ---------- 浮层（电脑居中，手机占满屏） ----------
    let dlg = null;
    function closeDlg() { if (!dlg) return; dlg.el.remove(); dlg.onClose?.(); dlg = null; }
    function openDlg(title, cls = '') {
        closeDlg();
        const el = document.createElement('div');
        el.id = 'dk_wr_dlg';
        el.className = 'dk-wr-ov';
        el.innerHTML = `<div class="dk-wr-panel ${cls}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
            <div class="dk-wr-head"><button type="button" class="dk-wr-back" hidden aria-label="返回"><i class="fa-solid fa-arrow-left"></i></button><b class="dk-wr-title">${esc(title)}</b><span class="dk-wr-sp1"></span>
                <button type="button" class="dk-wr-x" title="关（Esc）" aria-label="关"><i class="fa-solid fa-xmark"></i></button></div>
            <div class="dk-wr-body"></div><div class="dk-wr-foot"></div></div>`;
        document.body.append(el);
        el.addEventListener('mousedown', e => { if (e.target === el) closeDlg(); });
        el.querySelector('.dk-wr-x').addEventListener('click', closeDlg);
        const q = s => el.querySelector(s);
        dlg = { el, q, body: q('.dk-wr-body'), foot: q('.dk-wr-foot'), back: q('.dk-wr-back'), title: q('.dk-wr-title'), onClose: null };
        return dlg;
    }
    // 挂在 window 的捕获阶段：比 desk.js 挂在 document 上的 Esc（退出专注）先收到，关浮层时不顺手退出专注
    listen(window, 'keydown', e => {
        if (e.key === 'Escape' && dlg) { e.preventDefault(); e.stopPropagation(); if (!dlg.back.hidden) dlg.back.click(); else closeDlg(); }
    }, true);
    offs.push(closeDlg);

    // ---------- 底部小提示（带「撤销」） ----------
    let snack = null, snackT = 0;
    function showSnack(msg, act, fn) {
        hideSnack();
        snack = document.createElement('div');
        snack.id = 'dk_wr_snack';
        snack.className = 'dk-wr-snack';
        snack.setAttribute('role', 'status');
        snack.innerHTML = `<span>${esc(msg)}</span>${act ? `<button type="button" class="dk-wr-snackbtn">${esc(act)}</button>` : ''}`;
        snack.querySelector('button')?.addEventListener('click', () => { hideSnack(); fn?.(); });
        document.body.append(snack);
        snackT = setTimeout(hideSnack, 9000);
    }
    function hideSnack() { clearTimeout(snackT); snack?.remove(); snack = null; }
    offs.push(hideSnack);

    // ================================================================
    // 1. 稿纸历史
    // ================================================================
    let prevVal = ta.value, trackChat = chatOf(), lastSnap = null, sending = 0;
    async function snap(why, text = ta.value, chat = chatOf()) {
        if (!chat || !String(text).trim()) return false;
        try { const r = await addSnap(chat, text, why); lastSnap = text; return r; } catch (e) { console.warn('[写字台] 存稿纸历史失败', e); return false; }
    }
    const markSending = () => { sending = Date.now(); };
    listen(document, 'click', e => { if (e.target.closest?.('#send_but')) markSending(); }, true);
    listen(ta, 'keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) markSending(); }, true);
    listen(ta, 'input', () => {
        const v = ta.value, c = chatOf();
        if (c !== trackChat) { trackChat = c; prevVal = v; lastSnap = null; pairStack.length = 0; return; }
        if (!self && count(prevVal) >= 4) {
            const dropped = !v.trim() || (prevVal.length - v.length > 200 && v.length < prevVal.length * 0.5);
            if (dropped) snap(!v.trim() ? (Date.now() - sending < 3000 ? '发出去前' : '清空前') : '大段删掉前', prevVal, c);
        }
        prevVal = v;
    });
    const autoT = setInterval(() => {
        if (dead || document.hidden) return;
        const v = ta.value;
        if (v.trim() && v !== lastSnap && chatOf() === trackChat) snap('自动');
    }, AUTO_MS);
    offs.push(() => clearInterval(autoT));

    async function openHistory() {
        const d = openDlg('稿纸历史', 'dk-wr-hist');
        const chat = chatOf();
        const showList = async () => {
            d.back.hidden = true;
            d.title.textContent = '稿纸历史';
            d.foot.innerHTML = '<span class="dk-wr-note">只存在这台设备的浏览器里。每个聊天最多留 50 份，发出去、清空之前和写着的时候每 3 分钟存一份。</span>';
            if (!chat) { d.body.innerHTML = '<div class="dk-wr-empty">先打开一个聊天。</div>'; return; }
            let list = [];
            try { list = await snapsOf(chat); } catch { d.body.innerHTML = '<div class="dk-wr-empty">这个浏览器存不了历史（可能是无痕模式）。</div>'; return; }
            if (dead || dlg !== d) return;
            d.body.innerHTML = list.length
                ? `<div class="dk-wr-list" role="list">${list.map((s, i) => `<button type="button" class="dk-wr-item" data-i="${i}" role="listitem">
                    <span class="dk-wr-meta"><b>${esc(when(s.t))}</b><span>${num(s.n)} 字</span><span class="dk-wr-tag">${esc(s.why)}</span></span>
                    <span class="dk-wr-line">${esc(firstLine(s.text)) || '（空白）'}</span></button>`).join('')}</div>`
                : '<div class="dk-wr-empty">这个聊天还没有存过。稿纸写了字、发出去或清空之前，会自动存一份。</div>';
            d.body.querySelectorAll('.dk-wr-item').forEach(b => b.addEventListener('click', () => showOne(list[Number(b.dataset.i)])));
            d.body.scrollTop = 0;
        };
        const showOne = s => {
            d.back.hidden = false;
            d.title.textContent = `${when(s.t)} · ${num(s.n)} 字`;
            d.body.innerHTML = `<div class="dk-wr-full">${esc(s.text)}</div>`;
            d.body.scrollTop = 0;
            d.foot.innerHTML = `<button type="button" class="dk-wr-btn dk-wr-quiet" data-a="del">删掉这份</button><span class="dk-wr-sp1"></span>
                <button type="button" class="dk-wr-btn" data-a="copy">复制</button><button type="button" class="dk-wr-btn dk-wr-pri" data-a="put">放回稿纸</button>`;
            d.foot.querySelector('[data-a="copy"]').addEventListener('click', () => copyText(s.text));
            d.foot.querySelector('[data-a="del"]').addEventListener('click', async () => { await delSnap(s.id).catch(() => {}); showList(); });
            d.foot.querySelector('[data-a="put"]').addEventListener('click', async () => {
                const old = ta.value;
                await snap('放回前');
                closeDlg();
                setAll(s.text);
                showSnack(old.trim() ? '已放回稿纸。原来的那些也存进了历史' : '已放回稿纸', '撤销', () => setAll(old));
            });
        };
        d.back.addEventListener('click', showList);
        await showList();
    }

    async function clearSheet() {
        const old = ta.value;
        if (!old.trim()) { say('稿纸本来就是空的'); return; }
        await snap('清空前');
        setAll('');
        showSnack('稿纸清空了（存进了稿纸历史）', '撤销', () => setAll(old));
    }

    // ================================================================
    // 2. 一键排版
    // ================================================================
    function openFormat() {
        const src = ta.value;
        const d = openDlg('一键排版', 'dk-wr-fmt');
        if (!src.trim()) { d.body.innerHTML = '<div class="dk-wr-empty">稿纸是空的，先写点什么。</div>'; return; }
        if (src.trimStart().startsWith('/')) { d.body.innerHTML = '<div class="dk-wr-empty">稿纸里是斜杠命令，不排版。</div>'; return; }
        const o = { indent: 'add', skipReq: true, blank: 'one', punct: true, quotes: 'corner', ...lsGet(LS_FMT, {}) };
        const seg = (k, choices) => `<span class="dk-wr-seg" role="radiogroup">${choices.map(([v, l]) => `<button type="button" role="radio" data-k="${k}" data-v="${v}" aria-checked="${o[k] === v}">${l}</button>`).join('')}</span>`;
        const chk = (k, l) => `<label class="dk-wr-check"><input type="checkbox" data-k="${k}"${o[k] ? ' checked' : ''}><span>${l}</span></label>`;
        d.body.innerHTML = `<div class="dk-wr-opts">
                <div class="dk-wr-orow"><span class="dk-wr-olabel">段首</span>${seg('indent', [['add', '空两格'], ['remove', '不空格'], ['keep', '不动']])}</div>
                <div class="dk-wr-orow dk-wr-sub" data-show="indent=add">${chk('skipReq', '【】开头的段（写给 AI 的要求）不空格')}</div>
                <div class="dk-wr-orow"><span class="dk-wr-olabel">空行</span>${seg('blank', [['one', '多个空行并成一个'], ['none', '段间不空行'], ['all', '段间都空一行']])}</div>
                <div class="dk-wr-orow"><span class="dk-wr-olabel">引号</span>${seg('quotes', [['corner', '「」'], ['curly', '“”'], ['keep', '不动']])}</div>
                <div class="dk-wr-orow">${chk('punct', '中文里的半角 , . ? ! : ; 换成全角（英文句子不动）')}</div>
            </div>
            <div class="dk-wr-sum" id="dk_wr_fsum"></div>
            <div class="dk-wr-diff" id="dk_wr_fdiff"></div>`;
        d.foot.innerHTML = '<span class="dk-wr-note">段首段尾多余的空格会去掉。改完可以撤销。</span><span class="dk-wr-sp1"></span><button type="button" class="dk-wr-btn" data-a="no">取消</button><button type="button" class="dk-wr-btn dk-wr-pri" data-a="ok">排版</button>';
        let result = src;
        const paint = () => {
            d.body.querySelectorAll('[data-show]').forEach(n => { const [k, v] = n.dataset.show.split('='); n.hidden = o[k] !== v; });
            d.body.querySelectorAll('.dk-wr-seg button').forEach(b => b.setAttribute('aria-checked', String(o[b.dataset.k] === b.dataset.v)));
            result = formatText(src, o);
            const A = src.replace(/\r\n?/g, '\n').split('\n'), B = result.split('\n');
            const a = A.filter(l => l.trim()), b = B.filter(l => l.trim());
            const blankA = A.length - a.length, blankB = B.length - b.length;
            const rows = [];
            let changed = 0;
            for (let i = 0; i < Math.max(a.length, b.length); i++) {
                if (a[i] === b[i]) continue;
                changed++;
                if (rows.length < 120) { const x = charDiff(a[i] ?? '', b[i] ?? ''); rows.push(`<div class="dk-wr-drow"><div class="dk-wr-dold"><span class="dk-wr-dl">改前</span>${x.a}</div><div class="dk-wr-dnew"><span class="dk-wr-dl">改后</span>${x.b}</div></div>`); }
            }
            const parts = [];
            if (changed) parts.push(`改了 ${changed} 段`);
            if (blankA !== blankB) parts.push(blankB < blankA ? `去掉 ${blankA - blankB} 个空行` : `加了 ${blankB - blankA} 个空行`);
            d.q('#dk_wr_fsum').textContent = parts.length ? parts.join('，') + (changed > 120 ? '（下面只列前 120 段）' : '') : '照这样排，稿纸不用改。';
            d.q('#dk_wr_fdiff').innerHTML = rows.join('');
            d.foot.querySelector('[data-a="ok"]').disabled = result === src;
        };
        d.body.addEventListener('click', e => {
            const b = e.target.closest('.dk-wr-seg button');
            if (!b) return;
            o[b.dataset.k] = b.dataset.v; lsSet(LS_FMT, o); paint();
        });
        d.body.addEventListener('change', e => {
            const c = e.target.closest('input[type="checkbox"][data-k]');
            if (!c) return;
            o[c.dataset.k] = c.checked; lsSet(LS_FMT, o); paint();
        });
        d.foot.querySelector('[data-a="no"]').addEventListener('click', closeDlg);
        d.foot.querySelector('[data-a="ok"]').addEventListener('click', async () => {
            if (ta.value !== src) { say('稿纸在这期间改过了，重新打开一键排版再试', 'warning'); closeDlg(); return; }
            await snap('排版前', src);
            closeDlg();
            setAll(result);
            showSnack('排好了', '撤销', () => setAll(src));
        });
        paint();
    }

    // ================================================================
    // 3. 成对符号
    // ================================================================
    let composing = false, compSel = null;
    const pairStack = [];   // 自动补上的右半边：记「离文末多远」，在两半中间打字这个距离不变
    function insertAt(pos, text, caret, end = pos) {
        self = true;
        try {
            ta.setSelectionRange(pos, end);
            let ok = false;
            try { ok = document.execCommand('insertText', false, text); } catch { ok = false; }
            if (!ok) { ta.setRangeText(text, pos, end, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
            ta.setSelectionRange(caret[0], caret[1] ?? caret[0]);
        } finally { self = false; }
        prevVal = ta.value;
    }
    function removeRange(s, e) {
        self = true;
        try {
            ta.setSelectionRange(s, e);
            let ok = false;
            try { ok = document.execCommand('delete'); } catch { ok = false; }
            if (!ok) { ta.setRangeText('', s, e, 'start'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
        } finally { self = false; }
        prevVal = ta.value;
    }
    function typed(data) {
        if (!data || !on('pairs') || ta.selectionStart !== ta.selectionEnd) return;
        const pos = ta.selectionStart, v = ta.value, c = data.slice(-1);
        if (v[pos - 1] !== c) return;
        // 打的是右半边，后面正好是自动补上的那个：吃掉一个
        if (RIGHTS.has(c)) {
            const top = pairStack[pairStack.length - 1];
            if (top && top.c === c && v[pos] === c && v.length - pos === top.tail) { pairStack.pop(); removeRange(pos, pos + 1); ta.setSelectionRange(pos, pos); }
            return;
        }
        const r = PAIRS[c];
        if (!r) return;
        const next = v[pos];
        if (next === r || (next !== undefined && !AFTER_OK.test(next))) return;
        insertAt(pos, r, [pos]);
        pairStack.push({ c: r, tail: ta.value.length - pos });
        if (pairStack.length > 20) pairStack.shift();
    }
    listen(ta, 'compositionstart', () => {
        composing = true;
        compSel = ta.selectionStart !== ta.selectionEnd ? { s: ta.selectionStart, text: ta.value.slice(ta.selectionStart, ta.selectionEnd) } : null;
    });
    listen(ta, 'compositionend', e => {
        composing = false;
        const data = e.data, sel = compSel;
        compSel = null;
        setTimeout(() => {
            if (dead) return;
            // 组字时选中了文字、组出来的是一个左半边：把原来选中的包起来
            if (sel && on('pairs') && data && PAIRS[data] && ta.value[sel.s] === data && ta.selectionStart === sel.s + 1) {
                insertAt(sel.s + 1, sel.text + PAIRS[data], [sel.s + 1, sel.s + 1 + sel.text.length]);
                return;
            }
            typed(data);
        }, 0);
    });
    listen(ta, 'beforeinput', e => {
        if (self || composing || e.isComposing || !on('pairs')) return;
        const s = ta.selectionStart, en = ta.selectionEnd, v = ta.value;
        if (e.inputType === 'insertText' && e.data && PAIRS[e.data] && s !== en) {
            e.preventDefault();
            const sel = v.slice(s, en);
            insertAt(s, e.data + sel + PAIRS[e.data], [s + 1, s + 1 + sel.length], en);
        } else if (e.inputType === 'deleteContentBackward' && s === en && s > 0 && PAIRS[v[s - 1]] && v[s] === PAIRS[v[s - 1]]) {
            e.preventDefault();
            const top = pairStack[pairStack.length - 1];
            if (top && v.length - s === top.tail) pairStack.pop();
            removeRange(s - 1, s + 1);
        }
    });
    listen(ta, 'input', e => {
        if (self || composing || e.isComposing) return;
        if (e.inputType === 'insertText') typed(e.data);
    });

    // ================================================================
    // 4. 导出成稿
    // ================================================================
    async function copyText(text) {
        try { await navigator.clipboard.writeText(text); say('复制好了', 'success'); return; } catch { /* 用下面的 */ }
        const t = document.createElement('textarea');
        t.value = text; t.style.cssText = 'position:fixed;left:-9999px;top:0';
        document.body.append(t); t.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch { ok = false; }
        t.remove();
        say(ok ? '复制好了' : '复制不了，请在预览里手动全选复制', ok ? 'success' : 'warning');
    }
    function chatTitle() {
        const c = ctx();
        const id = String(chatOf() || '');
        let name = '';
        try {
            if (c.groupId) name = c.groups?.find(g => String(g.id) === String(c.groupId))?.name || '';
            else if (c.characterId !== undefined && c.characterId !== null) name = c.characters?.[c.characterId]?.name || '';
        } catch { /* 忽略 */ }
        // 聊天名是酒馆自动起的（带日期 @ 时间）就用角色名
        return id && !/\d{4}-\d{1,2}-\d{1,2}\s*@/.test(id) ? id : (name || id || '成稿');
    }
    function openExport() {
        const d = openDlg('导出成稿', 'dk-wr-exp');
        const o = { ai: true, mine: true, req: false, hidden: false, strip: true, gap: true, indent: true, title: true, ...lsGet(LS_EXP, {}) };
        const chk = (k, l, sub = '') => `<label class="dk-wr-check"><input type="checkbox" data-k="${k}"${o[k] ? ' checked' : ''}><span>${l}${sub ? `<small>${sub}</small>` : ''}</span></label>`;
        d.body.innerHTML = `<div class="dk-wr-opts dk-wr-cols">
                <div><div class="dk-wr-olabel">要哪些</div>
                    ${chk('ai', 'AI 写的')}${chk('mine', '我写的正文')}${chk('req', '我写的要求', '【 开头的段，或整楼以【开头')}${chk('hidden', '隐藏的楼层', '酒馆里 /hide 掉、不发给 AI 的')}</div>
                <div><div class="dk-wr-olabel">怎么排</div>
                    ${chk('title', '开头写上聊天名做标题')}${chk('strip', '去掉网页标签和 * 号', 'HTML 标签、Markdown 记号')}${chk('gap', '楼与楼之间空一行')}${chk('indent', '段首空两格')}</div>
            </div>
            <div class="dk-wr-sum" id="dk_wr_esum"></div>
            <div class="dk-wr-prev" id="dk_wr_eprev"></div>`;
        d.foot.innerHTML = '<span class="dk-wr-sp1"></span><button type="button" class="dk-wr-btn" data-a="copy">复制</button><button type="button" class="dk-wr-btn dk-wr-pri" data-a="dl">下载 txt</button>';
        let text = '';
        const title = chatTitle();
        const paint = () => {
            text = buildManuscript(ctx().chat || [], o, title);
            const paras = text.split('\n').filter(l => l.trim());
            d.q('#dk_wr_esum').textContent = text.trim() ? `共 ${num(count(text))} 字 · ${num(paras.length)} 段。下面是开头：` : '按这些选项，一个字都没有。';
            d.q('#dk_wr_eprev').textContent = text.split('\n').slice(0, 24).join('\n') + (text.split('\n').length > 24 ? '\n……' : '');
            d.foot.querySelectorAll('button').forEach(b => { b.disabled = !text.trim(); });
        };
        d.body.addEventListener('change', e => {
            const c = e.target.closest('input[data-k]');
            if (!c) return;
            o[c.dataset.k] = c.checked; lsSet(LS_EXP, o); paint();
        });
        d.foot.querySelector('[data-a="copy"]').addEventListener('click', () => copyText(text));
        d.foot.querySelector('[data-a="dl"]').addEventListener('click', () => {
            const name = `${title.replace(/[\\/:*?"<>|\n\r]+/g, ' ').trim().slice(0, 80) || '成稿'}.txt`;
            const url = URL.createObjectURL(new Blob(['﻿' + text.replace(/\n/g, '\r\n')], { type: 'text/plain;charset=utf-8' }));
            const a = Object.assign(document.createElement('a'), { href: url, download: name });
            document.body.append(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
            say(`下载了「${name}」`, 'success');
        });
        paint();
    }

    // ================================================================
    // 5. 每日统计
    // ================================================================
    function openStats() {
        const d = openDlg('每日统计', 'dk-wr-stats');
        const daily = ctx().extensionSettings?.desk?.daily || {};
        const goal = Math.max(0, Number(opt('--dk-goal-day', 2000)) || 0);
        const now = new Date(); now.setHours(12, 0, 0, 0);
        const at = off => { const x = new Date(now); x.setDate(x.getDate() + off); return x; };
        const val = dt => Number(daily[dayKey(dt)]) || 0;
        const days = Array.from({ length: 30 }, (_, i) => { const dt = at(i - 29); return { dt, n: val(dt) }; });
        const today = val(now);
        const wd = (now.getDay() + 6) % 7;   // 周一 = 0
        let week = 0; for (let i = 0; i <= wd; i++) week += val(at(-i));
        let month = 0; for (let i = 0; i < now.getDate(); i++) month += val(at(-i));
        let streak = 0; for (let i = today ? 0 : 1; val(at(-i)) > 0; i++) streak++;
        let best = null;
        for (const [k, v] of Object.entries(daily)) if (Number(v) > (best?.n || 0)) best = { k, n: Number(v) };
        const md = dt => `${dt.getMonth() + 1}月${dt.getDate()}日`;
        const bestTxt = best ? `${Number(best.k.slice(5, 7))}月${Number(best.k.slice(8, 10))}日` : '';
        // 柱状图（SVG）
        const W = mob() ? 360 : 600, H = 200, padL = 0, padB = 22, padT = 14;
        const top = Math.max(goal, ...days.map(x => x.n), 1) * 1.12;
        const bw = (W - padL) / 30, gap = 2;
        const y = v => padT + (H - padB - padT) * (1 - v / top);
        const bars = days.map((x, i) => {
            const h = Math.max(0, H - padB - y(x.n));
            const r = Math.min(4, h / 2, (bw - gap) / 2);
            const x0 = padL + i * bw + gap / 2, w = bw - gap, base = H - padB;
            const path = h > 0 ? `M${x0},${base}V${base - h + r}Q${x0},${base - h} ${x0 + r},${base - h}H${x0 + w - r}Q${x0 + w},${base - h} ${x0 + w},${base - h + r}V${base}Z` : '';
            const isToday = i === 29;
            return `<g class="dk-wr-bar${x.n >= goal && goal ? ' dk-wr-met' : ''}${isToday ? ' dk-wr-today' : ''}" data-i="${i}">
                <rect class="dk-wr-hit" x="${padL + i * bw}" y="0" width="${bw}" height="${H - padB}"></rect>
                ${path ? `<path d="${path}"></path>` : `<rect class="dk-wr-zero" x="${x0}" y="${base - 1}" width="${w}" height="1"></rect>`}</g>`;
        }).join('');
        const ticks = days.map((x, i) => (i % (mob() ? 10 : 7) === 1 && i < 26 || i === 29) ? `<text x="${i === 29 ? W : padL + i * bw + bw / 2}" y="${H - 6}" text-anchor="${i === 29 ? 'end' : 'middle'}">${i === 29 ? '今天' : `${x.dt.getMonth() + 1}/${x.dt.getDate()}`}</text>` : '').join('');
        const goalLine = goal ? `<line class="dk-wr-goal" x1="0" x2="${W}" y1="${y(goal)}" y2="${y(goal)}"></line>` : '';
        const tile = (k, v, sub = '') => `<div class="dk-wr-tile"><span class="dk-wr-tk">${k}</span><b class="dk-wr-tv">${v}</b>${sub ? `<span class="dk-wr-ts">${sub}</span>` : ''}</div>`;
        const any = days.some(x => x.n) || best;
        d.body.innerHTML = `<div class="dk-wr-tiles">
                ${tile('今天', `${num(today)} 字`, goal ? (today >= goal ? '达到目标了' : `离目标还差 ${num(goal - today)}`) : '')}
                ${tile('本周', `${num(week)} 字`, '从周一算')}
                ${tile('本月', `${num(month)} 字`)}
                ${tile('连续写作', `${streak} 天`, streak && !today ? '今天还没写' : '')}
                ${tile('最多的一天', best ? `${num(best.n)} 字` : '—', bestTxt)}
            </div>
            <div class="dk-wr-chartbox">
                <div class="dk-wr-olabel">最近 30 天${goal ? `<span class="dk-wr-key"><i></i>每天目标 ${num(goal)}</span>` : ''}<span class="dk-wr-tip" id="dk_wr_tip" aria-live="polite">${any ? '指着（点）柱子看那天写了多少' : ''}</span></div>
                <svg class="dk-wr-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="最近 30 天每天写的字数">${goalLine}${bars}<g class="dk-wr-ticks">${ticks}</g></svg>
                ${any ? '' : '<div class="dk-wr-empty">还没有记录。稿纸里的字发出去以后，会算进当天。</div>'}
            </div>
            <details class="dk-wr-table"><summary>看每天的数字</summary><div>${days.slice().reverse().filter(x => x.n).map(x => `<span>${md(x.dt)}</span><b>${num(x.n)}</b>`).join('') || '<span>最近 30 天没有记录</span>'}</div></details>`;
        d.foot.innerHTML = `<span class="dk-wr-note">只算你发出去的字（「我」的楼层）。每天的目标在主题设置里改。</span>`;
        const tip = d.q('#dk_wr_tip');
        const svg = d.q('.dk-wr-chart');
        const show = g => {
            svg.querySelector('.dk-wr-on')?.classList.remove('dk-wr-on');
            if (!g) return;
            g.classList.add('dk-wr-on');
            const x = days[Number(g.dataset.i)];
            tip.textContent = `${md(x.dt)}：${num(x.n)} 字${goal ? (x.n >= goal ? ' · 达到目标' : '') : ''}`;
        };
        svg.addEventListener('pointerover', e => show(e.target.closest('.dk-wr-bar')));
        svg.addEventListener('click', e => show(e.target.closest('.dk-wr-bar')));
    }

    // ================================================================
    // 6. 写作时屏幕常亮
    // ================================================================
    let lock = null, lockWant = false;
    async function grab() {
        if (dead || lock || !lockWant || document.hidden || !navigator.wakeLock || !mob() || !on('wakelock')) return;
        try {
            lock = await navigator.wakeLock.request('screen');
            if (dead || !lockWant) { drop(); return; }
            lock.addEventListener?.('release', () => { lock = null; });
        } catch { lock = null; }
    }
    function drop() { const l = lock; lock = null; try { l?.release?.(); } catch { /* 忽略 */ } }
    listen(ta, 'focus', () => { lockWant = true; grab(); });
    listen(ta, 'blur', () => { lockWant = false; drop(); });
    listen(document, 'visibilitychange', () => { if (document.hidden) drop(); else if (document.activeElement === ta) { lockWant = true; grab(); } });
    if (document.activeElement === ta) { lockWant = true; grab(); }
    offs.push(() => { lockWant = false; drop(); });

    // ================================================================
    const tools = [
        { id: 'hist', label: '稿纸历史', icon: 'fa-clock-rotate-left', run: openHistory },
        { id: 'clear', label: '清空稿纸', icon: 'fa-eraser', run: clearSheet },
        { id: 'format', label: '一键排版', icon: 'fa-align-left', run: openFormat },
        { id: 'export', label: '导出成稿', icon: 'fa-file-export', run: openExport },
        { id: 'stats', label: '每日统计', icon: 'fa-chart-column', run: openStats },
    ];
    return {
        tools,
        onBeforeSend() { return snap('发出去前'); },
        onChatChanged() { trackChat = chatOf(); prevVal = ta.value; lastSnap = null; pairStack.length = 0; },
        cleanup() {
            if (dead) return;
            dead = true;
            for (const f of offs.reverse()) { try { f(); } catch (e) { console.warn('[写字台] 写作功能清理失败', e); } }
            offs.length = 0;
        },
        // 给测试看的
        _wakeLock: () => !!lock,
    };
}

export default mountWrite;
