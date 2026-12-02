"""Historical long-option quote selection and fills. No provider or broker calls."""
from __future__ import annotations

import csv
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from math import isfinite
from pathlib import Path


@dataclass(frozen=True)
class OptionQuote:
    timestamp: datetime
    underlying_symbol: str
    contract_id: str
    kind: str
    strike: float
    expiry: date
    bid: float
    ask: float
    multiplier: float


@dataclass(frozen=True)
class OptionSettings:
    minimum_dte: int = 7
    maximum_dte: int = 45
    strike_selection: str = "ATM"
    maximum_spread: float = 1.0
    maximum_premium_risk: float = 50.0
    quantity: int = 1
    fee_per_contract_side: float = 0.0
    slippage_per_side: float = 0.0
    maximum_quote_age_seconds: int = 3600
    exit_cutoff_days: int = 1

    def validate(self) -> None:
        numeric = (self.minimum_dte, self.maximum_dte, self.maximum_spread, self.maximum_premium_risk,
                   self.quantity, self.fee_per_contract_side, self.slippage_per_side,
                   self.maximum_quote_age_seconds, self.exit_cutoff_days)
        if any(not isfinite(number) for number in numeric) or self.minimum_dte < 0 or self.maximum_dte < self.minimum_dte or self.strike_selection not in {"ATM", "OTM", "ITM"} or self.maximum_spread < 0 or self.maximum_premium_risk <= 0 or self.quantity < 1 or self.fee_per_contract_side < 0 or self.slippage_per_side < 0 or self.maximum_quote_age_seconds <= 0 or self.exit_cutoff_days < 0 or self.exit_cutoff_days >= self.maximum_dte:
            raise ValueError("Invalid options selection, cost, or expiry settings")


def read_options_chain(path: Path) -> list[OptionQuote]:
    required = {"quote_timestamp", "underlying_symbol", "contract_id", "call_put", "strike", "expiry", "bid", "ask", "contract_multiplier"}
    quotes: list[OptionQuote] = []
    with path.open(newline="", encoding="utf-8-sig") as stream:
        reader = csv.DictReader(stream)
        if not reader.fieldnames or not required.issubset(reader.fieldnames):
            raise ValueError(f"{path}: expected columns {', '.join(sorted(required))}")
        for line, row in enumerate(reader, start=2):
            try:
                timestamp = datetime.fromisoformat(row["quote_timestamp"].replace("Z", "+00:00"))
                expiry = date.fromisoformat(row["expiry"])
                quote = OptionQuote(timestamp, row["underlying_symbol"].strip(), row["contract_id"].strip(), row["call_put"].strip().upper(), float(row["strike"]), expiry, float(row["bid"]), float(row["ask"]), float(row["contract_multiplier"]))
            except (TypeError, ValueError, AttributeError) as error:
                raise ValueError(f"{path}:{line}: invalid options quote") from error
            if timestamp.tzinfo is None or timestamp.utcoffset() is None or not quote.underlying_symbol or not quote.contract_id or quote.kind not in {"CALL", "PUT"} or not all(isfinite(value) for value in (quote.strike, quote.bid, quote.ask, quote.multiplier)) or quote.strike <= 0 or quote.bid < 0 or quote.ask <= 0 or quote.ask < quote.bid or quote.multiplier <= 0:
                raise ValueError(f"{path}:{line}: invalid options quote")
            quotes.append(quote)
    return sorted(quotes, key=lambda quote: quote.timestamp)


def expiry_cutoff(quote: OptionQuote, settings: OptionSettings) -> datetime:
    return datetime.combine(quote.expiry, datetime.max.time(), timezone.utc) - timedelta(days=settings.exit_cutoff_days)


def select_contract(quotes: list[OptionQuote], decision_time: datetime, symbol: str, direction: str, underlying_price: float, settings: OptionSettings) -> tuple[OptionQuote | None, str]:
    """Inspect only quotes known at the closed-candle decision time."""
    settings.validate()
    kind = "CALL" if direction == "BUY" else "PUT"
    latest: dict[str, OptionQuote] = {}
    for quote in quotes:
        if quote.timestamp > decision_time:
            break
        if quote.underlying_symbol == symbol and quote.kind == kind:
            latest[quote.contract_id] = quote
    candidates = []
    stale = False
    inside_cutoff = False
    excessive_spread = False
    excessive_risk = False
    for quote in latest.values():
        age = (decision_time - quote.timestamp).total_seconds()
        if age > settings.maximum_quote_age_seconds:
            stale = True
            continue
        dte = (quote.expiry - decision_time.date()).days
        if not settings.minimum_dte <= dte <= settings.maximum_dte or decision_time >= expiry_cutoff(quote, settings):
            inside_cutoff = True
            continue
        if quote.ask - quote.bid > settings.maximum_spread:
            excessive_spread = True
            continue
        if settings.strike_selection == "OTM" and not (quote.strike >= underlying_price if kind == "CALL" else quote.strike <= underlying_price):
            continue
        if settings.strike_selection == "ITM" and not (quote.strike <= underlying_price if kind == "CALL" else quote.strike >= underlying_price):
            continue
        premium_risk = (quote.ask + settings.slippage_per_side) * quote.multiplier * settings.quantity + settings.fee_per_contract_side * settings.quantity * 2
        if premium_risk > settings.maximum_premium_risk:
            excessive_risk = True
            continue
        candidates.append(quote)
    if not candidates:
        if stale:
            return None, "Options quotes are stale for the configured maximum quote age"
        if inside_cutoff:
            return None, "Options contracts are outside the configured days-to-expiry range or inside the expiry cutoff"
        if excessive_spread:
            return None, "Options bid/ask spread exceeds the configured cap"
        if excessive_risk:
            return None, "Option premium plus fees exceeds the contract risk cap"
        return None, "Missing matching timestamped options bid/ask quotes at the decision time"
    return min(candidates, key=lambda quote: (abs(quote.strike - underlying_price), quote.expiry, quote.ask - quote.bid, quote.contract_id)), "Contract selected from decision-time quotes"


def next_contract_quote(quotes: list[OptionQuote], selected: OptionQuote, after: datetime, settings: OptionSettings) -> OptionQuote | None:
    cutoff = expiry_cutoff(selected, settings)
    return next((quote for quote in quotes if quote.contract_id == selected.contract_id and quote.underlying_symbol == selected.underlying_symbol and quote.timestamp > after and quote.timestamp <= after + timedelta(seconds=settings.maximum_quote_age_seconds) and quote.timestamp < cutoff and quote.kind == selected.kind and quote.strike == selected.strike and quote.expiry == selected.expiry and quote.multiplier == selected.multiplier and quote.ask - quote.bid <= settings.maximum_spread), None)
