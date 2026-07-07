"""Shared currency helpers for PanelWhale.

Provides a single source of truth for ISO-currency-code → symbol mapping
and a persistent currency cache (so the report generator / settings window
can pick up the correct symbol without re-fetching from the API).
"""

import os
from monitor.config import get_data_root

# ISO 4217 currency code → human-readable symbol
CURRENCY_MAP = {
    "CNY": "¥",
    "USD": "$",
    "EUR": "€",
    "GBP": "£",
    "JPY": "¥",
}

_CURRENCY_FILE = os.path.join(get_data_root(), "currency")


def save_currency(currency_code: str) -> None:
    """Write the currency code to a tiny cache file."""
    try:
        os.makedirs(get_data_root(), exist_ok=True)
        with open(_CURRENCY_FILE, "w") as f:
            f.write(currency_code.strip() or "CNY")
    except OSError:
        pass


def load_currency_symbol() -> str:
    """Read the cached currency code and return its symbol.  Defaults to ¥."""
    try:
        with open(_CURRENCY_FILE, "r") as f:
            code = f.read().strip()
        return CURRENCY_MAP.get(code, code)
    except FileNotFoundError:
        return "¥"


