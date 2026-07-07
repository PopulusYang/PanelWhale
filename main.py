#!/usr/bin/env python3
"""DeepSeek API Usage Monitor — cross-platform panel / tray indicator.

Linux:   GNOME Shell Extension (native panel indicator) or
         AppIndicator3 + GTK (fallback for non-GNOME desktops)
Windows: System-tray icon showing balance as text

Usage:
    python3 main.py                  # Auto-detect best UI mode
    python3 main.py --backend-only   # Run without UI (for GNOME Shell Extension)
    python3 main.py --appindicator   # Force AppIndicator3 mode (legacy)

See config.yaml for details.
"""

import os
import sys
import signal
import argparse
import logging
import time
import threading
from datetime import datetime

# Ensure the package is importable when run directly
_PKG_DIR = os.path.dirname(os.path.abspath(__file__))
if _PKG_DIR not in sys.path:
    sys.path.insert(0, _PKG_DIR)

from monitor.config import load_config, get_data_root
from monitor.api import DeepSeekAPI, APIError
from monitor.store import BalanceStore
from monitor.status_bridge import write_status, write_simple_status
from monitor.usage_api import UsageAPI

log = logging.getLogger("panelwhale")


def _run_backend_only(config, api, store, usage_api) -> None:
    """Run without any UI indicator — backend polling + status.json bridge.

    This is the mode used when the GNOME Shell Extension provides the UI.
    The Python process only polls the DeepSeek API and writes status files
    for the extension to read.

    Uses GLib.MainLoop (no GTK dependency) for timers and signal handling.
    """
    import gi
    gi.require_version("GLib", "2.0")
    from gi.repository import GLib

    loop = GLib.MainLoop()
    state = {
        "shutting_down": False,
        "last_balance": None,
        "last_alert": None,
        "balance_poll_in_flight": False,
        "usage_poll_in_flight": False,
    }

    # Write PID file so the extension can send signals for refresh
    _pid_file = os.path.join(get_data_root(), "daemon.pid")

    def _write_pid() -> None:
        try:
            os.makedirs(get_data_root(), exist_ok=True)
            with open(_pid_file, "w") as f:
                f.write(str(os.getpid()))
        except OSError:
            pass

    def _remove_pid() -> None:
        try:
            if os.path.isfile(_pid_file):
                os.remove(_pid_file)
        except OSError:
            pass

    _write_pid()

    # ---- Polling callbacks ----
    # The GLib timer callbacks themselves return immediately after
    # dispatching the real work to a daemon thread.  This keeps the
    # GLib main loop responsive even when the API is slow to respond.

    def poll_balance() -> bool:
        """Periodic balance poll — returns True to keep the timer alive."""
        if state["shutting_down"]:
            return False
        if state["balance_poll_in_flight"]:
            log.debug("Skipping balance poll — previous poll still in flight")
            return True
        state["balance_poll_in_flight"] = True
        threading.Thread(target=_do_poll_balance, daemon=True).start()
        return True

    def _do_poll_balance() -> None:
        """Background worker: fetch balance and write status files."""
        try:
            if state["shutting_down"]:
                return
            balance = api.get_balance()
            store.add(balance)

            total = balance.total_balance
            if total > config.alert_threshold_yellow:
                alert_state = "normal"
            elif total > config.alert_threshold_red:
                alert_state = "warning"
            else:
                alert_state = "danger"

            write_status(
                total_balance=total,
                granted_balance=balance.granted_balance,
                topped_up_balance=balance.topped_up_balance,
                currency=balance.currency,
                symbol=balance.symbol,
                is_available=balance.is_available,
                alert_state=alert_state,
                today_consumption=store.today_consumption(),
                consumption_5m=store.consumption_since(5),
                consumption_30m=store.consumption_since(30),
                consumption_3h=store.consumption_since(180),
                latest_update=store.latest_update_time(),
                usage_data=state.get("usage_bridge"),
            )
            write_simple_status(f"{balance.symbol}{total:.2f}", alert_state)

            # Alert notification via stdout
            if alert_state != state["last_alert"] and alert_state in ("warning", "danger"):
                sym = balance.symbol
                if alert_state == "danger":
                    log.warning("BALANCE CRITICAL: %s%.2f remaining", sym, total)
                else:
                    log.warning("BALANCE LOW: %s%.2f remaining", sym, total)
            state["last_alert"] = alert_state
            state["last_balance"] = total

        except APIError as e:
            log.warning("Backend poll failed: %s", e)
            write_simple_status("No Connection", "error")
        finally:
            state["balance_poll_in_flight"] = False

    def poll_usage() -> bool:
        """Periodic usage-data poll — dispatches to a thread."""
        if state["shutting_down"] or usage_api is None:
            return False
        if state["usage_poll_in_flight"]:
            log.debug("Skipping usage poll — previous poll still in flight")
            return True
        state["usage_poll_in_flight"] = True
        threading.Thread(target=_do_poll_usage, daemon=True).start()
        return True

    def _do_poll_usage() -> None:
        """Background worker: fetch usage data and re-write status."""
        from monitor.usage_api import UsageAPIError
        from monitor.usage_cache import save_usage, load_usage

        try:
            try:
                if state["shutting_down"]:
                    return
                now = datetime.now()
                usage = usage_api.get_monthly_usage(now.month, now.year)
                save_usage(usage)
                # Build usage bridge data
                usage_bridge = {
                    "total_cost": usage.total_cost,
                    "models": {},
                }
                for key, m in usage.models.items():
                    usage_bridge["models"][key] = {
                        "display_name": m.display_name,
                        "total_tokens": m.total_tokens,
                        "cache_hit_rate": round(m.cache_hit_rate, 4),
                        "total_cost": round(m.total_cost, 6),
                    }
                state["usage_bridge"] = usage_bridge
            except UsageAPIError as e:
                log.warning("Backend usage poll failed: %s", e)
                cached = load_usage()
                if cached:
                    usage_bridge = {
                        "total_cost": cached.total_cost,
                        "models": {},
                    }
                    for key, m in cached.models.items():
                        usage_bridge["models"][key] = {
                            "display_name": m.display_name,
                            "total_tokens": m.total_tokens,
                            "cache_hit_rate": round(m.cache_hit_rate, 4),
                            "total_cost": round(m.total_cost, 6),
                        }
                    state["usage_bridge"] = usage_bridge

            # Trigger a status re-write so the extension sees the latest usage
            _rewrite_status()
        finally:
            state["usage_poll_in_flight"] = False

    def _rewrite_status() -> None:
        """Re-write status.json with the latest cached data (usage, etc.)."""
        rec = store.current()
        if rec is None:
            return
        total = rec.total
        if total > config.alert_threshold_yellow:
            alert_state = "normal"
        elif total > config.alert_threshold_red:
            alert_state = "warning"
        else:
            alert_state = "danger"
        try:
            sym = balance_sym = "¥"
            from monitor.currency import load_currency_symbol
            sym = load_currency_symbol()
            balance_sym = sym
        except Exception:
            pass
        write_status(
            total_balance=total,
            granted_balance=rec.granted,
            topped_up_balance=rec.topped_up,
            currency="CNY",
            symbol=balance_sym,
            is_available=True,
            alert_state=alert_state,
            today_consumption=store.today_consumption(),
            consumption_5m=store.consumption_since(5),
            consumption_30m=store.consumption_since(30),
            consumption_3h=store.consumption_since(180),
            latest_update=store.latest_update_time(),
            usage_data=state.get("usage_bridge"),
        )

    # ---- Shutdown ----

    def shutdown(*_args) -> bool:
        """Graceful shutdown handler for signals."""
        if state["shutting_down"]:
            return False
        state["shutting_down"] = True
        log.info("Shutting down backend — flushing session log …")
        try:
            balance = api.get_balance()
            store.end_session(balance)
        except Exception as e:
            log.warning("Final poll failed during shutdown: %s", e)
            store.flush()
        _remove_pid()
        loop.quit()
        return False

    # Install signal handlers (GLibUnix is preferred on newer GLib, but
    # GLib.unix_signal_add is compatible with older versions)
    try:
        from gi.repository import GLibUnix
        GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, shutdown)
        GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, signal.SIGINT, shutdown)
    except (ImportError, ValueError):
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, shutdown)
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGINT, shutdown)

    # ---- Start ----

    # Initial poll: dispatch immediately (in background) so the status
    # files are populated without blocking the main loop.
    poll_balance()
    balance_timer = GLib.timeout_add_seconds(
        config.poll_interval_seconds, poll_balance
    )

    usage_timer = 0
    if usage_api is not None:
        poll_usage()  # immediate (background)
        usage_timer = GLib.timeout_add_seconds(
            config.usage_poll_interval_seconds, poll_usage
        )

    log.info(
        "Backend-only mode active — GNOME Shell Extension provides the UI "
        "(balance every %ds, usage every %ds)",
        config.poll_interval_seconds,
        config.usage_poll_interval_seconds,
    )

    try:
        loop.run()
    finally:
        if balance_timer:
            GLib.source_remove(balance_timer)
        if usage_timer:
            GLib.source_remove(usage_timer)
        log.info("Backend stopped.")


