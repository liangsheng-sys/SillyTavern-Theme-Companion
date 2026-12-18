/*
 * 正在播放的小脚本：主题伴侣在用这套主题时载入，换走主题时清理
 * 样子全在主题 CSS 里，这里只负责：
 * 1. 取色：读当前角色的头像，挑一个主色写进 <html> 的 --np-art（保证上面的白字对比度够）
 *    没传头像的角色（酒馆的默认剪影图）：按名字分一种 --np-cover-N 当封面色，封面画名字的第一个字
 * 2. 专辑头（#np_hero）、滚动后的细栏（#np_top）：封面、「角色」、大名字、几条消息
 * 3. 播放条：左边正在播放（#np_now），右边加 重新生成 / 上一版 / 下一版（点的是酒馆自己的按钮）
 * 4. 播放条实际多高写进 --np-bar，聊天面板和酒馆的左右面板跟着让位
 * 5. 右边角色面板：自己的标题栏（#np_rhead）；角色列表每行写「角色 · 几天前」；
 *    单个角色先显示展示页（#np_about：大封面、名字、收藏 / 编辑 / ⋯），点「编辑」才露出酒馆的编辑表单；
 *    ⋯ 菜单（#np_menu）里的每一项都是去点酒馆原来的按钮，找不到的按钮不显示
 * 6. 资料库标题栏的「年报」：点了才载入扩展的 widgets/wrapped.js（「酒馆年报」小部件，和客串共用一份）
 * 左右两栏用酒馆自己的面板（左 = AI 设置，右 = 角色），样子在 CSS 里
 * 源码在 themes/nowplaying/companion.js，build 复制到扩展 modules/nowplaying.js；widgets/ 在扩展里和 modules/ 平级
 */

