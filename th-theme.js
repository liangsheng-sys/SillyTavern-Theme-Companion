// 主题自带的脚本（themes.json 里的 module，如伏案的三栏工作台）单独当「酒馆助手」脚本用：不装主题伴侣也能用。
// 脚本壳由 tools/th-scripts.mjs 生成（见 docs/主题伴侣.md「酒馆助手脚本」），叫酒馆主页面 import 本文件，再由这里载入主题脚本。
//   默认导出 start({ family, store })：family = themes.json 里的系列名；store = { get(): 选项对象, set(对象) }（壳接到脚本变量上）
//   返回停止函数：卸下主题脚本、拿掉选项写的 CSS / 属性、停掉轮询。
// 用户自己导入主题 JSON 并选上；这里每 2 秒（页面可见时）看一次：当前主题属于这个系列就载入，换走就卸下。
// 和主题伴侣同时装着时让给伴侣（伴侣会自己载同一份主题脚本）。
// 伴侣替主题做的几件事这里也做：选项写成 CSS 变量（html:root:root）/ <html data-*>；没有伴侣时的昼夜开关（<html> 上 dn-day / dn-night）。
// 选项：魔杖菜单「<系列>设置」（酒馆原生 Popup），改了马上存进脚本变量并套用。

const ROOT = new URL('./', import.meta.url);
const json = u => fetch(u, { cache: 'no-cache' }).then(r => { if (!r.ok) throw Error(`${r.status} ${u}`); return r.json(); });

