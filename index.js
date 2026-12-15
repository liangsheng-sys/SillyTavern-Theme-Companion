/*
 * 主题伴侣 —— SillyTavern 扩展
 * 作者：mangosagocreamwithpomelo（Discord）
 * 设计与实现：Claude Opus 5.5（Anthropic）
 *
 * 1. 附带的主题：themes/ 里的主题按「系列」登记在 themes.json（一个系列 = 主题本体 + 可选的几个变体）；变体也可以做成「主题设置」里的一个选项（如银盐显影的五种调色），只装一套。
 *    - 还没装过的：首次加载时直接存进酒馆（不弹窗），刷新后出现在主题列表
 *    - 装过旧版的：默认只提醒，不覆盖；打开「自动更新主题」才会覆盖
 * 2. 主题设置：每个系列在 themes.json 里声明自己的选项（换色、开关、文字……），
 *    这里把用户的选择写成一小段 CSS 盖在主题上。选项存在扩展设置里，主题更新后不会丢。
 * 3. 昼夜开关：给 <html> 加上 dn-day 或 dn-night 类，支持昼夜的主题据此换配色。
 *    不装本扩展时，这类主题跟随系统深浅色；装了以后由这里决定。
 *    - 手动切换、跟随系统，或按时间自动切换；切换时用浏览器的视图过渡，主题可以自定动画
 *    - 每套主题可以单独固定成白天 / 夜里（pins，按系列存），不跟全局；在固定的主题上切昼夜，改的是这套主题的固定值
 *    - 魔杖菜单里有「切换昼 / 夜」「主题设置」；斜杠命令 /daynight day|night|auto|system|toggle
 * 4. 扩展自己的更新：面板里显示版本、检查更新、一键更新，可以打开自动更新（默认关）。
 * 5. 声音：系列可以带一段「回复写完」的音效（如苔庭的惊鹿），默认开；可调音量、换成自己电脑上的文件（存在浏览器里）。
 * 6. 主题脚本：系列可以带一小段自己的脚本（themes.json 里的 module，如 WPS文档 的可拖标尺），用这套主题时才载入。
 * 7. 小部件：从某套主题里拆出来的功能（widgets/widgets.json 登记，如 Roomlet 的房间菜单），每个单独勾选，套任何主题都能用；
 *    来源主题正在用时让位给主题自带的那份。
 */

const KEY = 'daynight';
const CACHE = 'daynight:last';
const DEFAULTS = {
    mode: 'system', manual: null, dayStart: '07:00', dayEnd: '19:00',
    pins: {},                // 系列名 → 'day' / 'night'：这套主题固定成白天 / 夜里（没有 = 跟随全局）
    themes: {},              // 主题名 → 装的版本（'manual' = 用户自己导入的，版本未知）
    opts: {},                // 系列名 → { 选项 → 值 }
    autoUpdateThemes: false,
    autoInstallNew: false,   // 自动安装新主题（1.11 起默认不装，由用户在列表里挑）
    autoUpdateExt: false,
    tryDrafts: false,        // 试用施工中的主题（默认不装、不列出）
    widgets: {},             // 小部件 id → { on: 启用没有, opts: { 选项 → 值 } }
    folds: {},               // 面板里折叠分组的开合：分组 id → true 展开 / false 收起（没有 = 用默认）
    userCss: {},             // 系列名 → { css, ver: 写的时候主题的版本, off: 暂时停用, noticed: 已提醒过的主题版本 }（我的补充 CSS）
};
const root = document.documentElement;

// 先套用上次的结果，避免加载时先闪一下夜版
try {
    const last = JSON.parse(localStorage.getItem(CACHE) || 'null');
    // 只在上次记下的主题还是当前主题时才先套（换了主题、删了主题、在别的设备上换过，缓存都可能还是旧的）
    const now = (() => { try { return SillyTavern.getContext().powerUserSettings?.theme; } catch { return undefined; } })();
    const same = t => t && (now === undefined || now === t);
    // 昼夜：上次的结果已经算上了那套主题的固定值（pins）；那套是固定的、现在又换了主题，就先用全局的结果
    if (last) paint(same(last.dnTheme) || !last.pin ? last.day : (last.globalDay ?? last.day), false);
    if (last?.css && same(last.theme)) setOptionCss(last.css);
    // 主题设置写在 <html> 上的属性（如纸上访谈的 data-paper）；旧版的缓存只有 paper
    if (same(last?.theme)) setAttrs(last.attrs ?? (last.paper && last.paper !== 'default' ? { paper: last.paper } : {}));
} catch { /* 无痕模式等读不到也没关系 */ }

function ctx() {
    return SillyTavern.getContext();
}

function settings() {
    const all = ctx().extensionSettings;
    // 就地补默认值（不换成新对象）：别处先拿到的 s = settings()，中途再调 settings() 也还是同一个对象，改动不会丢
    const s = (all[KEY] ||= {});
    for (const k in DEFAULTS) if (!(k in s)) s[k] = structuredClone(DEFAULTS[k]);
    return s;
}

function save() {
    ctx().saveSettingsDebounced();
}

function remember(patch) {
    try {
        const last = JSON.parse(localStorage.getItem(CACHE) || '{}') || {};
        localStorage.setItem(CACHE, JSON.stringify({ ...last, ...patch }));
    } catch { /* 忽略 */ }
}

function stickyToast(text, title, onclick) {
    toastr.success(text, title, { timeOut: 0, extendedTimeOut: 0, closeButton: true, tapToDismiss: true, onclick });
}

// ================================================================
// 昼夜
// ================================================================
function minutes(t) {
    const [h, m] = String(t || '0:0').split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
}

function isDaytime(s) {
    const d = new Date();
    const now = d.getHours() * 60 + d.getMinutes();
    const a = minutes(s.dayStart), b = minutes(s.dayEnd);
    return a <= b ? now >= a && now < b : now >= a || now < b;   // 支持跨午夜的区间
}

const systemLight = window.matchMedia('(prefers-color-scheme: light)');

function wantDay(s) {
    if (s.mode === 'auto') return isDaytime(s);
    if (s.mode === 'system') return systemLight.matches;
    return s.manual === 'day';
}