// 取色和默认头像的小工具（和年报小部件共用）；带上自己的 ?v=版本，主题更新后不吃旧缓存
const Q = new URL(import.meta.url).search;
const { createArt, genColor, initial } = await import(new URL(`../widgets/wrapped-art.js${Q}`, import.meta.url).href);
export default function nowplaying() {
    const st = SillyTavern.getContext();
    const root = document.documentElement;
    const chatEl = document.getElementById('chat');
    const sheld = document.getElementById('sheld');
    const form = document.getElementById('form_sheld');
    const rightForm = document.getElementById('rightSendForm');
    const items = document.getElementById('nonQRFormItems');
    if (!chatEl || !sheld || !form || !rightForm || !items) return null;

    root.classList.add('np-js');
    const made = [];
    const mk = (tag, props = {}, parent) => {
        const el = Object.assign(document.createElement(tag), props);
        if (parent) { parent.append(el); made.push(el); }
        return el;
    };

    // ---------- 界面 ----------
    const hero = mk('div', { id: 'np_hero' });
    hero.innerHTML = '<div class="np-cover"></div><div class="np-info"><div class="np-kicker">角色</div><div class="np-title"></div><div class="np-meta"></div></div>';
    const actions = mk('div', { id: 'np_actions' });
    actions.innerHTML = '<div class="np-play" title="继续写"><i class="fa-solid fa-play"></i></div><span class="np-hint">继续写</span>';
    made.push(hero, actions);

    const top = mk('div', { id: 'np_top' }, sheld);
    top.innerHTML = '<div class="np-play" title="继续写"><i class="fa-solid fa-play"></i></div><span class="np-top-name"></span>';

    const now = mk('div', { id: 'np_now' });
    items.prepend(now);
    made.push(now);

    const ctl = (id, icon, title, run) => {
        const el = mk('div', { id, className: `np-ctl fa-solid ${icon} interactable`, title, tabIndex: 0 }, rightForm);
        el.addEventListener('click', run);
        return el;
    };
    const lastSwipe = dir => document.querySelector(`#chat .last_mes .swipe_${dir}`);
    const regen = ctl('np_regen', 'fa-rotate-right', '重新生成', () => document.getElementById('option_regenerate')?.click());
    const prev = ctl('np_prev', 'fa-backward-step', '上一版回复', () => lastSwipe('left')?.click());
    const next = ctl('np_next', 'fa-forward-step', '下一版回复（没有就再写一版）', () => lastSwipe('right')?.click());

    const cont = () => document.getElementById('option_continue')?.click();
    actions.querySelector('.np-play').addEventListener('click', cont);
    top.querySelector('.np-play').addEventListener('click', cont);

    // ---------- 数据 ----------
    // 认出默认头像后重画一遍（soon 在下面定义，到时已经有了）
    const { esc, avatarUrl, thumbUrl, nameOf, pickColor, isDefault, genSync, coverHTML, helpers: wrapHelpers } = createArt({ onDefault: () => soon() });

    function current() {
        const c = SillyTavern.getContext();
        if (c.groupId) {
            const g = c.groups.find(x => x.id === c.groupId);
            // 成员里还在的角色（被删掉的跳过）；封面最多拼四个，像歌单封面
            const avatars = (g?.members || []).filter(a => c.characters.some(ch => ch.avatar === a));
            return { name: g?.name || '群聊', kind: '群聊', avatar: avatars[0], avatars: avatars.slice(0, 4), members: avatars.length };
        }
        const ch = c.characters[c.characterId];
        if (!ch) return null;
        return { name: ch.name, kind: '角色', avatar: ch.avatar, avatars: [ch.avatar] };
    }


    function ago(ms) {
        if (!ms) return '';
        const d = (Date.now() - ms) / 864e5;
        if (d < 1) return '今天';
        if (d < 2) return '昨天';
        if (d < 30) return `${Math.floor(d)} 天前`;
        if (d < 365) return `${Math.floor(d / 30)} 个月前`;
        return `${Math.floor(d / 365)} 年前`;
    }

    // ---------- 取色、默认头像 ----------
    // 代码在扩展的 widgets/wrapped-art.js（和年报小部件共用）：真头像挑主色；默认头像（酒馆的黑剪影）按名字从可改区 --np-cover-1..8 分一种颜色、封面写首字

    // 酒馆自己画的头像（资料库、群成员、聊天里每条消息）：在外框上写 data-np-gen，CSS 把图盖住画首字
    function decorateAvatars() {
        document.querySelectorAll('#right-nav-panel .avatar:not(.avatar_collage) > img, #chat .mes .avatar > img').forEach(img => {
            const box = img.parentElement;
            if (box.id === 'avatar_div_div') return;
            let file = null;
            try {
                const u = new URL(img.getAttribute('src') || '', location.href);
                if (u.pathname.endsWith('/thumbnail') && u.searchParams.get('type') === 'avatar') file = u.searchParams.get('file');
            } catch { /* 不是网址就跳过 */ }
            const name = file && nameOf(file);
            if (name && genSync(file)) {
                box.dataset.npGen = initial(name);
                box.style.setProperty('--np-gen', genColor(name));
            } else if (box.dataset.npGen) {
                delete box.dataset.npGen;
                box.style.removeProperty('--np-gen');
            }
        });
    }

    let artFile;
    async function paintArt(file) {
        artFile = file;
        const c = await isDefault(file) ? genColor(nameOf(file)) : await pickColor(file);
        if (artFile !== file) return;
        if (c) root.style.setProperty('--np-art', c);
        else root.style.removeProperty('--np-art');
    }

    // ---------- 画 ----------
    // 重新播一次 CSS 里的「切歌」动画（motion.css 的 .np-tick）
    function tick(el) {
        el.classList.remove('np-tick');
        void el.offsetWidth;
        el.classList.add('np-tick');
    }
    const seen = {};
    const changed = (key, val) => { const was = seen[key]; seen[key] = val; return was !== undefined && was !== val; };

    function renderHero() {
        const cur = current();
        if (!cur) {
            hero.remove();
            actions.remove();
            return;
        }
        const c = SillyTavern.getContext();
        const n = c.chat?.length || 0;
        const words = (c.chat || []).reduce((s, m) => s + (m.mes?.length || 0), 0);
        const cover = hero.querySelector('.np-cover');
        const key = cur.avatars.join('|');
        const drawn = cur.avatars.map(a => a + (genSync(a) ? '*' : '')).join('|');
        if (cover.dataset.key !== drawn) {
            cover.dataset.key = drawn;
            cover.dataset.n = cur.avatars.length;
            cover.innerHTML = cur.avatars.map(a => coverHTML(a, '', cur.avatars.length > 1 ? thumbUrl(a) : avatarUrl(a))).join('');
        }
        if (changed('hero', key)) tick(hero);
        hero.querySelector('.np-kicker').textContent = cur.kind;
        hero.querySelector('.np-title').textContent = cur.name;
        const who = cur.members ? ` · ${cur.members} 位成员` : '';
        hero.querySelector('.np-meta').innerHTML = `<b>${esc(c.name1)}</b>${who} · ${n} 条消息 · 约 ${words.toLocaleString()} 字`;
        top.querySelector('.np-top-name').textContent = cur.name;
        root.style.setProperty('--np-name', JSON.stringify(cur.name));
        // 专辑头永远是聊天的第一块（「加载更多」按钮也挪到它后面）
        if (chatEl.firstElementChild !== hero) chatEl.prepend(hero);
        if (hero.nextElementSibling !== actions) hero.after(actions);
    }

    function renderNow() {
        const cur = current();
        const c = SillyTavern.getContext();
        const last = [...(c.chat || [])].reverse().find(m => !m.is_user && !m.is_system);
        const total = last?.swipes?.length || 1;
        const at = (last?.swipe_id ?? 0) + 1;
        // 群聊里「正在播放」的是最后开口的那位（像歌单里正在放的那首歌的歌手），下面一行写群名
        const speaker = cur?.members && last?.original_avatar ? c.characters.find(ch => ch.avatar === last.original_avatar) : null;
        const nowName = speaker?.name || cur?.name;
        const nowSub = total > 1 ? `第 ${at} / ${total} 版回复` : speaker ? cur.name : '正在播放';
        now.innerHTML = cur
            ? `${coverHTML(speaker?.avatar || cur.avatar, '', thumbUrl(speaker?.avatar || cur.avatar))}<div style="min-width:0"><div class="np-n">${esc(nowName)}</div><div class="np-s">${esc(nowSub)}</div></div>`
            : '';
        if (changed('now', `${nowName}|${at}/${total}`)) tick(now);
        const lastMes = document.querySelector('#chat .last_mes');
        const canSwipe = lastMes?.getAttribute('is_user') === 'false';
        prev.classList.toggle('np-off', !canSwipe || at <= 1);
        next.classList.toggle('np-off', !canSwipe);
        regen.classList.toggle('np-off', !c.chat?.length);
    }



    // 角色面板列表里，正在聊的那个标出来（酒馆每次打开面板都重画列表）
    const charList = document.getElementById('rm_print_characters_block');
    function markCur() {
        if (!charList) return;
        const c = SillyTavern.getContext();
        // 正在聊的那一行：单聊看 data-chid，群聊看 data-grid
        const sel = c.groupId ? `.group_select[data-grid="${c.groupId}"]` : c.characterId != null ? `.character_select[data-chid="${c.characterId}"]` : null;
        const want = sel ? charList.querySelector(sel) : null;
        charList.querySelectorAll('.np-cur').forEach(el => { if (el !== want) el.classList.remove('np-cur'); });
        want?.classList.add('np-cur');
    }

    // 列表每行的副标题：「角色 · 6 天前」「群聊 · 3 位」
    function decorateList() {
        if (!charList) return;
        const c = SillyTavern.getContext();
        charList.querySelectorAll('.character_select').forEach(row => {
            const ch = c.characters[row.dataset.chid];
            const box = row.querySelector('.character_select_container');
            if (ch && box) box.dataset.npSub = `角色 · ${ago(ch.date_last_chat) || '还没聊过'}`;
        });
        charList.querySelectorAll('.group_select').forEach(row => {
            const g = c.groups.find(x => x.id === row.dataset.grid);
            const box = row.querySelector('.group_name_block')?.parentElement;
            if (g && box) box.dataset.npSub = `群聊 · ${g.members?.length || 0} 位`;
        });
        markCur();
    }

    // ---------- 右边面板：标题栏 ----------
    const panel = document.getElementById('right-nav-panel');
    const chBlock = document.getElementById('rm_ch_create_block');
    const rhead = mk('div', { id: 'np_rhead' });
    rhead.innerHTML = `<div class="np-rh-back interactable" tabindex="0"></div><div class="np-rh-title"></div><div class="np-rh-wrap interactable" tabindex="0" title="这一年你和角色们聊了什么">${new Date().getFullYear()} 年报</div><div class="np-rh-done menu_button interactable" tabindex="0">完成</div><div class="np-rh-pin interactable" tabindex="0" title="固定面板"></div>`;
    if (panel) { panel.prepend(rhead); made.push(rhead); }
    const pinBox = document.getElementById('rm_button_panel_pin');
    const click = sel => { const el = typeof sel === 'string' ? document.querySelector(sel) : sel; el?.click(); return !!el; };

    function setEditing(on) {
        root.classList.toggle('np-editing', !!on);
        renderHead();
    }

    // 刚打开页面时，酒馆可能还没给面板写 data-menu-type（要等第一次换页），主题的样子都挂在它上面：先按哪一块露着补上
    function ensureMenuType() {
        if (!panel || panel.dataset.menuType) return;
        const vis = id => { const el = document.getElementById(id); return !!el && getComputedStyle(el).display !== 'none'; };
        const t = vis('rm_ch_create_block') ? (SillyTavern.getContext().characterId != null ? 'character_edit' : 'create')
            : vis('rm_group_chats_block') ? 'group_edit' : vis('rm_characters_block') ? 'characters' : '';
        if (t) panel.dataset.menuType = t;
    }

    function renderHead() {
        ensureMenuType();
        const type = panel?.dataset.menuType || '';
        const editing = root.classList.contains('np-editing');
        rhead.dataset.mode = type === 'characters' ? 'lib' : type === 'character_edit' ? (editing ? 'edit' : 'about') : type === 'group_edit' ? 'group' : 'other';
        rhead.querySelector('.np-rh-title').textContent = { lib: '资料库', about: '正在播放', edit: '编辑设定', group: '群聊' }[rhead.dataset.mode] || '';
        rhead.querySelector('.np-rh-back').title = rhead.dataset.mode === 'edit' ? '回到展示页' : '资料库';
        rhead.querySelector('.np-rh-pin').classList.toggle('np-on', !!pinBox?.checked);
    }

    rhead.querySelector('.np-rh-back').addEventListener('click', () => {
        if (rhead.dataset.mode === 'edit') setEditing(false);
        else if (rhead.dataset.mode === 'about' || rhead.dataset.mode === 'group') click('#rm_button_characters');
    });
    rhead.querySelector('.np-rh-done').addEventListener('click', () => setEditing(false));
    // 年报：代码是主题伴侣的小部件 widgets/wrapped.js（套别的主题时它自己客串），第一次点才载入。
    // 这里不客串：颜色字体用主题的 --np-* 变量；封面和底色跟主题其他地方同一套（wrapHelpers 来自 createArt）
    const wrapped = () => import(new URL(`../widgets/wrapped.js${Q}`, import.meta.url).href);
    rhead.querySelector('.np-rh-wrap').addEventListener('click', () => wrapped().then(m => m.open(wrapHelpers)).catch(e => {
        console.error('[正在播放] 年报载入失败', e);
        toastr?.error?.('年报没能载入，刷新页面再试一次');
    }));
    rhead.querySelector('.np-rh-pin').addEventListener('click', () => { pinBox?.click(); setTimeout(renderHead); });

    // ---------- 右边面板：单个角色的展示页 ----------
    const about = mk('div', { id: 'np_about' });
    about.innerHTML = `<div class="np-big"></div>
        <div class="np-name"></div>
        <div class="np-by"></div>
        <div class="np-acts">
            <div class="np-act np-fav interactable" tabindex="0" title="收藏"></div>
            <div class="np-act np-world interactable" tabindex="0" title="角色世界书"></div>
            <div class="np-act np-chatlore interactable" tabindex="0" title="聊天世界书"></div>
            <div class="np-act np-edit interactable" tabindex="0" title="编辑设定"></div>
            <div class="np-act np-more interactable" tabindex="0" title="更多"></div>
        </div>
        <div class="np-card"><div class="np-card-img">关于这位角色</div><div class="np-card-stat"></div><div class="np-card-body"></div></div>`;
    if (chBlock) { chBlock.prepend(about); made.push(about); }

    const shown = el => el && el.style.display !== 'none' && !el.classList.contains('displayNone');

    function renderAbout() {
        const c = SillyTavern.getContext();
        const ch = c.characters[c.characterId];
        about.hidden = !ch;
        if (!ch) return;
        const name = ch.name;
        const sub = s => String(s || '').replace(/\{\{char\}\}/gi, name).replace(/\{\{user\}\}/gi, c.name1).trim();
        const big = about.querySelector('.np-big');
        const bigKey = ch.avatar + (genSync(ch.avatar) ? '*' : '');
        if (big.dataset.key !== bigKey) {
            big.dataset.key = bigKey;
            big.innerHTML = coverHTML(ch.avatar, '', avatarUrl(ch.avatar));
        }
        if (changed('about', ch.avatar)) tick(about);
        about.querySelector('.np-name').textContent = name;
        const creator = ch.data?.creator;
        about.querySelector('.np-by').textContent = [creator ? `作者 ${creator}` : '角色', ch.data?.character_version].filter(Boolean).join(' · ');
        // 收藏状态以酒馆按钮为准（点了以后要等自动保存，角色数据才会变）
        // 世界书、聊天世界书：挂上了就是绿的（酒馆给按钮加 world_set）；按钮不在就不显示
        const lore = [['.np-world', '#world_button'], ['.np-chatlore', '#rm_ch_create_block .chat_lorebook_button']];
        lore.forEach(([mine, theirs]) => {
            const el = document.querySelector(theirs);
            about.querySelector(mine).hidden = !shown(el);
            about.querySelector(mine).classList.toggle('np-on', !!el?.classList.contains('world_set'));
        });
        const favBtn = document.getElementById('favorite_button');
        about.querySelector('.np-fav').classList.toggle('np-on', favBtn ? favBtn.classList.contains('fav_on') : (ch.fav === true || ch.fav === 'true'));
        const mine = c.groupId ? 0 : (c.chat || []).filter(m => m.is_user).length;
        const tokens = document.getElementById('result_info_total_tokens')?.textContent?.trim();
        about.querySelector('.np-card-stat').textContent = [c.groupId ? '' : `这段聊天里你说了 ${mine} 句`, tokens ? `设定 ${tokens} 词符` : ''].filter(Boolean).join(' · ');
        const body = about.querySelector('.np-card-body');
        body.textContent = sub(ch.description || ch.data?.description) || '（没有写简介）';
        body.classList.remove('np-open');
    }

    about.querySelector('.np-fav').addEventListener('click', () => { click('#favorite_button'); setTimeout(renderAbout, 50); });
    about.querySelector('.np-edit').addEventListener('click', () => setEditing(true));
    // 酒馆的世界书键：挂了书就打开那本，按住 Shift 点是换一本；把 Shift 一起传过去
    about.querySelector('.np-world').addEventListener('click', e => document.getElementById('world_button')?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: e.shiftKey })));
    about.querySelector('.np-chatlore').addEventListener('click', () => click('#rm_ch_create_block .chat_lorebook_button'));
    about.querySelector('.np-card').addEventListener('click', () => about.querySelector('.np-card-body').classList.toggle('np-open'));

    // ---------- ⋯ 菜单 ----------
    const menu = mk('div', { id: 'np_menu', hidden: true }, document.body);
    function menuItems() {
        const btn = (icon, label, sel, cls = '') => {
            const el = document.querySelector(sel);
            return shown(el) ? { icon, label, run: () => el.click(), cls } : null;
        };
        const list = [
            { icon: 'fa-pencil', label: '编辑设定', run: () => setEditing(true) },
            btn('fa-book', '高级定义', '#advanced_div'),
            btn('fa-face-smile', '角色关联', '#char_connections_button'),
            btn('fa-file-export', '导出', '#export_button'),
            btn('fa-clone', '复制一份', '#dupe_button'),
            btn('fa-ranking-star', '词符统计', '#right-nav-panel .rm_stats_button'),
            'sep',
        ];
        const optIcon = { set_character_world: 'fa-link', import_character_info: 'fa-file-import', set_chat_character_settings: 'fa-gear', convert_to_persona: 'fa-user', renameCharButton: 'fa-pencil', character_source: 'fa-globe', replace_update: 'fa-undo', import_tags: 'fa-tags', set_as_assistant: 'fa-face-smile', show_char_gallery: 'fa-images' };
        // 酒馆的「更多…」下拉：每个选项照搬（文字是酒馆自己的，跟着界面语言走）
        const dd = document.getElementById('char-management-dropdown');
        [...(dd?.options || [])].forEach(o => {
            if (!o.value || o.disabled || o.hidden || o.style.display === 'none') return;
            list.push({ icon: optIcon[o.id] || 'fa-circle-dot', label: o.textContent.trim(), run: () => { dd.value = o.value; dd.dispatchEvent(new Event('change', { bubbles: true })); } });
        });
        list.push('sep', btn('fa-trash-can', '删除角色', '#delete_button', 'np-danger'));
        return list.filter(Boolean).filter((x, i, a) => x !== 'sep' || (i > 0 && a[i - 1] !== 'sep' && i < a.length - 1));
    }

    function openMenu(anchor) {
        menu.innerHTML = '';
        menuItems().forEach(it => {
            if (it === 'sep') { menu.append(mk('hr')); return; }
            const row = mk('div', { className: `np-mi interactable ${it.cls || ''}`, tabIndex: 0 });
            row.innerHTML = `<i class="fa-solid ${it.icon}"></i><span>${esc(it.label)}</span>`;
            row.addEventListener('click', () => { closeMenu(); it.run(); });
            menu.append(row);
        });
        menu.hidden = false;
        const r = anchor.getBoundingClientRect();
        const h = menu.offsetHeight, w = menu.offsetWidth;
        const below = r.bottom + 6 + h < innerHeight;
        menu.style.top = `${Math.max(8, below ? r.bottom + 6 : r.top - 6 - h)}px`;
        menu.style.left = `${Math.min(Math.max(8, r.left), innerWidth - w - 8)}px`;
        menu.querySelector('.np-mi')?.focus();
    }
    function closeMenu() { menu.hidden = true; }
    about.querySelector('.np-more').addEventListener('click', e => { e.stopPropagation(); menu.hidden ? openMenu(e.currentTarget) : closeMenu(); });
    const onDoc = e => { if (!menu.hidden && !menu.contains(e.target) && !e.target.closest('.np-more')) closeMenu(); };
    const onKey = e => {
        if (e.key === 'Escape') closeMenu();
        if ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('#np_menu .np-mi, #np_about .np-act, #np_rhead .interactable')) { e.preventDefault(); e.target.click(); }
    };
    document.addEventListener('click', onDoc, true);
    document.addEventListener('keydown', onKey);

    function renderAll() {
        const cur = current();
        paintArt(cur?.avatar);
        renderHero();
        renderNow();
        decorateList();
        renderAbout();
        renderHead();
        decorateAvatars();
    }


    // ---------- 跟着酒馆 ----------
    const { eventSource, eventTypes: T } = st;
    const soon = (() => { let t; return () => { clearTimeout(t); t = setTimeout(renderAll, 60); }; })();
    const light = () => { renderNow(); renderHero(); decorateAvatars(); };
    const subs = [
        [T.CHAT_CHANGED, soon],
        [T.CHARACTER_EDITED, soon],
        [T.CHARACTER_PAGE_LOADED, decorateList],
        [T.MESSAGE_SWIPED, light],
        [T.MESSAGE_RECEIVED, light],
        [T.MESSAGE_SENT, light],
        [T.MESSAGE_DELETED, light],
        [T.GENERATION_ENDED, light],
        [T.CHARACTER_MESSAGE_RENDERED, light],
        [T.MORE_MESSAGES_LOADED, light],
    ].filter(([ev]) => ev);
    subs.forEach(([ev, fn]) => eventSource.on(ev, fn));

    // 酒馆换聊天时会清空 #chat，专辑头被删了就放回去
    const mo = new MutationObserver(() => {
        if (current() && chatEl.firstElementChild !== hero) renderHero();
    });
    mo.observe(chatEl, { childList: true });
    const moList = new MutationObserver(() => { decorateList(); decorateAvatars(); });
    if (charList) moList.observe(charList, { childList: true });
    // 面板换了页（列表 / 单个角色 / 新建 / 群聊）：退出编辑，换标题
    // 面板每次打开也重画一遍（第一次打开时酒馆的数据可能刚到）
    const moPanel = new MutationObserver(recs => {
        if (recs.every(r => r.attributeName === 'class')) {
            if (panel.classList.contains('openDrawer')) { renderHead(); renderAbout(); decorateList(); decorateAvatars(); }
            return;
        }
        if (panel.dataset.menuType !== 'character_edit') root.classList.remove('np-editing');
        closeMenu();
        renderAbout();
        renderHead();
        decorateAvatars();
    });
    if (panel) moPanel.observe(panel, { attributes: true, attributeFilter: ['data-menu-type', 'class'] });

    // 专辑头滚出去以后，顶上显示细栏
    const onScroll = () => root.classList.toggle('np-scrolled', hero.isConnected && chatEl.scrollTop > hero.offsetHeight - 40);
    chatEl.addEventListener('scroll', onScroll, { passive: true });

    // 播放条实际多高
    // --np-bar-rest：输入框只有一行时的高度（左右面板按这个让位，不跟着输入框长高）
    const ta = document.getElementById('send_textarea');
    const ro = new ResizeObserver(() => {
        const h = form.getBoundingClientRect().height;
        root.style.setProperty('--np-bar', `${Math.ceil(h)}px`);
        const extra = ta ? Math.max(0, ta.getBoundingClientRect().height - parseFloat(getComputedStyle(ta).minHeight || 0)) : 0;
        root.style.setProperty('--np-bar-rest', `${Math.ceil(h - extra)}px`);
    });
    ro.observe(form);

    renderAll();
    onScroll();

    return () => {
        subs.forEach(([ev, fn]) => eventSource.removeListener(ev, fn));
        mo.disconnect();
        moList.disconnect();
        moPanel.disconnect();
        document.removeEventListener('click', onDoc, true);
        document.removeEventListener('keydown', onKey);
        charList?.querySelectorAll('[data-np-sub]').forEach(el => delete el.dataset.npSub);
        charList?.querySelectorAll('.np-cur').forEach(el => el.classList.remove('np-cur'));
        document.querySelectorAll('[data-np-gen]').forEach(el => { delete el.dataset.npGen; el.style.removeProperty('--np-gen'); });
        ro.disconnect();
        chatEl.removeEventListener('scroll', onScroll);
        made.forEach(el => el.remove());
        wrapped().then(m => m.close()).catch(() => {});
        root.classList.remove('np-js', 'np-scrolled', 'np-editing');
        root.style.removeProperty('--np-art');
        root.style.removeProperty('--np-bar');
        root.style.removeProperty('--np-bar-rest');
        root.style.removeProperty('--np-name');
    };
}