const optKey = o => o.key ?? o.var;
const choicesOf = o => (o.choices || []).map(c => Array.isArray(c) ? { value: c[0], label: c[1] } : c);
function optionValue(o, saved) {   // 和伴侣 index.js 的 optionValue 一样
    const v = saved?.[optKey(o)];
    if (v !== undefined) return v;
    if (o.type === 'toggle') return o.default ?? true;
    if (o.type === 'select') return o.default ?? choicesOf(o)[0]?.value;
    return o.default;
}
const cssString = s => `"${String(s).replace(/["\\]/g, '\\$&').replace(/\n/g, '\\A ')}"`;
// 和伴侣 index.js 的 optionCss 一样（只管选项本身；today / chatName / bgVar 这些伴侣专有的不做）
function optionCss(options, saved) {
    const decl = [];
    for (const o of options) {
        const k = optKey(o);
        if (!k || !o.var || saved[k] === undefined) continue;
        const v = saved[k];
        if (o.type === 'select') {
            if (choicesOf(o).some(c => c.value === v) && v !== optionValue(o, {})) decl.push(`${o.var}: ${v};`);
        } else if (o.type === 'toggle') {
            if (v === (o.default ?? true)) continue;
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
    return decl.length ? `html:root:root {\n    ${decl.join('\n    ')}\n}\n` : '';
}

const ctx = () => window.SillyTavern?.getContext?.();
// 伴侣装着且在跑：它的设置面板在页面上
const companion = () => document.getElementById('daynight_settings') ? ctx()?.extensionSettings?.daynight : null;
const DN_KEY = '_daynight';   // 没有伴侣时的昼夜：auto（跟随系统）/ day / night
const UC_KEY = '_userCss';    // 我的补充 CSS：{ css, ver: 写的时候主题的版本, off: 暂时停用, noticed }（和伴侣的同名功能一样）
const newer = (a, b) => {     // a 比 b 新？
    const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    return false;
};
const isVer = v => /^\d/.test(v || '');
const DN_CHOICES = [['auto', '跟随系统'], ['day', '白天'], ['night', '夜晚']];

const SET_CSS = `
.dnt-set { display: flex; flex-direction: column; gap: 4px; text-align: left; }
.dnt-set h3 { margin: 14px 0 2px; font-size: 1.1em; }
.dnt-set h3:first-of-type { margin-top: 0; }
.dnt-set .dnt-why { font-size: .9em; font-style: italic; }
.dnt-set .dnt-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; padding: 4px 0; }
.dnt-set .dnt-row > span { flex: 1 1 12em; }
.dnt-set .dnt-row select, .dnt-set .dnt-row input[type=number] { flex: 0 1 auto; width: auto; max-width: 100%; margin: 0; }
.dnt-set .dnt-row input[type=number] { width: 8em; }
.dnt-set .dnt-row input[type=color] { width: 3em; height: 1.8em; padding: 0; border: none; background: none; }
.dnt-set .dnt-note { flex-basis: 100%; font-size: .85em; line-height: 1.4; }
.dnt-set .dnt-foot { margin-top: 12px; font-size: .85em; }
.dnt-set .dnt-uc { width: 100%; box-sizing: border-box; min-height: 10em; resize: vertical; font-family: Consolas, 'Courier New', monospace; font-size: .85em; line-height: 1.45; white-space: pre; tab-size: 4; }
.dnt-set .dnt-warn { font-size: .85em; font-weight: 600; }`;

function optionRow(o, get, set) {
    const row = document.createElement('label');
    row.className = 'dnt-row';
    const name = document.createElement('span');
    name.textContent = o.label || optKey(o);
    let input;
    const v = get(o);
    if (o.type === 'toggle') {
        row.classList.add('checkbox_label');
        input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = !!v;
        input.onchange = () => set(o, input.checked);
        row.append(input, name);
    } else if (o.type === 'select') {
        input = document.createElement('select');
        input.className = 'text_pole';
        for (const c of choicesOf(o)) input.add(new Option(c.label, c.value));
        input.value = String(v);
        input.onchange = () => set(o, input.value);
        row.append(name, input);
    } else if (o.type === 'number') {
        input = document.createElement('input');
        input.type = 'number';
        input.className = 'text_pole';
        Object.assign(input, { min: o.min ?? '', max: o.max ?? '', step: o.step ?? 'any', value: v ?? '' });
        input.onchange = () => set(o, input.value === '' ? undefined : Number(input.value));
        row.append(name, input);
    } else if (o.type === 'color') {
        input = document.createElement('input');
        input.type = 'color';
        input.value = String(v || '#000000');
        input.oninput = () => set(o, input.value);
        row.append(name, input);
    } else if (o.type === 'text') {
        input = document.createElement('input');
        input.type = 'text';
        input.className = 'text_pole';
        input.value = v ?? '';
        let t;
        input.oninput = () => { clearTimeout(t); t = setTimeout(() => set(o, input.value), 250); };
        row.append(name, input);
    } else return null;
    if (o.note) {
        const n = document.createElement('small');
        n.className = 'dnt-note';
        n.textContent = o.note;
        row.append(n);
    }
    return row;
}

export default async function start({ family, store }) {
    const fams = await json(new URL('themes/themes.json', ROOT));
    const fam = fams.find(f => f.family === family);
    if (!fam?.module) throw Error(`没有叫 ${family} 的主题（或它没有自带脚本）`);
    const tag = `[${family}·酒馆助手脚本]`;
    const options = fam.options || [];
    const opt = key => options.find(o => optKey(o) === key);
    const saved = () => store.get() || {};
    const names = new Set([...(fam.themes || []).map(t => t.name), ...(fam.retired || []).map(t => t.name)]);
    const root = document.documentElement;

    // ---- 选项写成 CSS 变量和 <html data-*>（伴侣装着时它自己写，这里不写）
    const styleEl = document.createElement('style');
    styleEl.id = 'dnt_opts';
    let attrsSet = [];
    function applyOpts(on) {
        const s = saved();
        const uc = s[UC_KEY];
        const css = on ? optionCss(options, s) + (uc?.css?.trim() && !uc.off ? `\n/* ==== 我的补充 CSS ==== */\n${uc.css}\n` : '') : '';
        if (css) { if (!styleEl.isConnected) document.body.append(styleEl); if (styleEl.textContent !== css) styleEl.textContent = css; }
        else styleEl.remove();
        const want = {};
        if (on) for (const o of options) {
            if (!o.attr) continue;
            const v = optionValue(o, s);
            if (v !== undefined && v !== null && v !== '' && v !== optionValue(o, {})) want[o.attr.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v);
        }
        for (const k of attrsSet) if (!(k in want)) delete root.dataset[k];
        for (const [k, v] of Object.entries(want)) if (root.dataset[k] !== v) root.dataset[k] = v;
        attrsSet = Object.keys(want);
        // 昼夜：伴侣不在时才管 dn-day / dn-night（主题 CSS 在没有这两个类时跟随系统）
        const dn = on ? s[DN_KEY] : 'auto';
        root.classList.toggle('dn-day', dn === 'day');
        root.classList.toggle('dn-night', dn === 'night');
    }

    const api = {
        get: key => { const o = opt(key); return o ? optionValue(o, saved()) : undefined; },
        option: key => opt(key),
        set: (key, v) => {
            const d = { ...saved() };
            if (v === undefined) delete d[key]; else d[key] = v;
            store.set(d);
            applyOpts(!!cleanup);
        },
        dayNight: cmd => {
            if (companion()) { ctx()?.executeSlashCommandsWithOptions?.(`/daynight ${cmd || 'toggle'}`); return; }
            const cur = saved()[DN_KEY] || 'auto';
            const isNight = cur === 'night' || (cur === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
            const next = cmd === 'day' || cmd === 'night' ? cmd : (isNight ? 'day' : 'night');
            api.set(DN_KEY, next);
        },
        standalone: true,
    };

    // 现在该不该开：返回不开的原因，该开返回空串
    const blocked = () => {
        if (companion()) return '主题伴侣装着，由伴侣载入';
        if (!names.has(ctx()?.powerUserSettings?.theme)) return `当前主题不是「${family}」`;
        return '';
    };

    const ucStale = uc => !!(uc?.css?.trim() && isVer(uc.ver) && isVer(fam.version) && newer(fam.version, uc.ver));
    let cleanup = null, loading = null, stopped = false, why = null;
    const url = new URL(fam.module, ROOT);
    url.searchParams.set('v', `${fam.version || ''}-${Date.now() / 36e5 | 0}`);   // 一小时内用缓存
    async function sync() {
        if (stopped || loading) return;
        const reason = blocked();
        if (reason !== why) { why = reason; if (reason) console.info(tag, '不载入：', reason); }
        if (!reason === !!cleanup) return;
        if (cleanup) {
            const c = cleanup; cleanup = null;
            try { c(); } catch (e) { console.warn(tag, '卸载失败', e); }
            applyOpts(false);
            return;
        }
        applyOpts(true);   // 先写选项再载脚本（脚本开头会量版面）
        loading = import(url.href).then(mod => {
            if (stopped || blocked()) { applyOpts(false); return; }
            const r = mod.default(api);
            if (r == null) { applyOpts(false); why = '页面还没准备好，稍后再试'; return; }   // 主题脚本找不到酒馆的元素：下一轮再试
            cleanup = typeof r === 'function' ? r : r?.cleanup || (() => {});
            console.info(tag, '已载入');
            const uc = saved()[UC_KEY];
            if (uc?.css?.trim() && !uc.off && ucStale(uc) && uc.noticed !== fam.version) {
                api.set(UC_KEY, { ...uc, noticed: fam.version });
                window.toastr?.info(`你的「补充 CSS」写于 ${uc.ver}，「${family}」已更新到 ${fam.version}。版面要是错位，先在魔杖 →「${family}设置」里把它暂时停用试试`, family, { timeOut: 15000 });
            }
        }).catch(e => {
            console.error(tag, '载入失败', e);
            applyOpts(false);
            why = `载入失败（${e.message || e}）`;
            window.toastr?.error(`「${family}」的脚本载入失败：${e.message || e}`);
            stopped = true;
        }).finally(() => { loading = null; });
    }

    // ---- 设置小窗：魔杖菜单一项「<系列>设置」
    function openSettings() {
        const c = ctx();
        const box = document.createElement('div');
        box.className = 'dnt-set';
        const style = document.createElement('style');
        style.textContent = SET_CSS;
        box.append(style);
        const reason = cleanup ? '' : why || blocked();
        if (reason) {
            const p = document.createElement('div');
            p.className = 'dnt-why';
            p.textContent = `现在没在用：${reason}`;
            box.append(p);
        }
        const get = o => optionValue(o, saved());
        const set = (o, v) => api.set(optKey(o), v);
        for (const o of options) {
            if (o.hidden) continue;
            if (o.type === 'head') {
                const h = document.createElement('h3');
                h.textContent = o.label;
                box.append(h);
                continue;
            }
            const row = optionRow(o, get, set);
            if (row) box.append(row);
        }
        // 昼夜：主题声明了 --dn-support: 1 才列（要套着这套主题才量得到）
        if (getComputedStyle(root).getPropertyValue('--dn-support').trim() === '1') {
            const h = document.createElement('h3');
            h.textContent = '昼夜';
            box.append(h);
            const dn = { type: 'select', key: DN_KEY, label: '白天 / 夜晚', choices: DN_CHOICES, default: 'auto', note: '跟随系统：手机或电脑是深色模式时就是夜晚' };
            if (companion()) dn.note = '装了主题伴侣，昼夜在伴侣里切，这里的不生效';
            box.append(optionRow(dn, o => optionValue(o, saved()), set));
        }
        // 我的补充 CSS
        {
            const h = document.createElement('h3');
            h.textContent = '我的补充 CSS';
            const n = document.createElement('div');
            n.className = 'dnt-note';
            n.textContent = `接在「${family}」后面生效，存在这个脚本的设置里：重新导入、更新主题都不会冲掉。主题以后改了结构，这段可能对不上，要自己调。`;
            const warn = document.createElement('div');
            warn.className = 'dnt-warn';
            const paintWarn = () => { const uc = saved()[UC_KEY]; warn.textContent = ucStale(uc) ? `这段写于 ${uc.ver}，主题现在是 ${fam.version}。版面错位的话，先勾「暂时停用」对比一下。` : ''; };
            paintWarn();
            const ta = document.createElement('textarea');
            ta.className = 'text_pole dnt-uc';
            ta.spellcheck = false;
            ta.rows = 8;
            ta.placeholder = '/* 例：手机上把发送键改圆 */\n#send_but { border-radius: 999px; }';
            ta.value = saved()[UC_KEY]?.css ?? '';
            let timer;
            ta.oninput = () => {
                clearTimeout(timer);
                timer = setTimeout(() => {
                    const uc = saved()[UC_KEY];
                    api.set(UC_KEY, !ta.value.trim() && !uc?.off ? undefined : { ...uc, css: ta.value, ver: fam.version });
                    paintWarn();
                }, 400);
            };
            const off = optionRow({ type: 'toggle', key: UC_KEY, label: '暂时停用', default: false }, () => !!saved()[UC_KEY]?.off,
                (_, v) => { const uc = saved()[UC_KEY] || {}; api.set(UC_KEY, { ...uc, css: uc.css ?? ta.value, ver: uc.ver ?? fam.version, off: v }); });
            box.append(h, n, warn, ta, off);
        }
        const foot = document.createElement('div');
        foot.className = 'dnt-foot';
        foot.textContent = `改了马上存。要关掉：在「酒馆助手 → 脚本库」里关掉「主题 · ${family}」。`;
        box.append(foot);
        if (c?.callGenericPopup) c.callGenericPopup(box, c.POPUP_TYPE.TEXT, '', { okButton: '好了', allowVerticalScrolling: true });
    }
    const menuItem = document.createElement('div');
    menuItem.id = 'dnt_settings_menu';
    menuItem.className = 'list-group-item flex-container flexGap5 interactable';
    menuItem.tabIndex = 0;
    menuItem.title = `${family}设置`;
    menuItem.innerHTML = '<div class="fa-solid fa-pen-nib extensionsMenuExtensionButton"></div><span></span>';
    menuItem.querySelector('span').textContent = `${family}设置`;
    menuItem.addEventListener('click', openSettings);
    menuItem.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSettings(); } });
    // 没有选项的主题（如正在播放）不加菜单：点开只有一行空话。主题支持昼夜的话还是加（没伴侣时在这里切），套上主题才量得到，所以轮询时再看
    const hasOpts = options.some(o => !o.hidden && o.type !== 'head' && optKey(o));
    const addMenu = () => {
        if (menuItem.isConnected) return;
        if (hasOpts || (names.has(ctx()?.powerUserSettings?.theme) && getComputedStyle(root).getPropertyValue('--dn-support').trim() === '1')) document.getElementById('extensionsMenu')?.append(menuItem);
    };
    addMenu();

    // 第一次装上时提示一次（记在 localStorage）
    try {
        const k = `dnt_hello_${family}`;
        if (!localStorage.getItem(k)) {
            localStorage.setItem(k, '1');
            const using = names.has(ctx()?.powerUserSettings?.theme);
            setTimeout(() => window.toastr?.info(
                using ? (hasOpts ? `调选项：点输入框左边的魔杖 →「${family}设置」` : `套着「${family}」时自动工作，换成别的主题时自动卸下`)
                    : `还要导入主题「${family}」的 JSON 并选上它，脚本才会开始工作。${hasOpts ? `选项在魔杖菜单 →「${family}设置」` : ''}`,
                `「${family}」的脚本装好了`, { timeOut: 10000 }), 1500);
        }
    } catch { /* 存不了就算了 */ }

    await sync();
    await loading;
    addMenu();
    const timer = setInterval(() => { if (!document.hidden) { sync(); addMenu(); } }, 2000);

    return () => {
        stopped = true;
        clearInterval(timer);
        menuItem.remove();
        const c = cleanup; cleanup = null;
        try { c?.(); } catch (e) { console.warn(tag, '卸载失败', e); }
        applyOpts(false);
    };
}
