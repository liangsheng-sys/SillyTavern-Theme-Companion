/*
 * Folio 的小脚本：主题伴侣在用这套主题时载入，换走主题时清理
 * 1. 顶栏右上角「主题设置」按钮（模版的 Control panel）
 * 2. 点了从右边滑出一个侧栏（模版的 Control panel 侧栏）：白天 / 夜里各选一套配色（色卡）、滑块样式、装饰开关
 *    选了马上存进伴侣的主题设置并生效；「更多设置」打开伴侣自己的设置窗（我的补充 CSS 等）
 * 样子全在主题 CSS（base.css「主题设置侧栏」）里
 */
const HERE = import.meta.url;

export default function folio(api) {
    const holder = document.getElementById('top-settings-holder');
    if (!holder) return null;
    const root = document.documentElement;
    const made = [];
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

    // ---------- 按钮 ----------
    const btn = el('div', 'interactable', '主题设置');
    btn.id = 'fo_cp';
    btn.tabIndex = 0;
    btn.title = '主题设置：配色、滑块、装饰';
    holder.append(btn);
    made.push(btn);

    // ---------- 侧栏 ----------
    const scrim = el('div');
    scrim.id = 'fo_scrim';
    const panel = el('aside');
    panel.id = 'fo_panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '主题设置');
    panel.innerHTML = `
        <div class="fo-p-band"><span class="fo-p-num">CP</span><h2>主题设置</h2>
            <button type="button" class="fo-p-close">关闭<span class="fo-p-x" aria-hidden="true"></span></button></div>
        <div class="fo-p-body">
            <p class="fo-p-meta">配色</p>
            <p class="fo-p-lede">换掉所有页面、图表和控件的颜色，版式不变。白天和夜里各选一套，跟着主题伴侣的昼夜开关切换。</p>
            <div class="fo-seg fo-p-slot"><button type="button" data-slot="palDay">白天</button><button type="button" data-slot="palNight">夜里</button></div>
            <p class="fo-p-note"></p>
            <div class="fo-p-list"></div>
            <p class="fo-p-meta">滑块</p>
            <div class="fo-seg fo-p-thumb"></div>
            <p class="fo-p-meta">装饰</p>
            <div class="fo-p-toggles"></div>
        </div>
        <div class="fo-p-foot"><button type="button" class="fo-p-reset">恢复默认</button>
            <button type="button" class="fo-p-more">更多设置…</button></div>`;
    document.body.append(scrim, panel);
    made.push(scrim, panel);

    const $ = s => panel.querySelector(s);
    const isDay = () => root.classList.contains('dn-day');
    let slot = isDay() ? 'palDay' : 'palNight';
    let pals = [];

    const THUMBS = [['dumbbell', '空心圆'], ['square', '黑方块'], ['mixed', '散点混搭']];
    const TOGGLES = [['--fo-hero', '开篇扉页', '第一条消息上面的大标题和方块阵'], ['--fo-kpi', '进度看板', '电脑宽屏右边的华夫格和楼层号'],
        ['--fo-panel-bar', '面板顶上的比例条', ''], ['--fo-frame', '聊天区细框', '电脑上聊天区一圈墨线']];

    function render() {
        // 槽位
        panel.querySelectorAll('.fo-p-slot button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.slot === slot)));
        const now = isDay() ? '白天' : '夜里';
        const editing = slot === 'palDay' ? '白天' : '夜里';
        const note = $('.fo-p-note');
        note.textContent = '';
        if (now === editing) note.append(`现在是${now}，选了马上看得到。`);
        else {
            note.append(`现在是${now}，${editing}的配色切过去才看得到。`);
            const sw = el('button', 'fo-p-link', `切换到${editing}`);
            sw.type = 'button';
            sw.addEventListener('click', () => { api.dayNight(slot === 'palDay' ? 'day' : 'night'); setTimeout(render, 80); });
            note.append(sw);
        }
        // 色卡
        const cur = api.get(slot);
        const list = $('.fo-p-list');
        list.textContent = '';
        for (const p of pals) {
            const opt = el('button', 'fo-opt');
            opt.type = 'button';
            opt.setAttribute('aria-pressed', String(p.key === cur));
            opt.innerHTML = `<span class="fo-sw" data-pal="${p.key}" aria-hidden="true"><span class="fo-sw-band"></span><span class="fo-sw-mid"><span class="fo-sw-line"></span><span class="fo-sw-bars"><i></i><i></i><i></i></span></span><span class="fo-sw-ramp"><i></i><i></i><i></i><i></i><i></i><i></i></span></span>
                <span class="fo-opt-text"><span class="fo-opt-name"></span><span class="fo-opt-desc"></span></span><span class="fo-opt-mark" aria-hidden="true"></span>`;
            opt.querySelector('.fo-opt-name').textContent = `${p.zh} ${p.name}`;
            opt.querySelector('.fo-opt-desc').textContent = p.desc;
            opt.addEventListener('click', () => { api.set(slot, p.key); render(); });
            list.append(opt);
        }
        // 滑块
        const th = $('.fo-p-thumb');
        th.textContent = '';
        for (const [v, label] of THUMBS) {
            const b = el('button', '', label);
            b.type = 'button';
            b.setAttribute('aria-pressed', String(api.get('thumb') === v));
            b.addEventListener('click', () => { api.set('thumb', v); render(); });
            th.append(b);
        }
        // 开关
        const tg = $('.fo-p-toggles');
        tg.textContent = '';
        for (const [key, label, hint] of TOGGLES) {
            const row = el('label', 'fo-p-toggle');
            const cb = el('input');
            cb.type = 'checkbox';
            cb.checked = !!api.get(key);
            cb.addEventListener('change', () => api.set(key, cb.checked));
            const txt = el('span', 'fo-p-toggle-text');
            txt.append(el('span', 'fo-p-toggle-name', label));
            if (hint) txt.append(el('span', 'fo-p-toggle-hint', hint));
            row.append(cb, txt);
            tg.append(row);
        }
    }

    let lastFocus = null;
    function open(byKey) {
        if (panel.classList.contains('is-open')) return;
        slot = isDay() ? 'palDay' : 'palNight';
        render();
        lastFocus = document.activeElement;
        scrim.classList.add('is-open');
        panel.classList.add('is-open');
        if (byKey === true) setTimeout(() => $('.fo-p-close').focus({ preventScroll: true }), 50);
    }
    function close() {
        scrim.classList.remove('is-open');
        panel.classList.remove('is-open');
        lastFocus?.focus?.({ preventScroll: true });
    }

    btn.addEventListener('click', () => open(false));
    btn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(true); } });
    scrim.addEventListener('click', close);
    $('.fo-p-close').addEventListener('click', close);
    const onEsc = e => { if (e.key === 'Escape' && panel.classList.contains('is-open')) { e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onEsc, true);
    panel.querySelectorAll('.fo-p-slot button').forEach(b => b.addEventListener('click', () => { slot = b.dataset.slot; render(); }));
    $('.fo-p-reset').addEventListener('click', () => {
        for (const k of ['palDay', 'palNight', 'thumb', ...TOGGLES.map(t => t[0])]) api.set(k, undefined);
        render();
    });
    $('.fo-p-more').addEventListener('click', () => { close(); document.getElementById('dn_menu_options')?.click(); });

    // 魔杖切了昼夜：侧栏开着就跟着刷新
    const mo = new MutationObserver(() => { if (panel.classList.contains('is-open')) render(); });
    mo.observe(root, { attributes: true, attributeFilter: ['class'] });

    import(new URL('folio-pals.js', HERE).href).then(m => { pals = m.default; }).catch(e => console.warn('[Folio] 配色清单载入失败', e));

    return () => { mo.disconnect(); document.removeEventListener('keydown', onEsc, true); made.forEach(e => e.remove()); };
}
