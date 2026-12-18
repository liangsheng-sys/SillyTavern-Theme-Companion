// 头像取色 + 默认头像首字封面 · 正在播放主题和「酒馆年报」小部件共用（唯一一份）
// - themes/nowplaying/companion.js：--np-art（封面色）、专辑头 / 迷你播放器 / 资料库的封面
// - widgets/wrapped.js：年报卡的底色（角色头像的颜色）和封面
// 默认头像的颜色写成 var(--np-cover-1..8)：主题里在可改区，年报客串时 #np_wrap.npw-guest 上有一套默认值
//
// createArt({ onDefault }) → 一组带缓存的小工具；onDefault()：认出一个默认头像时调（主题用来重画）

export function createArt({ onDefault } = {}) {
    const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const avatarUrl = file => file ? `/characters/${encodeURIComponent(file)}` : '';
    const thumbUrl = file => file ? SillyTavern.getContext().getThumbnailUrl('avatar', file) : '';
    const nameOf = file => SillyTavern.getContext().characters.find(ch => ch.avatar === file)?.name || '';

    // ---------- 取色 ----------
    const colorCache = new Map();
    function pickColor(file) {
        if (!file) return Promise.resolve(null);
        if (colorCache.has(file)) return colorCache.get(file);
        const p = new Promise(resolve => {
            const img = new Image();
            img.onload = () => {
                try { resolve(dominant(img)); } catch { resolve(null); }
            };
            img.onerror = () => resolve(null);
            img.src = thumbUrl(file);
        });
        colorCache.set(file, p);
        return p;
    }

    // ---------- 默认头像 ----------
    // 酒馆给没传头像的角色存一份默认图（黑剪影问号；新版灰紫底，旧版灰底），文件名是角色名，所以只能按样子认：
    // 缩成 12×18，黑剪影的形状和默认图一样（九成以上的格子对得上）、底色几乎没颜色，就算默认头像。
    // 认出来的按名字从 --np-cover-1..8 里固定分一种颜色，封面写名字第一个字
    const genKnown = new Map();
    const genCache = new Map();
    let refPx;
    function isDefault(file) {
        if (!file) return Promise.resolve(false);
        if (genCache.has(file)) return genCache.get(file);
        refPx ??= loadImg('/img/ai4.png').then(shrink);
        const p = Promise.all([refPx, loadImg(thumbUrl(file)).then(shrink)])
            .then(([a, b]) => {
                const dark = (p, i) => Math.max(p[i], p[i + 1], p[i + 2]) < 60;
                let same = 0, n = 0, tint = 0;
                for (let i = 0; i < a.length; i += 4, n++) {
                    if (dark(a, i) === dark(b, i)) same++;
                    if (dark(a, i) || dark(b, i)) continue;
                    tint = Math.max(tint, Math.max(b[i], b[i + 1], b[i + 2]) - Math.min(b[i], b[i + 1], b[i + 2]));
                }
                return same / n > .9 && tint < 50;
            })
            .catch(() => false)
            .then(v => { genKnown.set(file, v); if (v) onDefault?.(); return v; });
        genCache.set(file, p);
        return p;
    }
    // 已经认出来是默认头像就 true；还没认过的先当真头像画，认完再重画
    const genSync = file => { if (!genKnown.has(file)) isDefault(file); return genKnown.get(file) === true; };
    // 封面：真头像是 <img>，默认头像是一块底色上写首字
    const coverHTML = (file, cls, url) => genSync(file)
        ? `<span class="np-gen ${cls}" style="--np-gen:${genColor(nameOf(file))}"><b>${esc(initial(nameOf(file)))}</b></span>`
        : `<img class="${cls}" src="${esc(url)}" alt="">`;

    // 给年报的 helpers：真头像取主色，默认头像按名字配色、画首字
    const helpers = {
        colorOf: file => isDefault(file).then(d => (d ? genColor(nameOf(file)) : pickColor(file))),
        cover: (file, large) => coverHTML(file, '', large ? avatarUrl(file) : thumbUrl(file)),
        art: file => (genSync(file) ? { initial: initial(nameOf(file)), color: genColor(nameOf(file)) } : null),
    };

    return { esc, avatarUrl, thumbUrl, nameOf, pickColor, isDefault, genSync, coverHTML, helpers };
}