function themeVar(name) {
    return getComputedStyle(root).getPropertyValue(name).trim().replace(/^['"]|['"]$/g, '');
}

// 切换的一瞬间：颜色缓缓过渡，像开灯关灯（开启「减少动态效果」时不加）。
// 只在切换的那 0.7 秒里挂上：body * 这种规则平时也会让每个元素多试一次
const DN_SWITCH_CSS = `html.dn-switching body,
html.dn-switching body *,
html.dn-switching body *::before,
html.dn-switching body *::after {
    transition: background-color 0.5s ease, color 0.5s ease, border-color 0.5s ease, outline-color 0.5s ease, fill 0.5s ease !important;
}`;
function switchCss(on) {
    let el = document.getElementById('dn-switching-css');
    if (!on) { el?.remove(); return; }
    if (!el) {
        el = document.createElement('style');
        el.id = 'dn-switching-css';
        el.textContent = DN_SWITCH_CSS;
        document.head.append(el);
    }
}

function paint(day, animate = true) {
    const changed = root.classList.contains('dn-day') !== day;
    const swap = () => {
        root.classList.toggle('dn-day', day);
        root.classList.toggle('dn-night', !day);
        // 手机浏览器地址栏的颜色跟着变
        requestAnimationFrame(() => {
            const meta = document.querySelector('meta[name=theme-color]');
            const tint = themeVar('--SmartThemeBlurTintColor');
            if (meta && tint) meta.setAttribute('content', tint);
        });
    };
    if (animate && changed && !document.body?.classList.contains('reduced-motion')) {
        root.classList.add('dn-switching');
        switchCss(true);
        clearTimeout(paint.timer);
        paint.timer = setTimeout(() => { root.classList.remove('dn-switching'); switchCss(false); }, 700);
        // 用浏览器的视图过渡切换：默认是淡入淡出，主题可以用
        // :root[data-dn-to='day'|'night']::view-transition-new(root) 自己定动画（如「银盐显影」的开关灯）
        if (document.startViewTransition && document.visibilityState === 'visible') {
            root.dataset.dnTo = day ? 'day' : 'night';
            const vt = document.startViewTransition(swap);
            vt.finished.finally(() => { if (root.dataset.dnTo === (day ? 'day' : 'night')) delete root.dataset.dnTo; });
        } else swap();
    } else swap();
}

// 当前主题固定成了什么：'day' / 'night'，跟随全局是 null。
// 附带的主题列表还没读到时（刚加载），用缓存里记的（同一套主题才算），免得先按全局画一下再跳回来
function currentPin() {
    if (!families.length) {
        try {
            const last = JSON.parse(localStorage.getItem(CACHE) || 'null');
            return last?.pin && last.dnTheme === currentTheme() ? last.pin : null;
        } catch { return null; }
    }
    const fam = currentFamily();
    const pin = fam && settings().pins?.[fam.family];
    return pin === 'day' || pin === 'night' ? pin : null;
}

function apply(animate = true) {
    const s = settings();
    // 第一次装上时，「手动」从当前看到的样子（跟随系统的结果）开始，不突然跳变
    if (s.manual !== 'day' && s.manual !== 'night') { s.manual = systemLight.matches ? 'day' : 'night'; save(); }
    const globalDay = wantDay(s);
    const pin = currentPin();
    const day = pin ? pin === 'day' : globalDay;
    paint(day, animate);
    remember({ day, globalDay, pin, dnTheme: currentTheme() });
    syncUi();
}

function setPin(fam, pin) {
    const pins = (settings().pins ||= {});
    if (pin === 'day' || pin === 'night') pins[fam.family] = pin;
    else delete pins[fam.family];
    save();
    apply();
}

const PIN_TEXT = { day: '白天', night: '夜里' };

// 昼 / 夜 / 切换：当前主题固定着的话，改的是这套主题的固定值（不动全局，别的主题照旧）；
// auto / system 改的是全局方式，固定着的这套不受影响（提示一下）。
// global = true：面板里「切换方式 / 现在是」那几个全局的控件，固定着也只改全局（面板上已经写着固定了）
function setMode(cmd, global = false) {
    const s = settings();
    const isDay = root.classList.contains('dn-day');
    const fam = currentFamily();
    const pinned = !global && fam && currentPin();
    if (pinned && cmd !== 'auto' && cmd !== 'system') {
        const to = cmd === 'toggle' ? (isDay ? 'night' : 'day') : cmd;
        if (to !== 'day' && to !== 'night') return;
        setPin(fam, to);
        toastr.info(`「${fam.family}」固定为${PIN_TEXT[to]}（这套主题不跟全局走）。在「扩展 → 主题伴侣 → 昼夜开关」里可以改回跟随全局。`, '昼夜开关');
        return;
    }
    if (cmd === 'auto' || cmd === 'system') s.mode = cmd;
    else {
        s.mode = 'manual';
        s.manual = cmd === 'toggle' ? (isDay ? 'night' : 'day') : cmd;
    }
    save();
    apply();
    if (pinned) toastr.info(`全局已改为「${cmd === 'auto' ? '按时间自动' : '跟随系统'}」；「${fam.family}」固定为${PIN_TEXT[pinned]}，不受影响。`, '昼夜开关');
}

// ================================================================
// 附带的主题
// ================================================================
const HERE = new URL('.', import.meta.url);
let families = [];   // themes/themes.json：[{ family, version, variantLabel, options, themes: [{ name, file, label }] }]

async function loadBundled() {
    try {
        const r = await fetch(new URL('themes/themes.json', HERE), { cache: 'no-cache' });
        families = r.ok ? (await r.json()).filter(f => f.family && Array.isArray(f.themes)) : [];
    } catch { families = []; }
}

// 旧版「昼版纸张」是昼夜开关里的全局设置（settings.paper），其实只有纸上访谈用：
// 搬进带 attr: 'paper' 选项的系列自己的主题设置里
function migratePaper() {
    const s = settings();
    if (!('paper' in s) || !families.length) return;
    if (s.paper && s.paper !== 'default') {
        for (const fam of families) {
            const o = (fam.options || []).find(x => x.attr === 'paper');
            if (!o) continue;
            // 改过名的系列：设置还在旧名字下的先搬过来（和 retireThemes 一样），不然新建的这份会挡住搬家
            for (const r of fam.retired || []) if (r.formerFamily && s.opts[r.formerFamily] && !s.opts[fam.family]) s.opts[fam.family] = s.opts[r.formerFamily];
            const saved = famOpts(fam);
            if (saved[optKey(o)] === undefined && choicesOf(o).some(c => c.value === s.paper)) saved[optKey(o)] = s.paper;
        }
    }
    delete settings().paper;   // 不用上面的 s：famOpts 里的 settings() 会换一个新对象
    save();
}

async function themeText(t) {
    const r = await fetch(new URL(`themes/${encodeURIComponent(t.file)}`, HERE), { cache: 'no-cache' });
    if (!r.ok) throw new Error(`读不到 ${t.file}`);
    return r.text();
}

// 直接存进酒馆的主题文件夹（和「另存主题」同一个接口，不弹窗）；酒馆只在启动时读主题列表，所以要刷新才出现
// 这次加载里新存进去的主题：酒馆的主题列表要刷新页面才有它们，现在选它也套不上
const savedNow = new Set();
async function saveTheme(t) {
    try {
        // 用户改过酒馆里那份主题的 CSS（如用 CSS 编辑脚本改完点了「更新主题」）：覆盖前先另存一份
        const prev = (await serverThemes().catch(() => [])).find(x => x.name === t.name);
        if (prev && await userEdited(prev.custom_css)) await backupTheme(prev, prev.custom_css);
        const r = await fetch('/api/themes/save', { method: 'POST', headers: ctx().getRequestHeaders(), body: await themeText(t) });
        if (r.ok) savedNow.add(t.name);
        return r.ok;
    } catch (e) {
        console.warn('[主题伴侣] 保存主题失败', t.name, e);
        return false;
    }
}

// ---------- 用户自己改过的主题 CSS：覆盖前另存备份 ----------
// themes/known-css.json 是我们发布过的每一版 CSS 的指纹（tools/known-css.mjs 生成）。不在单子里 = 用户改过。
// 单子读不到时不判断（宁可不备份，也不乱存一堆）
function cssPrint(css) {   // 和 tools/known-css.mjs 一致
    const s = String(css).replace(/\r\n/g, '\n').trim();
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16).padStart(8, '0');
}
let knownPrints;
function knownCss() {
    knownPrints ||= fetch(new URL('themes/known-css.json', HERE), { cache: 'no-cache' })
        .then(r => (r.ok ? r.json() : null)).then(a => (Array.isArray(a) ? new Set(a) : null)).catch(() => null);
    return knownPrints;
}
async function userEdited(css) {
    if (typeof css !== 'string' || !css.includes(OUR_CSS_MARK)) return false;   // 不是我们的主题 CSS（空的、别人的）不管
    const known = await knownCss();
    return !!known && !known.has(cssPrint(css));
}
const BACKUP_TAG = '（我改过的';
const backedUp = new Set();   // 这次加载里备份过的（同一份不重复存）
async function backupTheme(base, css) {
    const print = cssPrint(css);
    if (backedUp.has(print)) return;
    const d = new Date();
    const name = `${String(base.name).split(BACKUP_TAG)[0]}${BACKUP_TAG} ${d.getMonth() + 1}月${d.getDate()}日${d.getHours()}点${String(d.getMinutes()).padStart(2, '0')}）`;
    try {
        const r = await fetch('/api/themes/save', { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify({ ...base, name, custom_css: css }) });
        if (!r.ok) throw new Error(r.status);
        backedUp.add(print);
        toastr.warning(`你改过「${base.name}」的 CSS，更新会把它换成新版，所以先另存了一份「${name}」，刷新后在「用户设置 → UI 主题」里能找到。`
            + '<br>备份只是留底：主题设置、主题脚本在备份上不生效。想长期保留自己的修改，请写进「扩展 → 主题伴侣 → 主题设置」最下面的「我的补充 CSS」，以后更新不会冲掉。',
            '主题伴侣：已备份你的修改', { timeOut: 0, extendedTimeOut: 0, closeButton: true, escapeHtml: false });
    } catch (e) {
        console.warn('[主题伴侣] 备份用户改过的主题失败', base.name, e);
    }
}

// 读酒馆里已存的主题（接口顺带返回整份设置，比较重，一次加载最多读一次）
let savedThemes;
function serverThemes() {
    // 读失败就报错（不当成「一个主题都没有」，不然会误以为主题被删了），下次重新读
    savedThemes ||= fetch('/api/settings/get', { method: 'POST', headers: ctx().getRequestHeaders(), body: '{}' })
        .then(r => r.json()).then(d => {
            if (!Array.isArray(d?.themes)) throw new Error('读不到主题列表');
            return d.themes;
        })
        .catch(e => { savedThemes = null; throw e; });
    return savedThemes;
}

async function sameAsBundled(t) {
    try {
        const mine = (await serverThemes()).find(x => x.name === t.name);
        const ours = JSON.parse(await themeText(t));
        return !!mine && mine.custom_css === ours.custom_css;
    } catch {
        return false;
    }
}

// TauriTavern 在「用户设置」抽屉关着时会把里面的 DOM（含 #themes）整块摘下来，这时改用后台的主题列表
let serverNames = null;   // 后台的主题名（只在 #themes 不在页面上时用）
async function loadServerNames() {
    if (document.getElementById('themes')) return;
    try { serverNames = new Set((await serverThemes()).map(x => x.name)); } catch { serverNames = null; }
}

function installedNames() {
    const sel = document.getElementById('themes');
    if (sel || !serverNames) return new Set([...(sel?.options || [])].map(o => o.value));
    return new Set(serverNames);
}

function currentTheme() {
    return ctx().powerUserSettings?.theme ?? $('#themes').val();
}

function currentFamily() {
    const name = currentTheme();
    return families.find(f => f.themes.some(t => t.name === name));
}

function isVersion(v) {
    return /^\d/.test(v || '');
}

function newer(a, b) {   // a 比 b 新？
    const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    return false;
}

// 已装、但不是这个版本（版本未知的也算）
function isStale(fam, rec) {
    return !isVersion(rec) || newer(fam.version, rec);
}

function familyState(fam) {
    const have = installedNames();
    const rec = settings().themes;
    const installed = fam.themes.filter(t => have.has(t.name));
    return {
        installed,
        missing: fam.themes.filter(t => !have.has(t.name)),
        stale: installed.filter(t => isStale(fam, rec[t.name])),
        using: fam.themes.some(t => t.name === currentTheme()),
    };
}

function refreshToast(title) {
    stickyToast('点这里刷新页面后生效', title, () => location.reload());
}

// 一次装几套（列表里勾选的）
async function installMany(fams) {
    let ok = 0;
    for (const fam of fams) {
        for (const t of familyState(fam).missing) if (await saveTheme(t)) { settings().themes[t.name] = fam.version; ok++; }
    }
    save();
    if (ok) refreshToast(`已安装${fams.map(f => `「${f.family}」`).join('')}`);
    else toastr.error('保存失败，请检查酒馆是否在运行', '主题伴侣');
    syncThemes();
}

async function installFamily(fam, list = familyState(fam).missing) {
    const done = [];
    for (const t of list) if (await saveTheme(t)) { settings().themes[t.name] = fam.version; done.push(t); }
    save();
    if (done.length) refreshToast(`已安装「${fam.family}」`);
    else toastr.error('保存失败，请检查酒馆是否在运行', '主题伴侣');
    syncThemes();
}

// 把这个系列的几个主题存进酒馆（覆盖），记下版本；返回成功、失败各几个
async function saveFamily(fam, list) {
    let ok = 0, fail = 0;
    for (const t of list) {
        if (await saveTheme(t)) { settings().themes[t.name] = fam.version; ok++; } else fail++;
    }
    save();
    return { ok, fail };
}

async function updateFamily(fam, ask = true) {
    const { callGenericPopup, POPUP_TYPE } = ctx();
    const list = familyState(fam).stale;
    if (!list.length) return;
    if (ask) {
        const msg = `把「${fam.family}」更新到 ${fam.version}？<br><small>会覆盖你在「UI 主题」里对这个主题的颜色和「自订 CSS」做过的修改（在本扩展「主题设置」里的选择不受影响）。想保留的话，先在「UI 主题」里另存一份。</small>`;
        if (!await callGenericPopup(msg, POPUP_TYPE.CONFIRM)) return;
    }
    const { ok } = await saveFamily(fam, list);
    if (!ok) { toastr.error('保存失败，请检查酒馆是否在运行', '主题伴侣'); return; }
    if (ask) {
        toastr.success('页面马上刷新', `「${fam.family}」已更新`);
        reloadSoon();
    }
    syncThemes();
}

// 刷新页面前先把设置存下去（版本记录等）：saveSettingsDebounced 要等一会儿，页面上别处一直在调它的话会一直往后推，
// 直接刷新会把刚记的丢掉。叫酒馆马上存一次；至少等 1.8 秒，让上面的提示看得见
async function reloadSoon() {
    const wait = new Promise(r => setTimeout(r, 1800));
    try {
        const { saveSettings } = await import(new URL('../../../../script.js', HERE).href);
        await saveSettings?.();
    } catch (e) {
        console.warn('[主题伴侣] 刷新前保存设置失败', e);
    }
    await wait;
    location.reload();
}

async function useTheme(name) {
    if (document.getElementById('themes')) {
        // 刚装上、还没刷新页面的主题不在下拉框里：先补一项，不然 val() 选不中，酒馆会把主题记成 "undefined"
        if (![...$('#themes option')].some(o => o.value === name)) $('#themes').append(new Option(name, name));
        $('#themes').val(name).trigger('change');
        return;
    }
    // #themes 被 TauriTavern 摘下来了：用它自己的换主题函数
    try {
        const pu = await import(new URL('../../../power-user.js', HERE).href);
        pu.applyGlobalTheme(name);
        setTimeout(onThemeChange, 300);
    } catch (e) {
        console.warn('[主题伴侣] 换主题失败', e);
        toastr.info(`请在「用户设置 → UI 主题」里选「${name}」`, '主题伴侣');
    }
}

// 换了主题：刷新面板、主题设置。TauriTavern 的「按聊天/角色绑定主题」换主题时不触发 #themes 的 change，所以也按名字比对
let lastTheme;
function onThemeChange() {
    // lastTheme 在 APP_READY 才记下：那之前的「变化」是页面加载，不是换主题
    const switched = lastTheme !== undefined && currentTheme() !== lastTheme;
    lastTheme = currentTheme();
    apply(false);   // 新主题可能固定了白天 / 夜里（apply 里会 syncUi）
    syncThemes(); renderAllOptions(); applyOptions();
    clearLeftoverCss().catch(e => console.warn('[主题伴侣] 清理残留 CSS 失败', e));
    if (switched) checkApplied(true);
}

// 同一次换主题会从好几处触发（#themes 的 change、设置更新事件），只核对一次
let checking = false;
function checkApplied(justSwitched) {
    if (checking) return;
    checking = true;
    ensureApplied(justSwitched).catch(e => console.warn('[主题伴侣] 核对主题失败', e)).finally(() => { checking = false; });
}

// 酒馆换主题时，新主题文件里没有 custom_css 这一项（很多只调颜色的主题）就整项跳过，
// 上一套的「自订 CSS」会原样留在设置里，删主题、卸扩展都去不掉，每次启动都又套上。
// 换到别的主题后，自订 CSS 还是我们的（作者署名在 CSS 开头），而新主题本身没带 CSS：清空。
const OUR_CSS_MARK = 'mangosagocreamwithpomelo';
async function clearLeftoverCss() {
    const name = currentTheme();
    if (String(name).includes(BACKUP_TAG)) return;   // 「我改过的」备份：本来就存着我们的 CSS
    if (!name || !families.length || families.some(f => f.themes.some(t => t.name === name) || (f.retired || []).some(r => r.name === name))) return;
    const pu = ctx().powerUserSettings;
    if (!String(pu?.custom_css || '').includes(OUR_CSS_MARK)) return;
    let theme = (await serverThemes()).find(x => x.name === name);
    if (!theme) {   // 这次加载后才导入的主题：重新读一次
        savedThemes = null;
        theme = (await serverThemes()).find(x => x.name === name);
    }
    if (!theme || currentTheme() !== name) return;
    if (typeof theme.custom_css === 'string') {
        // 主题自己存着我们的 CSS（多半是用着我们的主题时「另存为」的）：不替用户改，提醒一次
        if (theme.custom_css.includes(OUR_CSS_MARK) && !(settings().cssHint ||= {})[name]) {
            settings().cssHint[name] = true; save();
            toastr.info(`「${name}」里存着主题伴侣附带主题的 CSS（可能是用着那套主题时另存的）。不想要的话，到「用户设置 → 自订 CSS」清空后再保存这个主题。`, '主题伴侣', { timeOut: 15000 });
        }
        return;
    }
    const box = $('#customCSS');
    if (box.length) box.val('').trigger('input');
    else { pu.custom_css = ''; document.getElementById('custom-style')?.replaceChildren(); save(); }
    toastr.info(`「${name}」没有自带 CSS，已清掉上一套主题留下的自订 CSS。`, '主题伴侣');
}
// 换到附带的主题后核对：酒馆真的把这套主题的「自订 CSS」套上了没有。
// 社区反馈（12-06 录屏）：伏案换到纸上访谈，名字换了、自订 CSS 还是伏案的，两套混在一起，只能删掉重装。
// 酒馆在内存的主题列表里找不到这个名字时（如刚装上还没刷新）会只记名字、什么都不套；主题文件被别的主题的 CSS 覆盖过也是这样子。
// 换主题的那一刻（justSwitched）：不一致就是没套上；页面加载时：只在自订 CSS 恰好是另一套附带主题的时才算混了（不然可能是用户自己改的）。
// 修法：主题文件被覆盖了就用附带的原版重存；把这套主题的各项写进酒馆设置，刷新一次（酒馆启动时按设置套颜色和 CSS）。
let fixing = false;   // 已经在补套、马上刷新
async function ensureApplied(justSwitched) {
    if (fixing) return;
    const name = currentTheme();
    const fam = families.find(f => f.themes.some(t => t.name === name));
    if (!fam) return;
    const t = fam.themes.find(x => x.name === name);
    const pu = ctx().powerUserSettings;
    const css = String(pu?.custom_css ?? '');
    let list = await serverThemes();
    if (!list.some(x => x.name === name && x.custom_css === css)) { savedThemes = null; list = await serverThemes(); }
    if (currentTheme() !== name) return;
    let want = list.find(x => x.name === name);
    // 主题文件不在了 = 用户删掉了：不替用户装回来（社区反馈 12-15：删了又自己补回来、每次启动都强制套上）
    if (!want) { await leaveDeleted(name, list); return; }
    // 只比别的系列（同一系列的变体可能 CSS 一模一样，只差颜色）
    const ourNames = new Set(families.filter(f => f !== fam).flatMap(f => f.themes.map(x => x.name)));
    const otherOurs = c => list.some(x => x.name !== name && ourNames.has(x.name) && typeof x.custom_css === 'string' && x.custom_css === c);
    let repaired = false;
    // 主题文件里存的是另一套附带主题的 CSS（多半是混着的时候按了「保存主题」「导出主题」，酒馆把当时实际在用的 CSS 存进了这个名字）：
    // 和附带的原版比，对不上才用原版重存（两份一样时，跟原版一致的那份是好的，坏的是另一份，换到它时再修）
    if (typeof want.custom_css !== 'string' || otherOurs(want.custom_css)) {
        try {
            const ours = JSON.parse(await themeText(t));
            if (currentTheme() !== name) return;   // 等的工夫里换了主题：不动
            if (want.custom_css !== ours.custom_css) {
                if (await saveTheme(t)) { settings().themes[name] = fam.version; save(); repaired = true; savedThemes = null; }
                want = ours;
            }
        } catch (e) { console.warn('[主题伴侣] 读不到附带的主题', name, e); }
    }
    // 下面要改酒馆设置、刷新：期间换了主题或改了自订 CSS，就按用户现在的来，不再补套
    if (currentTheme() !== name || String(pu?.custom_css ?? '') !== css) return;
    // 补套要刷新一次；刷新后（页面加载时的核对）还是没套上就不再刷，免得一直刷下去
    const key = 'companion:reapplied';
    const retried = !justSwitched && sessionStorage.getItem(key) === name;
    if (!justSwitched) sessionStorage.removeItem(key);
    if (!want || typeof want.custom_css !== 'string' || want.custom_css === css) return;
    if (!justSwitched && !otherOurs(css) && !repaired) return;
    console.warn('[主题伴侣] 主题没套上，补套一次', { name, justSwitched, repaired, retried, inServer: list.filter(x => x.name === name).length, inMenu: !!$('#themes option').filter((_, o) => o.value === name).length, cssHead: css.slice(0, 80) });
    if (retried) {
        toastr.warning(`「${name}」还是没套上。请到「用户设置 → UI 主题」里换到别的主题再换回来；还不行请把这条提示截图发给作者。`, '主题伴侣', { timeOut: 20000 });
        return;
    }
    sessionStorage.setItem(key, name);
    fixing = true;
    for (const [k, v] of Object.entries(want)) if (k !== 'name' && k in pu) pu[k] = v;
    pu.theme = name;
    toastr.info('页面马上刷新', `「${name}」刚才没完全套上，已补好`);
    reloadSoon();
}

// 酒馆设置里记的当前主题是附带的、但主题文件已经删了（如：删完没等设置存上就刷新了、在文件夹里删的、
// 用本扩展删过以后酒馆内存里的主题列表还有它，又在酒馆里删别的主题时被换了过去）。
// 酒馆启动时照样套设置里存的那份 CSS，看起来就像「删不掉、每次启动都强制套上」。
// 照酒馆自己删主题时的做法：换成列表里第一个主题（它没带 CSS 的话，clearLeftoverCss 会清掉我们留下的）；一个主题都没有就直接清。
const leftDeleted = new Set();
async function leaveDeleted(name, list) {
    if (leftDeleted.has(name)) return;
    leftDeleted.add(name);
    const next = list[0]?.name;
    console.warn('[主题伴侣] 当前主题的文件已经删了，不再装回', { name, next });
    if (next) {
        await useTheme(next);
        toastr.info(`「${name}」已经删掉了，换成了「${next}」。想用别的主题，到「用户设置 → UI 主题」里选。`, '主题伴侣', { timeOut: 12000 });
        return;
    }
    const pu = ctx().powerUserSettings;
    if (!String(pu?.custom_css || '').includes(OUR_CSS_MARK)) return;
    const box = $('#customCSS');
    if (box.length) box.val('').trigger('input');
    else { pu.custom_css = ''; document.getElementById('custom-style')?.replaceChildren(); save(); }
    toastr.info(`「${name}」已经删掉了，已清掉它留下的自订 CSS。`, '主题伴侣', { timeOut: 12000 });
}

function checkThemeChange() {
    if (currentTheme() !== lastTheme) onThemeChange();
}

// 加载时：不再自动装新主题（主题越来越多，由用户在面板里挑）——新系列只提醒一次，点提醒打开主题列表；
// 已经装了的系列照常：缺的新成员补上，旧版按「自动更新主题」决定覆盖还是只提醒
// 施工中的系列：只有勾了「试用施工中的主题」才列出来
const hidden = (fam) => fam.draft && !settings().tryDrafts;

async function checkThemes() {
    await loadBundled();
    await loadServerNames();
    const s = settings();
    const have = installedNames();
    const added = [], updated = [];
    // 第一次用这个扩展（什么都没记过）：不装任何主题，提示去面板里挑；现有的系列都算提醒过了
    const firstRun = !s.welcomed && !Object.keys(s.themes).length;
    for (const fam of families) {
        if (hidden(fam)) continue;
        // 改过名的系列：装着旧名字那份（由本扩展装的）也算「已经装了」，新名字照常补上，旧的由 retireThemes 删掉
        const famHere = fam.themes.some(t => have.has(t.name))
            || (fam.retired || []).some(r => r.formerFamily && have.has(r.name) && isVersion(s.themes[r.name]));
        let staleHere = false;
        for (const t of fam.themes) {
            const rec = s.themes[t.name];
            if (!have.has(t.name)) {
                // 已经装了的系列补上新成员；勾了「自动安装新主题」的连没装过的新系列也装上。
                // 装过又被用户删掉的（有记录）不再装，面板里可以手动装
                const famNew = s.autoInstallNew && !fam.themes.some(x => s.themes[x.name]);
                if ((famHere || famNew) && !rec && await saveTheme(t)) { s.themes[t.name] = fam.version; added.push(fam.family); }
                continue;
            }
            // 用户自己导入的：内容和附带的一样就记成这个版本，不一样就是版本未知（算旧版）
            if (!rec) s.themes[t.name] = await sameAsBundled(t) ? fam.version : 'manual';
            if (!isStale(fam, s.themes[t.name])) continue;
            if (s.autoUpdateThemes) {
                if (await saveTheme(t)) { s.themes[t.name] = fam.version; updated.push(fam.family); }
            } else staleHere = true;
        }
        if (staleHere && s.notices?.[fam.family] !== fam.version) {   // 每个版本只提醒一次
            (s.notices ||= {})[fam.family] = fam.version;
            toastr.info(`在「扩展 → 主题伴侣」里可以一键更新到 ${fam.version}`, `「${fam.family}」有新版本`, { timeOut: 10000 });
        }
    }
    announceNew(firstRun);
    const { merged, renamed } = await retireThemes();
    await reapplyActive(updated);
    save();
    const uniq = a => [...new Set(a)].map(x => `「${x}」`).join('');
    if (renamed.length) refreshToast(renamed.join('，'));
    else if (merged.length && !added.length && !updated.length) {
        refreshToast(`${uniq(merged)}的几种${families.find(f => f.family === merged[0])?.variantLabel ?? '变体'}已合并成一套，在「主题设置」里切换`);
    } else if (added.length || updated.length) {
        refreshToast([added.length && `已安装${uniq(added)}`, updated.length && `已更新${uniq(updated)}`].filter(Boolean).join('，'));
    }
    syncThemes();
    renderAllOptions();
    applyOptions();
}

// 新系列：没装过、没记录过、没提醒过的，提醒一次（点一下打开主题列表）。第一次用扩展只给一条总的提示
function announceNew(firstRun) {
    const s = settings();
    const seen = (s.announced ||= {});
    const fresh = families.filter(f => !hidden(f) && !seen[f.family]
        && !f.themes.some(t => s.themes[t.name] || installedNames().has(t.name)));
    for (const f of families) if (!hidden(f) && (firstRun || fresh.includes(f))) seen[f.family] = true;
    for (const f of families) if (f.themes.some(t => s.themes[t.name])) seen[f.family] = true;
    if (!s.welcomed) {
        s.welcomed = true;
        if (firstRun) {
            stickyToast('点这里打开主题列表，挑想装的', '主题伴侣：主题需要自己装', openThemeList);
            return;
        }
    }
    if (!fresh.length) return;
    const names = fresh.map(f => `「${f.family}」`).join('');
    const text = fresh.length === 1 && fresh[0].blurb ? fresh[0].blurb : '点这里打开主题列表看看';
    toastr.info(text, `新主题${names}可以装了`, { timeOut: 12000, extendedTimeOut: 6000, onclick: openThemeList });
}

// 打开「扩展」面板并展开本扩展、滚到主题列表
function openThemeList() {
    const drawer = document.querySelector('#extensions-settings-button .drawer-toggle');
    const content = document.getElementById('rm_extensions_block');
    if (drawer && content && !content.classList.contains('openDrawer')) drawer.click();
    // 「还没装的」那一组收着的话打开（点提醒就是来挑新主题的）
    if (!foldOpen('themes:other', true)) { setFold('themes:other', true); syncThemes(); }
    setTimeout(() => {
        const box = document.getElementById('daynight_settings');
        const inner = box?.querySelector('.inline-drawer-content');
        if (inner && getComputedStyle(inner).display === 'none') box.querySelector('.inline-drawer-toggle')?.click();
        setTimeout(() => document.getElementById('dn_themes_head')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
    }, 400);
}

// 缩略图点开看大图（有 preview 用整张海报），下面是名字、介绍，再一行小字：各社区的发布帖
function showThumb(fam) {
    const { callGenericPopup, POPUP_TYPE } = ctx();
    const src = new URL(fam.preview || fam.thumb, HERE).href;
    const el = $(`<div class="dn-thumb-big"><div class="dn-thumb-scroll"><img src="${src}" alt=""></div><div class="dn-thumb-info"><b></b><small class="dn-thumb-blurb"></small></div></div>`);
    el.find('b').text(fam.family);
    el.find('.dn-thumb-blurb').text(fam.blurb || '');
    if (fam.links?.length) {
        const foot = $('<small class="dn-thumb-links"></small>');
        foot.append(document.createTextNode('欢迎留言~有任何建议反馈会尽快处理：'));
        fam.links.forEach(([label, url], i) => {
            if (!/^https:\/\//.test(url)) return;
            if (i) foot.append(document.createTextNode(' · '));
            foot.append($('<a target="_blank" rel="noopener"></a>').attr('href', url).text(label));
        });
        el.find('.dn-thumb-info').append(foot);
    }
    callGenericPopup(el, POPUP_TYPE.TEXT, '', { wide: !!fam.preview, okButton: '关闭' });
}

// 酒馆启动时用的是设置里存的那份 CSS，不会重读主题文件：主题更新后正在用的那套要重新选一次才生效。
// 每个版本只做一次（之后你在「自订 CSS」里的改动不会被反复覆盖）；这次刚更新的等下次加载再做（酒馆内存里还是旧主题）
async function reapplyActive(updatedNow) {
    const name = currentTheme();
    const fam = families.find(f => f.themes.some(t => t.name === name));
    if (!fam || updatedNow.includes(fam.family)) return;
    const s = settings();
    const ver = s.themes[name];
    if (!isVersion(ver) || (s.applied ||= {})[name] === ver) return;
    const mine = (await serverThemes()).find(x => x.name === name);
    // 刚装上的（这次加载里才存进去，酒馆还不认识）：先不记，刷新页面后再比对、套一次
    if (!mine || savedNow.has(name)) return;
    if (currentTheme() !== name) return;   // 读列表的工夫里用户换了主题：不把它换回去
    const live = ctx().powerUserSettings?.custom_css;
    if (mine.custom_css !== live) {
        // 用户在「自订 CSS」框里直接改过（没存进主题文件）：换上新版前也先另存一份
        if (await userEdited(live)) await backupTheme(mine, live);
        if (currentTheme() !== name) return;
        await useTheme(name);
    }
    s.applied[name] = ver;
}

// 变体改成选项以后（themes.json 里的 retired）：以前由本扩展装上的那几份删掉；
// 正在用其中一份的，换回本体并把选项设成对应的值。用户自己导入的（版本记成 manual）不动
// 主题改名（retired 里带 formerFamily）：同样删掉旧名字那份，主题设置搬到新名字下
async function retireThemes() {
    const s = settings();
    const have = installedNames();
    const merged = [], renamed = [];
    for (const fam of families) {
        for (const { name, option, formerFamily } of fam.retired || []) {
            if (formerFamily && s.opts?.[formerFamily] && !s.opts[fam.family]) s.opts[fam.family] = s.opts[formerFamily];
            if (!have.has(name) || !isVersion(s.themes[name])) continue;
            if (currentTheme() === name) {
                if (option) famOpts(fam)[option.key] = option.value;
                useTheme(fam.themes[0].name);
            }
            try {
                const r = await fetch('/api/themes/delete', { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify({ name }) });
                if (!r.ok) continue;
            } catch { continue; }
            delete s.themes[name];
            $('#themes option').filter((_, o) => o.value === name).remove();
            serverNames?.delete(name);
            if (formerFamily) renamed.push(`「${formerFamily}」改名为「${fam.family}」`);
            else merged.push(fam.family);
        }
    }
    return { merged, renamed };
}

const picked = new Set();       // 列表里勾了要装的系列名
const pickedMine = new Set();   // 「已安装」里勾了要一起更新 / 删除的系列名
let mineSelecting = false;      // 「已安装」点了「多选」才出勾选框

function themeRow(fam, st) {
    const row = document.createElement('div');
    row.className = 'dn-theme';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'dn-pick';
    if (!st.installed.length) {
        box.title = '勾上，一起装';
        box.checked = picked.has(fam.family);
        box.onchange = () => { box.checked ? picked.add(fam.family) : picked.delete(fam.family); syncPickBar(); };
    } else {
        if (!mineSelecting) box.style.display = 'none';   // 酒馆给勾选框设了 display，hidden 属性压不住
        box.title = '勾上，一起更新或删除';
        box.checked = pickedMine.has(fam.family);
        box.onchange = () => { box.checked ? pickedMine.add(fam.family) : pickedMine.delete(fam.family); syncMineBar(); };
    }
    row.append(box);
    if (fam.thumb) {
        const img = document.createElement('img');
        img.className = 'dn-thumb';
        img.loading = 'lazy';
        img.alt = '';
        img.title = '看大图';
        img.src = new URL(fam.thumb, HERE).href;
        img.onclick = () => showThumb(fam);
        row.append(img);
    }
    const info = document.createElement('div');
    info.className = 'dn-theme-info';
    info.innerHTML = '<div><span class="dn-theme-name"></span><small class="dn-theme-state"></small></div><small class="dn-blurb"></small>';
    info.querySelector('.dn-theme-name').textContent = fam.family;
    const n = fam.themes.length > 1 ? `（含 ${fam.themes.length - 1} 种${fam.variantLabel}）` : '';
    info.querySelector('.dn-theme-state').textContent = !st.installed.length ? `${fam.version}${n}${fam.draft ? ' · 施工中' : ''}`
        : st.stale.length ? `可更新到 ${fam.version}`
        : `${fam.version}${st.using ? ' · 使用中' : ''}${st.missing.length ? ` · 缺 ${st.missing.length} 个${fam.variantLabel}` : ''}`;
    info.querySelector('.dn-blurb').textContent = fam.blurb || '';
    row.append(info);
    const act = document.createElement('span');
    act.className = 'dn-theme-act';
    const btn = (label, fn) => {
        const b = document.createElement('div');
        b.className = 'menu_button';
        b.textContent = label;
        b.onclick = fn;
        act.append(b);
    };
    if (st.missing.length) btn(st.installed.length ? '补装' : '安装', () => installFamily(fam));
    if (st.stale.length) btn('更新', () => updateFamily(fam));
    if (st.installed.length && !st.using) btn('使用', () => useTheme(st.installed[0].name));
    row.append(act);
    return row;
}

function syncThemes() {
    const box = document.getElementById('dn_themes');
    if (!box) return;
    box.innerHTML = '';
    let staleCount = 0;
    const mine = [], other = [], mineNames = [];
    for (const fam of families) {
        if (hidden(fam)) continue;   // 施工中的不列出来
        const st = familyState(fam);
        if (st.stale.length) staleCount++;
        if (st.installed.length) mineNames.push(fam.family);
        (st.installed.length ? mine : other).push(themeRow(fam, st));
    }
    // 一组：可折叠的小标题 + 内容（开合记在设置里）
    const group = (id, title, rows) => {
        const head = document.createElement('div');
        head.className = 'dn-subhead';
        head.textContent = title;
        const body = document.createElement('div');
        body.className = 'dn-group';
        body.append(...rows);
        box.append(head, body);
        foldable(head, id, true, body);
        return body;
    };
    if (mine.length) {
        const body = group('themes:mine', `已安装（${mine.length} 套）`, mine);
        for (const n of [...pickedMine]) if (!mineNames.includes(n)) pickedMine.delete(n);
        const bar = document.createElement('div');
        bar.className = 'dn-pick-bar dn-mine-bar';
        bar.innerHTML = '<div class="menu_button dn-mine-all"></div><div class="menu_button dn-mine-update"></div><div class="menu_button dn-mine-delete"></div><div class="menu_button dn-mine-select"></div>';
        body.append(bar);
        bar.querySelector('.dn-mine-select').onclick = () => {
            mineSelecting = !mineSelecting;
            if (!mineSelecting) pickedMine.clear();
            syncThemes();
        };
        bar.querySelector('.dn-mine-all').onclick = () => {
            const all = mineNames.every(n => pickedMine.has(n));
            for (const n of mineNames) all ? pickedMine.delete(n) : pickedMine.add(n);
            syncThemes();
        };
        const chosen = () => families.filter(f => pickedMine.has(f.family) && !hidden(f) && familyState(f).installed.length);
        bar.querySelector('.dn-mine-update').onclick = () => { const f = chosen(); if (f.length) updateMany(f); };
        bar.querySelector('.dn-mine-delete').onclick = () => { const f = chosen(); if (f.length) deleteMany(f); };
        syncMineBar(mineNames);
    }
    if (other.length) {
        const body = group('themes:other', mine.length ? `还没装的（${other.length} 套）` : '挑想装的主题', other);
        const bar = document.createElement('div');
        bar.className = 'dn-pick-bar dn-other-bar';
        bar.innerHTML = '<div class="menu_button dn-pick-all"></div><div class="menu_button dn-pick-go"></div>';
        body.append(bar);
        const names = families.filter(f => !hidden(f) && !familyState(f).installed.length).map(f => f.family);
        for (const n of [...picked]) if (!names.includes(n)) picked.delete(n);
        bar.querySelector('.dn-pick-all').onclick = () => {
            const all = names.every(n => picked.has(n));
            for (const n of names) all ? picked.delete(n) : picked.add(n);
            syncThemes();
        };
        bar.querySelector('.dn-pick-go').onclick = () => {
            const fams = families.filter(f => picked.has(f.family));
            if (!fams.length) return;
            picked.clear();
            installMany(fams);
        };
        syncPickBar(names);
    }
    if (!families.length) box.textContent = '（没有找到附带的主题）';
    $('#dn_update_all').toggle(staleCount > 1);
    $('#dn_drafts_row').toggle(families.some(f => f.draft));
}

function syncPickBar(names) {
    const bar = document.querySelector('#dn_themes .dn-other-bar');
    if (!bar) return;
    names ||= families.filter(f => !hidden(f) && !familyState(f).installed.length).map(f => f.family);
    bar.querySelector('.dn-pick-all').textContent = names.length && names.every(n => picked.has(n)) ? '全不选' : '全选';
    const go = bar.querySelector('.dn-pick-go');
    go.textContent = picked.size ? `安装勾选的 ${picked.size} 套` : '安装勾选的';
    go.classList.toggle('disabled', !picked.size);
}

// 「已安装」下面那一条：平时只有「多选」；点了出勾选框和「全选」，勾了至少一套才出现「更新」「删除」，「完成」收回去
function syncMineBar(names) {
    const bar = document.querySelector('#dn_themes .dn-mine-bar');
    if (!bar) return;
    names ||= families.filter(f => !hidden(f) && familyState(f).installed.length).map(f => f.family);
    const n = names.filter(x => pickedMine.has(x)).length;
    bar.querySelector('.dn-mine-all').textContent = names.length && n === names.length ? '全不选' : '全选';
    const upd = bar.querySelector('.dn-mine-update'), del = bar.querySelector('.dn-mine-delete');
    upd.textContent = `更新勾选的 ${n} 套`;
    del.textContent = `删除勾选的 ${n} 套`;
    upd.style.display = del.style.display = mineSelecting && n ? '' : 'none';
    bar.querySelector('.dn-mine-all').style.display = mineSelecting ? '' : 'none';
    const sel = bar.querySelector('.dn-mine-select');
    sel.textContent = mineSelecting ? '完成' : '多选';
    sel.title = mineSelecting ? '收起勾选框' : '勾选几套，一起更新或删除';
}

const famList = fams => fams.map(f => `「${f.family}」`).join('');

// 批量操作的进度：一条不自动消失的提示，文字随进度改，做完关掉
function progressToast(text) {
    const t = toastr.info(text, '主题伴侣', { timeOut: 0, extendedTimeOut: 0, tapToDismiss: false });
    return {
        set: s => t?.find?.('.toast-message').text(s),
        close: () => t && toastr.clear(t),
    };
}

// 「已安装」里勾选的一起更新：照单个更新的做法（覆盖成附带的新版），一套失败不影响别的
async function updateMany(fams) {
    const list = fams.filter(f => familyState(f).stale.length);
    const fresh = fams.filter(f => !list.includes(f));
    if (!list.length) { toastr.info(`${famList(fresh)}已经是最新版本，不用更新。`, '主题伴侣'); return; }
    const { callGenericPopup, POPUP_TYPE } = ctx();
    const msg = `更新 ${famList(list)}？`
        + (fresh.length ? `<br><small>${famList(fresh)}已经是最新版本，跳过。</small>` : '')
        + '<br><small>会覆盖你在「UI 主题」里对这些主题的颜色和「自订 CSS」做过的修改（在本扩展「主题设置」里的选择不受影响）。想保留的话，先在「UI 主题」里另存一份。</small>';
    if (!await callGenericPopup(msg, POPUP_TYPE.CONFIRM, '', { okButton: '更新', cancelButton: '取消' })) return;
    const prog = progressToast('');
    const done = [], failed = [];
    for (const [i, f] of list.entries()) {
        prog.set(`正在更新「${f.family}」（${i + 1} / ${list.length}）`);
        try {
            const { fail } = await saveFamily(f, familyState(f).stale);
            (fail ? failed : done).push(f);
        } catch (e) {
            console.warn('[主题伴侣] 更新失败', f.family, e);
            failed.push(f);
        }
    }
    prog.close();
    for (const f of done) pickedMine.delete(f.family);   // 没成功的留着勾，方便再试
    syncThemes();
    if (!failed.length) {
        toastr.success('页面马上刷新', `已更新${famList(done)}`);
        reloadSoon();
        return;
    }
    toastr.error(`${famList(failed)}没更新成功，请检查酒馆是否在运行，再试一次。`, '主题伴侣', { timeOut: 0, extendedTimeOut: 0, closeButton: true });
    if (done.length) refreshToast(`已更新${famList(done)}`);
}

// 从酒馆里删掉一个主题（和酒馆「UI 主题」旁边的删除按钮同一个接口）；本来就不在了也算删掉
async function deleteTheme(name) {
    try {
        const r = await fetch('/api/themes/delete', { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify({ name }) });
        if (!r.ok && r.status !== 404) return false;
    } catch (e) {
        console.warn('[主题伴侣] 删除主题失败', name, e);
        return false;
    }
    $('#themes option').filter((_, o) => o.value === name).remove();
    serverNames?.delete(name);
    savedNow.delete(name);
    return true;
}

// 「已安装」里勾选的一起删：正在用的那套不删（删了酒馆会随手换成列表里第一个主题），跳过并说明。
// 装过的记录留着：「自动安装新主题」不会再把它装回来，想要可以在「还没装的」里重新装
async function deleteMany(fams) {
    const using = fams.filter(f => familyState(f).using);
    const list = fams.filter(f => !using.includes(f));
    const usingNote = `${famList(using)}正在使用，不能删。要删的话，先在「用户设置 → UI 主题」换成别的主题。`;
    if (!list.length) { toastr.warning(usingNote, '主题伴侣', { timeOut: 10000 }); return; }
    const files = list.reduce((n, f) => n + familyState(f).installed.length, 0);
    const { callGenericPopup, POPUP_TYPE } = ctx();
    const msg = `从酒馆里删掉 ${famList(list)}？`
        + (files > list.length ? `<br><small>连同它们的${[...new Set(list.map(f => f.variantLabel || '变体'))].join('、')}，一共 ${files} 个主题。</small>` : '')
        + '<br><small>你在「UI 主题」里对它们改过的颜色、CSS 会一起删掉；在本扩展「主题设置」里的选择会留着。删了以后想用，在下面「还没装的」里重新装。</small>'
        + (using.length ? `<br><small>${famList(using)}正在使用，这次不删。</small>` : '');
    if (!await callGenericPopup(msg, POPUP_TYPE.CONFIRM, '', { okButton: '删除', cancelButton: '取消' })) return;
    const prog = progressToast('');
    const done = [], failed = [];
    for (const [i, f] of list.entries()) {
        prog.set(`正在删除「${f.family}」（${i + 1} / ${list.length}）`);
        const st = familyState(f);
        if (st.using) { using.push(f); continue; }   // 确认的工夫里换成了这套
        let bad = 0;
        for (const t of st.installed) if (!await deleteTheme(t.name)) bad++;
        (bad ? failed : done).push(f);
    }
    prog.close();
    savedThemes = null;   // 后台的主题列表变了，下次重新读
    for (const f of done) pickedMine.delete(f.family);
    syncThemes();
    renderAllOptions();
    if (done.length) toastr.success(`已删除${famList(done)}`, '主题伴侣');
    if (failed.length) toastr.error(`${famList(failed)}没删成功（可能删了一部分），请检查酒馆是否在运行，再试一次。`, '主题伴侣', { timeOut: 0, extendedTimeOut: 0, closeButton: true });
    if (using.length) toastr.info(`${famList(using)}正在使用，没有删。`, '主题伴侣', { timeOut: 8000 });
}

async function updateAll() {
    const list = families.filter(f => !hidden(f) && familyState(f).stale.length);
    const { callGenericPopup, POPUP_TYPE } = ctx();
    const msg = `更新 ${list.map(f => `「${f.family}」`).join('')}？<br><small>会覆盖你在「UI 主题」里对这些主题做过的修改。</small>`;
    if (!await callGenericPopup(msg, POPUP_TYPE.CONFIRM)) return;
    for (const f of list) await updateFamily(f, false);
    toastr.success('页面马上刷新', '已全部更新');
    reloadSoon();
}

// ================================================================
// 主题设置：系列在 themes.json 里声明 options，这里画界面、把选择写成 CSS
//   { type: 'head', label }                         小标题
//   { type: 'head', label, fold: true }             可折叠的小标题：到下一个小标题为止的选项收进去，默认收起
//   任一选项加 attr: 名字 —— 值写成 <html data-名字="值">（默认值不写），如纸上访谈的 data-paper
//   { type: 'select', var, label, default, choices: [[值, 名称]…] }   choices 也可以是 { value, label, css }
//     choice 的 css 里写 {EXT} 会换成扩展地址，如 url("{EXT}assets/daoshi/hammer.jpg")
//     加 onBackgroundPick: 值 —— 用户在酒馆背景面板里挑图时自动切到这个值
//   { type: 'toggle', var, label, default: true, on: '1', off: '0' }
//   { type: 'text', var, label, default }           写成 CSS 字符串
//   { type: 'number', var, label, default, min, max, step, unit }
//   { type: 'color', var, label, default }
//   { type: 'dateformat', key, label, default }     消息时间的显示格式（改的是文字，不是 CSS）
// 没动过的选项不写，主题「可改区」里原来的值照常生效。
// ================================================================
const optKey = o => o.key ?? o.var;
const choicesOf = o => (o.choices || []).map(c => Array.isArray(c) ? { value: c[0], label: c[1] } : c);
const famOpts = fam => (settings().opts[fam.family] ||= {});

function cssString(v) {
    return '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\n\r]+/g, ' ').replace(/</g, '\\3C ') + '"';
}

function optionValue(o, saved) {
    const v = saved[optKey(o)];
    if (v !== undefined) return v;
    if (o.type === 'toggle') return o.default ?? true;
    if (o.type === 'select') return o.default ?? choicesOf(o)[0]?.value;
    return o.default;
}

// 今天的日期。reiwa：令和八年 十月二十日（汉字数字）；其它：2026年10月20日
const KANJI = '〇一二三四五六七八九';
function kanjiNum(n) {
    if (n < 10) return KANJI[n];
    const t = Math.floor(n / 10), o = n % 10;
    return (t > 1 ? KANJI[t] : '') + '十' + (o ? KANJI[o] : '');
}

function todayText(format) {
    const d = new Date();
    if (format === 'reiwa') return `令和${kanjiNum(d.getFullYear() - 2018)}年 ${kanjiNum(d.getMonth() + 1)}月${kanjiNum(d.getDate())}日`;
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function chatName() {
    try {
        const c = ctx();
        if (c.groupId) return c.groups?.find(g => String(g.id) === String(c.groupId))?.name || '';
        if (c.characterId !== undefined && c.characterId !== null) return c.characters?.[c.characterId]?.name || '';
    } catch { /* 忽略 */ }
    return '';
}

// 聊天专属背景（#bg_custom）优先，其次是全局背景（#bg1）
function bgImage() {
    for (const id of ['bg_custom', 'bg1']) {
        const el = document.getElementById(id);
        const img = el && getComputedStyle(el).backgroundImage;
        if (img && img !== 'none' && img.startsWith('url(')) return img;
    }
    return '';
}

// 背景图换了就重写一次（酒馆是改 #bg1 / #bg_custom 的行内样式）
let bgWatch = null;
function watchBackground() {
    if (bgWatch) return;
    let t = 0;
    bgWatch = new MutationObserver(() => {
        clearTimeout(t);
        t = setTimeout(() => { if (currentFamily()?.bgVar) applyOptions(); }, 200);
    });
    for (const id of ['bg_custom', 'bg1']) {
        const el = document.getElementById(id);
        if (el) bgWatch.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
    }
}

function optionCss(fam) {
    const saved = famOpts(fam);
    const decl = [], extra = [];
    for (const o of fam.options || []) {
        const k = optKey(o);
        if (!k || saved[k] === undefined) continue;
        const v = saved[k];
        if (o.type === 'select') {
            const c = choicesOf(o).find(c => c.value === v);
            // {EXT} = 扩展自己的地址（以 / 结尾），选项里可以引用扩展附带的图片
            if (c?.css) extra.push(c.css.replaceAll('{EXT}', HERE.href));
            else if (c && o.var && v !== optionValue(o, {})) decl.push(`${o.var}: ${v};`);
        } else if (o.type === 'toggle') {
            if (!o.var || v === (o.default ?? true)) continue;
            const val = v ? (o.on ?? '1') : (o.off ?? '0');
            if (val !== '') decl.push(`${o.var}: ${val};`);
        } else if (o.type === 'text') {
            decl.push(`${o.var}: ${cssString(v)};`);
        } else if (o.type === 'number') {
            const n = Number(v);
            if (Number.isFinite(n)) decl.push(`${o.var}: ${n}${o.unit || ''};`);
        } else if (o.type === 'color') {
            if (/^#[0-9a-f]{3,8}$/i.test(v)) decl.push(`${o.var}: ${v};`);
        }
    }
    // today：把今天的日期写进主题指定的变量
    if (fam.today?.var) decl.push(`${fam.today.var}: ${cssString(todayText(fam.today.format))};`);
    // chatName：把当前聊天的名字（角色名 / 群聊名）写进主题指定的变量（如苔庭潭北亭的扁额）
    if (fam.chatName) {
        const name = chatName();
        if (name) decl.push(`${fam.chatName}: ${cssString(name)};`);
    }
    // bgVar：把当前的聊天背景图写进主题指定的变量（如苔庭启动页丸窓里的景）
    if (fam.bgVar) {
        const img = bgImage();
        if (img) decl.push(`${fam.bgVar}: ${img};`);
    }
    // html:root:root 比主题可改区的 html:root 多一级，手机端的 @media 里也压得住
    return (decl.length ? `html:root:root {\n    ${decl.join('\n    ')}\n}\n` : '') + extra.join('\n');
}

function setOptionCss(css) {
    let el = document.getElementById('companion_theme_options');
    if (!el) {
        el = document.createElement('style');
        el.id = 'companion_theme_options';
    }
    // 放在 <body> 末尾，排在酒馆的自订 CSS 后面
    (document.body || document.head).append(el);
    if (el.textContent !== css) el.textContent = css;
}

// 带 attr 的选项：值写成 <html data-<attr>="值">（如纸上访谈的昼版纸张 data-paper），默认值不写。
// 用函数自己的属性记着写过哪些：模块开头读缓存时就会调用，那时下面的 let/const 还不能用
// attr 名可以带连字符（如伏案的 dk-mtop → data-dk-mtop）：dataset 要驼峰写法，直接写 'dk-mtop' 会抛错
function setAttrs(map) {
    const camel = k => k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const prev = setAttrs.keys || [];
    for (const k of prev) if (!(k in map)) delete root.dataset[camel(k)];
    for (const [k, v] of Object.entries(map)) if (root.dataset[camel(k)] !== v) root.dataset[camel(k)] = v;
    setAttrs.keys = Object.keys(map);
}

function optionAttrs(fam) {
    const out = {};
    const saved = famOpts(fam);
    for (const o of fam?.options || []) {
        if (!o.attr) continue;
        const v = optionValue(o, saved);
        if (v !== undefined && v !== null && v !== '' && v !== optionValue(o, {})) out[o.attr] = String(v);
    }
    return out;
}

function applyOptions() {
    const fam = currentFamily();
    const css = fam ? optionCss(fam) + userCss(fam) : '';
    const attrs = fam ? optionAttrs(fam) : {};
    setOptionCss(css);
    setAttrs(attrs);
    remember({ css, attrs, theme: currentTheme() });
    formatDates();
    syncWidgets();   // 先卸下让位的小部件，再载主题脚本（两边会用同样的元素 id）
    syncModule(fam);
    noticeUserCss(fam);
}

// 我的补充 CSS：用户自己接在主题后面的 CSS（如社区里改的手机稿纸）。存在伴侣设置里，更新主题不会冲掉；
// 主题名不用改，主题脚本、选项、昼夜照常。和选项 CSS 写在同一个 <style> 里（排在酒馆自订 CSS 后面），也一起进加载缓存，不闪。
// 记下写的时候主题是哪一版：主题更新后提醒一次「对不上可以先停用」
const userCssRec = fam => settings().userCss[fam.family];
function userCss(fam) {
    const r = userCssRec(fam);
    return r?.css?.trim() && !r.off ? `\n/* ==== 我的补充 CSS ==== */\n${r.css}\n` : '';
}
const userCssStale = (fam, r = userCssRec(fam)) => !!(r?.css?.trim() && isVersion(r.ver) && isVersion(fam.version) && newer(fam.version, r.ver));
function noticeUserCss(fam) {
    const r = fam && userCssRec(fam);
    if (!r || r.off || !userCssStale(fam, r) || r.noticed === fam.version) return;
    r.noticed = fam.version;
    save();
    toastr.info(`你的「补充 CSS」写于 ${r.ver}，「${fam.family}」已更新到 ${fam.version}。版面要是错位，先在主题设置里把它暂时停用试试。点这里打开`,
        '主题伴侣', { timeOut: 15000, extendedTimeOut: 8000, onclick: openOptionsPopup });
}

// 系列自带的脚本（themes.json 里的 module，如 WPS 的可拖标尺）：用这套主题时载入，换走时清理
let moduleOn = null;   // { family, cleanup }
async function syncModule(fam) {
    const want = fam?.module ? fam.family : null;
    if (moduleOn?.family === want) return;
    if (moduleOn) {
        const { cleanup } = moduleOn;
        moduleOn = null;
        try { cleanup?.(); } catch (e) { console.warn('[主题伴侣] 主题脚本清理失败', e); }
    }
    if (!want) return;
    const slot = moduleOn = { family: want, cleanup: null };
    try {
        const mod = await import(new URL(`${fam.module}?v=${encodeURIComponent(fam.version || '')}`, HERE).href);
        if (moduleOn !== slot) return;   // 载入期间又换了主题
        const opt = key => (fam.options || []).find(o => optKey(o) === key);
        slot.cleanup = mod.default({
            // 读一个选项（没存过就是默认值）
            get: key => { const o = opt(key); return o ? optionValue(o, famOpts(fam)) : undefined; },
            // 选项本身（标签、可选值……），主题脚本可以照着做自己的下拉列表
            option: key => opt(key),
            // 存一个选项并套用（undefined = 恢复默认）
            set: (key, v) => { const o = opt(key); if (!o) return; setOption(fam, o, v); renderAllOptions(); },
            // 切昼夜：'day' / 'night' / 'toggle'（和 /daynight 一样，切了就是手动模式）
            dayNight: cmd => setMode(cmd || 'toggle'),
        }) || null;
    } catch (e) {
        console.warn('[主题伴侣] 主题脚本载入失败', e);
    }
}

// ================================================================
// 小部件：widgets/widgets.json 登记，每个单独勾选启用，套任何主题都能用（接口见 docs/主题伴侣.md「小部件」）
//   { id, label, note, module: 'widgets/x.js', from: 来源系列名, share: 共用谁的主题设置, shareKeys: [在面板里列出的共用选项], options: [自己的选项] }
//   来源主题（from）正在用时让位：不载入（主题脚本自带一份）；面板上注明「当前主题自带」
// ================================================================
let widgetDefs = [], widgetVer = '';
const widgetsOn = {};   // id → { cleanup }（载入中 cleanup 还是 null）
async function loadWidgets() {
    try {
        const [list, m] = await Promise.all([
            fetch(new URL('widgets/widgets.json', HERE), { cache: 'no-cache' }).then(r => r.json()),
            fetch(new URL('manifest.json', HERE), { cache: 'no-cache' }).then(r => r.json()).catch(() => ({})),
        ]);
        widgetDefs = Array.isArray(list) ? list : [];
        widgetVer = m.version || '';
    } catch (e) {
        console.warn('[主题伴侣] 读不到小部件列表', e);
    }
}
const widgetSaved = id => ((settings().widgets ||= {})[id] ||= {});
const widgetOpts = id => (widgetSaved(id).opts ||= {});
const widgetFamily = def => def.share ? families.find(f => f.family === def.share) : null;
// 选项先找小部件自己的，再找共用的那套主题的（如房间菜单和 Roomlet 共用房间、画风……，两边看到同一间房）
function widgetOption(def, key) {
    const own = (def.options || []).find(o => optKey(o) === key);
    if (own) return { o: own };
    const fam = widgetFamily(def);
    const o = fam?.options?.find(o => optKey(o) === key);
    return o ? { o, fam } : null;
}
function widgetGet(def, key) {
    const r = widgetOption(def, key);
    if (!r) return undefined;
    return optionValue(r.o, r.fam ? famOpts(r.fam) : widgetOpts(def.id));
}
function widgetSet(def, key, v) {
    const r = widgetOption(def, key);
    if (!r) return;
    if (r.fam) { setOption(r.fam, r.o, v); renderAllOptions(); return; }
    const saved = widgetOpts(def.id);
    if (v === undefined) delete saved[key]; else saved[key] = v;
    save();
    renderWidgets();
}
const widgetYields = def => !!def.from && currentFamily()?.family === def.from;
// 当前主题声明了「这个小部件在我这里不生效」（theme.base.json 的 companion.widgetsOff：{ 小部件id: '原因' } 或 ['id', ...]）：
// 返回原因文字（可为空串），没声明返回 null
const widgetOff = def => {
    const o = currentFamily()?.widgetsOff;
    if (!o) return null;
    if (Array.isArray(o)) return o.includes(def.id) ? '' : null;
    return Object.hasOwn(o, def.id) ? String(o[def.id] || '') : null;
};
// 传给小部件的接口：小部件只靠这几样和伴侣打交道（以后单独做成扩展时换一份同样的接口就行）
function widgetApi(def) {
    return {
        guest: true,
        get: key => widgetGet(def, key),
        set: (key, v) => widgetSet(def, key, v),
        option: key => widgetOption(def, key)?.o,
        dayNight: cmd => setMode(cmd || 'toggle'),
        dnSupported: () => themeVar('--dn-support') === '1',
        assets: new URL('modules/', HERE).href,
        autoEnter: () => !!widgetGet(def, 'autoEnter'),
    };
}
function syncWidgets() {
    for (const def of widgetDefs) {
        const want = !!widgetSaved(def.id).on && !widgetYields(def) && widgetOff(def) === null;
        const cur = widgetsOn[def.id];
        if (!!cur === want) continue;
        if (cur) {
            delete widgetsOn[def.id];
            try { cur.cleanup?.(); } catch (e) { console.warn(`[主题伴侣] 小部件 ${def.id} 卸载失败`, e); }
            continue;
        }
        const slot = widgetsOn[def.id] = { cleanup: null };
        import(new URL(`${def.module}?v=${encodeURIComponent(widgetVer)}`, HERE).href).then(mod => {
            if (widgetsOn[def.id] !== slot) return;   // 载入期间又关掉了 / 让位了
            const r = mod.default(widgetApi(def));
            slot.cleanup = typeof r === 'function' ? r : r?.cleanup || null;
        }).catch(e => {
            console.warn(`[主题伴侣] 小部件 ${def.id} 载入失败`, e);
            if (widgetsOn[def.id] === slot) delete widgetsOn[def.id];
        });
    }
}

function setOption(fam, o, v) {
    const saved = famOpts(fam);
    if (v === undefined) delete saved[optKey(o)];
    else saved[optKey(o)] = v;
    save();
    applyOptions();
}

// 在酒馆「背景」面板里挑了图：带 onBackgroundPick 的选项自动切过去（如导视的混凝土墙 → 酒馆背景图）
function followBackgroundPick() {
    const fam = currentFamily();
    if (!fam) return;
    for (const o of fam.options || []) {
        if (o.onBackgroundPick === undefined) continue;
        if (optionValue(o, famOpts(fam)) === o.onBackgroundPick) continue;
        setOption(fam, o, o.onBackgroundPick);
        renderAllOptions();
        toastr.info(`已把「${o.label}」切换为背景图。想换回来，在主题设置里改。`, '主题伴侣');
    }
}

// ---------- 时间格式 ----------
const DATE_FORMATS = [
    ['st', '酒馆默认', null],
    ['film', '胶片日期印', '[’]YY MM DD  HH:mm'],
    ['short', '月-日 时:分', 'MM-DD HH:mm'],
    ['time', '只显示时间', 'HH:mm'],
];

function datePattern() {
    const fam = currentFamily();
    const o = fam?.options?.find(x => x.type === 'dateformat');
    if (!o) return null;
    const v = optionValue(o, famOpts(fam));
    return DATE_FORMATS.find(f => f[0] === v)?.[2] ?? null;
}

function messageMoment(mes, text) {
    const { chat, timestampToMoment } = ctx();
    const m = chat?.[Number(mes?.getAttribute('mesid'))];
    const sd = m?.swipe_info?.[m.swipe_id]?.send_date ?? m?.send_date;
    let t = sd && timestampToMoment ? timestampToMoment(sd) : null;
    if (!t?.isValid?.() && window.moment) t = window.moment(text, 'LL LT');
    return t?.isValid?.() ? t : null;
}

// 酒馆写进 .timestamp 的是「2026年10月17日 21:04」；这里按主题设置换个写法，原文记在 data-cp-src
function formatDates(scope = document.querySelectorAll('#chat .mes .timestamp')) {
    const pattern = datePattern();
    for (const el of scope) {
        const cur = el.textContent;
        if (!cur && !el.dataset.cpSrc) continue;
        // 这套主题不改日期写法、这条也没改过：什么都不用做（不然每帧都要给每条消息写一遍属性）
        if (!pattern && el.dataset.cpSrc === undefined) continue;
        if (el.dataset.cpOut !== cur) el.dataset.cpSrc = cur;   // 酒馆刚写过（新消息、切换回复）
        const src = el.dataset.cpSrc;
        let out = src;
        if (pattern && src) {
            const t = messageMoment(el.closest('.mes'), src);
            if (t) out = t.format(pattern);
        }
        if (el.dataset.cpOut !== out) el.dataset.cpOut = out;
        if (out !== cur) el.textContent = out;
    }
}

// 聊天里有变动时只看动到的那几条消息（流式输出时每帧只动最后一条；以前是每帧把整个聊天的日期都过一遍）
let dateQueued = false;
const dateDirty = new Set();
function watchDates() {
    const chat = document.getElementById('chat');
    if (!chat) return;
    new MutationObserver((records) => {
        for (const r of records) {
            const n = r.target.nodeType === 1 ? r.target : r.target.parentElement;
            const mes = n?.closest?.('.mes');
            if (mes) dateDirty.add(mes);
            else for (const a of r.addedNodes) if (a.nodeType === 1) dateDirty.add(a);
        }
        if (dateQueued) return;
        dateQueued = true;
        requestAnimationFrame(() => {
            dateQueued = false;
            const list = [];
            for (const m of dateDirty) {
                if (!m.isConnected) continue;
                if (m.matches('.timestamp')) list.push(m);
                else list.push(...m.querySelectorAll('.timestamp'));
            }
            dateDirty.clear();
            if (list.length) formatDates(list);
        });
    }).observe(chat, { childList: true, subtree: true, characterData: true });
}

// ================================================================
// 声音：回复写完（酒馆的 GENERATION_ENDED，停止生成也算）时播一下
// 选项存在 opts[系列] 的 _sound（开关）、_volume（0–100）；自己的文件存在 IndexedDB
// ================================================================
const SOUND_DB = 'companion-sounds';
let soundUrls = {};   // 系列名 → 自己文件的 blob URL

function soundDb() {
    return new Promise((ok, fail) => {
        const r = indexedDB.open(SOUND_DB, 1);
        r.onupgradeneeded = () => r.result.createObjectStore('files');
        r.onsuccess = () => ok(r.result);
        r.onerror = () => fail(r.error);
    });
}

async function soundFile(fam, blob) {   // blob 省略 = 读；null = 删
    const db = await soundDb();
    return new Promise((ok, fail) => {
        const tx = db.transaction('files', blob === undefined ? 'readonly' : 'readwrite');
        const st = tx.objectStore('files');
        const r = blob === undefined ? st.get(fam.family) : blob === null ? st.delete(fam.family) : st.put(blob, fam.family);
        r.onsuccess = () => ok(r.result);
        r.onerror = () => fail(r.error);
    });
}

async function customSoundUrl(fam) {
    if (fam.family in soundUrls) return soundUrls[fam.family];
    let url = null;
    try {
        const blob = await soundFile(fam);
        if (blob) url = URL.createObjectURL(blob);
    } catch { /* 无痕模式等用不了 IndexedDB */ }
    return (soundUrls[fam.family] = url);
}

function soundOn(fam) {
    return famOpts(fam)._sound ?? fam.sound.default ?? true;
}

function soundVolume(fam) {
    return famOpts(fam)._volume ?? fam.sound.volume ?? 70;
}

async function playSound(fam = currentFamily(), force = false) {
    if (!fam?.sound || (!force && !soundOn(fam))) return;
    const src = await customSoundUrl(fam) || new URL(fam.sound.file, HERE).href;
    const a = new Audio(src);
    a.volume = Math.max(0, Math.min(1, soundVolume(fam) / 100));
    a.play().catch(() => { /* 浏览器要求先和页面交互过才能出声 */ });
}

function renderSound(box, fam) {
    const snd = fam.sound;
    const h = document.createElement('div');
    h.className = 'dn-subhead';
    h.textContent = '声音';
    box.append(h);

    const on = field(`写完时出声（${snd.label}）`, snd.note);
    on.classList.add('dn-check');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = soundOn(fam);
    cb.onchange = () => { famOpts(fam)._sound = cb.checked; save(); };
    on.append(cb);
    box.append(on);

    const vol = field('音量');
    const range = document.createElement('input');
    range.type = 'range';
    Object.assign(range, { min: 0, max: 100, step: 5, value: soundVolume(fam) });
    range.onchange = () => { famOpts(fam)._volume = Number(range.value); save(); playSound(fam, true); };
    vol.append(range);
    box.append(vol);

    const row = document.createElement('div');
    row.className = 'dn-row dn-sound';
    const test = document.createElement('div');
    test.className = 'menu_button';
    test.textContent = '试听';
    test.onclick = () => playSound(fam, true);
    const pick = document.createElement('div');
    pick.className = 'menu_button';
    pick.textContent = '换成自己的音效…';
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'audio/*';
    input.hidden = true;
    const state = document.createElement('small');
    const reset = document.createElement('div');
    reset.className = 'menu_button';
    reset.textContent = '用回默认';
    const show = async () => {
        const mine = !!await customSoundUrl(fam);
        state.textContent = mine ? '正在用你自己的文件' : `默认：${snd.credit}`;
        reset.style.display = mine ? '' : 'none';
    };
    pick.onclick = () => input.click();
    input.onchange = async () => {
        const f = input.files?.[0];
        if (!f) return;
        if (f.size > 5 * 1024 * 1024) { toastr.warning('文件太大了，挑一个 5MB 以内的短音效。'); return; }
        try {
            await soundFile(fam, f);
            if (soundUrls[fam.family]) URL.revokeObjectURL(soundUrls[fam.family]);
            delete soundUrls[fam.family];
            await show();
            playSound(fam, true);
        } catch {
            toastr.error('这个浏览器存不了文件（可能是无痕模式）。');
        }
    };
    reset.onclick = async () => {
        try { await soundFile(fam, null); } catch { /* 忽略 */ }
        if (soundUrls[fam.family]) URL.revokeObjectURL(soundUrls[fam.family]);
        soundUrls[fam.family] = null;
        await show();
    };
    row.append(test, pick, reset, input);
    box.append(row);
    state.className = 'dn-note';
    box.append(state);
    show();
}

// ---------- 设置界面 ----------
function field(label, note) {
    const row = document.createElement('label');
    row.className = 'dn-row dn-opt';
    const l = document.createElement('span');
    l.className = 'dn-label';
    l.textContent = label;
    row.append(l);
    if (note) row.title = note;
    return row;
}

// 折叠分组的开合记在扩展设置里（settings().folds），刷新、换设备都还是上次的样子；面板常常整个重画，也靠它不一画就收回去
const foldOpen = (id, def) => settings().folds[id] ?? def;
function setFold(id, open) {
    if (settings().folds[id] === open) return;
    settings().folds[id] = open;
    save();
}

// 把 head 做成可点的折叠标题（前面小三角，后面「展开 / 收起」），收起时藏掉 body（一个或几个元素）
function foldable(head, id, def, body) {
    const els = [].concat(body);
    head.classList.add('dn-foldhead');
    head.setAttribute('role', 'button');
    head.tabIndex = 0;
    const show = open => {
        head.setAttribute('aria-expanded', String(open));
        for (const el of els) el.hidden = !open;
    };
    const flip = () => {
        const open = head.getAttribute('aria-expanded') !== 'true';
        setFold(id, open);
        show(open);
    };
    show(foldOpen(id, def));
    head.addEventListener('click', e => { if (!e.target.closest('input, a, .menu_button')) flip(); });
    head.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
}

// 主题设置、小部件选项里的 <details> 分组：开合也记在设置里（默认收起）
function rememberDetails(d, id) {
    d.open = foldOpen(id, false);
    d.ontoggle = () => setFold(id, d.open);
}

function renderOptions(box) {
    if (!box) return;
    box.innerHTML = '';
    const fam = currentFamily();
    if (!fam) {
        box.innerHTML = '<small class="dn-note">当前主题不是本扩展附带的，没有可调的选项。</small>';
        return;
    }
    const saved = famOpts(fam);
    const have = installedNames();

    // 变体（如调色）：切换主题
    if (fam.themes.length > 1) {
        const row = field(fam.variantLabel);
        const sel = document.createElement('select');
        sel.className = 'text_pole';
        for (const t of fam.themes) {
            const opt = new Option(t.label + (have.has(t.name) ? '' : '（未安装）'), t.name);
            opt.disabled = !have.has(t.name);
            sel.append(opt);
        }
        sel.value = currentTheme();
        sel.onchange = () => useTheme(sel.value);
        row.append(sel);
        box.append(row);
    }

    let target = box;   // 折叠分组（head 带 fold）里的选项放进 <details>
    for (const o of fam.options || []) {
        if (o.type === 'head') {
            if (o.fold) {
                const d = document.createElement('details');
                d.className = 'dn-fold';
                const id = `${fam.family}
${o.label}`;
                rememberDetails(d, `opt:${id}`);
                const sum = document.createElement('summary');
                sum.className = 'dn-subhead';
                sum.textContent = o.label;
                d.append(sum);
                box.append(d);
                target = d;
            } else {
                const h = document.createElement('div');
                h.className = 'dn-subhead';
                h.textContent = o.label;
                box.append(h);
                target = box;
            }
            continue;
        }
        const row = optionRow(o, optionValue(o, saved), x => setOption(fam, o, x));
        if (row) target.append(row);
    }

    if (fam.sound) renderSound(box, fam);
    renderUserCss(box, fam);

    const reset = document.createElement('div');
    reset.className = 'menu_button dn-reset';
    reset.textContent = '恢复这套主题的默认设置';
    reset.onclick = async () => {
        const { callGenericPopup, POPUP_TYPE } = ctx();
        if (!await callGenericPopup(`把「${fam.family}」的主题设置全部恢复默认？`, POPUP_TYPE.CONFIRM)) return;
        settings().opts[fam.family] = {};
        save();
        if (fam.sound) { try { await soundFile(fam, null); } catch { /* 忽略 */ } soundUrls[fam.family] = null; }
        applyOptions();
        renderAllOptions();
        if (box.id !== 'dn_options') renderOptions(box);
    };
    box.append(reset);
}

// 主题设置最下面的「我的补充 CSS」：一个文本框 + 暂时停用；恢复默认设置不清它
function renderUserCss(box, fam) {
    const s = settings();
    const rec = () => s.userCss[fam.family];
    const d = document.createElement('details');
    d.className = 'dn-fold dn-usercss';
    rememberDetails(d, `usercss:${fam.family}`);
    const sum = document.createElement('summary');
    sum.className = 'dn-subhead';
    const paintSum = () => { const r = rec(); sum.textContent = '我的补充 CSS' + (r?.css?.trim() ? (r.off ? '（已停用）' : '（在用）') : ''); };
    paintSum();
    const note = document.createElement('small');
    note.className = 'dn-note';
    note.textContent = `写在这里的 CSS 接在「${fam.family}」后面生效。它存在伴侣自己的设置里：更新主题不会冲掉，主题名不用改，主题脚本和上面的选项都照常能用。主题以后改了结构，这段可能对不上，要自己调。`;
    const stale = document.createElement('div');
    stale.className = 'dn-usercss-stale';
    const paintStale = () => {
        const r = rec();
        stale.replaceChildren();
        if (!userCssStale(fam, r)) return;
        const t = document.createElement('small');
        t.className = 'dn-note';
        t.textContent = `这段写于 ${r.ver}，主题现在是 ${fam.version}。版面错位的话，先勾「暂时停用」对比一下。`;
        const ok = document.createElement('div');
        ok.className = 'menu_button dn-wide';
        ok.textContent = '看过了，没问题';
        ok.onclick = () => { rec().ver = fam.version; save(); paintStale(); };
        stale.append(t, ok);
    };
    paintStale();
    const ta = document.createElement('textarea');
    ta.className = 'text_pole dn-usercss-box';
    ta.spellcheck = false;
    ta.rows = 8;
    ta.placeholder = '/* 例：手机上把发送键改圆 */\n#send_but { border-radius: 999px; }';
    ta.value = rec()?.css ?? '';
    let timer;
    ta.oninput = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            const r = rec();
            if (!ta.value.trim() && !r?.off) delete s.userCss[fam.family];
            else s.userCss[fam.family] = { ...r, css: ta.value, ver: fam.version };   // 改过就算对上了这一版
            save();
            applyOptions();
            paintSum();
            paintStale();
        }, 400);
    };
    const offRow = field('暂时停用');
    offRow.classList.add('dn-check');
    const off = document.createElement('input');
    off.type = 'checkbox';
    off.checked = !!rec()?.off;
    off.onchange = () => {
        s.userCss[fam.family] = { ...rec(), css: rec()?.css ?? ta.value, ver: rec()?.ver ?? fam.version, off: off.checked };
        save();
        applyOptions();
        paintSum();
    };
    offRow.append(off);
    d.append(sum, note, stale, ta, offRow);
    box.append(d);
}

// 一个选项的一行（标签 + 输入框）：主题设置和小部件的选项共用。set(新值) 存起来并套用；不认识的类型返回 null
function optionRow(o, v, set) {
    const row = field(o.label, o.note);
    let input;
    if (o.type === 'select' || o.type === 'dateformat') {
        input = document.createElement('select');
        input.className = 'text_pole';
        const list = o.type === 'dateformat'
            ? DATE_FORMATS.map(([value, label, p]) => ({ value, label: window.moment ? `${label}（${window.moment().format(p || 'LL LT')}）` : label }))
            : choicesOf(o);
        for (const c of list) input.append(new Option(c.label, c.value));
        input.value = v;
        input.onchange = () => set(input.value);
    } else if (o.type === 'toggle') {
        input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = !!v;
        input.onchange = () => set(input.checked);
        row.classList.add('dn-check');
    } else if (o.type === 'number') {
        input = document.createElement('input');
        input.type = 'number';
        input.className = 'text_pole';
        Object.assign(input, { min: o.min ?? '', max: o.max ?? '', step: o.step ?? 'any', value: v });
        input.onchange = () => set(input.value === '' ? undefined : Number(input.value));
    } else if (o.type === 'color') {
        input = document.createElement('input');
        input.type = 'color';
        input.value = v;
        input.oninput = () => set(input.value);
    } else if (o.type === 'text') {
        input = document.createElement('input');
        input.type = 'text';
        input.className = 'text_pole';
        input.placeholder = '（留空 = 不显示）';
        input.value = v ?? '';
        let timer;
        input.oninput = () => { clearTimeout(timer); timer = setTimeout(() => set(input.value), 250); };
    } else return null;
    row.append(input);
    if (o.note && o.type === 'toggle') {
        const n = document.createElement('small');
        n.textContent = o.note;
        row.append(n);
    }
    return row;
}

function renderWidgets(box = document.getElementById('dn_widgets')) {
    if (!box) return;
    box.replaceChildren();
    if (!widgetDefs.length) {
        box.innerHTML = '<small class="dn-note">（没有读到小部件列表）</small>';
        return;
    }
    const intro = document.createElement('small');
    intro.className = 'dn-note dn-widgets-intro';
    intro.textContent = '从某套主题里拆出来的小功能，勾上就能用，套任何主题（包括不是本扩展附带的）都行。';
    box.append(intro);
    for (const def of widgetDefs) {
        const s = widgetSaved(def.id);
        const yields = widgetYields(def);
        const off = widgetOff(def);
        // 一行：勾选框 + 名字 + 来源小字 + 「说明」开合；下面是可以收起来的说明和选项
        const item = document.createElement('div');
        item.className = 'dn-widget';
        const head = document.createElement('div');
        head.className = 'dn-widget-head';
        const row = document.createElement('label');
        row.className = 'dn-widget-name';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !!s.on;
        cb.onchange = () => { widgetSaved(def.id).on = cb.checked; save(); syncWidgets(); renderWidgets(); };
        const name = document.createElement('span');
        name.textContent = def.label;
        row.append(cb, name);
        head.append(row);
        if (def.from || off !== null) {
            const tag = document.createElement('span');
            tag.className = 'dn-widget-from' + (yields || off !== null ? ' is-own' : '');
            tag.textContent = yields ? '当前主题自带' : off !== null ? '当前主题不支持' : `来自「${def.from}」`;
            head.append(tag);
        }
        const more = document.createElement('span');
        more.className = 'dn-foldbtn';
        more.textContent = '说明';
        more.title = '展开 / 收起这一项的说明和选项';
        head.append(more);
        const body = document.createElement('div');
        body.className = 'dn-widget-body';
        const note = document.createElement('small');
        note.className = 'dn-note';
        const famName = currentFamily()?.family;
        note.textContent = off !== null && !yields ? `${def.note}　「${famName}」不支持${off ? `（${off}）` : ''}，这里勾了也不会载入，换别的主题时才出来。` : yields ? `${def.note}　现在用的就是「${def.from}」，它自带这个功能${def.ownNote ? `（${def.ownNote}）` : ''}，这里先让位，换别的主题时才出来。` : def.note;
        body.append(note);
        item.append(head, body);
        box.append(item);
        foldable(more, `widget-intro:${def.id}`, true, body);
        // 自己的选项（hidden 的不列）+ 共用的那套主题里列在 shareKeys 的选项，收进一个默认收起的分组
        const fam = widgetFamily(def);
        const opts = [
            ...(def.options || []).filter(o => !o.hidden).map(o => [o, null]),
            ...(def.shareKeys || []).map(k => [fam?.options?.find(o => optKey(o) === k), fam]).filter(([o]) => o),
        ];
        if (!opts.length) continue;
        const d = document.createElement('details');
        d.className = 'dn-fold dn-widget-opts';
        rememberDetails(d, `widget:${def.id}`);
        const sum = document.createElement('summary');
        sum.className = 'dn-subhead';
        sum.textContent = `${def.label}的选项`;
        d.append(sum);
        if (opts.some(([, f]) => f)) {
            const n = document.createElement('small');
            n.className = 'dn-note';
            n.textContent = def.shareNote || `和「${def.share}」主题共用一份，两边改哪边都一样。`;
            d.append(n);
        }
        for (const [o] of opts) {
            const r = optionRow(o, widgetGet(def, optKey(o)), v => widgetSet(def, optKey(o), v));
            if (r) d.append(r);
        }
        item.append(d);   // 放在说明外面：收起说明时选项还在
    }
}

function renderAllOptions() {
    renderWidgets();
    renderOptions(document.getElementById('dn_options'));
    const title = document.getElementById('dn_options_title');
    if (title) title.textContent = currentFamily() ? `主题设置 · ${currentFamily().family}` : '主题设置';
}

async function openOptionsPopup() {
    const { callGenericPopup, POPUP_TYPE } = ctx();
    const box = document.createElement('div');
    box.className = 'daynight-settings dn-popup';
    const h = document.createElement('h3');
    h.textContent = currentFamily() ? `主题设置 · ${currentFamily().family}` : '主题设置';
    const inner = document.createElement('div');
    box.append(h, inner);
    renderOptions(inner);
    await callGenericPopup(box, POPUP_TYPE.TEXT, '', { allowVerticalScrolling: true, okButton: '完成' });
    renderAllOptions();
}

// ================================================================
// 扩展自己的更新（走酒馆「管理扩展」同样的接口，需要是用 Git 地址装的）
// ================================================================
const EXT_DIR = decodeURIComponent(HERE.pathname.split('/').filter(Boolean).pop());
const ext = { version: '', global: false, state: 'unknown' };
const EXT_STATE = {
    unknown: '', checking: '检查中…', latest: '已是最新', behind: '有新版本',
    updated: '已更新，刷新页面后生效', nogit: '不是用 Git 地址安装的，无法在线更新', error: '检查失败',
};

async function loadExtInfo() {
    try {
        const m = await (await fetch(new URL('manifest.json', HERE), { cache: 'no-cache' })).json();
        ext.version = m.version || '';
    } catch { /* 忽略 */ }
    try {
        const list = await (await fetch('/api/extensions/discover')).json();
        ext.global = list.find(x => x.name === `third-party/${EXT_DIR}`)?.type === 'global';
    } catch { /* 忽略 */ }
    syncExt();
}

async function extApi(endpoint) {
    const r = await fetch(`/api/extensions/${endpoint}`, {
        method: 'POST',
        headers: ctx().getRequestHeaders(),
        body: JSON.stringify({ extensionName: EXT_DIR, global: ext.global }),
    });
    if (r.status === 403) throw Object.assign(new Error('forbidden'), { forbidden: true });
    if (!r.ok) throw new Error(await r.text());
    return r.json();
}

async function checkExt(manual = false) {
    ext.state = 'checking';
    syncExt();
    try {
        const d = await extApi('version');
        ext.state = !d.currentCommitHash ? 'nogit' : d.isUpToDate ? 'latest' : 'behind';
    } catch (e) {
        ext.state = 'error';
        console.warn('[主题伴侣] 检查扩展更新失败', e);
    }
    syncExt();
    if (ext.state !== 'behind') return;
    if (settings().autoUpdateExt) await updateExt();
    else if (!manual) toastr.info('在「扩展 → 主题伴侣」里可以一键更新', '主题伴侣有新版本', { timeOut: 10000 });
}

async function updateExt() {
    ext.state = 'checking';
    syncExt();
    try {
        const d = await extApi('update');
        ext.state = d.isUpToDate ? 'latest' : 'updated';
        if (!d.isUpToDate) stickyToast('点这里刷新页面，新版本就会生效', '主题伴侣已更新', () => location.reload());
    } catch (e) {
        ext.state = 'error';
        toastr.error(e.forbidden ? '这个扩展是「给所有用户」安装的，只有管理员账号能更新' : '更新失败，详情见浏览器控制台', '主题伴侣');
        console.warn('[主题伴侣] 更新扩展失败', e);
    }
    syncExt();
}

function syncExt() {
    $('#dn_ext_version').text(ext.version ? `版本 ${ext.version}` : '');
    $('#dn_ext_state').text(EXT_STATE[ext.state] || '');
    $('#dn_ext_update').toggle(ext.state === 'behind');
    $('#dn_ext_auto').prop('checked', settings().autoUpdateExt);
    $('#dn_theme_auto').prop('checked', settings().autoUpdateThemes);
    $('#dn_theme_new').prop('checked', settings().autoInstallNew);
    $('#dn_drafts').prop('checked', settings().tryDrafts);
}

// 每天最多自动检查一次（要连 GitHub，慢）
function dailyExtCheck() {
    const today = new Date().toDateString();
    try {
        if (localStorage.getItem('companion:extCheck') === today) return;
        localStorage.setItem('companion:extCheck', today);
    } catch { /* 忽略 */ }
    checkExt().catch(() => {});
}

// ================================================================
// 界面
// ================================================================
const PANEL = `
<div id="daynight_settings" class="daynight-settings">
    <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>主题伴侣</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
            <div class="dn-head" id="dn_options_title">主题设置</div>
            <div id="dn_options"></div>

            <div class="dn-head" id="dn_daynight_head">昼夜开关</div>
            <div class="dn-unsupported">当前主题不支持昼夜切换。换成「纸上访谈」「银盐显影」等支持的主题后，这里的设置才会生效。</div>
            <div class="dn-row" id="dn_pin_row">
                <span class="dn-label">这套主题</span>
                <select id="dn_pin" class="text_pole">
                    <option value="">跟随全局</option>
                    <option value="day">总是白天</option>
                    <option value="night">总是夜里</option>
                </select>
            </div>
            <div class="dn-pinned" id="dn_pinned">
                <span id="dn_pinned_text"></span>
                <div class="menu_button" id="dn_unpin">改回跟随全局</div>
            </div>
            <div class="dn-row">
                <span class="dn-label">切换方式</span>
                <select id="dn_mode" class="text_pole">
                    <option value="system">跟随系统</option>
                    <option value="manual">手动</option>
                    <option value="auto">按时间自动</option>
                </select>
            </div>
            <div class="dn-row" id="dn_manual_row">
                <span class="dn-label">现在是</span>
                <div class="dn-seg">
                    <div class="menu_button" data-dn="night"><i class="fa-solid fa-moon"></i>夜</div>
                    <div class="menu_button" data-dn="day"><i class="fa-solid fa-sun"></i>昼</div>
                </div>
            </div>
            <div class="dn-row" id="dn_auto_row">
                <span class="dn-label">白天</span>
                <input id="dn_start" type="time" class="text_pole">
                <span>到</span>
                <input id="dn_end" type="time" class="text_pole">
            </div>
            <small class="dn-note">夜版颜色在「UI 主题」的颜色选择器里改；更细的地方在「自订 CSS」最上方的「可改区」里改。</small>

            <div class="dn-head" id="dn_themes_head">主题</div>
            <div id="dn_themes"></div>
            <div id="dn_update_all" class="menu_button dn-wide">全部更新</div>
            <label class="dn-row dn-check"><input id="dn_theme_new" type="checkbox"><span>自动安装新主题</span><small>勾上时把还没装过的主题都装上，以后扩展带来新主题也直接装（不勾就只提醒一次）。自己删掉的不会再装回来</small></label>
            <label class="dn-row dn-check"><input id="dn_theme_auto" type="checkbox"><span>自动更新主题</span><small>会覆盖你在「UI 主题」里对这些主题做的修改；关掉时只提醒</small></label>
            <label id="dn_drafts_row" class="dn-row dn-check"><input id="dn_drafts" type="checkbox"><span>试用施工中的主题</span><small>还没正式发布的主题，勾上后列在上面，可能随时大改</small></label>

            <div class="dn-head" id="dn_widgets_head">小部件</div>
            <div id="dn_widgets"></div>

            <div class="dn-head">扩展</div>
            <div class="dn-row dn-ext">
                <span id="dn_ext_version"></span>
                <small id="dn_ext_state"></small>
                <span class="dn-theme-act">
                    <div id="dn_ext_update" class="menu_button">更新</div>
                    <div id="dn_ext_check" class="menu_button">检查更新</div>
                </span>
            </div>
            <label class="dn-row dn-check"><input id="dn_ext_auto" type="checkbox"><span>自动更新扩展</span><small>每天检查一次，有新版本就装上</small></label>
        </div>
    </div>
</div>`;

const MENU = `
<div id="dn_menu_toggle" class="list-group-item flex-container flexGap5 interactable" tabindex="0" title="切换昼 / 夜">
    <div class="fa-solid fa-circle-half-stroke extensionsMenuExtensionButton"></div>
    <span>切换昼 / 夜</span>
</div>
<div id="dn_menu_options" class="list-group-item flex-container flexGap5 interactable" tabindex="0" title="主题设置">
    <div class="fa-solid fa-sliders extensionsMenuExtensionButton"></div>
    <span>主题设置</span>
</div>`;

function syncUi() {
    const panel = document.getElementById('daynight_settings');
    if (!panel) return;
    const s = settings();
    const supported = themeVar('--dn-support') === '1';
    panel.classList.toggle('is-unsupported', !supported);
    $('#dn_mode').val(s.mode);
    $('#dn_manual_row').toggle(s.mode === 'manual');
    $('#dn_auto_row').toggle(s.mode === 'auto');
    $('#dn_start').val(s.dayStart);
    $('#dn_end').val(s.dayEnd);
    // 「现在是」那两个按钮是全局的手动值：当前主题固定着时，它和眼前看到的不一定一样
    const fam = currentFamily();
    const pin = supported && fam ? currentPin() : null;
    const segDay = pin ? s.manual === 'day' : root.classList.contains('dn-day');
    $('#daynight_settings [data-dn]').each(function () {
        this.classList.toggle('dn-on', (this.dataset.dn === 'day') === segDay);
    });
    // 这套主题：跟随全局 / 总是白天 / 总是夜里（只有支持昼夜的附带主题才有）
    $('#dn_pin_row').toggle(!!(supported && fam));
    $('#dn_pin_row').attr('title', fam ? `只管「${fam.family}」这一套，别的主题照旧按下面的切换方式` : '');
    $('#dn_pin').val(pin || '');
    $('#dn_pinned').toggle(!!pin);
    $('#dn_pinned_text').text(pin ? `当前主题「${fam.family}」已固定为${PIN_TEXT[pin]}，下面的切换方式只管其他主题。` : '');
    panel.classList.toggle('is-pinned', !!pin);
}

function mountUi() {
    $('#extensions_settings2').append(PANEL);
    $('#extensionsMenu').append(MENU);

    $('#dn_mode').on('change', function () { settings().mode = this.value; save(); apply(); });
    $('#daynight_settings').on('click', '[data-dn]', function () { setMode(this.dataset.dn, true); });
    $('#dn_start').on('change', function () { settings().dayStart = this.value; save(); apply(); });
    $('#dn_end').on('change', function () { settings().dayEnd = this.value; save(); apply(); });
    $('#dn_pin').on('change', function () { const fam = currentFamily(); if (fam) setPin(fam, this.value); });
    $('#dn_unpin').on('click', () => { const fam = currentFamily(); if (fam) setPin(fam, null); });
    $('#dn_theme_auto').on('change', function () { settings().autoUpdateThemes = this.checked; save(); });
    $('#dn_theme_new').on('change', async function () {
        settings().autoInstallNew = this.checked;
        save();
        if (this.checked) await checkThemes().catch(e => console.warn('[主题伴侣] 检查主题失败', e));
    });
    $('#dn_drafts').on('change', async function () {
        settings().tryDrafts = this.checked;
        save();
        if (this.checked) await checkThemes().catch(e => console.warn('[主题伴侣] 检查主题失败', e));
        syncThemes();
    });
    $('#dn_ext_auto').on('change', function () { settings().autoUpdateExt = this.checked; save(); if (this.checked) checkExt(true); });
    $('#dn_ext_check').on('click', () => checkExt(true));
    $('#dn_ext_update').on('click', () => updateExt());
    $('#dn_update_all').on('click', () => updateAll());
    $('#dn_menu_toggle').on('click', () => {
        const was = settings().mode;
        setMode('toggle');
        if (was !== 'manual' && settings().mode === 'manual') toastr.info(`已从「${was === 'auto' ? '按时间自动' : '跟随系统'}」改为手动，可在扩展设置里改回。`, '昼夜开关');
    });
    $('#dn_menu_options').on('click', () => openOptionsPopup());
    foldable(document.getElementById('dn_widgets_head'), 'widgets', true, document.getElementById('dn_widgets'));
    syncExt();
}

function registerCommand() {
    try {
        const { SlashCommandParser, SlashCommand, SlashCommandArgument } = ctx();
        SlashCommandParser.addCommandObject(SlashCommand.fromProps({
            name: 'daynight',
            callback: (_, value) => { setMode(['day', 'night', 'auto', 'system'].includes(value) ? value : 'toggle'); return ''; },
            unnamedArgumentList: [SlashCommandArgument.fromProps({ description: 'day / night / auto / system / toggle（留空 = toggle）', enumList: ['day', 'night', 'auto', 'system', 'toggle'] })],
            helpString: '切换昼夜：day 昼、night 夜、auto 按时间自动、system 跟随系统、toggle（默认）来回切换',
        }));
    } catch (e) {
        console.warn('[主题伴侣] 斜杠命令注册失败', e);
    }
}

jQuery(() => {
    mountUi();
    registerCommand();
    apply(false);
    // 先读附带主题的列表：主题设置、这套主题的昼夜固定值都要靠它认出当前主题是哪个系列
    const bundled = Promise.all([loadBundled(), loadWidgets()]).then(() => { migratePaper(); apply(false); renderAllOptions(); });
    watchDates();
    loadExtInfo();
    // 换主题时刷新面板（新主题可能不支持昼夜、选项不同）
    const { eventSource, eventTypes } = ctx();
    if (eventTypes?.SETTINGS_UPDATED) eventSource.on(eventTypes.SETTINGS_UPDATED, () => { syncUi(); checkThemeChange(); });
    if (eventTypes?.CHAT_CHANGED) eventSource.on(eventTypes.CHAT_CHANGED, () => setTimeout(() => {
        checkThemeChange();
        formatDates();
        if (currentFamily()?.chatName) applyOptions();
    }, 0));
    if (eventTypes?.GENERATION_ENDED) eventSource.on(eventTypes.GENERATION_ENDED, () => playSound());
    $(document).on('change', '#themes', () => setTimeout(onThemeChange, 300));
    // TauriTavern 在扩展抽屉关着时会把本面板摘下来，期间的刷新都落空了：抽屉打开时重画一遍
    const extBlock = document.getElementById('rm_extensions_block');
    if (extBlock) new MutationObserver(() => {
        if (extBlock.classList.contains('openDrawer')) setTimeout(() => { syncUi(); syncThemes(); renderAllOptions(); }, 0);
    }).observe(extBlock, { attributes: true, attributeFilter: ['class'] });
    // 用原生监听：酒馆初始化背景面板时会 $(document).off('click', '.bg_example')，jQuery 的委托会被一起清掉
    document.addEventListener('click', e => {
        if (!e.target.closest?.('.bg_example')) return;
        if (e.target.closest('.jg-button, .mobile-only-menu-toggle, .bg_example_cross, .bg_example_lock, .bg_example_unlock, .bg_example_edit, .bg_example_copy')) return;
        followBackgroundPick();
    });
    if (eventTypes?.FORCE_SET_BACKGROUND) eventSource.on(eventTypes.FORCE_SET_BACKGROUND, followBackgroundPick);
    // 等酒馆把主题列表填好再检查附带的主题（APP_READY 已经发生过的话会立刻触发）
    eventSource.on(eventTypes.APP_READY, () => bundled.then(() => {
        watchBackground();
        lastTheme = currentTheme();
        // 每次都按当前主题重算一遍：开头先套的缓存如果是别的主题的（如 XP 的配色选项，整整一套 CSS），在这里清掉
        applyOptions();
        checkThemes().catch(e => console.warn('[主题伴侣] 检查主题失败', e))
            .then(() => clearLeftoverCss()).catch(e => console.warn('[主题伴侣] 清理残留 CSS 失败', e))
            .then(() => checkApplied(false));
        dailyExtCheck();
    }));
    // 按时间自动：每分钟看一次
    setInterval(() => { if (settings().mode === 'auto') apply(); }, 60 * 1000);
    // 跟随系统：系统深浅色一变就跟着变
    systemLight.addEventListener('change', () => { if (settings().mode === 'system') apply(); });
});
