"""JSON bridge: writes the current indicator state to a file read by the
GNOME Shell Extension frontend.

The file is written to ``~/.local/share/panelwhale/status.json`` so the
extension can display balance, consumption, and alert state without making
its own API calls.

Atomic writes (tmp + replace) ensure the extension never reads a
partially-written file.
"""

import os
import json
import logging
import threading
from datetime import datetime, timezone
from typing import Optional

from monitor.config import get_data_root

log = logging.getLogger(__name__)

_DATA_ROOT = get_data_root()
_STATUS_PATH = os.path.join(_DATA_ROOT, "status.json")
_LOCAL_TZ = datetime.now(timezone.utc).astimezone().tzinfo

# Serialise writes from concurrent threads (balance poll + usage poll)
_status_lock = threading.Lock()


def write_status(
    total_balance: float,
    granted_balance: float,
    topped_up_balance: float,
    currency: str,
    symbol: str,
    is_available: bool,
    alert_state: str,
    today_consumption: float,
    consumption_5m: Optional[float],
    consumption_30m: Optional[float],
    consumption_3h: Optional[float],
    latest_update: Optional[str],
    usage_data: Optional[dict] = None,
) -> None:
    """Write the current status snapshot to the JSON bridge file.

    Parameters
    ----------
    total_balance, granted_balance, topped_up_balance : float
        Current balance breakdown from DeepSeek API.
    currency : str
        ISO currency code, e.g. ``"CNY"``.
    symbol : str
        Human-readable symbol, e.g. ``"¥"``.
    is_available : bool
        Whether the API reported the balance as available.
    alert_state : str
        One of ``"normal"``, ``"warning"``, ``"danger"``, or ``"error"``.
    today_consumption : float
        Total consumption today (all sessions).
    consumption_5m, consumption_30m, consumption_3h : float or None
        Consumption in the last N minutes (best-effort).
    latest_update : str or None
        Formatted timestamp of the last successful poll.
    usage_data : dict or None
        Optional monthly usage snapshot from UsageAPI.
    """
    with _status_lock:
        os.makedirs(_DATA_ROOT, exist_ok=True)

        data = {
            "balance": {
                "total": round(total_balance, 6),
                "granted": round(granted_balance, 6),
                "topped_up": round(topped_up_balance, 6),
                "currency": currency,
                "symbol": symbol,
            },
            "is_available": is_available,
            "alert_state": alert_state,
            "consumption": {
                "last_5m": round(consumption_5m, 6) if consumption_5m is not None else None,
                "last_30m": round(consumption_30m, 6) if consumption_30m is not None else None,
                "last_3h": round(consumption_3h, 6) if consumption_3h is not None else None,
                "today": round(today_consumption, 6),
            },
            "updated_at": latest_update or datetime.now(_LOCAL_TZ).strftime("%Y-%m-%d %H:%M:%S"),
            "usage": usage_data,
        }

        tmp = _STATUS_PATH + ".tmp"
        try:
            with open(tmp, "w") as f:
                json.dump(data, f, indent=2, ensure_ascii=False)
            os.replace(tmp, _STATUS_PATH)
            log.debug("Status bridge written: %s", _STATUS_PATH)
        except OSError as e:
            log.warning("Failed to write status bridge: %s", e)


def write_simple_status(balance_text: str, color: str) -> None:
    """Write a minimal status file with only the balance string and color.

    This is an optimization for the extension — it can read this tiny file
    more frequently (every 1-2 seconds) for UI updates while the full
    ``status.json`` is read less often for detailed data.
    """
    with _status_lock:
        simple_path = os.path.join(_DATA_ROOT, "status_simple.json")
        data = {
            "balance_text": balance_text,
            "color": color,  # "normal", "warning", "danger", "error", "loading"
        }
        tmp = simple_path + ".tmp"
        try:
            with open(tmp, "w") as f:
                json.dump(data, f, ensure_ascii=False)
            os.replace(tmp, simple_path)
        except OSError:
            pass  # best-effort, main status.json is the source of truth
