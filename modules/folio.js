/*
 * Folio 的小脚本：主题伴侣在用这套主题时载入，换走主题时清理
 * 只做一件事：顶栏右上角加「主题设置」按钮（模版的 Control panel），点了打开伴侣的主题设置
 * 样子全在主题 CSS 的 #fo_cp 里
 */
export default function folio() {
    const holder = document.getElementById('top-settings-holder');
    if (!holder) return null;
    const btn = document.createElement('div');
    btn.id = 'fo_cp';
    btn.className = 'interactable';
    btn.tabIndex = 0;
    btn.title = '主题设置（配色、扉页……）';
    btn.textContent = '主题设置';
    const open = () => document.getElementById('dn_menu_options')?.click();
    btn.addEventListener('click', open);
    btn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    holder.append(btn);
    return () => btn.remove();
}
