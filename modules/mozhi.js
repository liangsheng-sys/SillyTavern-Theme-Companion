/*
 * 纸上访谈的小脚本：主题伴侣在用这套主题时载入，换走主题时清理（返回的清理函数）
 *
 * 往页面上写的东西（v2.css / panel.css 只读这些，名字见 docs/纸上访谈2.0规格.md）：
 *   <html> 行内样式变量
 *     --mz-a-tex-<纸> / --mz-a-relief-<纸> / --mz-a-plate-<花>   资源图地址（扩展 assets/mozhi/）
 *     --mz-rh-pair  "角色 × 你"（群聊写群名）       书眉
 *     --mz-rh-page  "P.12 / 32"（视口最上面那条的楼层 / 最后一楼）
 *     --mz-deck     导语（角色卡创作者备注第一行）   --mz-role  身份小字（角色第一个标签）
 *     --mz-gx / --mz-gy  铜版纸反光跟着鼠标的位置（0%~100%）
 *   .mes 上 data-mz-q="07"（你的第几问）/ data-mz-a="07"（回答的是第几问；问第一句之前的开场白是 "00"）
 *   #mz_cp 顶栏按钮、#mz_scrim 遮罩、aside#mz_panel 主题设置面板、#mz_toc 左侧目录
 * 样子全在 panel.css
 */
const HERE = import.meta.url;
const ASSETS = new URL('../assets/mozhi/', HERE).href;
const PAPERS = ['woodfree', 'book', 'cotton', 'matte', 'coated', 'newsprint'];
const PLATES = ['hydrangea', 'lily', 'pinklily', 'park'];
const PAPER_EN = { woodfree: 'Woodfree', book: 'Book', cotton: 'Cotton', matte: 'Matte', coated: 'Coated', newsprint: 'Newsprint', plain: 'Plain' };
// 「专题版」那一组：经典版下不起作用
const FEATURE = ['label', '--mz-runhead', '--mz-opening', '--mz-qa-meta', '--mz-folio-line', '--mz-tbc', '--mz-print', '--mz-plates', '--mz-gloss', 'glossFollow'];
// 和伴侣的「时间格式」一样的几种
const DATE_FORMATS = [['st', '酒馆默认', null], ['film', '胶片日期印', '[’]YY MM DD  HH:mm'], ['short', '月-日 时:分', 'MM-DD HH:mm'], ['time', '只显示时间', 'HH:mm']];
// 往前载入老消息：一次最多载这么多楼（酒馆新版是一批插进去，几百楼也就一下；太多会卡，先提示）
const LOAD_MAX = 400;

const cssString = v => '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\n\r]+/g, ' ').replace(/</g, '\\3C ') + '"';
const pad2 = n => String(n).padStart(2, '0');
const optKey = o => o.key ?? o.var;
const choicesOf = o => (o.choices || []).map(c => Array.isArray(c) ? { value: c[0], label: c[1] } : c);

