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
// 符号条上的动作键：光标左右移、段首缩进（当前段开头插两个全角空格）、撤销
const SYM_ACTS = [['left', '←', '光标左移'], ['right', '→', '光标右移'], ['indent', '缩进', '段首缩进（两个全角空格）'], ['undo', '撤销', '撤销']];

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
// 章节标记：某一行以【第X章】「第X章」或 Chapter N / CHAPTER N / Ch. N / Part N 开头，就从这一楼起算一章
const CH_NUM = '[〇零一二两三四五六七八九十百千万0-9０-９]+';
const CH_RE = new RegExp(`^[\\s#>*_]*(?:【\\s*(第${CH_NUM}章[^】]{0,30})】|「\\s*(第${CH_NUM}章[^」]{0,30})」|((?:Chapter|CHAPTER|Ch\\.|CH\\.|Part|PART)\\s*(?:\\d+|[IVXLC]+)\\b[^\\n]{0,30}))`);
// 单独成行的标题：行首（可带 # 号、空白）是「第X章」或 Chapter/CHAPTER/Ch./Part N，整行不长于 30 字，后面可以跟章名
// （「第十二章 雾散」「## Chapter 3: Fog」算；「第十二章的内容……」这种句子不算：章字后面得是空白或标点）
const CH_LINE_ZH = new RegExp(`^(第${CH_NUM}章)(?:[\\s:：·、.．\\-—–]+\\S.*)?$`);
const CH_LINE_EN = /^(?:Chapter|CHAPTER|Ch\.|CH\.|Part|PART)\s*(?:\d+|[IVXLC]+)(?:[\s:：.\-—–]+\S.*)?$/;
function chapterOf(s) {
    const t = String(s ?? '');
    if (!/章|chapter|ch\.|part/i.test(t)) return null;
    for (const raw of t.replace(/<[^>]*>/g, '').split('\n')) {
        const m = raw.match(CH_RE);
        if (m && (m[1] || m[2])) return (m[1] || m[2]).trim();
        const line = raw.replace(/^[\s#>*_]+/, '').replace(/[\s*_]+$/, '');
        if (!line || line.length > 30) continue;
        if (CH_LINE_ZH.test(line) || CH_LINE_EN.test(line)) return line;
    }
    return null;
}
// 楼层时间：「2026年12月1日 20:11」这类只留月日和时间
const shortDate = s => { const m = String(s ?? '').match(/(\d{1,2})月(\d{1,2})日\s*(\d{1,2}:\d{2})/); return m ? `${m[1]}-${m[2]} ${m[3]}` : ''; };
// 两行摘要：前 90 个字
const summary = s => plain(s).replace(/\s+/g, ' ').trim().slice(0, 90);

// 整楼都是网页代码（角色卡的美化）：去掉标签后没字，原文里却有标签
const isWeb = (s, n = count(s)) => !n && /<[a-z!][^>]*>/i.test(String(s ?? ''));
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
    tools: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg>',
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
        <button type="button" class="dk-ib" id="dk_btn_tools" title="工具" aria-label="工具">${ICON.tools}</button>
        <button type="button" class="dk-ib" id="dk_btn_insp" title="设定和笔记" aria-label="设定和笔记"><span class="dk-pc">${ICON.insp}</span><span class="dk-m">${ICON.doc}</span></button>`);
    // 手机：浮动圆角顶栏（≡ 目录 / 聊天名 / 设定 / 工具），酒馆的顶栏图标收进「工具」面板。主题设置「手机顶栏」选「酒馆原来的顶栏」就不用它
    const mbar = mk('div', { id: 'dk_mbar' }, `
        <button type="button" class="dk-ib" id="dk_m_binder" title="目录" aria-label="目录">${ICON.menu}</button>
        <span class="dk-mtitle" id="dk_mtitle"></span>
        <button type="button" class="dk-ib" id="dk_m_insp" title="设定和笔记" aria-label="设定和笔记">${ICON.doc}</button>
        <button type="button" class="dk-ib" id="dk_m_tools" title="工具" aria-label="工具">${ICON.tools}</button>`);
    document.body.append(mbar);
    holder.prepend(tbL);
    holder.append(tbR);
    // 酒馆在 <html> 上听 mousedown / touchstart：点在抽屉外面就把抽屉收起。我们的按钮照常算「外面」，不拦

    // ================================================================
    // 左栏：目录
    // ================================================================
    const binder = mk('aside', { id: 'dk_binder', className: 'dk-panel' }, `
        <div class="dk-phead"><div class="dk-seg" role="tablist"><button type="button" class="dk-segb" data-seg="toc" role="tab">目录</button><button type="button" class="dk-segb" data-seg="recent" role="tab">最近</button><button type="button" class="dk-segb" data-seg="preset" role="tab">预设</button></div>
            <span class="dk-cap" id="dk_bcount"></span><span class="dk-sp"></span>
            <button type="button" class="dk-ib dk-sm" id="dk_bsearch" title="搜索（Ctrl+K）" aria-label="搜索">${ICON.search}</button>
            <button type="button" class="dk-ib dk-sm dk-m" id="dk_bclose" title="收起" aria-label="收起">${ICON.close}</button></div>
        <div class="dk-blist" id="dk_blist" role="list"></div>
        <div class="dk-recent" id="dk_recent" hidden>
            <div class="dk-rlinks"><button type="button" class="dk-link" id="dk_allchats">全部聊天…</button><button type="button" class="dk-link" id="dk_charlist">角色列表</button></div>
            <div class="dk-rlist" id="dk_rlist" role="list"></div>
        </div>
        <div class="dk-pane dk-bpane" id="dk_preset" hidden></div>
        <div class="dk-bfoot"><div class="dk-row2"><span class="dk-cap">今天写了</span><span id="dk_daytext"></span></div>
            <div class="dk-bar"><i id="dk_daybar"></i></div></div>`);
    const inspector = mk('aside', { id: 'dk_inspector', className: 'dk-panel' }, `
        <div class="dk-grip dk-m" aria-hidden="true"></div>
        <div class="dk-tabs" role="tablist">
            <button type="button" class="dk-tab" data-tab="lore" role="tab">设定</button>
            <button type="button" class="dk-tab" data-tab="char" role="tab">角色</button>
            <button type="button" class="dk-tab" data-tab="notes" role="tab">笔记</button>
            <span class="dk-sp"></span>
            <button type="button" class="dk-ib dk-sm dk-m" id="dk_iclose" title="收起" aria-label="收起">${ICON.close}</button>
        </div>
        <div class="dk-pane" id="dk_lore" data-pane="lore"></div>
        <div class="dk-pane" id="dk_char" data-pane="char" hidden></div>
        <div class="dk-pane" id="dk_notes" data-pane="notes">
            <section class="dk-nsec">
                <div class="dk-nh"><span>作者注</span><span class="dk-badge dk-badge-ai">会发给 AI</span><span class="dk-sp"></span><button type="button" class="dk-max fa-solid fa-maximize" data-for="dk_an" title="放大编辑" aria-label="放大编辑"></button></div>
                <textarea id="dk_an" class="dk-box dk-serif" spellcheck="false" placeholder="写给 AI 的长期提醒：文风、视角、别忘了的事……"></textarea>
                <button type="button" class="dk-link" id="dk_an_meta" title="在酒馆的作者注面板里改位置和频率"></button>
            </section>
            <section class="dk-nsec dk-grow">
                <div class="dk-nh"><span>便签</span><span class="dk-badge">只有你看得到</span><span class="dk-sp"></span><button type="button" class="dk-max fa-solid fa-maximize" data-for="dk_pad" title="放大编辑" aria-label="放大编辑"></button></div>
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
    listen(byId('dk_m_binder'), 'click', () => setPanel(binder, !isOpen(binder)));
    listen(byId('dk_m_insp'), 'click', () => setPanel(inspector, !isOpen(inspector)));
    listen(byId('dk_btn_insp'), 'click', () => setPanel(inspector, !isOpen(inspector)));
    listen(byId('dk_bclose'), 'click', () => setPanel(binder, false));
    listen(byId('dk_iclose'), 'click', () => setPanel(inspector, false));
    listen(scrim, 'click', () => { setPanel(binder, false); setPanel(inspector, false); });
    // 手机：设定 / 预设 / 角色页里的「在酒馆里完整打开」——先收起我们的抽屉，酒馆的抽屉关掉后就回到写作页
    const toST = e => {
        if (!isMobile()) return;
        const b = e.target.closest?.('button, a, [role="button"], [data-act]');
        if (b && /在酒馆里/.test(b.textContent || '')) { setPanel(binder, false); setPanel(inspector, false); }
    };
    listen(binder, 'click', toST, true);
    listen(inspector, 'click', toST, true);
    listen(mq, 'change', layoutMode);

    // ---------- 检查器两页 ----------
    let tab = lsGet(LS.tab, 'lore');
    function setTab(t) {
        tab = ['notes', 'char'].includes(t) ? t : 'lore';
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
        const web = isWeb(m.mes, n);
        const t = web ? '' : (firstLine(m.mes) || (hid ? '（空）' : '…'));
        return `<div class="dk-row${me ? ' dk-me' : ''}${hid ? ' dk-hid' : ''}" data-i="${i}" role="listitem" tabindex="-1" title="${web ? '这一楼整楼是网页（角色卡的美化），没有正文字' : esc(t)}">`
            + `<span class="dk-n">${i + 1}</span><span class="dk-who">${me ? '我' : 'AI'}</span>`
            + `<span class="dk-t">${web ? '<span class="dk-webtag">网页</span>' : esc(t)}</span>`
            + (hid ? '<span class="dk-hidtag" title="这一楼被隐藏了（酒馆的 /hide），不会发给 AI">不发给 AI</span>' : `<span class="dk-c">${web ? '—' : short(n)}</span>`)
            // 手机上的三层：粗体「第 12 段 · AI」/ 两行摘要 / 时间 · 字数（电脑上不显示）
            + `<span class="dk-rt">第 ${i + 1} 段 · ${me ? '我' : 'AI'}${hid ? '<span class="dk-hidtag">不发给 AI</span>' : ''}</span>`
            + `<span class="dk-rs">${web ? '<span class="dk-webtag">网页</span>' : esc(summary(m.mes))}</span>`
            + `<span class="dk-rm">${esc([shortDate(m.send_date), web ? '—' : `${num(n)} 字`].filter(Boolean).join(' · '))}</span>`
            + '</div>';
    }
    let curId = null;
    // 目录的每一行记在 rowEls[i]（分章以后行不全在 blist 底下，不能按 children 取）
    let rowEls = [];
    let heads = [];        // 每楼的章节标记（没有就是 null）
    let chapSig = '';
    let lastBody = null;   // 新行往哪里加（最后一章的身体，没分章就是 blist）
    const shutKey = () => `dk_chap_shut:${chatId() || ''}`;
    let chapShut = new Set();
    function chapterHead(start, end, title) {
        let n = 0;
        for (let k = start; k < end; k++) n += counts[k] || 0;
        const shut = chapShut.has(title + '@' + start);
        return `<button type="button" class="dk-chap${shut ? ' dk-shut' : ''}" data-ch="${esc(title)}@${start}" aria-expanded="${!shut}"><svg class="dk-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg><span class="dk-chn">${esc(title)}</span><span class="dk-chm">${end - start} 段 · ${short(n)} 字</span></button>`;
    }
    function renderBinder(full = false) {
        if (dead) return;
        const c = chat();
        // 先算每楼的签名、字数、章节标记
        const changed = [];
        if (full || rowSig.length > c.length) { rowSig = []; counts = []; heads = []; full = true; }
        const start = rowSig.length;
        for (let i = 0; i < c.length; i++) {
            const sig = sigOf(c[i]);
            if (i < start && rowSig[i] === sig) continue;
            rowSig[i] = sig;
            counts[i] = count(c[i].mes);
            heads[i] = chapterOf(c[i].mes);
            if (i < start) changed.push(i);
        }
        const chaps = [];
        for (let i = 0; i < c.length; i++) if (heads[i]) chaps.push({ i, title: heads[i] });
        const sig = chaps.map(x => `${x.i}:${x.title}`).join('|');
        if (sig !== chapSig) { full = true; chapSig = sig; }
        if (full) {
            chapShut = new Set(lsGet(shutKey(), []) || []);
            let html = '';
            if (!chaps.length) {
                for (let i = 0; i < c.length; i++) html += rowHtml(i, c[i], counts[i]);
                blist.innerHTML = html;
                lastBody = blist;
            } else {
                // 第一章之前的楼归「开头」
                const groups = [];
                if (chaps[0].i > 0) groups.push({ i: 0, title: '开头' });
                groups.push(...chaps);
                groups.forEach((g, k) => {
                    const end = k + 1 < groups.length ? groups[k + 1].i : c.length;
                    let rows = '';
                    for (let i = g.i; i < end; i++) rows += rowHtml(i, c[i], counts[i]);
                    const shut = chapShut.has(g.title + '@' + g.i);
                    html += `<div class="dk-cgroup">${chapterHead(g.i, end, g.title)}<div class="dk-cbody"${shut ? ' hidden' : ''}>${rows}</div></div>`;
                });
                blist.innerHTML = html;
                lastBody = blist.querySelector('.dk-cgroup:last-child .dk-cbody');
            }
            rowEls = [...blist.querySelectorAll('.dk-row[data-i]')];
        } else {
            for (const i of changed) {
                const tmp = document.createElement('div');
                tmp.innerHTML = rowHtml(i, c[i], counts[i]);
                const el = tmp.firstChild;
                rowEls[i]?.replaceWith(el);
                rowEls[i] = el;
            }
            if (c.length > rowEls.length) {
                let html = '';
                for (let i = rowEls.length; i < c.length; i++) html += rowHtml(i, c[i], counts[i]);
                draftRow?.remove();
                lastBody.insertAdjacentHTML('beforeend', html);
                rowEls = [...blist.querySelectorAll('.dk-row[data-i]')];
            }
            // 各章的段数、字数
            if (chaps.length) {
                blist.querySelectorAll('.dk-cgroup').forEach(g => {
                    const rows = g.querySelectorAll('.dk-row[data-i]');
                    let n = 0;
                    rows.forEach(r => { n += counts[Number(r.dataset.i)] || 0; });
                    g.querySelector('.dk-chm').textContent = `${rows.length} 段 · ${short(n)} 字`;
                });
            }
        }
        draftRow?.remove();
        draftRow = document.createElement('div');
        draftRow.className = 'dk-row dk-me dk-draftrow';
        draftRow.dataset.draft = '1';
        blist.append(draftRow);
        paintDraftRow();
        byId('dk_bcount').textContent = chaps.length ? `${chaps.length} 章 · ${c.length} 段` : `${c.length} 段`;
        const total = counts.reduce((x, y) => x + (y || 0), 0);
        byId('dk_total').textContent = `全文 ${num(total)} 字`;
        byId('dk_cnum').textContent = String(c.length + 1);
        markCur(curId, true);
        updateTitle();
    }
    function paintDraftRow() {
        if (!draftRow) return;
        const n = count(ta.value);
        const t = ta.value.trim() ? esc(firstLine(ta.value)) : '正在写…';
        draftRow.innerHTML = `<span class="dk-n">${chat().length + 1}</span><span class="dk-who">我</span><span class="dk-t">${t}</span><span class="dk-c">${n ? short(n) : ''}</span>`
            + `<span class="dk-rt">第 ${chat().length + 1} 段 · 我</span><span class="dk-rs">${t}</span><span class="dk-rm">稿纸${n ? ` · ${num(n)} 字` : ''}</span>`;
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
        byId('dk_mtitle').textContent = name;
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
        const ch = e.target.closest('.dk-chap');
        if (ch) {
            const body = ch.nextElementSibling;
            const shut = !body.hidden;
            body.hidden = shut;
            ch.classList.toggle('dk-shut', shut);
            ch.setAttribute('aria-expanded', String(!shut));
            if (shut) chapShut.add(ch.dataset.ch); else chapShut.delete(ch.dataset.ch);
            lsSet(shutKey(), [...chapShut]);
            return;
        }
        const row = e.target.closest('.dk-row');
        if (!row) return;
        if (isMobile()) setPanel(binder, false);
        if (row.dataset.draft) { ta.focus(); return; }
        jumpTo(Number(row.dataset.i));
    });

    // ---------- 目录 / 最近 两页 ----------
    const RECENT_MAX = 15;   // 和酒馆欢迎页一样（MAX_DISPLAYED）
    // 酒馆自动起的聊天名：「2026-12-2 @23h 36m 42s 569ms」或「角色名 - 2026-…」
    const AUTO_CHAT = /^(?:.* - )?\d{4}-\d{1,2}-\d{1,2} ?@\d{1,2}h ?\d{1,2}m ?\d{1,2}s(?: ?\d+ms)?$/;
    let seg = 'toc';
    let recentAt = 0, recentBusy = false;
    function setSeg(v) {
        seg = ['recent', 'preset'].includes(v) ? v : 'toc';
        binder.querySelectorAll('.dk-segb').forEach(b => { const on = b.dataset.seg === seg; b.classList.toggle('dk-on', on); b.setAttribute('aria-selected', on); });
        blist.hidden = seg !== 'toc';
        byId('dk_recent').hidden = seg !== 'recent';
        byId('dk_preset').hidden = seg !== 'preset';
        binder.querySelector('.dk-bfoot').hidden = seg !== 'toc';
        byId('dk_bcount').hidden = seg !== 'toc';
        if (seg === 'recent') loadRecent();
    }
    binder.querySelectorAll('.dk-segb').forEach(b => listen(b, 'click', () => setSeg(b.dataset.seg)));
    async function loadRecent(force = false) {
        if (recentBusy || (!force && Date.now() - recentAt < 8000 && byId('dk_rlist').querySelector('.dk-rrow'))) return;
        recentBusy = true;
        const list = byId('dk_rlist');
        if (!list.childElementCount) list.innerHTML = '<div class="dk-empty">正在读…</div>';
        try {
            const c = ctx();
            const res = await fetch('/api/chats/recent', { method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify({ max: RECENT_MAX }) });
            const data = res.ok ? await res.json() : [];
            if (dead) return;
            const mom = x => { try { return c.timestampToMoment(x); } catch { return null; } };
            const rows = (Array.isArray(data) ? data : [])
                .map(r => ({ r, ch: c.characters.find(x => x.avatar === r.avatar), g: (c.groups || []).find(x => x.id === r.group), m: mom(r.last_mes) }))
                .filter(x => x.ch || x.g)
                .sort((a, b) => (b.m?.valueOf?.() || 0) - (a.m?.valueOf?.() || 0))
                .slice(0, RECENT_MAX);
            const cur = chatId();
            list.innerHTML = rows.length ? rows.map(({ r, ch, g, m }, k) => {
                const name = ch?.name || g?.name || '';
                const file = String(r.file_name || '').replace(/\.jsonl$/, '');
                const ava = ch ? `<img class="dk-rava" src="${esc(c.getThumbnailUrl('avatar', ch.avatar))}" alt="" loading="lazy">` : `<span class="dk-rava dk-rava-g">${esc(name.slice(0, 1))}</span>`;
                return `<div class="dk-rrow${file === cur ? ' dk-cur' : ''}" data-k="${k}" role="button" tabindex="0">${ava}<div class="dk-rrbody">`
                    + `<span class="dk-rname">${esc(name)}${g ? '<span class="dk-rtag">群聊</span>' : ''}</span>`
                    + (AUTO_CHAT.test(file) ? '' : `<span class="dk-rfile">${esc(file)}</span>`)
                    + (plain(r.mes || '').trim() ? `<span class="dk-rmes">${esc(plain(r.mes || '').replace(/\s+/g, ' ').slice(0, 80))}</span>` : '')
                    + `<span class="dk-rtime">${esc(m?.isValid?.() ? m.format('M-D HH:mm') : '')}</span></div></div>`;
            }).join('') : '<div class="dk-empty">还没有聊过天。</div>';
            recentRows = rows;
            recentAt = Date.now();
            // 酒馆刚关掉聊天时角色列表正在重读，一个都对不上：过一会儿再读一次
            if (!rows.length && Array.isArray(data) && data.length) { recentAt = 0; later(() => { if (seg === 'recent') loadRecent(true); }, 1500); }
        } catch (e) {
            console.warn('[写字台] 最近聊天读不到', e);
            if (!dead) list.innerHTML = '<div class="dk-empty">最近聊天读不到。可以点上面的「全部聊天…」。</div>';
        } finally { recentBusy = false; }
    }
    let recentRows = [];
    // 打开一个最近聊天（照酒馆欢迎页的 openRecentCharacterChat / openRecentGroupChat）
    async function openRecent(k) {
        const x = recentRows[k];
        if (!x) return;
        const c = ctx();
        const file = String(x.r.file_name || '').replace(/\.jsonl$/, '');
        try {
            const mod = await stScript();
            if (x.g) {
                const gm = await import(new URL('scripts/group-chats.js', document.baseURI).href);
                await gm.openGroupById(x.g.id);
                mod?.setActiveGroup?.(x.g.id);
                c.saveSettingsDebounced?.();
                if (chatId() !== file) await gm.openGroupChat(x.g.id, file);
            } else {
                const i = c.characters.findIndex(ch => ch.avatar === x.ch.avatar);
                if (i < 0) return;
                await c.selectCharacterById(i);
                mod?.setActiveCharacter?.(x.ch.avatar);
                c.saveSettingsDebounced?.();
                if (chatId() !== file) await c.openCharacterChat(file);
            }
            setSeg('toc');
            if (isMobile()) setPanel(binder, false);
        } catch (e) {
            console.warn('[写字台] 打开最近聊天失败', e);
            toast('这个聊天没打开，可以在「全部聊天…」里找', 'error');
        }
    }
    listen(byId('dk_rlist'), 'click', e => { const b = e.target.closest('.dk-rrow'); if (b) openRecent(Number(b.dataset.k)); });
    listen(byId('dk_rlist'), 'keydown', e => { const b = e.target.closest('.dk-rrow'); if (b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openRecent(Number(b.dataset.k)); } });
    listen(byId('dk_allchats'), 'click', () => { if (isMobile()) setPanel(binder, false); byId('option_select_chat')?.click(); });
    listen(byId('dk_charlist'), 'click', () => {
        if (isMobile()) setPanel(binder, false);
        if (!document.querySelector('#right-nav-panel.openDrawer')) document.querySelector('#rightNavHolder > .drawer-toggle')?.click();
        later(() => byId('rm_button_characters')?.click(), 120);
    });
    // 没打开聊天（酒馆的欢迎页）：目录栏显示「最近」，稿纸收起来
    let lastOpenChat = null;
    function syncNoChat() {
        const id = chatId();
        const none = !id;
        sheld.classList.toggle('dk-nochat', none);
        byId('dk_total').hidden = none;   // 欢迎页上没有「全文」可说
        if (none) {
            if (seg !== 'recent') setSeg('recent');
            else later(() => loadRecent(true), 600);
        } else {
            // 打开了一个（新的）聊天：不管是酒馆启动时自动载入、从角色列表还是欢迎页打开的，都回到「目录」
            if (id !== lastOpenChat && seg === 'recent') setSeg('toc');
            recentAt = 0;   // 下次看「最近」时重读
        }
        lastOpenChat = id || null;
    }
    offs.push(() => sheld.classList.remove('dk-nochat'));

    // ---------- 当前看到的那一楼（IntersectionObserver：最上面一条压在前文上半截的） ----------
    const seen = new Set();
    let curLock = 0;
    function markCur(i, quiet = false) {
        if (i === null || i === undefined) return;
        if (!quiet && curId === i && blist.querySelector('.dk-cur')) return;
        curId = i;
        blist.querySelector('.dk-cur')?.classList.remove('dk-cur');
        const row = rowEls[i];
        if (row) row.classList.add('dk-cur');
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
        const n = count(m.mes);
        const tag = `${i + 1} · ${what}${me ? ' · 写给 AI 的要求' : isWeb(m.mes, n) ? ' · 网页' : ` · ${num(n)} 字`}${hid ? ' · 不发给 AI' : ''}`;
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
        <button type="button" class="dk-max fa-solid fa-maximize" data-for="send_textarea" title="放大编辑" aria-label="放大编辑"></button>
        <button type="button" class="dk-chip" id="dk_tw" title="光标所在的行一直停在稿纸中间">打字机</button>
        <button type="button" class="dk-chip" id="dk_fp" title="只有光标所在的那一段是深色，其它段变淡">聚焦段落</button>`);
    const syms = mk('div', { id: 'dk_syms' }, SYMBOLS.map(([label], i) => `<button type="button" class="dk-sym" data-i="${i}">${esc(label)}</button>`).join('')
        + SYM_ACTS.map(([k, label, title]) => `<button type="button" class="dk-sym dk-symact" data-act="${k}" title="${title}" aria-label="${title}">${label}</button>`).join(''));
    sendForm.before(chead);
    sendForm.after(syms);   // 手机上贴着稿纸底部（键盘弹出时就贴着键盘）
    // 手机：右上角的字数小胶囊（本段 / 目标；选中文字时 选中 / 本段）
    const wpill = mk('div', { id: 'dk_wpill', ariaLive: 'polite' });
    formSheld.append(wpill);
    const cfoot = mk('div', { id: 'dk_cfoot' }, `
        <svg class="dk-ring" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="9"/><circle class="dk-ring-on" cx="11" cy="11" r="9" pathLength="100"/></svg>
        <span class="dk-ccount"><b id="dk_ccount">0</b><span class="dk-cap" id="dk_cgoal"></span></span>`);
    items.append(cfoot);
    const enterBtn = mk('button', { type: 'button', id: 'dk_enter', className: 'dk-chip', title: '回车键是换行还是发送（酒馆自己的设置「回车发送」）' });
    cfoot.append(enterBtn);
    // 酒馆的值：-1 关（回车换行）/ 0 自动（电脑发送、手机换行）/ 1 开（回车发送）
    const enterSends = () => { try { return !!ctx().shouldSendOnEnter?.(); } catch { return !isMobile(); } };
    function paintEnter() {
        const t = enterSends() ? '回车：发送' : '回车：换行';
        enterBtn.textContent = t;
        const tb = document.querySelector('.dk-tool[data-tool="enter"] .dk-tlabel');
        if (tb) tb.textContent = t;
    }
    function toggleEnter() {
        const sel = $('#send_on_enter');
        const v = enterSends() ? '-1' : '1';
        if (sel.length) sel.val(v).trigger('change');   // 酒馆自己存
        later(paintEnter, 50);
        toast(v === '1' ? '回车发送，Shift+回车换行' : '回车换行，点「发送」发出去');
    }
    listen(enterBtn, 'click', toggleEnter);
    $(document).on('change.dkdesk', '#send_on_enter', () => later(paintEnter, 30));
    const cont = mk('button', { type: 'button', id: 'dk_cont', className: 'dk-btn', title: '让 AI 接着上一段往下写（酒馆的「继续」）' }, '<span class="dk-pc">让 AI 接着写</span><span class="dk-m">接着写</span>');
    rightForm.prepend(cont);
    listen(cont, 'click', () => byId('option_continue')?.click());

    // ---------- 手机：读的时候稿纸收成一条输入栏，光标进稿纸才展开（主题设置「手机稿纸」选「一直展开」就不收） ----------
    // #sheld.dk-mtype = 正在写（光标在稿纸里）；收起时快速回复收进 #dk_qrbtn，点开是一个浮层（#sheld.dk-qrpop）
    const qrBtn = mk('button', { type: 'button', id: 'dk_qrbtn', className: 'dk-ib', title: '快速回复', ariaLabel: '快速回复' }, '<i class="fa-solid fa-bolt"></i>');
    rightForm.prepend(qrBtn);
    let typing = false;
    function setTyping(on) {
        if (typing === on) return;
        typing = on;
        sheld.classList.toggle('dk-mtype', on);
        if (on) sheld.classList.remove('dk-qrpop');
        later(() => syncMirror(), 30);
    }
    offs.push(() => sheld.classList.remove('dk-mtype', 'dk-qrpop'));
    listen(ta, 'focus', () => setTyping(true));
    // 失焦稍等一下再收：点「发送」时先失焦，别让版面在这次点击落下前就变了
    listen(ta, 'blur', () => later(() => { if (document.activeElement !== ta) setTyping(false); }, 150));
    if (document.activeElement === ta) setTyping(true);
    // 安卓按返回键收起键盘时，输入框还留着光标：屏幕突然变高很多就当作写完了
    let lastVH = window.visualViewport?.height ?? window.innerHeight;
    const onVH = () => {
        const h = window.visualViewport?.height ?? window.innerHeight;
        if (isMobile() && typing && document.activeElement === ta && h - lastVH > 120 && !root.classList.contains('dk-focus')) ta.blur();
        lastVH = h;
    };
    listen(window, 'resize', onVH);
    if (window.visualViewport) listen(window.visualViewport, 'resize', onVH);
    listen(qrBtn, 'click', () => sheld.classList.toggle('dk-qrpop'));
    listen(document, 'pointerdown', e => {
        if (!sheld.classList.contains('dk-qrpop') || e.target.closest?.('#dk_qrbtn, #qr--bar, .qr--popout, .ctx-menu, .list-group')) return;
        sheld.classList.remove('dk-qrpop');
    }, true);
    // 点了浮层里的快速回复（不是展开子菜单的那种）就收起浮层
    listen(formSheld, 'click', e => {
        if (!sheld.classList.contains('dk-qrpop')) return;
        const b = e.target.closest?.('#qr--bar :is(.qr--button, .menu_button, button)');
        if (b && !b.querySelector(':scope > .qr--button-expander') && b.id !== 'qr--popoutTrigger') later(() => sheld.classList.remove('dk-qrpop'), 120);
    });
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
        paintPill(n, goal);
        paintDraftRow();
    }
    function paintPill(n = count(ta.value), goal = Number(opt('--dk-goal-session', 500)) || 0) {
        const s0 = ta.selectionStart, e0 = ta.selectionEnd;
        const sel = document.activeElement === ta && e0 > s0 ? count(ta.value.slice(s0, e0)) : 0;
        const txt = sel ? `选中 ${num(sel)} / ${num(n)}` : goal ? `${num(n)} / ${num(goal)}` : num(n);
        if (wpill.textContent !== txt) wpill.textContent = txt;
        wpill.classList.toggle('dk-sel', !!sel);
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
    const onCaret = () => { if (fp) syncMirror(); if (tw) centerCaretSoon(); paintPill(); };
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
    function symAct(k) {
        ta.focus();
        const s0 = ta.selectionStart, e0 = ta.selectionEnd;
        if (k === 'left') { const p = Math.max(0, (s0 === e0 ? s0 : s0) - (s0 === e0 ? 1 : 0)); ta.setSelectionRange(p, p); }
        else if (k === 'right') { const p = Math.min(ta.value.length, (s0 === e0 ? e0 : e0) + (s0 === e0 ? 1 : 0)); ta.setSelectionRange(p, p); }
        else if (k === 'undo') { try { document.execCommand('undo'); } catch { /* 浏览器不支持就算了 */ } }
        else if (k === 'indent') {
            const lineStart = ta.value.lastIndexOf('\n', s0 - 1) + 1;
            if (ta.value.startsWith('　　', lineStart)) return;
            ta.setSelectionRange(lineStart, lineStart);
            let ok = false;
            try { ok = document.execCommand('insertText', false, '　　'); } catch { ok = false; }
            if (!ok) { ta.setRangeText('　　', lineStart, lineStart, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
            ta.setSelectionRange(s0 + 2, e0 + 2);
        }
        onCaret();
    }
    listen(syms, 'click', e => {
        const btn = e.target.closest('.dk-sym');
        if (!btn) return;
        if (btn.dataset.act) { symAct(btn.dataset.act); return; }
        const [, a, b] = SYMBOLS[Number(btn.dataset.i)];
        insertPair(a, b);
    });

    // ================================================================
    // 工具：手机是底部面板（写作功能 + 酒馆顶栏的那些按钮，两列网格），电脑是顶栏「工具」按钮下的菜单（只有写作功能）
    // ================================================================
    const tools = mk('div', { id: 'dk_tools', hidden: true }, `
        <div class="dk-tpanel" role="dialog" aria-label="工具">
            <div class="dk-grip dk-m" aria-hidden="true"></div>
            <div class="dk-thead dk-m"><span class="dk-ph">工具</span><span class="dk-sp"></span><button type="button" class="dk-ib dk-sm" id="dk_tclose" title="收起" aria-label="收起">${ICON.close}</button></div>
            <div class="dk-tbody">
                <div class="dk-tsec">写作</div><div class="dk-tgrid" id="dk_twrite"></div>
                <div class="dk-tsec dk-tst">酒馆</div><div class="dk-tgrid dk-tst" id="dk_tst"></div>
            </div>
        </div>`);
    document.body.append(tools);
    // 酒馆顶栏每个按钮叫什么（按 id）；别的扩展加的按钮取它自己的 title
    const ST_NAMES = {
        'ai-config-button': 'AI 设置', 'sys-settings-button': '连接', 'advanced-formatting-button': '格式', 'WI-SP-button': '世界书',
        'user-settings-button': '用户设置', 'backgrounds-button': '背景', 'extensions-settings-button': '扩展',
        'persona-management-button': '用户角色', rightNavHolder: '角色列表',
    };
    let write = null;   // desk-write.js 给的 { tools, onBeforeSend, onChatChanged, cleanup }
    const toolIcon = cls => `<i class="dk-ticon ${esc(cls)}" aria-hidden="true"></i>`;
    function writeTools() {
        const list = [];
        for (const t of write?.tools || []) list.push({ id: `w_${t.id}`, label: t.label, icon: `fa-solid ${t.icon || 'fa-pen'}`, run: t.run });
        list.push({ id: 'enter', label: enterSends() ? '回车：发送' : '回车：换行', icon: 'fa-solid fa-turn-down fa-rotate-90', run: toggleEnter, keep: true });
        if (isMobile()) {
            list.push({ id: 'tw', label: `打字机${tw ? '：开' : ''}`, icon: 'fa-solid fa-i-cursor', run: () => setTw(!tw), keep: true, on: tw });
            list.push({ id: 'fp', label: `聚焦段落${fp ? '：开' : ''}`, icon: 'fa-solid fa-paragraph', run: () => setFp(!fp), keep: true, on: fp });
            list.push({ id: 'focus', label: '专注模式', icon: 'fa-solid fa-expand', run: () => setFocus(true) });
            list.push({ id: 'max', label: '放大稿纸', icon: 'fa-solid fa-maximize', run: () => { const b = chead.querySelector('.dk-max'); if (b) maximize(b); } });
            list.push({ id: 'search', label: '搜索', icon: 'fa-solid fa-magnifying-glass', run: openSearch });
        }
        return list;
    }
    function stTools() {
        const out = [
            { id: 'st_recent', label: '最近聊天', icon: 'fa-solid fa-clock-rotate-left', run: () => { setSeg('recent'); setPanel(binder, true); } },
            { id: 'st_preset', label: '预设', icon: 'fa-solid fa-sliders', run: () => { setSeg('preset'); setPanel(binder, true); } },
            { id: 'st_char', label: '角色', icon: 'fa-solid fa-id-card', run: () => openInspector('char') },
        ];
        for (const d of holder.children) {
            if (!d.classList.contains('drawer') || d.id?.startsWith('dk_')) continue;
            const icon = d.querySelector('.drawer-icon');
            if (!icon) continue;
            const label = ST_NAMES[d.id] || icon.getAttribute('title') || d.querySelector('[title]')?.getAttribute('title') || '扩展按钮';
            const cls = [...icon.classList].filter(c => /^fa-/.test(c) && !['fa-fw'].includes(c)).join(' ');
            out.push({ id: `st_${d.id || out.length}`, label, icon: cls ? `fa-solid ${cls}` : 'fa-solid fa-square', img: icon.tagName === 'IMG' ? icon.getAttribute('src') : null,
                run: () => (d.querySelector(':scope > .drawer-toggle') || icon).click() });
        }
        return out;
    }
    let toolList = [];
    function renderTools() {
        const w = writeTools(), st = isMobile() ? stTools() : [];
        toolList = [...w, ...st];
        const cell = t => `<button type="button" class="dk-tool${t.on ? ' dk-on' : ''}" data-tool="${esc(t.id)}">${t.img ? `<img class="dk-ticon" src="${esc(t.img)}" alt="">` : toolIcon(t.icon)}<span class="dk-tlabel">${esc(t.label)}</span></button>`;
        byId('dk_twrite').innerHTML = w.map(cell).join('');
        byId('dk_tst').innerHTML = st.map(cell).join('');
    }
    function openTools() {
        renderTools();
        watchDrawers();   // 别的扩展可能后来才加了抽屉
        if (isMobile()) { setPanel(binder, false); setPanel(inspector, false); }
        else {
            const r = byId('dk_btn_tools').getBoundingClientRect();
            tools.style.setProperty('--dk-tools-top', `${Math.round(r.bottom + 6)}px`);
            tools.style.setProperty('--dk-tools-right', `${Math.round(window.innerWidth - r.right)}px`);
        }
        tools.hidden = false;
        byId('dk_btn_tools').classList.add('dk-on');
        byId('dk_m_tools').classList.add('dk-on');
    }
    function closeTools() {
        tools.hidden = true;
        byId('dk_btn_tools').classList.remove('dk-on');
        byId('dk_m_tools').classList.remove('dk-on');
    }
    offs.push(() => { tools.style.removeProperty('--dk-tools-top'); });
    listen(byId('dk_btn_tools'), 'click', () => (tools.hidden ? openTools() : closeTools()));
    listen(byId('dk_m_tools'), 'click', () => (tools.hidden ? openTools() : closeTools()));
    listen(byId('dk_tclose'), 'click', closeTools);
    listen(tools, 'mousedown', e => { if (e.target === tools) closeTools(); });
    listen(tools, 'click', e => {
        const b = e.target.closest('.dk-tool');
        if (!b) return;
        const t = toolList.find(x => x.id === b.dataset.tool);
        if (!t) return;
        if (!t.keep) closeTools();
        try { t.run?.(); } catch (err) { console.warn('[写字台] 工具出错', err); }
        if (t.keep) later(renderTools, 30);
    });

    // 写作功能模块 desk-write.js（另一个文件；载不到就没有那一组）
    (async () => {
        try {
            const url = new URL('./desk-write.js' + new URL(import.meta.url).search, import.meta.url).href;
            const m = await import(url);
            if (dead) return;
            const fn = m.mountWrite || m.default;
            const r = fn?.({ st: ctx(), api, textarea: ta, isMobile, toast, chatKey: chatId });
            if (dead) { try { r?.cleanup?.(); } catch { /* 忽略 */ } return; }
            write = r && typeof r === 'object' ? r : null;
            if (!tools.hidden) renderTools();
        } catch (e) {
            console.warn('[写字台] 写作功能没载入', e);
        }
    })();
    offs.push(() => { try { write?.cleanup?.(); } catch (e) { console.warn('[写字台] 写作功能清理失败', e); } write = null; });
    // 发送之前：给写作功能存一份稿纸（点发送键、或回车发送时）
    const beforeSend = () => { try { if (ta.value.trim()) write?.onBeforeSend?.(); } catch { /* 忽略 */ } };
    listen(byId('send_but') || document, 'click', e => { if (e.currentTarget.id === 'send_but') beforeSend(); }, true);
    listen(ta, 'keydown', e => {
        if (e.key === 'Enter' && !e.isComposing && ((enterSends() && !e.shiftKey && !e.ctrlKey && !e.altKey) || e.ctrlKey)) beforeSend();
    }, true);

    // 写字台顶栏模式下酒馆的顶栏按钮都藏了：抽屉开着时右上角给一个 ×（点了关掉，回到写作页）
    const dclose = mk('button', { type: 'button', id: 'dk_dclose', className: 'dk-ib', title: '关掉这个面板', ariaLabel: '关掉这个面板', hidden: true }, ICON.close);
    document.body.append(dclose);
    const openDrawer = () => holder.querySelector(':scope > .drawer > .drawer-content.openDrawer');
    const syncDclose = () => { const on = !!openDrawer(); if (dclose.hidden === on) dclose.hidden = !on; };
    const drawerMo = new MutationObserver(syncDclose);
    const watchDrawers = () => {
        drawerMo.disconnect();
        holder.querySelectorAll(':scope > .drawer > .drawer-content').forEach(d => drawerMo.observe(d, { attributes: true, attributeFilter: ['class'] }));
        drawerMo.observe(holder, { childList: true });
    };
    watchDrawers();
    offs.push(() => drawerMo.disconnect());
    listen(dclose, 'click', () => {
        const d = openDrawer()?.closest('.drawer');
        if (!d) { dclose.hidden = true; return; }
        (d.querySelector(':scope > .drawer-toggle') || d.querySelector(':scope > .drawer-icon'))?.click();
        later(syncDclose, 400);
    });

    // ================================================================
    // 手机：往下翻前文时浮动顶栏藏起来，往上翻露出来；键盘高度（iOS 上视口不变矮，用 visualViewport 补）
    // ================================================================
    // 只管手指 / 滚轮翻的（酒馆自己滚到底、生成时往下滚不算）
    let lastTop = 0, userAt = 0;
    const touched = () => { userAt = Date.now(); };
    listen(chatEl, 'touchmove', touched, { passive: true });
    listen(chatEl, 'wheel', touched, { passive: true });
    listen(chatEl, 'scroll', () => {
        if (!isMobile()) return;
        if (Date.now() - userAt > 600) { lastTop = chatEl.scrollTop; return; }
        const y = chatEl.scrollTop;
        const d = y - lastTop;
        if (Math.abs(d) < 8) return;
        mbar.classList.toggle('dk-hide', d > 0 && y > 40);
        lastTop = y;
    }, { passive: true });
    const vv = window.visualViewport;
    const onVV = () => {
        if (!vv) return;
        const kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
        if (kb > 60) sheld.style.setProperty('--dk-kb', `${kb}px`); else sheld.style.removeProperty('--dk-kb');
    };
    if (vv) { listen(vv, 'resize', onVV); listen(vv, 'scroll', onVV); }
    offs.push(() => sheld.style.removeProperty('--dk-kb'));

    // ================================================================
    // 专注模式
    // ================================================================
    function setFocus(on) {
        root.classList.toggle('dk-focus', on);
        byId('dk_btn_focus').classList.toggle('dk-on', on);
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


    // ================================================================
    // 放大编辑：小框右上角的 .dk-max（data-for = 框的 id；或 data-maxsel = 选择器，设定栏用），
    // 弹酒馆自己的大窗（callGenericPopup，和酒馆的「放大编辑」同一个样子），改动实时写回原框并发原生 input 事件，
    // 原框照自己的规矩保存（作者注 → 酒馆的作者注；便签 → 聊天元数据；设定条目 → desk-lore 的防抖保存；稿纸 → 草稿）
    // ================================================================
    async function maximize(btn) {
        const find = () => btn.dataset.for ? byId(btn.dataset.for) : document.querySelector(btn.dataset.maxsel);
        const src = find();
        const c = ctx();
        if (!src || !c.callGenericPopup) return;
        const wrap = document.createElement('div');
        wrap.className = 'height100p wide100p flex-container flexFlowColumn justifyCenter alignitemscenter';
        const big = document.createElement('textarea');
        big.className = 'height100p wide100p maximized_textarea dk-bigedit';
        big.dataset.for = btn.dataset.for || 'dk_lore_content';
        if (src.matches('#send_textarea')) big.classList.add('dk-big-sheet');
        big.value = src.value;
        big.placeholder = src.placeholder || '';
        big.addEventListener('input', () => {
            const t = find();   // 原框可能被重画过：每次重新找
            if (!t || t.value === big.value) return;
            t.value = big.value;
            t.dispatchEvent(new Event('input', { bubbles: true }));
        });
        wrap.append(big);
        const pos = src.selectionStart ?? big.value.length;
        setTimeout(() => { big.focus(); big.setSelectionRange(pos, pos); }, 60);
        await c.callGenericPopup(wrap, c.POPUP_TYPE?.TEXT ?? 1, '', { wide: true, large: true });
        const t = find();
        if (t && !dead && t === document.getElementById('send_textarea')) { t.focus(); }
    }
    listen(document, 'click', e => {
        const btn = e.target.closest?.('.dk-max');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        maximize(btn);
    }, true);

    // ================================================================
    // Ctrl+K 搜索
    // ================================================================
    const sbox = mk('div', { id: 'dk_search', hidden: true }, `
        <div class="dk-spanel" role="dialog" aria-label="搜索">
            <div class="dk-grip dk-m" aria-hidden="true"></div>
            <div class="dk-sinput">${ICON.search}<input id="dk_sq" type="search" autocomplete="off" placeholder="搜楼层正文、设定、便签……"><span class="dk-cap dk-pc">Esc 关</span><button type="button" class="dk-ib dk-sm dk-m" id="dk_sclose" title="收起" aria-label="收起">${ICON.close}</button></div>
            <div class="dk-sopts"><button type="button" class="dk-chip dk-on" data-scope="mes">楼层</button><button type="button" class="dk-chip dk-on" data-scope="lore">设定</button><button type="button" class="dk-chip dk-on" data-scope="notes">便签和作者注</button><button type="button" class="dk-chip dk-on" data-scope="preset">预设</button><button type="button" class="dk-chip dk-on" data-scope="char">角色</button><span class="dk-sdiv"></span><button type="button" class="dk-chip" data-cs="1">区分大小写</button></div>
            <div class="dk-cap dk-shint">空格隔开几个词 = 要同时都有</div>
            <div class="dk-sres" id="dk_sres"></div>
        </div>`);
    document.body.append(sbox);
    const sq = byId('dk_sq'), sres = byId('dk_sres');
    let sItems = [], sOn = 0, sSeq = 0;
    const sScope = new Set(['mes', 'lore', 'notes', 'preset', 'char']);
    let sCase = false;
    listen(sbox.querySelector('.dk-sopts'), 'click', e => {
        const b = e.target.closest('.dk-chip');
        if (!b) return;
        if (b.dataset.scope) { const k = b.dataset.scope; if (sScope.has(k)) sScope.delete(k); else sScope.add(k); b.classList.toggle('dk-on', sScope.has(k)); }
        else { sCase = !sCase; b.classList.toggle('dk-on', sCase); }
        runSearch();
        sq.focus();
    });
    function openSearch() {
        if (isMobile()) { setPanel(binder, false); setPanel(inspector, false); }
        sbox.hidden = false;
        sq.value = '';
        runSearch();
        sq.focus();
    }
    const closeSearch = () => { sbox.hidden = true; };
    const snippet = (text, q) => {
        q = q.split(/\s+/)[0];
        const lo = sCase ? text : text.toLowerCase(), at = lo.indexOf(sCase ? q : q.toLowerCase());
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
        // 几个词（空格隔开）都要有
        const words = (sCase ? q : q.toLowerCase()).split(/\s+/).filter(Boolean);
        const hit = t => { const x = sCase ? t : t.toLowerCase(); return words.every(w => x.includes(w)); };
        const c = chat();
        let hits = 0;
        for (let i = c.length - 1; i >= 0 && hits < 60 && sScope.has('mes'); i--) {
            const t = plain(c[i].mes);
            if (!hit(t)) continue;
            hits++;
            sItems.push({ group: '楼层', title: `${i + 1} · ${c[i].is_user ? '我' : 'AI'}`, subHtml: snippet(t.replace(/\s+/g, ' '), q), sub: '1', run: () => jumpTo(i) });
        }
        const md = ctx().chatMetadata || {};
        if (sScope.has('notes') && hit(String(md.desk_notes || ''))) {
            sItems.push({ group: '笔记', title: '便签', subHtml: snippet(String(md.desk_notes).replace(/\s+/g, ' '), q), sub: '1', run: () => openNote('dk_pad', q) });
        }
        const an = String($('#extension_floating_prompt').val() || '');
        if (sScope.has('notes') && hit(an)) {
            sItems.push({ group: '笔记', title: '作者注', subHtml: snippet(an.replace(/\s+/g, ' '), q), sub: '1', run: () => openNote('dk_an', q) });
        }
        paintResults();
        // 设定条目：desk-lore.js 给，异步；回来时搜的字变了就丢掉
        // 设定、角色、预设：各模块自己搜，异步；回来时搜的字变了就丢掉。都放在楼层前面（通常更想找这些）
        const srcs = [
            ['lore', lore, '设定', () => openInspector('lore')],
            ['char', subs.char, '角色', () => openInspector('char')],
            ['preset', subs.preset, '预设', () => { setSeg('preset'); if (!isOpen(binder)) setPanel(binder, true); }],
        ];
        for (const [key, mod, group, show] of srcs) {
            if (!mod?.search || !sScope.has(key)) continue;
            Promise.resolve().then(() => mod.search(q)).then(list => {
                if (dead || seq !== sSeq || !Array.isArray(list) || !list.length) return;
                // 模块自己的搜索不一定分大小写：要区分时这里再筛一遍（只看标题和小字）
                if (sCase) list = list.filter(x => words.every(w => `${x.title ?? ''} ${x.sub ?? ''}`.includes(w)));
                const add = list.slice(0, 30).map(x => ({ group, title: String(x.title ?? ''), sub: String(x.sub ?? ''), run: () => { show(); try { x.open?.(); } catch (e) { console.warn(`[写字台] 打开${group}失败`, e); } } }));
                const keep = sItems[sOn];
                const order = ['设定', '角色', '预设'];
                const head = sItems.filter(it => order.includes(it.group));
                const rest = sItems.filter(it => !order.includes(it.group));
                sItems = [...head, ...add, ...rest].sort((a, b) => {
                    const ia = order.indexOf(a.group), ib = order.indexOf(b.group);
                    return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib);
                });
                sOn = keep ? sItems.indexOf(keep) : 0;
                paintResults();
            }).catch(e => console.warn(`[写字台] ${group}搜索失败`, e));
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
    listen(byId('dk_sclose'), 'click', () => closeSearch());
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
            if (!tools.hidden) { e.preventDefault(); e.stopPropagation(); closeTools(); return; }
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

    // 左栏「预设」页（desk-preset.js 的 mountPreset）、右栏「角色」页（desk-char.js 的 mountChar）
    const subs = {};   // { preset: { cleanup, search }, char: { … } }
    function mountSub(key, file, name, root) {
        idle(async () => {
            const wip = () => { if (!dead && !root.childElementCount) root.innerHTML = '<div class="dk-empty">这一页还在做。</div>'; };
            try {
                const m = await import(new URL(`./${file}` + new URL(import.meta.url).search, import.meta.url).href);
                if (dead) return;
                const fn = m[name] || m.default;
                if (typeof fn !== 'function') { wip(); return; }
                const r = await fn({ root, st: ctx(), isMobile, toast });
                if (dead) { try { (r?.cleanup || r)?.(); } catch { /* 忽略 */ } return; }
                subs[key] = r && typeof r === 'object' ? r : (typeof r === 'function' ? { cleanup: r } : null);
                if (!subs[key]) wip();
            } catch (e) {
                console.warn(`[写字台] ${file} 没载入`, e);
                if (!dead) { root.textContent = ''; wip(); }
            }
        });
        offs.push(() => { try { subs[key]?.cleanup?.(); } catch (e) { console.warn(`[写字台] ${file} 清理失败`, e); } delete subs[key]; });
    }
    mountSub('preset', 'desk-preset.js', 'mountPreset', byId('dk_preset'));
    mountSub('char', 'desk-char.js', 'mountChar', byId('dk_char'));

    // ================================================================
    // 酒馆的事件
    // ================================================================
    const c0 = ctx();
    const T = c0.eventTypes || {};
    const onEv = (e, f) => { if (e && c0.eventSource) { c0.eventSource.on(e, f); offs.push(() => c0.eventSource.removeListener?.(e, f)); } };
    function onChat() {
        rowSig = []; counts = []; curId = null; seen.clear(); chapSig = '';
        renderBinder(true);
        later(() => { tagAll(); renderBinder(); const last = chat().length - 1; if (last >= 0) markCur(last); scrollCurIntoView(true); }, 50);
        loadDraft();
        later(loadNotes, 80);
        syncNoChat();
    }
    onEv(T.CHAT_CHANGED, onChat);
    onEv(T.CHAT_CHANGED, () => { try { write?.onChatChanged?.(); } catch { /* 忽略 */ } });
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
    paintEnter();
    setSeg('toc');
    syncNoChat();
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
