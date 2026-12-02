// 写字台 · 主题伴侣附带的脚本（用这套主题时载入，换走时清理）
// 把酒馆排成写作软件的工作台：
// 1. 左栏「目录」#dk_binder：每一楼一行（楼号、我 / AI、开头一句、字数），点了跳过去；当前看到的那楼高亮；
//    不发给 AI 的楼层（酒馆的 /hide）标出来；底部「今天写了 x / 目标」。
// 2. 中栏 = 酒馆自己的 #sheld：上面前文（#chat，排版在 manuscript.css），下面「稿纸」= 酒馆自己的 #send_form / #send_textarea
//    （斜杠命令、快速回复、发送全照旧）。中间一根能拖的分隔线；稿纸上方一行状态 + 打字机 / 聚焦段落，下方字数和目标、接着写、发送。
//    草稿按聊天存在浏览器里（localStorage dk_draft:<聊天>），发出去的字数按日期记（dk_daily）。
// 3. 右栏「检查器」#dk_inspector：设定页交给 desk-lore.js 的 mountLore；笔记页 = 作者注（酒馆自己的，会发给 AI）+ 便签（chat_metadata.desk_notes，不进提示词）。
// 4. 专注模式（<html class="dk-focus">）：两栏和顶栏收起，前文只留末尾、变淡，Esc 退出。
// 5. Ctrl+K 搜索：楼层正文、便签和作者注、设定条目（lore.search）。
// 6. 手机（≤1000px）：目录 = 左边抽屉，设定 / 笔记 = 底部抽屉，稿纸上面一排中文符号。
// 样子全在 shell.css / manuscript.css；这里只建节点、记状态。<html> 上只挂 dk-js 和 dk-focus。

const MOBILE_Q = '(max-width: 1000px)';
const LS = {
    binder: 'dk_binder_open', insp: 'dk_insp_open', tab: 'dk_insp_tab', compH: 'dk_comp_h', compHm: 'dk_comp_h_m',
    tw: 'dk_typewriter', fp: 'dk_focuspara', daily: 'dk_daily', draft: 'dk_draft:',
};
// [按钮上的字, 插在前面的, 插在后面的]。心理用半角 *…*：酒馆的 Markdown 只认半角星号
const SYMBOLS = [['「」', '「', '」'], ['『』', '『', '』'], ['——', '——', ''], ['……', '……', ''], ['＊＊', '*', '*'], ['【】', '【', '】']];

const lsGet = (k, d = null) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 存不了就算了 */ } };
const lsDel = k => { try { localStorage.removeItem(k); } catch { /* 忽略 */ } };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const hhmm = t => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const num = n => n.toLocaleString('en-US');
const short = n => n < 1000 ? String(n) : `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;

// 字数：去掉 HTML 标签、Markdown 记号和空白之后的字符数（中文一个字算一个）
const plain = s => String(s ?? '').replace(/<[^>]*>/g, '').replace(/[*_`#>~|]/g, '');
const count = s => plain(s).replace(/\s+/g, '').length;
// 开头一句：第一行有字的
const firstLine = s => {
    for (const line of plain(s).split('\n')) {
        const t = line.trim();
        if (t && !/^-{3,}$/.test(t)) return t.slice(0, 80);
    }
    return '';
};