// ---------- 默认头像用的小工具 ----------
function loadImg(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
    });
}

// 整张图拉伸成 12×18（默认图和缩略图都是 2:3）
function shrink(img) {
    const cv = document.createElement('canvas');
    cv.width = 12;
    cv.height = 18;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 12, 18);
    return g.getImageData(0, 0, 12, 18).data;
}

// 同一个名字永远分到同一种颜色
export function genColor(name) {
    let h = 5381;
    for (const ch of String(name)) h = (h * 33 + ch.codePointAt(0)) >>> 0;
    return `var(--np-cover-${h % 8 + 1})`;
}

// 名字的第一个字（跳过开头的括号、标点、表情）；英文大写
export function initial(name) {
    const s = String(name || '').replace(/^[\s\p{P}\p{S}]+/u, '');
    return ([...s][0] || '?').toUpperCase();
}

// ---------- 从头像里挑主色 ----------
// 按色相分 24 格，越鲜艳、越不黑不白的像素分量越重；挑最重的一格取平均色。
// 几乎没有彩色（黑白头像）就用整体平均色。最后压暗到白字对比度 ≥ 4.5。
function dominant(img) {
    const S = 48;
    const cv = document.createElement('canvas');
    cv.width = cv.height = S;
    const g = cv.getContext('2d', { willReadFrequently: true });
    const r0 = Math.min(img.naturalWidth, img.naturalHeight);
    g.drawImage(img, (img.naturalWidth - r0) / 2, 0, r0, r0, 0, 0, S, S);
    const px = g.getImageData(0, 0, S, S).data;
    const bins = Array.from({ length: 24 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
    let ar = 0, ag = 0, ab = 0, an = 0;
    for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] < 128) continue;
        const r = px[i], gg = px[i + 1], b = px[i + 2];
        ar += r; ag += gg; ab += b; an++;
        const [h, s, l] = hsl(r, gg, b);
        const w = s * s * Math.max(0, 1 - Math.abs(l - .5) * 1.8);
        if (w <= 0) continue;
        const bin = bins[Math.floor(h * 24) % 24];
        bin.w += w; bin.r += r * w; bin.g += gg * w; bin.b += b * w;
    }
    if (!an) return null;
    const best = bins.reduce((a, b) => (b.w > a.w ? b : a));
    const vivid = best.w > an * 0.005;
    const rgb = vivid ? [best.r / best.w, best.g / best.w, best.b / best.w] : [ar / an, ag / an, ab / an];
    let [h, s, l] = hsl(...rgb);
    // 压暗时饱和度也跟着掉，彩色头像先把饱和度托住，免得发灰
    s = vivid ? Math.min(Math.max(s, .45), .72) : Math.min(s, .2);
    l = Math.min(l, .5);
    // 压暗到白字够看（对比度 ≥ 4.5，再多留一点余量给渐变的亮处）
    let out = fromHsl(h, s, l);
    while (contrastWhite(out) < 5 && l > .05) {
        l -= .02;
        out = fromHsl(h, s, l);
    }
    return `rgb(${out.map(Math.round).join(' ')})`;
}

function hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    if (mx === mn) return [0, 0, l];
    const d = mx - mn;
    const s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
    let h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h / 6, s, l];
}

function fromHsl(h, s, l) {
    const f = n => {
        const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l);
        return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
    };
    return [f(0), f(8), f(4)];
}

function contrastWhite(rgb) {
    const lin = c => { c /= 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; };
    const L = .2126 * lin(rgb[0]) + .7152 * lin(rgb[1]) + .0722 * lin(rgb[2]);
    return 1.05 / (L + .05);
}
