"""Read a broker position's stop through MetaTrader's separate Python bridge.

This module never submits or modifies an order. A different terminal or account
can answer the Python bridge, so identity must match the MCP snapshot exactly.
"""
from __future__ import annotations

from decimal import Decimal


def verify_position_stop(account: dict, position_ids: set[str], symbol: str, side: str,
                         requested_stop: Decimal, mt5_module=None) -> bool:
    if account.get("environment") not in {"DEMO", "LIVE"} or not position_ids or not symbol or side not in {"BUY", "SELL"} or not requested_stop.is_finite():
        return False
    if mt5_module is None:
        try:
            import MetaTrader5 as mt5_module
        except ImportError:
            return False
    try:
        if not mt5_module.initialize(timeout=5000):
            return False
        info = mt5_module.account_info()
        if info is None or (str(info.login) != str(account.get("login"))
                            or info.server != account.get("server")
                            or info.company != account.get("broker")
                            or info.currency != account.get("currency")
                            or info.trade_mode != (mt5_module.ACCOUNT_TRADE_MODE_DEMO if account.get("environment") == "DEMO" else mt5_module.ACCOUNT_TRADE_MODE_REAL)):
            return False
        positions = mt5_module.positions_get()
        if positions is None:
            return False
        matches = [position for position in positions
                   if str(position.identifier) in position_ids
                   and position.symbol == symbol
                   and position.type == (mt5_module.POSITION_TYPE_BUY if side == "BUY" else mt5_module.POSITION_TYPE_SELL)]
        if len(matches) != 1:
            return False
        stop = Decimal(str(matches[0].sl))
        return stop.is_finite() and stop > 0 and abs(stop - requested_stop) <= Decimal("0.00001")
    except Exception:
        return False
    finally:
        try:
            mt5_module.shutdown()
        except Exception:
            pass