const ICON = {
    binder: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg>',
    insp: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>',
    menu: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
    doc: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h11l3 3v13H5z"/><path d="M9 10h7M9 14h7"/></svg>',
    focus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
    search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

export default function desk(api = {}) {
    const $ = window.jQuery;
    const ctx = () => SillyTavern.getContext();
    const root = document.documentElement;
    const byId = id => document.getElementById(id);
    const sheld = byId('sheld'), chatEl = byId('chat'), formSheld = byId('form_sheld'), sendForm = byId('send_form');
    const items = byId('nonQRFormItems'), ta = byId('send_textarea'), holder = byId('top-settings-holder');
    const rightForm = byId('rightSendForm');
    if (!sheld || !chatEl || !formSheld || !sendForm || !items || !ta || !holder || !rightForm) return null;

    let dead = false;
    const offs = [];
    const made = [];
    const mk = (tag, props = {}, html = '') => {
        const el = Object.assign(document.createElement(tag), props);
        if (html) el.innerHTML = html;
        made.push(el);
        return el;
    };
    const listen = (t, type, fn, opt) => { t.addEventListener(type, fn, opt); offs.push(() => t.removeEventListener(type, fn, opt)); };
    const timers = new Set();
    const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (!dead) fn(); }, ms); timers.add(t); return t; };
    offs.push(() => { for (const t of timers) clearTimeout(t); });
    const opt = (k, d) => { try { const v = api.get?.(k); return v === undefined || v === null || v === '' ? d : v; } catch { return d; } };
    const toast = (msg, type = 'info') => { try { window.toastr?.[type]?.(msg); } catch { /* 忽略 */ } };

    const mq = window.matchMedia(MOBILE_Q);
    const isMobile = () => mq.matches;
    const chat = () => ctx().chat || [];
    const chatId = () => { try { return ctx().getCurrentChatId?.() ?? null; } catch { return null; } };

    root.classList.add('dk-js');
    offs.push(() => root.classList.remove('dk-js', 'dk-focus'));

    // ================================================================
    // 顶栏：左边目录按钮，右边标题 / 全文字数 / 专注 / 检查器按钮（酒馆自己的图标留在中间）
    // ================================================================
    const tbL = mk('div', { id: 'dk_tb_left', className: 'dk-tb' },
        `<button type="button" class="dk-ib" id="dk_btn_binder" title="目录" aria-label="目录"><span class="dk-pc">${ICON.binder}</span><span class="dk-m">${ICON.menu}</span></button>`);
    const tbR = mk('div', { id: 'dk_tb_right', className: 'dk-tb' },
        `<span class="dk-tb-title"><b id="dk_title"></b></span><span class="dk-cap" id="dk_total"></span>
        <button type="button" class="dk-ib" id="dk_btn_focus" title="专注模式（Esc 退出）" aria-label="专注模式">${ICON.focus}</button>
        <button type="button" class="dk-ib" id="dk_btn_insp" title="设定和笔记" aria-label="设定和笔记"><span class="dk-pc">${ICON.insp}</span><span class="dk-m">${ICON.doc}</span></button>`);
    holder.prepend(tbL);
    holder.append(tbR);
    // 酒馆在 <html> 上听 mousedown / touchstart：点在抽屉外面就把抽屉收起。我们的按钮照常算「外面」，不拦

    // ================================================================
    // 左栏：目录
    // ================================================================
    const binder = mk('aside', { id: 'dk_binder', className: 'dk-panel' }, `
        <div class="dk-phead"><span class="dk-ph">目录</span><span class="dk-cap" id="dk_bcount"></span><span class="dk-sp"></span>
            <button type="button" class="dk-ib dk-sm" id="dk_bsearch" title="搜索（Ctrl+K）" aria-label="搜索">${ICON.search}</button>
            <button type="button" class="dk-ib dk-sm dk-m" id="dk_bclose" title="收起" aria-label="收起">${ICON.close}</button></div>
        <div class="dk-blist" id="dk_blist" role="list"></div>
        <div class="dk-bfoot"><div class="dk-row2"><span class="dk-cap">今天写了</span><span id="dk_daytext"></span></div>
            <div class="dk-bar"><i id="dk_daybar"></i></div>
            <div class="dk-bmodes"><button type="button" class="dk-chip" id="dk_mfocus">专注模式</button><button type="button" class="dk-chip" id="dk_mfp">聚焦段落</button></div></div>`);
    const inspector = mk('aside', { id: 'dk_inspector', className: 'dk-panel' }, `
        <div class="dk-grip dk-m" aria-hidden="true"></div>
        <div class="dk-tabs" role="tablist">
            <button type="button" class="dk-tab" data-tab="lore" role="tab">设定</button>
            <button type="button" class="dk-tab" data-tab="notes" role="tab">笔记</button>
            <span class="dk-sp"></span>
            <button type="button" class="dk-ib dk-sm dk-m" id="dk_iclose" title="收起" aria-label="收起">${ICON.close}</button>
        </div>
        <div class="dk-pane" id="dk_lore" data-pane="lore"></div>
        <div class="dk-pane" id="dk_notes" data-pane="notes">
            <section class="dk-nsec">
                <div class="dk-nh"><span>作者注</span><span class="dk-badge dk-badge-ai">会发给 AI</span></div>
                <textarea id="dk_an" class="dk-box dk-serif" spellcheck="false" placeholder="写给 AI 的长期提醒：文风、视角、别忘了的事……"></textarea>
                <button type="button" class="dk-link" id="dk_an_meta" title="在酒馆的作者注面板里改位置和频率"></button>
            </section>
            <section class="dk-nsec dk-grow">
                <div class="dk-nh"><span>便签</span><span class="dk-badge">只有你看得到</span></div>
                <textarea id="dk_pad" class="dk-box" spellcheck="false" placeholder="大纲、待定的事、灵感……"></textarea>
                <div class="dk-cap">存在这个聊天里，不进提示词。换聊天就是另一张便签。</div>
            </section>
        </div>`);
    const scrim = mk('div', { id: 'dk_scrim' });
    // 放在 #sheld 前面：CSS 用兄弟选择器 #dk_binder.dk-shut ~ #sheld 让中栏让位
    sheld.before(binder, inspector, scrim);

    const blist = byId('dk_blist');

    // ---------- 两栏开合（电脑记在 localStorage；手机上是抽屉，默认关） ----------
    function setPanel(panel, open, remember = true) {
        if (isMobile()) {
            panel.classList.toggle('dk-open', open);
            if (open) (panel === binder ? inspector : binder).classList.remove('dk-open');
            scrim.classList.toggle('dk-on', binder.classList.contains('dk-open') || inspector.classList.contains('dk-open'));
        } else {
            panel.classList.toggle('dk-shut', !open);
            if (remember) lsSet(panel === binder ? LS.binder : LS.insp, open);
        }
        byId(panel === binder ? 'dk_btn_binder' : 'dk_btn_insp')?.classList.toggle('dk-on', open);
        if (open && panel === binder) scrollCurIntoView(true);
    }
    const isOpen = panel => isMobile() ? panel.classList.contains('dk-open') : !panel.classList.contains('dk-shut');
    function layoutMode() {
        binder.classList.remove('dk-open'); inspector.classList.remove('dk-open'); scrim.classList.remove('dk-on');
        if (isMobile()) {
            binder.classList.remove('dk-shut'); inspector.classList.remove('dk-shut');
            byId('dk_btn_binder').classList.remove('dk-on'); byId('dk_btn_insp').classList.remove('dk-on');
        } else {
            setPanel(binder, lsGet(LS.binder, true), false);
            setPanel(inspector, lsGet(LS.insp, true), false);
        }
        applyCompH();
    }
    listen(byId('dk_btn_binder'), 'click', () => setPanel(binder, !isOpen(binder)));
    listen(byId('dk_btn_insp'), 'click', () => setPanel(inspector, !isOpen(inspector)));
    listen(byId('dk_bclose'), 'click', () => setPanel(binder, false));
    listen(byId('dk_iclose'), 'click', () => setPanel(inspector, false));
    listen(scrim, 'click', () => { setPanel(binder, false); setPanel(inspector, false); });
    listen(mq, 'change', layoutMode);

    // ---------- 检查器两页 ----------
    let tab = lsGet(LS.tab, 'lore');
    function setTab(t) {
        tab = t === 'notes' ? 'notes' : 'lore';
        lsSet(LS.tab, tab);
        inspector.querySelectorAll('.dk-tab').forEach(b => { const on = b.dataset.tab === tab; b.classList.toggle('dk-on', on); b.setAttribute('aria-selected', on); });
        inspector.querySelectorAll('.dk-pane').forEach(p => { p.hidden = p.dataset.pane !== tab; });
        if (tab === 'notes') loadNotes();
    }
    inspector.querySelectorAll('.dk-tab').forEach(b => listen(b, 'click', () => setTab(b.dataset.tab)));
    function openInspector(t) {
        setTab(t);
        if (!isOpen(inspector)) setPanel(inspector, true);
    }

    // ================================================================
    // 目录：每一楼一行。按签名比对，只重画变了的行；流式生成时节流
    // ================================================================
    let rowSig = [];      // 每行的签名（字数、开头、隐藏……）
    let counts = [];      // 每行字数（全文合计用）
    let draftRow = null;
    const sigOf = m => m ? `${m.is_user ? 1 : 0}${m.is_system ? 1 : 0}${m.mes?.length ?? 0}|${(m.mes || '').slice(0, 24)}|${(m.mes || '').slice(-12)}` : '';
    function rowHtml(i, m, n) {
        const me = !!m.is_user;
        const hid = !!m.is_system;
        const t = firstLine(m.mes) || (hid ? '（空）' : '…');
        return `<div class="dk-row${me ? ' dk-me' : ''}${hid ? ' dk-hid' : ''}" data-i="${i}" role="listitem" tabindex="-1" title="${esc(t)}">`
            + `<span class="dk-n">${i + 1}</span><span class="dk-who">${me ? '我' : 'AI'}</span>`
            + `<span class="dk-t">${esc(t)}</span>`
            + (hid ? '<span class="dk-hidtag" title="这一楼被隐藏了（酒馆的 /hide），不会发给 AI">不发给 AI</span>' : `<span class="dk-c">${short(n)}</span>`)
            + '</div>';
    }
    let curId = null;
    function renderBinder(full = false) {
        if (dead) return;
        const c = chat();
        if (full || rowSig.length > c.length) {
            rowSig = []; counts = [];
            blist.textContent = '';
        }
        const rows = blist.children;
        let html = '';
        const start = rowSig.length;
        for (let i = 0; i < c.length; i++) {
            const m = c[i];
            const sig = sigOf(m);
            if (i < start) {
                if (rowSig[i] === sig) continue;
                counts[i] = count(m.mes);
                rowSig[i] = sig;
                const tmp = document.createElement('div');
                tmp.innerHTML = rowHtml(i, m, counts[i]);
                rows[i]?.replaceWith(tmp.firstChild);
            } else {
                counts[i] = count(m.mes);
                rowSig[i] = sig;
                html += rowHtml(i, m, counts[i]);
            }
        }
        if (draftRow) { draftRow.remove(); }
        if (html) blist.insertAdjacentHTML('beforeend', html);
        draftRow = document.createElement('div');
        draftRow.className = 'dk-row dk-me dk-draftrow';
        draftRow.dataset.draft = '1';
        blist.append(draftRow);
        paintDraftRow();
        byId('dk_bcount').textContent = `${c.length} 段`;
        const total = counts.reduce((a, b) => a + (b || 0), 0);
        byId('dk_total').textContent = `全文 ${num(total)} 字`;
        byId('dk_cnum').textContent = String(c.length + 1);
        markCur(curId, true);
        updateTitle();
    }
    function paintDraftRow() {
        if (!draftRow) return;
        const n = count(ta.value);
        draftRow.innerHTML = `<span class="dk-n">${chat().length + 1}</span><span class="dk-who">我</span><span class="dk-t">${ta.value.trim() ? esc(firstLine(ta.value)) : '正在写…'}</span><span class="dk-c">${n ? short(n) : ''}</span>`;
    }
    // 节流：生成中最多每 400ms 重画一次（只重画变了的行，通常只有最后一行）
    let rbT = 0, rbLast = 0;
    function soonBinder(delay = 0) {
        if (rbT) return;
        const wait = Math.max(delay, 400 - (Date.now() - rbLast), 0);
        rbT = later(() => { rbT = 0; rbLast = Date.now(); renderBinder(); }, wait);
    }

    function updateTitle() {
        let name = '';
        try {
            const c = ctx();
            if (c.groupId) name = c.groups?.find(g => String(g.id) === String(c.groupId))?.name || '';
            else if (c.characterId !== undefined && c.characterId !== null) name = c.characters?.[c.characterId]?.name || '';
        } catch { /* 忽略 */ }
        byId('dk_title').textContent = name;
        byId('dk_ftitle').textContent = name;
    }

    // ---------- 点一行：跳到那一楼（不在页面上的先载入） ----------
    let stMod = null;
    const stScript = () => (stMod ||= import(new URL('script.js', document.baseURI).href).catch(() => null));
    // 酒馆往前载入楼层很慢（每载一楼都要把整个聊天查一遍，载 200 楼要半分钟），所以离得远的楼不载，先在「翻阅」小窗里看
    const LOAD_MAX = 40;
    async function jumpTo(i, force = false) {
        let node = chatEl.querySelector(`.mes[mesid="${i}"]`);
        if (!node) {
            const first = Number(chatEl.querySelector('.mes')?.getAttribute('mesid'));
            if (Number.isFinite(first) && first > i) {
                if (first - i > LOAD_MAX && !force) { openReader(i); return; }
                closeReader();
                const mod = await stScript();
                if (mod?.showMoreMessages) await mod.showMoreMessages(first - i);
                else {
                    // 拿不到函数就点酒馆的「显示更多」，一次一批，最多点 50 次
                    for (let k = 0; k < 50 && !chatEl.querySelector(`.mes[mesid="${i}"]`); k++) {
                        const more = byId('show_more_messages');
                        if (!more) break;
                        more.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
                        await new Promise(r => setTimeout(r, 60));
                    }
                }
                node = chatEl.querySelector(`.mes[mesid="${i}"]`);
            }
        }
        if (!node || dead) return;
        closeReader();
        chatEl.scrollTop += node.getBoundingClientRect().top - chatEl.getBoundingClientRect().top - 8;
        node.classList.remove('dk-flash');
        void node.offsetWidth;
        node.classList.add('dk-flash');
        later(() => node.classList.remove('dk-flash'), 1600);
        curLock = Date.now() + 400;
        markCur(i);
    }

    // ---------- 翻阅小窗：看还没载入到页面上的楼 ----------
    const reader = mk('div', { id: 'dk_reader', hidden: true }, `
        <div class="dk-rpanel" role="dialog" aria-label="翻阅">
            <div class="dk-rhead"><span id="dk_rtag" class="dk-cap"></span><span class="dk-sp"></span>
                <button type="button" class="dk-ib dk-sm" id="dk_rclose" title="关（Esc）" aria-label="关">${ICON.close}</button></div>
            <div class="dk-rbody" id="dk_rbody"></div>
            <div class="dk-rfoot">
                <button type="button" class="dk-btn" id="dk_rprev">上一楼</button><button type="button" class="dk-btn" id="dk_rnext">下一楼</button>
                <span class="dk-sp"></span><button type="button" class="dk-btn" id="dk_rload"></button>
            </div>
        </div>`);
    document.body.append(reader);
    let readerAt = -1;
    function formatMes(m, i) {
        try {
            const f = ctx().messageFormatting;
            if (f) return f(m.mes, m.name, !!m.is_system, !!m.is_user, i);
        } catch { /* 用下面的 */ }
        return plain(m.mes).split(/\n\s*\n/).map(p => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
    }
    function openReader(i) {
        const c = chat();
        const m = c[i];
        if (!m) return;
        readerAt = i;
        const me = !!m.is_user;
        byId('dk_rtag').textContent = `${i + 1} · ${me ? '我' : 'AI'} · ${num(count(m.mes))} 字${m.is_system ? ' · 不发给 AI' : ''}`;
        const body = byId('dk_rbody');
        body.className = `dk-rbody mes_text${me ? ' dk-rme' : ''}`;
        body.innerHTML = formatMes(m, i);
        body.scrollTop = 0;
        byId('dk_rprev').disabled = i <= 0;
        byId('dk_rnext').disabled = i >= c.length - 1;
        const first = Number(chatEl.querySelector('.mes')?.getAttribute('mesid'));
        const need = Number.isFinite(first) ? first - i : 0;
        const load = byId('dk_rload');
        load.hidden = need <= 0;
        load.textContent = `在聊天里打开（要先载入 ${num(need)} 楼，会卡一会儿）`;
        reader.hidden = false;
        markCur(i);
    }
    function closeReader() { reader.hidden = true; readerAt = -1; }
    listen(byId('dk_rclose'), 'click', closeReader);
    listen(reader, 'mousedown', e => { if (e.target === reader) closeReader(); });
    listen(byId('dk_rprev'), 'click', () => { const i = readerAt - 1; if (chatEl.querySelector(`.mes[mesid="${i}"]`)) jumpTo(i); else openReader(i); });
    listen(byId('dk_rnext'), 'click', () => { const i = readerAt + 1; if (chatEl.querySelector(`.mes[mesid="${i}"]`)) jumpTo(i); else openReader(i); });
    listen(byId('dk_rload'), 'click', () => { const i = readerAt; jumpTo(i, true); });

    listen(blist, 'click', e => {
        const row = e.target.closest('.dk-row');
        if (!row) return;
        if (isMobile()) setPanel(binder, false);
        if (row.dataset.draft) { ta.focus(); return; }
        jumpTo(Number(row.dataset.i));
    });

    // ---------- 当前看到的那一楼（IntersectionObserver：最上面一条压在前文上半截的） ----------
    const seen = new Set();
    let curLock = 0;
    function markCur(i, quiet = false) {
        if (i === null || i === undefined) return;
        if (!quiet && curId === i && blist.querySelector('.dk-cur')) return;
        curId = i;
        blist.querySelector('.dk-cur')?.classList.remove('dk-cur');
        const row = blist.children[i];
        if (row && !row.dataset.draft) row.classList.add('dk-cur');
        if (!quiet) scrollCurIntoView();
    }
    function scrollCurIntoView(center = false) {
        const row = blist.querySelector('.dk-cur');
        if (!row || !isOpen(binder) || binder.matches(':hover')) return;
        const top = row.offsetTop, h = row.offsetHeight, view = blist.clientHeight, st = blist.scrollTop;
        if (center || top < st || top + h > st + view) blist.scrollTop = top - (center ? view / 2 : view / 3);
    }
    // 以前文区域约 40% 高度那条线经过的楼为准（夹在两楼之间的空白里时保持上一次的）
    const io = new IntersectionObserver(entries => {
        for (const e of entries) {
            const id = Number(e.target.getAttribute('mesid'));
            if (e.isIntersecting) seen.add(id); else seen.delete(id);
        }
        if (Date.now() < curLock || !seen.size) return;
        markCur(Math.min(...seen));
    }, { root: chatEl, rootMargin: '-40% 0px -59% 0px', threshold: 0 });
    offs.push(() => io.disconnect());
    const watchMes = node => { if (node.classList?.contains('mes')) { io.observe(node); tagMes(node); } };
    chatEl.querySelectorAll('.mes').forEach(watchMes);
    // 新加的楼层（发送、收到、显示更多、换聊天重画）：观察可见性、补上楼号标签
    const chatMo = new MutationObserver(list => {
        for (const r of list) {
            r.addedNodes.forEach(watchMes);
            r.removedNodes.forEach(n => { if (n.classList?.contains('mes')) { io.unobserve(n); seen.delete(Number(n.getAttribute('mesid'))); } });
        }
    });
    chatMo.observe(chatEl, { childList: true });
    offs.push(() => chatMo.disconnect());
    // 酒馆 /hide、/unhide 只改 is_system 属性，不发事件
    const hideMo = new MutationObserver(list => {
        for (const r of list) if (r.target.classList?.contains('mes')) tagMes(r.target);
        soonBinder();
    });
    hideMo.observe(chatEl, { subtree: true, attributes: true, attributeFilter: ['is_system'] });
    offs.push(() => hideMo.disconnect());

    // ---------- 前文每楼的小标签「11 · AI · 2,140 字」：写在 .ch_name 的 data-dk 上，CSS 用 ::before 画 ----------
    function tagMes(node) {
        const i = Number(node.getAttribute('mesid'));
        const m = chat()[i];
        const name = node.querySelector('.ch_name');
        if (!m || !name) return;
        const hid = node.getAttribute('is_system') === 'true';
        const me = node.getAttribute('is_user') === 'true';
        const what = me ? '我' : (m.extra?.type === 'narrator' ? '旁白' : 'AI');
        const tag = `${i + 1} · ${what}${me ? ' · 写给 AI 的要求' : ` · ${num(count(m.mes))} 字`}${hid ? ' · 不发给 AI' : ''}`;
        if (name.dataset.dk !== tag) name.dataset.dk = tag;
    }
    const tagAll = () => chatEl.querySelectorAll('.mes').forEach(tagMes);
    offs.push(() => chatEl.querySelectorAll('.ch_name[data-dk]').forEach(n => delete n.dataset.dk));

    // ================================================================
    // 稿纸：分隔线、状态行、符号条、字数和目标、草稿
    // ================================================================
    const split = mk('div', { id: 'dk_split', title: '拖动调整前文和稿纸的高度（双击恢复）' }, '<i></i><span class="dk-fdiv"><span>以上是前文 · 以下是你正在写的</span></span>');
    formSheld.before(split);
    const chead = mk('div', { id: 'dk_chead' }, `
        <span class="dk-ctitle">稿纸 · 第 <b id="dk_cnum"></b> 段</span><span class="dk-cap" id="dk_saved"></span><span class="dk-sp"></span>
        <button type="button" class="dk-chip" id="dk_tw" title="光标所在的行一直停在稿纸中间">打字机</button>
        <button type="button" class="dk-chip" id="dk_fp" title="只有光标所在的那一段是深色，其它段变淡">聚焦段落</button>`);
    const syms = mk('div', { id: 'dk_syms' }, SYMBOLS.map(([label], i) => `<button type="button" class="dk-sym" data-i="${i}">${esc(label)}</button>`).join(''));
    sendForm.before(chead, syms);
    const cfoot = mk('div', { id: 'dk_cfoot' }, `
        <svg class="dk-ring" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="9"/><circle class="dk-ring-on" cx="11" cy="11" r="9" pathLength="100"/></svg>
        <span class="dk-ccount"><b id="dk_ccount">0</b><span class="dk-cap" id="dk_cgoal"></span></span>`);
    items.append(cfoot);
    const cont = mk('button', { type: 'button', id: 'dk_cont', className: 'dk-btn', title: '让 AI 接着上一段往下写（酒馆的「继续」）' }, '<span class="dk-pc">让 AI 接着写</span><span class="dk-m">接着写</span>');
    rightForm.prepend(cont);
    listen(cont, 'click', () => byId('option_continue')?.click());
    const fbar = mk('div', { id: 'dk_fbar' }, '<span class="dk-cap" id="dk_ftitle"></span><span class="dk-sp"></span><button type="button" class="dk-btn" id="dk_fexit">Esc 退出专注</button>');
    const fhint = mk('div', { id: 'dk_fhint', className: 'dk-cap' });
    formSheld.append(fhint);
    document.body.append(fbar);
    // 镜像层：聚焦段落时，textarea 的字变透明，后面这层按段着色（和 textarea 在同一个格子里，盒子一样大）
    const mirror = mk('div', { id: 'dk_mirror', className: 'dk-mirror', ariaHidden: 'true' });
    ta.before(mirror);
    // 量光标位置用的隐藏层（打字机）
    const measure = mk('div', { id: 'dk_measure', className: 'dk-mirror', ariaHidden: 'true' });
    document.body.append(measure);

    // ---------- 分隔线拖动 ----------
    const compKey = () => isMobile() ? LS.compHm : LS.compH;
    function applyCompH() {
        const h = lsGet(compKey(), null);
        if (h) sheld.style.setProperty('--dk-comp-user', `${h}px`); else sheld.style.removeProperty('--dk-comp-user');
    }
    offs.push(() => sheld.style.removeProperty('--dk-comp-user'));
    listen(split, 'pointerdown', e => {
        if (e.button !== 0) return;
        e.preventDefault();
        split.setPointerCapture(e.pointerId);
        split.classList.add('dk-drag');
        const box = sheld.getBoundingClientRect();
        const move = ev => {
            const h = Math.round(Math.min(box.height - 120, Math.max(140, box.bottom - ev.clientY - split.offsetHeight / 2)));
            sheld.style.setProperty('--dk-comp-user', `${h}px`);
        };
        const up = () => {
            split.classList.remove('dk-drag');
            split.removeEventListener('pointermove', move);
            split.removeEventListener('pointerup', up);
            split.removeEventListener('pointercancel', up);
            const v = parseInt(sheld.style.getPropertyValue('--dk-comp-user'), 10);
            if (v) lsSet(compKey(), v);
            syncMirror();
        };
        split.addEventListener('pointermove', move);
        split.addEventListener('pointerup', up);
        split.addEventListener('pointercancel', up);
    });
    listen(split, 'dblclick', () => { lsDel(compKey()); applyCompH(); });

    // ---------- 字数、目标 ----------
    function paintCount() {
        const n = count(ta.value);
        byId('dk_ccount').textContent = num(n);
        const goal = Number(opt('--dk-goal-session', 500)) || 0;
        byId('dk_cgoal').textContent = goal ? ` / 目标 ${num(goal)} 字` : ' 字';
        cfoot.querySelector('.dk-ring').style.display = goal ? '' : 'none';
        cfoot.querySelector('.dk-ring-on').style.strokeDasharray = `${Math.min(100, goal ? n / goal * 100 : 0)} 100`;
        fhint.textContent = `${isMobile() ? '右上角退出专注' : 'Esc 退出专注'} · 打字机${tw ? '开' : '关'} · 聚焦段落${fp ? '开' : '关'}`;
        paintDraftRow();
    }
    // 每天写了多少：存在酒馆设置里（extensionSettings.desk.daily = { 'YYYY-MM-DD': 字数 }），换设备也在，只留最近 400 天
    function dailyStore() {
        const es = ctx().extensionSettings;
        if (!es) return null;
        const d = (es.desk ||= {});
        d.daily ||= {};
        // 以前存在浏览器里的记录并进来一次
        const old = lsGet(LS.daily, null);
        if (old && typeof old === 'object') {
            for (const [k, v] of Object.entries(old)) d.daily[k] = Math.max(d.daily[k] || 0, Number(v) || 0);
            lsDel(LS.daily);
            ctx().saveSettingsDebounced?.();
        }
        return d.daily;
    }
    function paintDay() {
        const d = dailyStore() || {};
        const n = d[today()] || 0;
        const goal = Number(opt('--dk-goal-day', 2000)) || 0;
        byId('dk_daytext').textContent = goal ? `${num(n)} / ${num(goal)}` : num(n);
        byId('dk_daybar').style.width = `${goal ? Math.min(100, n / goal * 100) : 0}%`;
        binder.querySelector('.dk-bar').hidden = !goal;
    }
    function addDaily(n) {
        if (!n) return;
        const d = dailyStore();
        if (!d) return;
        d[today()] = (d[today()] || 0) + n;
        const keys = Object.keys(d).sort();
        while (keys.length > 400) delete d[keys.shift()];
        ctx().saveSettingsDebounced?.();
        paintDay();
    }
    // 主题设置改了（目标字数），两秒内跟上
    let lastGoals = '';
    const goalT = setInterval(() => {
        if (document.hidden) return;
        const g = `${opt('--dk-goal-session', 500)}|${opt('--dk-goal-day', 2000)}`;
        if (g !== lastGoals) { lastGoals = g; paintCount(); paintDay(); }
    }, 2000);
    offs.push(() => clearInterval(goalT));

    // ---------- 草稿：按聊天存 ----------
    let draftChat = null;     // 草稿属于哪个聊天
    let saveT = 0;
    let quiet = false;        // 自己改 textarea 时不当成用户输入
    function saveDraft() {
        if (saveT) { clearTimeout(saveT); timers.delete(saveT); saveT = 0; }
        if (!draftChat) return;
        const v = ta.value;
        if (v.trim()) {
            const t = Date.now();
            lsSet(LS.draft + draftChat, { v, t });
            byId('dk_saved').textContent = `草稿已存 ${hhmm(t)}`;
        } else {
            lsDel(LS.draft + draftChat);
            byId('dk_saved').textContent = '';
        }
    }
    function setText(v) {
        quiet = true;
        ta.value = v;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        quiet = false;
    }
    // first：刚载入时，输入框里是酒馆自己恢复的上次内容。这个聊天没存过草稿就留着它
    function loadDraft(first = false) {
        if (saveT) saveDraft();
        const id = chatId();
        draftChat = id;
        const d = id ? lsGet(LS.draft + id, null) : null;
        if (d?.v) {
            if (ta.value !== d.v) setText(d.v);
            byId('dk_saved').textContent = `草稿已存 ${hhmm(d.t)}`;
        } else {
            if (!first && ta.value) setText('');
            byId('dk_saved').textContent = '';
            if (first && ta.value.trim()) saveDraft();
        }
        paintCount();
        syncMirror();
    }
    listen(ta, 'input', () => {
        paintCount();
        syncMirror();
        if (tw) centerCaretSoon();
        if (quiet) return;
        if (saveT) { clearTimeout(saveT); timers.delete(saveT); }
        saveT = later(() => { saveT = 0; saveDraft(); }, 700);
    });
    offs.push(() => { if (saveT) saveDraft(); });

    // ---------- 打字机 / 聚焦段落 ----------
    let tw = !!lsGet(LS.tw, false);
    let fp = !!lsGet(LS.fp, false);
    const MIRROR_PROPS = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariant', 'fontFeatureSettings', 'fontVariationSettings',
        'fontKerning', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textIndent', 'textTransform', 'textAlign', 'tabSize', 'direction',
        'whiteSpace', 'wordBreak', 'overflowWrap', 'lineBreak', 'hyphens', 'textSpacingTrim', 'textAutospace', 'textRendering',
        'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing'];
    function copyStyle(dst) {
        const cs = getComputedStyle(ta);
        for (const p of MIRROR_PROPS) if (cs[p] !== undefined) dst.style[p] = cs[p];
        dst.style.whiteSpace = 'pre-wrap';
        dst.style.overflowWrap = 'break-word';
        dst.style.borderStyle = 'solid';
        dst.style.borderColor = 'transparent';
        // textarea 出了滚动条，字就窄一条：镜像右边多留同样宽
        const bar = ta.offsetWidth - ta.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
        if (bar > 0) dst.style.paddingRight = `${parseFloat(cs.paddingRight) + bar}px`;
        return cs;
    }
    // 光标在第几段（按换行分）
    const paraAt = (v, pos) => v.slice(0, pos).split('\n').length - 1;
    let mirrorRaf = 0;
    function syncMirror() {
        if (!fp || dead) return;
        if (mirrorRaf) return;
        mirrorRaf = requestAnimationFrame(() => {
            mirrorRaf = 0;
            copyStyle(mirror);
            const v = ta.value;
            const cur = paraAt(v, ta.selectionStart ?? 0);
            const lines = v.split('\n');
            mirror.innerHTML = lines.map((l, i) => `<span class="${i === cur ? 'dk-on' : 'dk-dim'}">${esc(l)}</span>`).join('\n') + '​';
            mirror.scrollTop = ta.scrollTop;
        });
    }
    function setFp(on) {
        fp = on;
        lsSet(LS.fp, on);
        sendForm.classList.toggle('dk-fp', on);
        byId('dk_fp').classList.toggle('dk-on', on);
        byId('dk_fp').setAttribute('aria-pressed', on);
        byId('dk_mfp').classList.toggle('dk-on', on);
        if (on) syncMirror(); else mirror.textContent = '';
        paintCount();
    }
    function caretY() {
        const cs = copyStyle(measure);
        measure.style.width = `${ta.offsetWidth}px`;
        measure.textContent = ta.value.slice(0, ta.selectionStart ?? 0);
        const mark = document.createElement('span');
        mark.textContent = '​';
        measure.append(mark);
        const y = mark.offsetTop;
        const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.9;
        measure.textContent = '';
        return { y, lh };
    }
    let twRaf = 0;
    function centerCaretSoon() {
        if (twRaf) return;
        twRaf = requestAnimationFrame(() => {
            twRaf = 0;
            if (!tw || document.activeElement !== ta) return;
            const { y, lh } = caretY();
            ta.scrollTop = Math.max(0, y + lh / 2 - ta.clientHeight / 2);
            if (fp) mirror.scrollTop = ta.scrollTop;
        });
    }
    // 打字机要让最后一行也能停到中间：底下垫半个稿纸高
    const taRo = new ResizeObserver(() => {
        sendForm.style.setProperty('--dk-tw-pad', `${Math.round(ta.clientHeight / 2)}px`);
        syncMirror();
    });
    taRo.observe(ta);
    offs.push(() => { taRo.disconnect(); sendForm.style.removeProperty('--dk-tw-pad'); sendForm.classList.remove('dk-tw', 'dk-fp'); });
    function setTw(on) {
        tw = on;
        lsSet(LS.tw, on);
        sendForm.classList.toggle('dk-tw', on);
        byId('dk_tw').classList.toggle('dk-on', on);
        byId('dk_tw').setAttribute('aria-pressed', on);
        if (on) centerCaretSoon();
        paintCount();
    }
    listen(byId('dk_tw'), 'click', () => setTw(!tw));
    listen(byId('dk_fp'), 'click', () => setFp(!fp));
    listen(ta, 'scroll', () => { if (fp) mirror.scrollTop = ta.scrollTop; });
    const onCaret = () => { if (fp) syncMirror(); if (tw) centerCaretSoon(); };
    listen(ta, 'keyup', onCaret);
    listen(ta, 'click', onCaret);
    listen(ta, 'focus', onCaret);
    listen(document, 'selectionchange', () => { if (document.activeElement === ta) onCaret(); });

    // ---------- 手机符号条 ----------
    function insertPair(a, b) {
        ta.focus();
        const s = ta.selectionStart, e = ta.selectionEnd;
        const sel = ta.value.slice(s, e);
        const text = b && sel ? a + sel + b : a + b;
        // execCommand 能进撤销记录；不行就 setRangeText
        let ok = false;
        try { ok = document.execCommand('insertText', false, text); } catch { ok = false; }
        if (!ok) { ta.setRangeText(text, s, e, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
        if (b && !sel) { const p = s + a.length; ta.setSelectionRange(p, p); }
        else if (b && sel) { ta.setSelectionRange(s + a.length, s + a.length + sel.length); }
    }
    listen(syms, 'pointerdown', e => { if (e.target.closest('.dk-sym')) e.preventDefault(); });   // 不让输入框失焦（键盘别收起来）
    listen(syms, 'click', e => {
        const btn = e.target.closest('.dk-sym');
        if (!btn) return;
        const [, a, b] = SYMBOLS[Number(btn.dataset.i)];
        insertPair(a, b);
    });

    // ================================================================
    // 专注模式
    // ================================================================
    function setFocus(on) {
        root.classList.toggle('dk-focus', on);
        byId('dk_btn_focus').classList.toggle('dk-on', on);
        byId('dk_mfocus').classList.toggle('dk-on', on);
        byId('dk_fexit').textContent = isMobile() ? '退出专注' : 'Esc 退出专注';
        paintCount();
        if (on) {
            if (isMobile()) { setPanel(binder, false); setPanel(inspector, false); }
            later(() => { chatEl.scrollTop = chatEl.scrollHeight; ta.focus(); syncMirror(); }, 30);
        } else {
            later(() => { chatEl.scrollTop = chatEl.scrollHeight; syncMirror(); }, 30);
        }
    }
    listen(byId('dk_btn_focus'), 'click', () => setFocus(!root.classList.contains('dk-focus')));
    listen(byId('dk_fexit'), 'click', () => setFocus(false));
    listen(byId('dk_mfocus'), 'click', () => setFocus(!root.classList.contains('dk-focus')));
    listen(byId('dk_mfp'), 'click', () => setFp(!fp));

    // ================================================================
    // Ctrl+K 搜索
    // ================================================================
    const sbox = mk('div', { id: 'dk_search', hidden: true }, `
        <div class="dk-spanel" role="dialog" aria-label="搜索">
            <div class="dk-sinput">${ICON.search}<input id="dk_sq" type="search" autocomplete="off" placeholder="搜楼层正文、设定、便签……"><span class="dk-cap">Esc 关</span></div>
            <div class="dk-sres" id="dk_sres"></div>
        </div>`);
    document.body.append(sbox);
    const sq = byId('dk_sq'), sres = byId('dk_sres');
    let sItems = [], sOn = 0, sSeq = 0;
    function openSearch() {
        if (isMobile()) { setPanel(binder, false); setPanel(inspector, false); }
        sbox.hidden = false;
        sq.value = '';
        runSearch();
        sq.focus();
    }
    const closeSearch = () => { sbox.hidden = true; };
    const snippet = (text, q) => {
        const lo = text.toLowerCase(), at = lo.indexOf(q.toLowerCase());
        if (at < 0) return esc(text.slice(0, 60));
        const s = Math.max(0, at - 18);
        return (s ? '…' : '') + esc(text.slice(s, at)) + '<mark>' + esc(text.slice(at, at + q.length)) + '</mark>' + esc(text.slice(at + q.length, at + q.length + 40));
    };
    function paintResults() {
        let html = '', group = '';
        sItems.forEach((it, i) => {
            if (it.group !== group) { group = it.group; html += `<div class="dk-sgroup">${esc(group)}</div>`; }
            html += `<div class="dk-sitem${i === sOn ? ' dk-on' : ''}" data-i="${i}"><div class="dk-stitle">${it.titleHtml ?? esc(it.title)}</div>${it.sub ? `<div class="dk-ssub">${it.subHtml ?? esc(it.sub)}</div>` : ''}</div>`;
        });
        const q = sq.value.trim();
        sres.innerHTML = html || `<div class="dk-sempty">${q ? '没找到' : '输入要找的字。方向键选，回车打开'}</div>`;
        sres.querySelector('.dk-on')?.scrollIntoView({ block: 'nearest' });
    }
    let sT = 0;
    function runSearch() {
        if (sT) { clearTimeout(sT); timers.delete(sT); }
        sT = later(() => { sT = 0; doSearch(); }, 120);
    }
    function doSearch() {
        const q = sq.value.trim();
        const seq = ++sSeq;
        sItems = []; sOn = 0;
        if (!q) { paintResults(); return; }
        const ql = q.toLowerCase();
        const c = chat();
        let hits = 0;
        for (let i = c.length - 1; i >= 0 && hits < 60; i--) {
            const t = plain(c[i].mes);
            if (!t.toLowerCase().includes(ql)) continue;
            hits++;
            sItems.push({ group: '楼层', title: `${i + 1} · ${c[i].is_user ? '我' : 'AI'}`, subHtml: snippet(t.replace(/\s+/g, ' '), q), sub: '1', run: () => jumpTo(i) });
        }
        const md = ctx().chatMetadata || {};
        if (String(md.desk_notes || '').toLowerCase().includes(ql)) {
            sItems.push({ group: '笔记', title: '便签', subHtml: snippet(String(md.desk_notes).replace(/\s+/g, ' '), q), sub: '1', run: () => openNote('dk_pad', q) });
        }
        const an = String($('#extension_floating_prompt').val() || '');
        if (an.toLowerCase().includes(ql)) {
            sItems.push({ group: '笔记', title: '作者注', subHtml: snippet(an.replace(/\s+/g, ' '), q), sub: '1', run: () => openNote('dk_an', q) });
        }
        paintResults();
        // 设定条目：desk-lore.js 给，异步；回来时搜的字变了就丢掉
        if (lore?.search) {
            Promise.resolve().then(() => lore.search(q)).then(list => {
                if (dead || seq !== sSeq || !Array.isArray(list) || !list.length) return;
                const add = list.slice(0, 30).map(x => ({ group: '设定', title: String(x.title ?? ''), sub: String(x.sub ?? ''), run: () => { openInspector('lore'); try { x.open?.(); } catch (e) { console.warn('[写字台] 打开设定条目失败', e); } } }));
                // 设定放在楼层前面（通常更想找设定）
                const keep = sItems[sOn];
                sItems = [...add, ...sItems];
                sOn = keep ? sItems.indexOf(keep) : 0;
                paintResults();
            }).catch(e => console.warn('[写字台] 设定搜索失败', e));
        }
    }
    function openNote(id, q) {
        openInspector('notes');
        later(() => {
            const box = byId(id);
            box.focus();
            const at = box.value.toLowerCase().indexOf(q.toLowerCase());
            if (at >= 0) box.setSelectionRange(at, at + q.length);
        }, 60);
    }
    function pick(i) {
        const it = sItems[i];
        if (!it) return;
        closeSearch();
        it.run();
    }
    listen(sq, 'input', runSearch);
    listen(sq, 'keydown', e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!sItems.length) return;
            sOn = (sOn + (e.key === 'ArrowDown' ? 1 : -1) + sItems.length) % sItems.length;
            paintResults();
        } else if (e.key === 'Enter') { e.preventDefault(); pick(sOn); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSearch(); }
    });
    listen(sres, 'click', e => { const it = e.target.closest('.dk-sitem'); if (it) pick(Number(it.dataset.i)); });
    listen(sbox, 'mousedown', e => { if (e.target === sbox) closeSearch(); });
    listen(byId('dk_bsearch'), 'click', openSearch);

    listen(document, 'keydown', e => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'k' || e.key === 'K')) {
            e.preventDefault();
            e.stopPropagation();
            if (sbox.hidden) openSearch(); else closeSearch();
            return;
        }
        if (e.key === 'Escape') {
            if (!sbox.hidden) { e.preventDefault(); e.stopPropagation(); closeSearch(); return; }
            if (!reader.hidden) { e.preventDefault(); e.stopPropagation(); closeReader(); return; }
            if (isMobile() && (isOpen(binder) || isOpen(inspector))) { setPanel(binder, false); setPanel(inspector, false); return; }
            if (root.classList.contains('dk-focus') && !document.querySelector('dialog[open], .drawer-content.openDrawer')) { e.preventDefault(); setFocus(false); }
        }
    }, true);

    // ================================================================
    // 笔记页：作者注（酒馆自己的 #extension_floating_prompt）、便签（chat_metadata.desk_notes）
    // ================================================================
    const an = byId('dk_an'), pad = byId('dk_pad'), anMeta = byId('dk_an_meta');
    function anMetaText() {
        const md = ctx().chatMetadata || {};
        const pos = Number(md.note_position ?? 1), depth = Number(md.note_depth ?? 4), every = Number(md.note_interval ?? 1);
        const where = pos === 1 ? `插在倒数第 ${depth} 条消息前面` : pos === 2 ? '插在提示词最前面' : '插在角色设定后面';
        const when = every === 0 ? '现在不发送（频率是 0）' : every === 1 ? '每轮都带' : `每 ${every} 轮带一次`;
        return `${where} · ${when} ›`;
    }
    function loadNotes() {
        const has = !!chatId();
        const st = $('#extension_floating_prompt');
        if (document.activeElement !== an) an.value = String(st.val() ?? '');
        if (document.activeElement !== pad) pad.value = String(ctx().chatMetadata?.desk_notes ?? '');
        an.disabled = pad.disabled = !has;
        anMeta.textContent = has ? anMetaText() : '先打开一个聊天';
    }
    listen(an, 'input', () => {
        const st = $('#extension_floating_prompt');
        if (st.length && st.val() !== an.value) st.val(an.value).trigger('input');
    });
    listen(pad, 'input', () => {
        const c = ctx();
        if (!chatId() || !c.chatMetadata) return;
        c.chatMetadata.desk_notes = pad.value;
        c.saveMetadataDebounced?.();
    });
    listen(anMeta, 'click', () => { if (chatId()) byId('option_toggle_AN')?.click(); });
    // 用户在酒馆的作者注面板里改了，这边跟上（酒馆用 jQuery 触发 input，原生监听收不到，所以用 jQuery 绑）
    const anSync = () => { if (tab === 'notes') loadNotes(); };
    $(document).on('input.dkdesk change.dkdesk', '#extension_floating_prompt, #extension_floating_depth, #extension_floating_interval, input[name="extension_floating_position"]', anSync);
    offs.push(() => $(document).off('.dkdesk'));

    // ================================================================
    // 设定页：desk-lore.js
    // ================================================================
    let lore = null;
    const lorePane = byId('dk_lore');
    // 空闲时再挂设定栏（打开酒馆那一下少排一次版）；最多等 3 秒
    const idle = window.requestIdleCallback ? (f => window.requestIdleCallback(f, { timeout: 3000 })) : (f => setTimeout(f, 600));
    idle(async () => {
        try {
            const url = new URL('./desk-lore.js' + new URL(import.meta.url).search, import.meta.url).href;
            const m = await import(url);
            if (dead) return;
            const fn = m.mountLore || m.default;
            const r = await fn?.({ root: lorePane, st: ctx(), isMobile, toast });
            if (dead) { try { (r?.cleanup || r)?.(); } catch { /* 忽略 */ } return; }
            lore = r && typeof r === 'object' ? r : (typeof r === 'function' ? { cleanup: r } : null);
            if (!lore && !lorePane.childElementCount) lorePane.innerHTML = '<div class="dk-empty">设定栏还没做好。</div>';
        } catch (e) {
            console.warn('[写字台] 设定栏载入失败', e);
            if (!dead) lorePane.innerHTML = '<div class="dk-empty">设定栏没载入成功。世界书可以在顶栏的「世界书」里改。</div>';
        }
    });
    offs.push(() => { try { lore?.cleanup?.(); } catch (e) { console.warn('[写字台] 设定栏清理失败', e); } lore = null; });

    // ================================================================
    // 酒馆的事件
    // ================================================================
    const c0 = ctx();
    const T = c0.eventTypes || {};
    const onEv = (e, f) => { if (e && c0.eventSource) { c0.eventSource.on(e, f); offs.push(() => c0.eventSource.removeListener?.(e, f)); } };
    function onChat() {
        rowSig = []; counts = []; curId = null; seen.clear();
        renderBinder(true);
        later(() => { tagAll(); renderBinder(); const last = chat().length - 1; if (last >= 0) markCur(last); scrollCurIntoView(true); }, 50);
        loadDraft();
        later(loadNotes, 80);
    }
    onEv(T.CHAT_CHANGED, onChat);
    // 发出去的字数记进今天
    onEv(T.MESSAGE_SENT, i => {
        const m = chat()[Number(i)];
        if (m?.is_user) addDaily(count(m.mes));
        soonBinder();
    });
    const onMes = i => {
        soonBinder();
        const n = chatEl.querySelector(`.mes[mesid="${Number(i)}"]`);
        if (n) tagMes(n);
    };
    for (const e of [T.MESSAGE_RECEIVED, T.MESSAGE_EDITED, T.MESSAGE_SWIPED, T.MESSAGE_UPDATED, T.CHARACTER_MESSAGE_RENDERED, T.USER_MESSAGE_RENDERED]) onEv(e, onMes);
    onEv(T.MESSAGE_DELETED, () => { renderBinder(true); tagAll(); });
    onEv(T.MORE_MESSAGES_LOADED, () => tagAll());
    // 生成中：节流更新最后一行和它的字数标签
    let streamT = 0;
    onEv(T.STREAM_TOKEN_RECEIVED, () => {
        soonBinder();
        if (streamT) return;
        streamT = later(() => { streamT = 0; const n = chatEl.querySelector('.mes.last_mes'); if (n) tagMes(n); }, 600);
    });
    onEv(T.GENERATION_ENDED, () => { soonBinder(); tagAll(); });
    onEv(T.GENERATION_STOPPED, () => { soonBinder(); tagAll(); });

    // ================================================================
    // 开始
    // ================================================================
    layoutMode();
    setTab(tab);
    setTw(tw);
    setFp(fp);
    renderBinder(true);
    tagAll();
    loadDraft(true);
    paintDay();
    later(() => { const last = chat().length - 1; if (last >= 0 && curId === null) markCur(last); scrollCurIntoView(true); }, 300);

    return () => {
        dead = true;
        if (mirrorRaf) cancelAnimationFrame(mirrorRaf);
        if (twRaf) cancelAnimationFrame(twRaf);
        for (const f of offs.reverse()) { try { f(); } catch (e) { console.warn('[写字台] 清理失败', e); } }
        for (const el of made) el.remove();
        chatEl.querySelectorAll('.dk-flash').forEach(n => n.classList.remove('dk-flash'));
    };
}
