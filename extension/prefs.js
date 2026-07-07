/**
 * PanelWhale — Extension Preferences
 *
 * GNOME Shell 45+ extension preferences window.
 * Provides extension-specific settings (poll interval, animation toggle,
 * usage display) and a launcher for the full Python settings window.
 */

import Gtk from 'gi://Gtk';
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class PanelWhalePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window._settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: 'PanelWhale',
            icon_name: 'utilities-system-monitor-symbolic',
        });

        // ---- Extension Settings group ----
        const extGroup = new Adw.PreferencesGroup({
            title: 'Display',
            description: 'Extension display settings',
        });

        // Poll interval
        const pollRow = new Adw.SpinRow({
            title: 'Status update interval',
            subtitle: 'How often to check for balance updates (seconds)',
            adjustment: new Gtk.Adjustment({
                lower: 1,
                upper: 30,
                step_increment: 1,
            }),
            value: this.getSettings().get_int('poll-interval'),
        });
        this.getSettings().bind(
            'poll-interval', pollRow, 'value', Gio.SettingsBindFlags.DEFAULT
        );
        extGroup.add(pollRow);

        // Animation toggle
        const animRow = new Adw.SwitchRow({
            title: 'Balance change animations',
            subtitle: 'Pulse effect and smooth color transitions when balance changes',
        });
        this.getSettings().bind(
            'animation-enabled', animRow, 'active', Gio.SettingsBindFlags.DEFAULT
        );
        extGroup.add(animRow);

        // Usage display
        const usageRow = new Adw.SwitchRow({
            title: 'Show usage data in menu',
            subtitle: 'Display monthly usage statistics (requires Usage Token)',
        });
        this.getSettings().bind(
            'show-usage', usageRow, 'active', Gio.SettingsBindFlags.DEFAULT
        );
        extGroup.add(usageRow);

        page.add(extGroup);

        // ---- API Configuration group (launcher) ----
        const apiGroup = new Adw.PreferencesGroup({
            title: 'API Configuration',
            description: 'API key, usage token, polling intervals, and alert thresholds',
        });

        // Description
        const descRow = new Adw.ActionRow({
            title: 'Core settings',
            subtitle: 'API key, usage token, polling intervals, and alert thresholds are managed by the PanelWhale settings window.',
        });
        apiGroup.add(descRow);

        // Open Settings button
        const btnRow = new Adw.ActionRow({});
        const openBtn = new Gtk.Button({
            label: 'Open Settings Window',
            css_classes: ['suggested-action', 'pill'],
            halign: Gtk.Align.CENTER,
            margin_top: 8,
            margin_bottom: 8,
        });
        openBtn.connect('clicked', () => {
            try {
                GLib.spawn_command_line_async(
                    "/bin/sh -c 'cd /opt/panelwhale && /usr/bin/python3 -m monitor.settings'"
                );
            } catch (e) {
                logError(e, 'PanelWhale: Failed to open settings');
            }
        });
        btnRow.add_suffix(openBtn);
        btnRow.activatable_widget = openBtn;
        apiGroup.add(btnRow);

        // Tip
        const tipRow = new Adw.ActionRow({
            subtitle: '💡 Tip: Changes take effect on the next balance check. Use "Refresh" from the panel menu to apply immediately.',
        });
        apiGroup.add(tipRow);

        page.add(apiGroup);

        window.add(page);
    }
}
