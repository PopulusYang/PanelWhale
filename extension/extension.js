/**
 * PanelWhale — DeepSeek API Balance Monitor
 *
 * GNOME Shell Extension that displays your DeepSeek API balance in the top
 * panel with animated transitions and a detailed popup menu.
 *
 * Requires the PanelWhale Python backend daemon to be running (it writes
 * status.json, which this extension reads every few seconds).
 */

import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const STATUS_FILE = GLib.get_home_dir() + '/.local/share/panelwhale/status.json';

const ALERT_COLORS = {
    normal:  '#ffffff',
    warning: '#ff9800',
    danger:  '#e53935',
    error:   '#9e9e9e',
};

const ALERT_ICONS = {
    normal:  '',
    warning: '🟡 ',  // 🟡
    danger:  '🔴 ',  // 🔴
    error:   '⚠️ ',  // ⚠️
};

const SPINNER_FRAMES = [
    '⠋', '⠙', '⠹', '⠸',
    '⠼', '⠴', '⠦', '⠧',
];

// ---------------------------------------------------------------------------
// PanelWhaleIndicator — the panel button
// ---------------------------------------------------------------------------

const PanelWhaleIndicator = GObject.registerClass(
class PanelWhaleIndicator extends PanelMenu.Button {
    _init(settings, extPath) {
        super._init(0.0, 'PanelWhale');

        this._settings = settings;
        this._extPath = extPath || '';
        this._lastBalance = -1;
        this._lastAlert = 'normal';
        this._lastStatus = null;
        this._initialized = false;
        this._destroying = false;
        this._spinnerIdx = 0;
        this._balanceTimerId = 0;
        this._spinnerTimerId = 0;
        this._timeoutSourceId = 0;

        // ---- Build panel UI ----
        this._box = new St.BoxLayout({
            style_class: 'panelwhale-box',
            reactive: true,
            track_hover: true,
        });

        // DeepSeek icon next to balance (PNG loaded from extension directory)
        this._icon = new St.Icon({
            icon_name: 'utilities-system-monitor-symbolic',
            style_class: 'system-status-icon panelwhale-icon',
            fallback_icon_name: 'dialog-information-symbolic',
        });
        if (this._extPath) {
            let pngPath = this._extPath + '/deepseek-color.png';
            let pngFile = Gio.File.new_for_path(pngPath);
            if (pngFile.query_exists(null)) {
                this._icon = new St.Icon({
                    gicon: Gio.FileIcon.new(pngFile),
                    style_class: 'system-status-icon panelwhale-icon',
                });
            }
        }
        this._box.add_child(this._icon);

        // Balance label
        this._label = new St.Label({
            text: '⚠️ Loading...',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'panelwhale-label',
        });
        this._box.add_child(this._label);

        this.add_child(this._box);

        // ---- Build menu ----
        this._buildMenu();

        // ---- Start polling ----
        this._startPolling();
    }

    // -----------------------------------------------------------------------
    // Menu construction
    // -----------------------------------------------------------------------

    _buildMenu() {
        // --- Balance section ---
        this._menuTotal = this._addInfoItem('Total Balance: ---');
        this._menuTopped = this._addInfoItem('  Topped-up: ---');
        this._menuGranted = this._addInfoItem('  Granted: ---');
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // --- Consumption section ---
        this._menu5m = this._addInfoItem('Last 5 min:  ---');
        this._menu30m = this._addInfoItem('Last 30 min: ---');
        this._menu3h = this._addInfoItem('Last 3 hr:   ---');
        this._menuToday = this._addInfoItem('Today:       ---');
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // --- Usage section (hidden by default, shown when usage data exists) ---
        this._menuUsageHeader = this._addInfoItem('Usage This Month');
        this._menuUsageTotal = this._addInfoItem('  Total Cost: ---');
        this._menuUsageFlash = this._addInfoItem('  Flash: ---');
        this._menuUsagePro = this._addInfoItem('  Pro: ---');
        this._menuUsageSep = new PopupMenu.PopupSeparatorMenuItem();
        this.menu.addMenuItem(this._menuUsageSep);

        // Hide usage section initially
        this._menuUsageHeader.actor.hide();
        this._menuUsageTotal.actor.hide();
        this._menuUsageFlash.actor.hide();
        this._menuUsagePro.actor.hide();
        this._menuUsageSep.actor.hide();

        // --- Update time ---
        this._menuUpdated = this._addInfoItem('Last update: ---');
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // --- Action items ---
        this._chargeItem = new PopupMenu.PopupMenuItem('Charge');
        this._chargeItem.connect('activate', () => this._openUrl('https://platform.deepseek.com/top_up'));
        this._chargeItem.actor.hide();
        this.menu.addMenuItem(this._chargeItem);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        let refreshItem = new PopupMenu.PopupMenuItem('Refresh');
        refreshItem.connect('activate', () => this._requestRefresh());
        this.menu.addMenuItem(refreshItem);

        let settingsItem = new PopupMenu.PopupMenuItem('Settings');
        settingsItem.connect('activate', () => {
            try {
                let [ok, pid] = GLib.spawn_async(
                    '/opt/panelwhale',
                    ['/usr/bin/python3', '-m', 'monitor.settings'],
                    null,
                    GLib.SpawnFlags.SEARCH_PATH | GLib.SpawnFlags.DO_NOT_REAP_CHILD,
                    null
                );
                if (ok) {
                    GLib.child_watch_add(GLib.PRIORITY_DEFAULT, pid, () => {});
                }
            } catch (e) {
                log(`[PanelWhale] Failed to open settings: ${e.message}`);
            }
        });
        this.menu.addMenuItem(settingsItem);

        let panelItem = new PopupMenu.PopupMenuItem('Open Control Panel');
        panelItem.connect('activate', () => this._openPanel());
        this.menu.addMenuItem(panelItem);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        let quitItem = new PopupMenu.PopupMenuItem('Quit');
        quitItem.connect('activate', () => this._quitDaemon());
        this.menu.addMenuItem(quitItem);
    }

    _addInfoItem(label) {
        let item = new PopupMenu.PopupMenuItem(label);
        item.setSensitive(false);
        this.menu.addMenuItem(item);
        return item;
    }

    // -----------------------------------------------------------------------
    // Polling
    // -----------------------------------------------------------------------

    _startPolling() {
        // Read immediately
        this._poll();

        // Then read periodically
        let interval = this._settings.get_int('poll-interval');
        this._timeoutSourceId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            interval,
            () => {
                this._poll();
                return GLib.SOURCE_CONTINUE;
            }
        );

        // Also listen for settings changes
        this._settingsChangeId = this._settings.connect(
            'changed::poll-interval',
            () => this._restartPolling()
        );
    }

    _restartPolling() {
        if (this._timeoutSourceId) {
            GLib.source_remove(this._timeoutSourceId);
            this._timeoutSourceId = 0;
        }
        this._startPolling();
    }

    _poll() {
        let file = Gio.File.new_for_path(STATUS_FILE);

        if (!file.query_exists(null)) {
            // Show "Waiting..." if the backend hasn't started yet
            if (!this._initialized) {
                this._showLoading();
            }
            // Don't show error on first few polls — daemon might be starting
            return;
        }

        // Use async I/O to avoid blocking the GNOME Shell compositor.
        // The callback fires on the main thread once the read completes.
        file.load_contents_async(null, (src, res) => {
            try {
                let [ok, contents] = src.load_contents_finish(res);
                if (!ok || this._destroying) return;

                let decoder = new TextDecoder('utf-8');
                let data = JSON.parse(decoder.decode(contents));
                this._updateUI(data);
            } catch (e) {
                log(`[PanelWhale] Error reading status: ${e.message}`);
            }
        });
    }

    // -----------------------------------------------------------------------
    // UI Update
    // -----------------------------------------------------------------------

    _updateUI(data) {
        // Record that we got data
        if (!this._initialized && data.balance) {
            this._initialized = true;
            this._stopSpinner();
            this._fadeIn();
        }

        let sym = data.balance?.symbol || '¥';  // ¥
        let balance = data.balance;
        let consumption = data.consumption || {};
        let alert = data.alert_state || 'normal';

        // --- Update panel label ---
        if (balance) {
            let total = balance.total;
            let icon = ALERT_ICONS[alert] || '';
            let text = `${icon}${sym}${total.toFixed(2)}`;
            this._setLabel(text);

            // Detect balance change for animation
            if (this._lastBalance >= 0 && Math.abs(total - this._lastBalance) > 0.001) {
                this._animateBalanceChange();
            }
            this._lastBalance = total;
        }

        // --- Animate alert transition ---
        if (alert !== this._lastAlert) {
            this._animateAlertTransition(alert);
            this._checkAlert(alert, balance, sym);
            this._lastAlert = alert;
        }

        // --- Update menu items ---
        if (balance) {
            this._menuTotal.label.text = `Total Balance: ${sym}${balance.total.toFixed(2)}`;
            this._menuTopped.label.text = `  Topped-up: ${sym}${balance.topped_up.toFixed(2)}`;
            this._menuGranted.label.text = `  Granted: ${sym}${balance.granted.toFixed(2)}`;
        }

        let c = consumption;
        this._menu5m.label.text = `Last 5 min:  ${c.last_5m != null ? sym + c.last_5m.toFixed(2) : '---'}`;
        this._menu30m.label.text = `Last 30 min: ${c.last_30m != null ? sym + c.last_30m.toFixed(2) : '---'}`;
        this._menu3h.label.text = `Last 3 hr:   ${c.last_3h != null ? sym + c.last_3h.toFixed(2) : '---'}`;
        this._menuToday.label.text = `Today:       ${sym}${c.today.toFixed(2)}`;

        if (data.updated_at) {
            this._menuUpdated.label.text = `Last update: ${data.updated_at}`;
        }

        // --- Charge button visibility ---
        // Show when balance is low (in warning or danger zone)
        // We check the alert state; thresholds are handled by the Python backend
        if (alert === 'warning' || alert === 'danger') {
            this._chargeItem.actor.show();
        } else {
            this._chargeItem.actor.hide();
        }

        // --- Usage section ---
        if (data.usage && this._settings.get_boolean('show-usage')) {
            this._updateUsageMenu(data.usage, sym);
        } else {
            this._menuUsageHeader.actor.hide();
            this._menuUsageTotal.actor.hide();
            this._menuUsageFlash.actor.hide();
            this._menuUsagePro.actor.hide();
            this._menuUsageSep.actor.hide();
        }
    }

    _updateUsageMenu(usage, sym) {
        this._menuUsageHeader.actor.show();
        this._menuUsageTotal.actor.show();
        this._menuUsageFlash.actor.show();
        this._menuUsagePro.actor.show();
        this._menuUsageSep.actor.show();

        this._menuUsageTotal.label.text =
            `  Total Cost: ${sym}${usage.total_cost.toFixed(2)}`;

        // Flash model
        let flash = usage.models?.flash;
        if (flash) {
            let tokensK = flash.total_tokens / 1000;
            let hitPct = (flash.cache_hit_rate * 100).toFixed(0);
            this._menuUsageFlash.label.text =
                `  ${flash.display_name}: ${tokensK.toFixed(0)}K tokens ` +
                `(${hitPct}% cache hit) - ${sym}${flash.total_cost.toFixed(2)}`;
            this._menuUsageFlash.actor.show();
        } else {
            this._menuUsageFlash.label.text = '  Flash: no data';
        }

        // Pro model
        let pro = usage.models?.pro;
        if (pro) {
            let tokensK = pro.total_tokens / 1000;
            let hitPct = (pro.cache_hit_rate * 100).toFixed(0);
            this._menuUsagePro.label.text =
                `  ${pro.display_name}: ${tokensK.toFixed(0)}K tokens ` +
                `(${hitPct}% cache hit) - ${sym}${pro.total_cost.toFixed(2)}`;
            this._menuUsagePro.actor.show();
        } else {
            this._menuUsagePro.label.text = '  Pro: no data';
        }
    }

    _setLabel(text) {
        this._label.text = text;
    }

    // -----------------------------------------------------------------------
    // Animations
    // -----------------------------------------------------------------------

    _animateBalanceChange() {
        if (!this._settings.get_boolean('animation-enabled'))
            return;

        // Guard against stale callbacks after destroy()
        if (this._destroying)
            return;

        // Gentle whale swimming animation — three smooth phases:
        //   1. Float up a little while tilting right  (ease-out: coast to peak)
        //   2. Sway down to the opposite side while tilting left
        //      (ease-in-out: smooth pendulum reversal)
        //   3. Drift back to centre  (ease-out: settle gently)
        // Total duration: ~1 second.
        //
        // Use set_pivot_point() (Clutter.Actor C API) to set the rotation
        // centre to the icon's own centre, so the whale sways naturally.
        this._icon.set_pivot_point(0.5, 0.5);

        this._icon.ease({
            translation_y: -6,
            rotation_angle_z: 6,
            duration: 300,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (this._destroying)
                    return;
                this._icon.ease({
                    translation_y: 6,
                    rotation_angle_z: -6,
                    duration: 350,
                    mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
                    onComplete: () => {
                        if (this._destroying)
                            return;
                        this._icon.ease({
                            translation_y: 0,
                            rotation_angle_z: 0,
                            duration: 350,
                            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                        });
                    },
                });
            },
        });
    }

    _animateAlertTransition(newAlert) {
        if (!this._settings.get_boolean('animation-enabled'))
            return;

        let color = ALERT_COLORS[newAlert] || ALERT_COLORS.normal;

        this._label.save_easing_state();
        this._label.set_easing_duration(600);
        this._label.set_easing_mode(Clutter.AnimationMode.EASE_OUT_EXPO);
        this._label.style = `color: ${color};`;
        this._label.restore_easing_state();
    }

    _fadeIn() {
        if (this._destroying)
            return;
        this._box.opacity = 0;
        this._box.ease({
            opacity: 255,
            duration: 800,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // -----------------------------------------------------------------------
    // Loading spinner
    // -----------------------------------------------------------------------

    _showLoading() {
        if (this._spinnerTimerId)
            return;  // already spinning

        this._spinnerTimerId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            120,
            () => {
                this._spinnerIdx = (this._spinnerIdx + 1) % SPINNER_FRAMES.length;
                this._label.text = '⚠️ ' + SPINNER_FRAMES[this._spinnerIdx] + ' Loading...';
                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    _stopSpinner() {
        if (this._spinnerTimerId) {
            GLib.source_remove(this._spinnerTimerId);
            this._spinnerTimerId = 0;
        }
    }

    // -----------------------------------------------------------------------
    // Notifications
    // -----------------------------------------------------------------------

    _checkAlert(alert, balance, sym) {
        if (!balance) return;

        if (alert === 'danger' && this._lastAlert !== 'danger') {
            this._showNotification(
                'Balance Critical',
                `Only ${sym}${balance.total.toFixed(2)} remaining.\nTop up immediately.`
            );
        } else if (alert === 'warning' && this._lastAlert === 'normal') {
            this._showNotification(
                'Balance Low',
                `${sym}${balance.total.toFixed(2)} remaining.\nConsider topping up soon.`
            );
        }
    }

    _showNotification(title, body) {
        try {
            let source = new MessageTray.Source('PanelWhale', 'utilities-system-monitor-symbolic');
            Main.messageTray.add(source);
            let notification = new MessageTray.Notification(source, title, body);
            notification.setTransient(true);
            notification.setUrgency(
                title.includes('Critical')
                    ? MessageTray.Urgency.CRITICAL
                    : MessageTray.Urgency.NORMAL
            );
            source.showNotification(notification);
            // Auto-remove source after notification is dismissed
            notification.connect('destroy', () => {
                Main.messageTray.remove(source);
            });
        } catch (e) {
            log(`[PanelWhale] Notification failed: ${e.message}`);
        }
    }

    // -----------------------------------------------------------------------
    // Actions
    // -----------------------------------------------------------------------

    _requestRefresh() {
        // Refresh: send SIGUSR1 to the Python backend (if running),
        // which triggers an immediate API poll. If the PID file is
        // missing (e.g. backend died), try restarting the service.
        try {
            let pidPath = GLib.get_home_dir() + '/.local/share/panelwhale/daemon.pid';
            let [ok, pidStr] = GLib.file_get_contents(pidPath);
            if (ok) {
                let pid = parseInt(new TextDecoder().decode(pidStr).trim(), 10);
                if (pid > 0) {
                    // Send SIGUSR1 to trigger immediate poll
                    GLib.spawn_command_line_async(
                        `kill -USR1 ${pid}`
                    );
                    // Also try reading the status file immediately
                    this._poll();
                    return;
                }
            }
            // PID file missing or invalid — try restarting the service
            log('[PanelWhale] PID file missing, attempting to restart backend...');
            GLib.spawn_command_line_async(
                'systemctl --user restart panelwhale.service'
            );
        } catch (e) {
            log(`[PanelWhale] Refresh failed: ${e.message}`);
            // Fallback: try restarting the backend service
            try {
                GLib.spawn_command_line_async(
                    'systemctl --user restart panelwhale.service'
                );
            } catch (e2) {
                log(`[PanelWhale] Restart also failed: ${e2.message}`);
            }
        }
        // Still try to poll — maybe the file was updated
        this._poll();
    }

    _openPanel() {
        // Always regenerate the panel so it has fresh balance + usage data.
        // _generateAndOpenPanel() spawns Python which writes panel.html and
        // opens it via xdg-open.
        this._generateAndOpenPanel();
    }

    _generateAndOpenPanel() {
        try {
            let [ok, pid] = GLib.spawn_async(
                '/opt/panelwhale',
                ['/usr/bin/python3', '-c',
                 'from monitor.panel import generate_control_panel; ' +
                 'from monitor.config import load_config; ' +
                 'from monitor.api import DeepSeekAPI; ' +
                 'from monitor.usage_api import UsageAPI; ' +
                 'from monitor.store import BalanceStore; ' +
                 'import os; ' +
                 'cfg = load_config(); ' +
                 'api = DeepSeekAPI(cfg.api_key); ' +
                 'usage_api = UsageAPI(cfg.usage_token) if cfg.usage_token else None; ' +
                 'store = BalanceStore(); ' +
                 'store.start_session(); ' +
                 'path = generate_control_panel(cfg, api, usage_api, store); ' +
                 'import subprocess; ' +
                 'subprocess.Popen(["xdg-open", path])'],
                null,
                GLib.SpawnFlags.SEARCH_PATH | GLib.SpawnFlags.DO_NOT_REAP_CHILD,
                null
            );
            if (ok) {
                GLib.child_watch_add(GLib.PRIORITY_DEFAULT, pid, () => {});
            }
        } catch (e) {
            log(`[PanelWhale] Panel generation failed: ${e.message}`);
        }
    }

    _quitDaemon() {
        try {
            // Stop the service if running, also remove PID file
            GLib.spawn_command_line_async('systemctl --user stop panelwhale.service');
            try {
                let pidPath = GLib.get_home_dir() + '/.local/share/panelwhale/daemon.pid';
                let file = Gio.File.new_for_path(pidPath);
                if (file.query_exists(null)) {
                    file.delete(null);
                }
            } catch (e2) {
                // PID cleanup is best-effort
            }
        } catch (e) {
            log(`[PanelWhale] Quit failed: ${e.message}`);
        }
    }

    _openUrl(url) {
        try {
            Gio.AppInfo.launch_default_for_uri(url, null);
        } catch (e) {
            log(`[PanelWhale] Failed to open URL: ${e.message}`);
        }
    }

    // -----------------------------------------------------------------------
    // Cleanup
    // -----------------------------------------------------------------------

    destroy() {
        // Signal callbacks to bail out before touching freed actors
        this._destroying = true;

        this._stopSpinner();

        // Cancel all ongoing Clutter transitions so no onComplete
        // callbacks fire after the actors are destroyed.
        if (this._icon)
            this._icon.remove_all_transitions();
        if (this._label)
            this._label.remove_all_transitions();

        if (this._timeoutSourceId) {
            GLib.source_remove(this._timeoutSourceId);
            this._timeoutSourceId = 0;
        }

        if (this._settingsChangeId) {
            this._settings.disconnect(this._settingsChangeId);
            this._settingsChangeId = 0;
        }

        super.destroy();
    }
});

// ---------------------------------------------------------------------------
// Extension entry points
// ---------------------------------------------------------------------------

export default class PanelWhaleExtension extends Extension {
    enable() {
        this._indicator = new PanelWhaleIndicator(this.getSettings(), this.path);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');
        GLib.spawn_command_line_async('systemctl --user enable --now panelwhale.service');
        log('[PanelWhale] Extension enabled');
    }

    disable() {
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
        GLib.spawn_command_line_async('systemctl --user disable --now panelwhale.service');
        log('[PanelWhale] Extension disabled');
    }
}