// 一段正文 → 一行纯文字：去掉 {{宏}}、HTML 标签、markdown 记号
function plain(s) {
    return String(s || '')
        .replace(/\{\{[^}]*\}\}/g, '')
        .replace(/<[^>]*>/g, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/^\s{0,3}(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm, '')
        .replace(/(\*\*|__|~~|`+)/g, '')
        .replace(/(^|[^\w])[*_]+|[*_]+(?=[^\w]|$)/g, '$1')
        .replace(/&nbsp;/g, ' ')
        .replace(/[ \t\u3000]+/g, ' ');
}
const firstLine = s => plain(s).split(/\n/).map(x => x.trim()).find(Boolean) || '';

export default function mozhi(api) {
    const root = document.documentElement;
    const chatEl = document.getElementById('chat');
    const holder = document.getElementById('top-settings-holder');
    if (!chatEl || !holder) return null;
    const ctx = () => globalThis.SillyTavern?.getContext?.() || {};
    const made = [];
    const offs = [];
    const timers = new Set();
    let dead = false;
    const later = (f, ms) => { const t = setTimeout(() => { timers.delete(t); if (!dead) f(); }, ms); timers.add(t); return t; };
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    const on = (t, ev, f, o) => { t.addEventListener(ev, f, o); offs.push(() => t.removeEventListener(ev, f, o)); };

    // ---------- <html> 行内变量：只在值变了时写，清理时全部拿掉 ----------
    const written = new Map();
    function setVar(name, v) {
        if (v == null || v === '') {
            if (!written.has(name)) return;
            written.delete(name);
            root.style.removeProperty(name);
            return;
        }
        if (written.get(name) === v) return;
        written.set(name, v);
        root.style.setProperty(name, v);
    }

    // ================================================================
    // 1. 资源地址
    // ================================================================
    for (const p of PAPERS) {
        setVar(`--mz-a-tex-${p}`, `url("${ASSETS}${p}.jpg")`);
        setVar(`--mz-a-relief-${p}`, `url("${ASSETS}relief-${p}.jpg")`);
    }
    for (const f of PLATES) setVar(`--mz-a-plate-${f}`, `url("${ASSETS}plate-${f}.jpg")`);

    // ================================================================
    // 2/4. 书眉谁和谁、导语、身份小字
    // ================================================================
    const chat = () => ctx().chat || [];
    function charOf(c = ctx()) {
        if (c.groupId || c.characterId === undefined || c.characterId === null) return null;
        return c.characters?.[c.characterId] || null;
    }
    function deckOf(ch) {
        const notes = ch?.data?.creator_notes ?? ch?.creatorcomment ?? '';
        let line = firstLine(notes);
        if (!line || /https?:|www\./i.test(line)) return '';
        if (line.length > 80) {
            // 太长就取第一句；第一句也长就不写（截断的导语读着别扭）
            const m = line.match(/^.+?[。！？!?](?=\s|$|[^。！？!?])/);
            line = m && m[0].length <= 80 ? m[0] : '';
        }
        return line.length >= 2 ? line : '';
    }
    function roleOf(c, ch) {
        if (!ch) return '';
        let name = '';
        const ids = c.tagMap?.[ch.avatar];
        if (Array.isArray(ids) && ids.length) name = c.tags?.find(t => t.id === ids[0])?.name || '';
        if (!name) name = (ch.tags || ch.data?.tags || []).find(t => String(t).trim()) || '';
        name = String(name).trim();
        return name.length > 24 ? name.slice(0, 24) : name;
    }
    function pairText(c = ctx()) {
        if (c.groupId) return c.groups?.find(g => String(g.id) === String(c.groupId))?.name || '';
        const ch = charOf(c);
        if (!ch) return '';
        return `${ch.name || c.name2 || ''} × ${c.name1 || '你'}`;
    }
    function writeMeta() {
        const c = ctx();
        const ch = charOf(c);
        const pair = pairText(c);
        setVar('--mz-rh-pair', pair ? cssString(pair) : null);
        const deck = ch ? deckOf(ch) : '';
        setVar('--mz-deck', deck ? cssString(deck) : null);
        const role = roleOf(c, ch);
        setVar('--mz-role', role ? cssString(role) : null);
        if (toc) renderTocHead();
    }

    // ================================================================
    // 3. 问答编号（按整段聊天数，不是只数页面上的）
    // ================================================================
    let qOf = [];      // 楼层 → 到这一楼为止问了几次
    let questions = []; // [{ i: 楼层, n: 第几问, text }]
    function count() {
        const list = chat();
        qOf = new Array(list.length);
        questions = [];
        let q = 0;
        for (let i = 0; i < list.length; i++) {
            const m = list[i];
            if (m?.is_user && !m.is_system) {
                q++;
                questions.push({ i, n: q, text: firstLine(m.mes) });
            }
            qOf[i] = q;
        }
    }
    function tagAll() {
        const list = chat();
        for (const node of chatEl.children) {
            if (!node.classList?.contains('mes')) continue;
            const i = Number(node.getAttribute('mesid'));
            const m = list[i];
            let qa = null, val = null;
            if (m && !m.is_system && Number.isFinite(i)) {
                qa = m.is_user ? 'mzQ' : 'mzA';
                val = pad2(qOf[i] ?? 0);
            }
            for (const k of ['mzQ', 'mzA']) {
                if (k === qa) { if (node.dataset[k] !== val) node.dataset[k] = val; }
                else if (k in node.dataset) delete node.dataset[k];
            }
        }
    }
    let refreshT = 0;
    function refresh() {
        if (refreshT) return;
        refreshT = later(() => {
            refreshT = 0;
            count();
            tagAll();
            renderTocList();
            updatePage();
        }, 60);
    }
    // 只看 #chat 的直接子元素增删（新消息、删除、载入老消息）和楼层号变化；流式输出改的是里面的字，不触发
    const mo = new MutationObserver(refresh);
    mo.observe(chatEl, { childList: true });
    const moId = new MutationObserver(refresh);
    moId.observe(chatEl, { subtree: true, attributes: true, attributeFilter: ['mesid'] });

    // ================================================================
    // 2. 书眉页码：视口里最上面那条
    // ================================================================
    function topMes() {
        const nodes = chatEl.querySelectorAll(':scope > .mes');
        if (!nodes.length) return null;
        const top = chatEl.getBoundingClientRect().top + 4;
        let lo = 0, hi = nodes.length - 1, ans = nodes.length - 1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (nodes[mid].getBoundingClientRect().bottom > top) { ans = mid; hi = mid - 1; } else lo = mid + 1;
        }
        const i = Number(nodes[ans].getAttribute('mesid'));
        return Number.isFinite(i) ? i : null;
    }
    let curMes = null;
    function setChatAttr(k, v) {
        if (chatEl.getAttribute(k) === v) return;
        if (v == null) chatEl.removeAttribute(k); else chatEl.setAttribute(k, v);
    }
    function updatePage() {
        const list = chat();
        const i = topMes();
        curMes = i;
        // 写成 #chat 的属性（v2.css 用 attr() 读），不写 html 变量：滚动时只重算 #chat 自己，不重算整页
        // 当前页和总页数分开写（书眉上当前页实墨、「/ 12」淡一级）
        const none = i == null || !list.length;
        setChatAttr('data-mz-page', none ? null : `P.${pad2(i)}`);
        setChatAttr('data-mz-total', none ? null : `/ ${pad2(list.length - 1)}`);
        markToc();
    }
    let scrollT = 0;
    on(chatEl, 'scroll', () => {
        if (scrollT) return;
        scrollT = later(() => { scrollT = 0; requestAnimationFrame(updatePage); }, 120);
    }, { passive: true });

    // ================================================================
    // 5. 铜版纸反光跟着鼠标
    // ================================================================
    const fine = matchMedia('(hover: hover) and (pointer: fine)');
    let glossOn = false;
    function syncGloss() {
        glossOn = !!api.get('glossFollow') && root.dataset.paper === 'coated' && fine.matches;
        if (!glossOn) clearGloss();
    }
    // 写在 #sheld 上（反光层是 #sheld::after），不写 html：鼠标每动一下只重算聊天栏，不重算整页
    const glossEl = document.getElementById('sheld');
    function clearGloss() { glossEl?.style.removeProperty('--mz-gx'); glossEl?.style.removeProperty('--mz-gy'); }
    let gx = 0, gy = 0, glossRaf = 0;
    on(chatEl, 'pointermove', e => {
        if (!glossOn || e.pointerType !== 'mouse') return;
        gx = e.clientX; gy = e.clientY;
        if (glossRaf) return;
        glossRaf = requestAnimationFrame(() => {
            glossRaf = 0;
            if (dead || !glossOn) return;
            const r = chatEl.getBoundingClientRect();
            const px = Math.round(Math.min(100, Math.max(0, (gx - r.left) / r.width * 100)));
            const py = Math.round(Math.min(100, Math.max(0, (gy - r.top) / r.height * 100)));
            glossEl?.style.setProperty('--mz-gx', `${px}%`);
            glossEl?.style.setProperty('--mz-gy', `${py}%`);
        });
    }, { passive: true });

    // ================================================================
    // 6. 左侧目录
    // ================================================================
    let toc = null;
    let tocSig = '';
    const TOC_W = 300;
    function tocWanted() {
        if (!api.get('toc')) return null;
        if (innerWidth < 1400) return null;
        const sheld = document.getElementById('sheld');
        if (!sheld) return null;
        const left = sheld.getBoundingClientRect().left;
        if (left < 260) return null;
        // 左边钉住的抽屉（AI 设置等）盖着就不出
        const lp = document.getElementById('left-nav-panel');
        let floor = 0;
        if (lp?.classList.contains('openDrawer') && lp.classList.contains('pinnedOpen')) floor = lp.getBoundingClientRect().right;
        const w = Math.min(TOC_W, left - 56);
        const x = Math.max(floor + 24, left - w - 32);
        if (left - x - 24 < 200) return null;
        return { x, w: Math.min(w, left - x - 24) };
    }
    function syncToc() {
        const want = tocWanted();
        if (!want) { if (toc) { toc.remove(); toc = null; tocSig = ''; } return; }
        if (!toc) {
            toc = el('nav');
            toc.id = 'mz_toc';
            toc.setAttribute('aria-label', '目录');
            toc.innerHTML = `<div class="mz-t-head"><p class="mz-t-cap">Contents · 目录</p><p class="mz-t-pair"></p><p class="mz-t-meta"></p></div><ol class="mz-t-list"></ol>`;
            toc.querySelector('.mz-t-list').addEventListener('click', e => {
                const row = e.target.closest('[data-i]');
                if (row) jumpTo(Number(row.dataset.i), row);
            });
            document.body.append(toc);
            renderTocHead();
            renderTocList();
            markToc();
        }
        toc.style.left = `${Math.round(want.x)}px`;
        toc.style.width = `${Math.round(want.w)}px`;
    }
    function renderTocHead() {
        if (!toc) return;
        const c = ctx();
        const pairEl = toc.querySelector('.mz-t-pair');
        pairEl.textContent = '';
        const ch = charOf(c);
        if (c.groupId) pairEl.textContent = pairText(c);
        else if (ch) {
            pairEl.append(ch.name || c.name2 || '', ' ');
            pairEl.append(el('span', 'mz-t-x', '×'));
            pairEl.append(' ', c.name1 || '你');
        }
        toc.querySelector('.mz-t-meta').textContent = `${questions.length} 问`;
    }
    function renderTocList() {
        if (!toc) return;
        const list = chat();
        const opening = list[0] && !list[0].is_user && !list[0].is_system;
        const sig = (opening ? 'o' : '') + questions.map(q => q.i + ':' + q.text.slice(0, 40)).join('|');
        if (sig === tocSig) return;
        tocSig = sig;
        const ol = toc.querySelector('.mz-t-list');
        const frag = document.createDocumentFragment();
        const row = (i, num, text) => {
            const li = el('li');
            const b = el('button', 'mz-t-row');
            b.type = 'button';
            b.dataset.i = i;
            b.append(el('span', 'mz-t-num', num), el('span', 'mz-t-text', text || '（空）'), el('span', 'mz-t-page', `P.${pad2(i)}`));
            li.append(b);
            frag.append(li);
        };
        if (opening) row(0, '开篇', firstLine(list[0].mes));
        for (const q of questions) row(q.i, `Q.${pad2(q.n)}`, q.text.length > 60 ? q.text.slice(0, 60) + '…' : q.text);
        ol.replaceChildren(frag);
        renderTocHead();
        markToc(true);
    }
    // 当前读到哪一问：视口最上面那条所在的一问（开场白算「开篇」）
    let tocCur = -2;
    function markToc(force) {
        if (!toc || curMes == null) return;
        const q = qOf[curMes] ?? 0;
        if (q === tocCur && !force) return;
        tocCur = q;
        const target = q > 0 ? questions[q - 1]?.i : 0;
        let cur = null;
        for (const b of toc.querySelectorAll('.mz-t-row')) {
            const is = Number(b.dataset.i) === target;
            if (is) { b.setAttribute('aria-current', 'true'); cur = b; } else b.removeAttribute('aria-current');
        }
        // 当前项保持在目录可见范围里（只滚目录自己，不动页面）
        const ol = toc.querySelector('.mz-t-list');
        if (cur && ol.scrollHeight > ol.clientHeight) {
            const r = cur.getBoundingClientRect(), box = ol.getBoundingClientRect();
            if (r.top < box.top + 8 || r.bottom > box.bottom - 8) ol.scrollTop += r.top - box.top - box.height / 3;
        }
    }
    // 点一行：跳到那一楼；不在页面上的老消息先用酒馆的「显示更多消息」载入
    let stMod = null;
    const stScript = () => (stMod ||= import(new URL('script.js', document.baseURI).href).catch(() => null));
    async function jumpTo(i, rowEl) {
        let node = chatEl.querySelector(`.mes[mesid="${i}"]`);
        if (!node) {
            const first = Number(chatEl.querySelector(':scope > .mes')?.getAttribute('mesid'));
            if (Number.isFinite(first) && first > i) {
                const need = first - i;
                if (need > LOAD_MAX) toastr?.info?.(`要往前载入 ${need} 条消息，可能要等一会儿`, '纸上访谈');
                rowEl?.setAttribute('aria-busy', 'true');
                const mod = await stScript();
                try {
                    if (mod?.showMoreMessages) await mod.showMoreMessages(need);
                    else {
                        // 拿不到函数就点酒馆的「显示更多」，一次一批
                        for (let k = 0; k < 200 && !chatEl.querySelector(`.mes[mesid="${i}"]`); k++) {
                            const more = document.getElementById('show_more_messages');
                            if (!more) break;
                            more.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
                            more.click?.();
                            await new Promise(r => setTimeout(r, 80));
                        }
                    }
                } catch (e) { console.warn('[纸上访谈] 载入老消息失败', e); }
                rowEl?.removeAttribute('aria-busy');
                node = chatEl.querySelector(`.mes[mesid="${i}"]`);
            }
        }
        if (!node || dead) return;
        chatEl.scrollTop += node.getBoundingClientRect().top - chatEl.getBoundingClientRect().top - 8;
        later(updatePage, 30);
    }
    on(window, 'resize', () => { syncToc(); syncGloss(); });
    const ro = new ResizeObserver(() => syncToc());
    const sheldEl = document.getElementById('sheld');
    if (sheldEl) ro.observe(sheldEl);
    const leftPanel = document.getElementById('left-nav-panel');
    const lpo = new MutationObserver(() => syncToc());
    if (leftPanel) lpo.observe(leftPanel, { attributes: true, attributeFilter: ['class'] });

    // 伴侣自己的设置窗里改了选项（目录、反光跟鼠标没有 CSS，要脚本自己看）
    const recheck = () => later(() => { syncToc(); syncGloss(); if (panel.classList.contains('is-open')) render(); }, 60);
    on(document, 'change', e => { if (!panel.contains(e.target)) recheck(); }, true);
    // 纸张（data-paper）、版式、昼夜（class）变了
    const rootMo = new MutationObserver(() => { syncGloss(); placeBtn(); if (panel.classList.contains('is-open')) render(); });
    rootMo.observe(root, { attributes: true, attributeFilter: ['class', 'data-paper', 'data-mz-layout', 'data-mz-runhead'] });

    // ================================================================
    // 7. 主题设置面板
    // ================================================================
    // 入口不放进顶栏（混在酒馆图标里认不出来）：电脑上放在顶栏右边外侧、同高；
    // 两边没空位（手机）就放进书眉，排在页码左边
    const btn = el('div', 'interactable');
    btn.id = 'mz_cp';
    btn.tabIndex = 0;
    btn.setAttribute('role', 'button');
    btn.title = '纸上访谈 · 主题设置';
    btn.setAttribute('aria-label', '主题设置');
    btn.innerHTML = '<i class="fa-solid fa-palette" aria-hidden="true"></i><span>主题设置</span>';
    document.body.append(btn);
    made.push(btn);
    // 官方扩展 Chat Top Bar 在聊天上面插一条 #extensionTopBar：有它就让它当书眉（我们的书眉不画），
    // 手机上入口按钮也放进那一条
    const tibBar = () => document.getElementById('extensionTopBar');
    const syncTib = () => {
        const has = !!tibBar();
        if (root.hasAttribute('data-mz-tib') !== has) root.toggleAttribute('data-mz-tib', has);
        placeBtn();
    };
    const toBody = () => { if (btn.parentElement !== document.body) document.body.append(btn); btn.classList.remove('is-tib'); };
    const placeBtn = () => {
        if (dead) return;
        const h = holder.getBoundingClientRect();
        const w = btn.offsetWidth || 96;
        if (innerWidth - h.right >= w + 24) {
            toBody();
            btn.classList.remove('is-rh');
            Object.assign(btn.style, { top: h.top + 'px', left: h.right + 'px', right: '', height: h.height + 'px' });
            return;
        }
        const tib = tibBar();
        if (tib) {
            if (btn.parentElement !== tib) tib.insertBefore(btn, tib.querySelector('.right_menu_button') || null);
            btn.classList.remove('is-rh');
            btn.classList.add('is-tib');
            Object.assign(btn.style, { top: '', left: '', right: '', height: '' });
            return;
        }
        toBody();
        const s = (document.getElementById('sheld') || holder).getBoundingClientRect();
        const hasRh = getComputedStyle(root).getPropertyValue('--mz-rh-h') && root.getAttribute('data-mz-runhead') !== 'false' && root.getAttribute('data-mz-layout') !== 'classic';
        if (!hasRh) {
            // 没有书眉：贴在聊天栏右上角
            btn.classList.add('is-rh');
            Object.assign(btn.style, { top: s.top + 4 + 'px', left: '', right: innerWidth - s.right + 8 + 'px', height: '' });
            return;
        }
        const pageW = parseFloat(getComputedStyle(chatEl, '::before').width) || 0;
        btn.classList.add('is-rh');
        Object.assign(btn.style, { top: s.top + 'px', left: '', right: innerWidth - s.right + pageW + 'px', height: getComputedStyle(root).getPropertyValue('--mz-rh-h').trim() || '30px' });
    };
    const btnRo = new ResizeObserver(() => placeBtn());
    btnRo.observe(holder);
    if (document.getElementById('sheld')) btnRo.observe(document.getElementById('sheld'));
    on(window, 'resize', () => placeBtn());
    const tibMo = new MutationObserver(() => syncTib());
    if (document.getElementById('sheld')) tibMo.observe(document.getElementById('sheld'), { childList: true });
    later(syncTib, 0);
    later(syncTib, 800);

    const scrim = el('div');
    scrim.id = 'mz_scrim';
    const panel = el('aside');
    panel.id = 'mz_panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '主题设置');
    panel.innerHTML = `
        <header class="mz-p-head">
            <p class="mz-p-cap">Colophon · 版权页</p>
            <button type="button" class="mz-p-close">关闭<span aria-hidden="true"> ×</span></button>
            <h2>主题设置</h2>
            <p class="mz-p-sub"><i>纸上访谈</i><span>改了马上生效</span></p>
        </header>
        <div class="mz-p-body"></div>
        <footer class="mz-p-foot">
            <button type="button" class="mz-p-reset">恢复默认</button>
            <button type="button" class="mz-p-more">更多设置…</button>
        </footer>`;
    document.body.append(scrim, panel);
    made.push(scrim, panel);
    const $ = s => panel.querySelector(s);

    // 选项清单（带小标题和顺序）在扩展的 themes/themes.json 里；每项的内容再用 api.option 取一遍
    let optList = null;
    fetch(new URL('../themes/themes.json', HERE), { cache: 'no-cache' }).then(r => r.json()).then(list => {
        const fam = (Array.isArray(list) ? list : []).find(f => f.module === 'modules/mozhi.js') || list.find?.(f => f.family === '纸上访谈');
        optList = fam?.options || [];
        if (!dead && panel.classList.contains('is-open')) render();
    }).catch(e => { optList = []; console.warn('[纸上访谈] 读不到选项清单', e); });

    const isDay = () => root.classList.contains('dn-day') || (!root.classList.contains('dn-night') && matchMedia('(prefers-color-scheme: light)').matches);
    function set(key, v) {
        api.set(key, v);
        if (key === 'toc') syncToc();
        if (key === 'glossFollow') syncGloss();
        render();
    }

    // 一个选项 → 一行
    function row(o, offFeature) {
        const key = optKey(o);
        const v = api.get(key);
        const r = el('div', 'mz-p-row');
        r.dataset.type = o.type;
        if (offFeature) r.classList.add('is-off');
        const text = el('div', 'mz-p-text');
        const name = el('span', 'mz-p-name', o.label);
        text.append(name);
        if (offFeature) name.append(el('span', 'mz-p-flag', '专题版'));
        if (o.note) text.append(el('span', 'mz-p-note', o.note));
        r.append(text);
        const id = 'mz_p_' + key.replace(/[^\w-]/g, '');

        if (o.type === 'toggle') {
            const b = el('button', 'mz-p-check');
            b.type = 'button';
            b.setAttribute('role', 'switch');
            b.setAttribute('aria-checked', String(!!v));
            b.setAttribute('aria-label', o.label);
            b.append(el('span', 'mz-p-box'), el('span', 'mz-p-state', v ? '开' : '关'));
            b.addEventListener('click', () => set(key, !v));
            r.append(b);
            r.classList.add('is-inline');
        } else if (key === 'paper') {
            const grid = el('div', 'mz-p-papers');
            grid.setAttribute('role', 'radiogroup');
            grid.setAttribute('aria-label', o.label);
            for (const c of choicesOf(o)) {
                const b = el('button', 'mz-p-paper');
                b.type = 'button';
                b.setAttribute('role', 'radio');
                b.setAttribute('aria-checked', String(c.value === v));
                b.dataset.paper = c.value;
                const sw = el('span', 'mz-p-sw');
                if (PAPERS.includes(c.value)) sw.style.backgroundImage = `var(--mz-a-tex-${c.value})`;
                b.append(sw, el('span', 'mz-p-pname', String(c.label).replace(/（.*?）/g, '')), el('span', 'mz-p-pen', PAPER_EN[c.value] || c.value));
                b.addEventListener('click', () => set(key, c.value));
                grid.append(b);
            }
            r.append(grid);
            if (!isDay()) {
                const n = el('p', 'mz-p-hint', '现在是夜版，纸张切到昼版才看得到。');
                const sw = el('button', 'mz-p-link', '切换到昼版');
                sw.type = 'button';
                sw.addEventListener('click', () => { api.dayNight('day'); later(render, 80); });
                n.append(sw);
                r.append(n);
            }
        } else if (o.type === 'select' || o.type === 'dateformat') {
            const list = o.type === 'dateformat' ? DATE_FORMATS.map(([value, label]) => ({ value, label })) : choicesOf(o);
            const seg = el('div', 'mz-p-seg');
            seg.setAttribute('role', 'radiogroup');
            seg.setAttribute('aria-label', o.label);
            for (const c of list) {
                const b = el('button', '', c.label);
                b.type = 'button';
                b.setAttribute('role', 'radio');
                b.setAttribute('aria-checked', String(String(c.value) === String(v)));
                b.addEventListener('click', () => set(key, c.value));
                seg.append(b);
            }
            r.append(seg);
        } else if (o.type === 'number') {
            const box = el('div', 'mz-p-num');
            const step = Number(o.step) || 1;
            const dec = (String(o.step ?? '').split('.')[1] || '').length;
            const clamp = n => Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, n));
            const minus = el('button', 'mz-p-step', '−');
            const plus = el('button', 'mz-p-step', '+');
            minus.type = plus.type = 'button';
            minus.setAttribute('aria-label', `${o.label}减一档`);
            plus.setAttribute('aria-label', `${o.label}加一档`);
            const input = el('input');
            Object.assign(input, { type: 'number', id, min: o.min ?? '', max: o.max ?? '', step: o.step ?? 'any', value: v ?? '' });
            input.setAttribute('aria-label', o.label);
            const put = n => set(key, Number(clamp(n).toFixed(dec)));
            minus.addEventListener('click', () => put(Number(v ?? o.default ?? 0) - step));
            plus.addEventListener('click', () => put(Number(v ?? o.default ?? 0) + step));
            input.addEventListener('change', () => input.value === '' ? set(key, undefined) : put(Number(input.value)));
            box.append(minus, input, plus);
            if (o.unit) box.append(el('span', 'mz-p-unit', o.unit));
            r.append(box);
            r.classList.add('is-inline');
        } else if (o.type === 'color') {
            const lab = el('label', 'mz-p-color');
            const input = el('input');
            input.type = 'color';
            input.id = id;
            input.value = v || '#000000';
            input.setAttribute('aria-label', o.label);
            const chip = el('span', 'mz-p-chip');
            chip.style.backgroundColor = input.value;
            const hex = el('span', 'mz-p-hex', String(input.value).toUpperCase());
            let t;
            input.addEventListener('input', () => {
                chip.style.backgroundColor = input.value;
                hex.textContent = input.value.toUpperCase();
                clearTimeout(t);
                t = setTimeout(() => api.set(key, input.value), 120);
            });
            input.addEventListener('change', () => { clearTimeout(t); set(key, input.value); });
            lab.append(input, chip, hex);
            r.append(lab);
            r.classList.add('is-inline');
        } else if (o.type === 'text') {
            const input = el('input', 'mz-p-textin');
            input.type = 'text';
            input.id = id;
            input.value = v ?? '';
            input.placeholder = '（留空 = 不显示）';
            input.setAttribute('aria-label', o.label);
            let t;
            input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => api.set(key, input.value), 250); });
            r.append(input);
            r.classList.add('is-inline');
        } else return null;
        return r;
    }

    function render() {
        const body = $('.mz-p-body');
        const keepScroll = body.scrollTop;
        const focusKey = document.activeElement && panel.contains(document.activeElement) ? focusPath(document.activeElement) : null;
        body.textContent = '';
        if (!optList) { body.append(el('p', 'mz-p-hint', '正在读选项……')); return; }
        if (!optList.length) { body.append(el('p', 'mz-p-hint', '读不到这套主题的选项，用「更多设置…」改。')); return; }
        const classic = api.get('layout') === 'classic';
        let sec = null, n = 0;
        const newSec = label => {
            n++;
            sec = el('section', 'mz-p-sec');
            const h = el('h3', 'mz-p-h');
            h.append(el('span', 'mz-p-hn', pad2(n)), el('span', 'mz-p-ht', label));
            sec.append(h);
            body.append(sec);
        };
        for (const raw of optList) {
            if (raw.type === 'head') { newSec(raw.label); continue; }
            if (!sec) newSec('设置');
            const o = api.option(optKey(raw)) || raw;
            const r = row(o, classic && FEATURE.includes(optKey(o)));
            if (!r) continue;
            r.dataset.key = optKey(o);
            sec.append(r);
            if (optKey(o) === 'layout' && classic) r.append(el('p', 'mz-p-hint', '经典版下，标着「专题版」的几项都不起作用；左侧目录照常。'));
        }
        body.scrollTop = keepScroll;
        if (focusKey) restoreFocus(focusKey);
    }
    // 重画后把焦点放回原来那个控件（键盘操作时不丢位置）
    function focusPath(a) {
        const r = a.closest('.mz-p-row');
        if (!r) return null;
        return { key: r.dataset.key, idx: [...r.querySelectorAll('button, input')].indexOf(a) };
    }
    function restoreFocus({ key, idx }) {
        const r = [...panel.querySelectorAll('.mz-p-row')].find(x => x.dataset.key === key);
        r?.querySelectorAll('button, input')[idx]?.focus({ preventScroll: true });
    }

    let lastFocus = null;
    function open(byKey) {
        if (panel.classList.contains('is-open')) return;
        render();
        lastFocus = document.activeElement;
        scrim.classList.add('is-open');
        panel.classList.add('is-open');
        btn.classList.add('is-open');
        if (byKey === true) later(() => $('.mz-p-close').focus({ preventScroll: true }), 50);
    }
    function close() {
        if (!panel.classList.contains('is-open')) return;
        scrim.classList.remove('is-open');
        panel.classList.remove('is-open');
        btn.classList.remove('is-open');
        lastFocus?.focus?.({ preventScroll: true });
    }
    btn.addEventListener('click', () => open(false));
    btn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(true); } });
    scrim.addEventListener('click', close);
    $('.mz-p-close').addEventListener('click', close);
    on(document, 'keydown', e => { if (e.key === 'Escape' && panel.classList.contains('is-open')) { e.stopPropagation(); close(); } }, true);
    $('.mz-p-reset').addEventListener('click', () => {
        for (const o of optList || []) if (o.type !== 'head') api.set(optKey(o), undefined);
        syncToc();
        syncGloss();
        render();
    });
    $('.mz-p-more').addEventListener('click', () => { close(); document.getElementById('dn_menu_options')?.click(); });

    // ================================================================
    // 酒馆的事件
    // ================================================================
    const c0 = ctx();
    const T = c0.eventTypes || c0.event_types || {};
    const onEv = (e, f) => { if (e && c0.eventSource) { c0.eventSource.on(e, f); offs.push(() => c0.eventSource.removeListener?.(e, f)); } };
    for (const e of [T.MESSAGE_SENT, T.MESSAGE_RECEIVED, T.MESSAGE_DELETED, T.MESSAGE_SWIPED, T.MESSAGE_EDITED, T.MESSAGE_UPDATED, T.MORE_MESSAGES_LOADED, T.USER_MESSAGE_RENDERED, T.CHARACTER_MESSAGE_RENDERED]) onEv(e, refresh);
    onEv(T.CHAT_CHANGED, () => { tocSig = ''; tocCur = -2; writeMeta(); refresh(); });
    for (const e of [T.CHARACTER_EDITED, T.SETTINGS_UPDATED, T.GROUP_UPDATED]) onEv(e, () => later(writeMeta, 50));

    writeMeta();
    count();
    tagAll();
    updatePage();
    syncGloss();
    syncToc();

    // ================================================================
    // 8. 清理
    // ================================================================
    return () => {
        dead = true;
        clearGloss();
        chatEl.removeAttribute('data-mz-page');
        chatEl.removeAttribute('data-mz-total');
        mo.disconnect();
        moId.disconnect();
        rootMo.disconnect();
        lpo.disconnect();
        ro.disconnect();
        btnRo.disconnect();
        tibMo.disconnect();
        root.removeAttribute('data-mz-tib');
        offs.forEach(f => f());
        timers.forEach(t => clearTimeout(t));
        if (glossRaf) cancelAnimationFrame(glossRaf);
        made.forEach(e => e.remove());
        toc?.remove();
        toc = null;
        for (const name of written.keys()) root.style.removeProperty(name);
        written.clear();
        for (const node of document.querySelectorAll('#chat .mes[data-mz-q], #chat .mes[data-mz-a]')) {
            delete node.dataset.mzQ;
            delete node.dataset.mzA;
        }
    };
}
