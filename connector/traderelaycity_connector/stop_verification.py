"""Verify stops and read deal sides through MetaTrader's separate Python bridge.

This module never submits or modifies an order. A different terminal or account
can answer the Python bridge, so identity must match the MCP snapshot exactly.
"""
from __future__ import annotations

from decimal import Decimal


def _matches_account(mt5, account: dict) -> bool:
    info = mt5.account_info()
    return (info is not None and str(info.login) == str(account.get("login"))
            and info.server == account.get("server") and info.company == account.get("broker")
            and info.currency == account.get("currency")
            and info.trade_mode == (mt5.ACCOUNT_TRADE_MODE_DEMO if account.get("environment") == "DEMO" else mt5.ACCOUNT_TRADE_MODE_REAL))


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
        if not mt5_module.initialize(timeout=5000) or not _matches_account(mt5_module, account):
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


def read_broker_entry_count(account: dict, order_tickets: set[int], mt5_module=None) -> int | None:
    """Classify the orders in the MCP history window using MT5 deal entry types."""
    if account.get("environment") != "DEMO":
        return None
    if mt5_module is None:
        try:
            import MetaTrader5 as mt5_module
        except ImportError:
            return None
    try:
        if not mt5_module.initialize(timeout=5000) or not _matches_account(mt5_module, account):
            return None
        entries = 0
        for ticket in order_tickets:
            deals = mt5_module.history_deals_get(ticket=ticket)
            if not deals or any(deal.order != ticket for deal in deals):
                return None
            trade_deals = [deal for deal in deals if deal.type in (mt5_module.DEAL_TYPE_BUY, mt5_module.DEAL_TYPE_SELL)]
            entry_types = (mt5_module.DEAL_ENTRY_IN, mt5_module.DEAL_ENTRY_INOUT)
            exit_types = (mt5_module.DEAL_ENTRY_OUT, mt5_module.DEAL_ENTRY_OUT_BY)
            if any(deal.entry not in entry_types + exit_types for deal in trade_deals):
                return None
            entries += any(deal.entry in entry_types for deal in trade_deals)
        return entries if _matches_account(mt5_module, account) else None
    except Exception:
        return None
    finally:
        try:
            mt5_module.shutdown()
        except Exception:
            pass