def _is_gnome_session() -> bool:
    """Return True if we are running under a GNOME Shell session."""
    desktop = os.environ.get("XDG_CURRENT_DESKTOP", "").lower()
    session = os.environ.get("GDMSESSION", "").lower()
    return "gnome" in desktop or "gnome" in session


def _gnome_extension_installed() -> bool:
    """Check if the PanelWhale GNOME Shell Extension is installed."""
    ext_dir = os.path.expanduser(
        "~/.local/share/gnome-shell/extensions/panelwhale@stephenzhang"
    )
    return os.path.isdir(ext_dir) and os.path.isfile(
        os.path.join(ext_dir, "metadata.json")
    )


def main():
    parser = argparse.ArgumentParser(
        description="PanelWhale — DeepSeek API Balance Monitor"
    )
    parser.add_argument(
        "--backend-only",
        action="store_true",
        help="Run only the backend polling (no GUI) — for GNOME Shell Extension",
    )
    parser.add_argument(
        "--appindicator",
        action="store_true",
        help="Force AppIndicator3 mode even on GNOME",
    )
    parser.add_argument(
        "--debug",
        action="store_true",
        help="Enable debug-level logging",
    )
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.DEBUG if args.debug else logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
    )

    config = load_config()

    if not config.api_key:
        log.error(
            "No API key configured.  Set it in config.yaml or the "
            "DEEPSEEK_API_KEY environment variable."
        )
        sys.exit(1)

    api = DeepSeekAPI(config.api_key)
    store = BalanceStore()

    # Usage API is optional — only create if a token is configured
    if config.usage_token:
        usage_api = UsageAPI(config.usage_token)
        log.info("Usage token configured — usage data will be available")
    else:
        usage_api = None
        log.info("No usage token configured — usage data will not be available")

    # Scan today's logs, create new session log
    store.start_session()
    log.info(
        "Session started — today_from_logs=¥%.2f", store.today_from_logs
    )

    # ---- Dispatch ----

    # Platform-specific default
    if sys.platform == "win32":
        from monitor.windows_tray import WindowsTrayIndicator
        indicator = WindowsTrayIndicator(config, api, store, usage_api=usage_api)
        log.info("Running Windows system-tray indicator")
        indicator.run()
        return

    # Linux: decide which mode
    if args.backend_only:
        # Explicit --backend-only
        _run_backend_only(config, api, store, usage_api)
    elif args.appindicator:
        # Explicit --appindicator (force legacy mode)
        import gi
        gi.require_version("Gtk", "3.0")
        from gi.repository import Gtk
        from monitor.indicator import BalanceIndicator
        BalanceIndicator(config, api, store, usage_api=usage_api)
        log.info("Running AppIndicator panel indicator (forced)")
        Gtk.main()
    elif _is_gnome_session() and _gnome_extension_installed():
        # GNOME Shell Extension provides the UI — backend-only polling
        log.info("GNOME session with extension — running in backend-only mode")
        _run_backend_only(config, api, store, usage_api)
    else:
        # Fall back to AppIndicator3 (GNOME without extension, or non-GNOME)
        import gi
        gi.require_version("Gtk", "3.0")
        from gi.repository import Gtk
        from monitor.indicator import BalanceIndicator
        BalanceIndicator(config, api, store, usage_api=usage_api)
        if _is_gnome_session():
            log.info(
                "GNOME session detected but extension not installed — "
                "falling back to AppIndicator3"
            )
        else:
            log.info("Running AppIndicator panel indicator")
        Gtk.main()


if __name__ == "__main__":
    main()
