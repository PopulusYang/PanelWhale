#!/usr/bin/env bash
#
# dev-preview.sh — PanelWhale GNOME 扩展实时预览开发脚本
#
# 用法:
#   ./dev-preview.sh css       只监听 CSS，热重载样式（不重启扩展）
#   ./dev-preview.sh js        只监听 JS，改完自动重启扩展
#   ./dev-preview.sh all       同时监听 CSS 和 JS
#   ./dev-preview.sh install  一次性设置软链接 + 编译 schema
#   ./dev-preview.sh log       查看扩展日志
#
# 依赖: entr (pacman -S entr)

set -euo pipefail

EXT_DIR="$(cd "$(dirname "$0")/extension" && pwd)"
EXT_UUID="panelwhale@populusyang"
EXT_INSTALL_DIR="${HOME}/.local/share/gnome-shell/extensions/${EXT_UUID}"
SCHEMA_DIR="${EXT_DIR}/schemas"

# 颜色
GREEN='\033[0;32m'
CYAN='\033[0;36m'
YELLOW='\033[1;33m'
NC='\033[0m'

log()  { echo -e "${GREEN}[dev]${NC} $*"; }
warn() { echo -e "${YELLOW}[warn]${NC} $*"; }

# ── 一次性安装 ──────────────────────────────────────────────

do_install() {
    log "创建软链接: ${EXT_DIR} -> ${EXT_INSTALL_DIR}"
    mkdir -p "$(dirname "$EXT_INSTALL_DIR")"
    rm -rf "$EXT_INSTALL_DIR"
    ln -sf "$EXT_DIR" "$EXT_INSTALL_DIR"

    log "编译 GSettings schema..."
    glib-compile-schemas "$SCHEMA_DIR"

    log "启用扩展..."
    gnome-extensions enable "$EXT_UUID" 2>/dev/null || true

    log "安装完成。现在可以用 ./dev-preview.sh all 开始开发。"
}

# ── CSS 热重载（不重启扩展） ─────────────────────────────────

reload_css() {
    gdbus call --session \
        --dest org.gnome.Shell \
        --object-path /org/gnome/Shell \
        --method org.gnome.Shell.Eval \
        "const St=imports.gi.St;const tc=St.ThemeContext.get_for_stage(global.stage);const t=tc.get_theme();t.unload_stylesheet(global.get_file_for_path('${EXT_DIR}/stylesheet.css'));t.load_stylesheet(global.get_file_for_path('${EXT_DIR}/stylesheet.css'));'ok'" \
        &>/dev/null
    echo "CSS reloaded at $(date +%H:%M:%S)"
}

watch_css() {
    if ! command -v entr &>/dev/null; then
        warn "需要安装 entr: sudo pacman -S entr"
        exit 1
    fi
    log "监听 CSS 变化（热重载，不重启扩展）..."
    echo "${EXT_DIR}/stylesheet.css" | entr -s "$0 _reload_css_hook"
}

# ── JS 完整重载（重启扩展） ─────────────────────────────────

reload_extension() {
    gnome-extensions disable "$EXT_UUID" 2>/dev/null
    sleep 0.3
    gnome-extensions enable "$EXT_UUID" 2>/dev/null
    echo "Extension reloaded at $(date +%H:%M:%S)"
}

watch_js() {
    if ! command -v entr &>/dev/null; then
        warn "需要安装 entr: sudo pacman -S entr"
        exit 1
    fi
    log "监听 JS 变化（重启扩展）..."
    echo "${EXT_DIR}/extension.js" | entr -s "$0 _reload_ext_hook"
}

# ── 同时监听 CSS + JS ───────────────────────────────────────

watch_all() {
    if ! command -v entr &>/dev/null; then
        warn "需要安装 entr: sudo pacman -S entr"
        exit 1
    fi
    log "监听 CSS（热重载）+ JS（重启扩展）..."
    log "按 Ctrl+C 退出"
    echo "${EXT_DIR}/stylesheet.css" | entr -s "$0 _reload_css_hook" &
    echo "${EXT_DIR}/extension.js" | entr -s "$0 _reload_ext_hook" &
    wait
}

# ── 查看日志 ────────────────────────────────────────────────

do_log() {
    journalctl -f -o cat /usr/bin/gnome-shell | grep --color=auto -i "panelwhale\|${EXT_UUID}"
}

# ── 入口 ────────────────────────────────────────────────────

case "${1:-}" in
    css)
        watch_css
        ;;
    js)
        watch_js
        ;;
    all)
        watch_all
        ;;
    install)
        do_install
        ;;
    log)
        do_log
        ;;
    _reload_css_hook)
        reload_css
        ;;
    _reload_ext_hook)
        reload_extension
        ;;
    *)
        echo "用法: $0 {css|js|all|install|log}"
        echo ""
        echo "  css      监听 CSS 变化，热重载样式（不重启扩展，<0.1s）"
        echo "  js       监听 JS 变化，自动重启扩展"
        echo "  all      同时监听 CSS 和 JS"
        echo "  install  一次性设置软链接 + 编译 schema"
        echo "  log      实时查看扩展日志"
        echo ""
        echo "  首次使用: 先运行 '$0 install'，再运行 '$0 all'"
        exit 1
        ;;
esac
