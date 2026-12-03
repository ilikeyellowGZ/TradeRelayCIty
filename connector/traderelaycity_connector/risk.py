"""Deterministic pre-trade risk checks. This module calculates permission only; it submits no orders."""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, ROUND_DOWN

D = Decimal
LIVE_ENTRY_EXECUTION_ENABLED = False

@dataclass(frozen=True)
class AccountRisk:
    environment: str
    currency: str
    equity: Decimal
    day_start_equity: Decimal
    peak_equity: Decimal
    open_risk: Decimal
    pending_risk: Decimal
    open_positions: int
    entries_today: int
    snapshot_age_seconds: Decimal

@dataclass(frozen=True)
class ContractSpec:
    symbol: str
    account_currency: str
    tick_size: Decimal
    tick_value_account_currency: Decimal
    volume_min: Decimal
    volume_max: Decimal
    volume_step: Decimal
    minimum_stop_distance: Decimal
    freeze_distance: Decimal
    margin_per_lot: Decimal

@dataclass(frozen=True)
class Candidate:
    symbol: str
    side: str
    entry: Decimal
    stop: Decimal
    requested_volume: Decimal
    spread: Decimal
    expected_slippage: Decimal
    available_margin: Decimal
    ai_approved: bool
    deterministic_candidate: bool
    account_bound: bool
    broker_stop_protection: bool
    market_session_open: bool

@dataclass(frozen=True)
class RiskLimits:
    entries_enabled: bool = False
    allowed_symbols: tuple[str, ...] = ("EURUSD",)
    maximum_risk_per_trade_fraction: Decimal = D("0.005")
    maximum_risk_amount: Decimal | None = None
    maximum_total_risk_fraction: Decimal = D("0.02")
    maximum_daily_loss_fraction: Decimal = D("0.02")
    maximum_drawdown_fraction: Decimal = D("0.10")
    maximum_volume: Decimal = D("1.00")
    maximum_positions: int = 3
    maximum_entries_per_day: int = 5
    maximum_spread: Decimal = D("0.00030")
    maximum_expected_slippage: Decimal = D("0.00020")
    maximum_market_data_age_seconds: Decimal = D("5")

@dataclass(frozen=True)
class RiskDecision:
    allowed: bool
    volume: Decimal | None
    risk_amount: Decimal | None
    reasons: tuple[str, ...]


def live_limits_from_policy(policy: dict) -> RiskLimits:
    """Convert a fresh, account-bound server policy into local risk ceilings."""
    controls = policy.get("controls") if isinstance(policy, dict) else None
    readiness = policy.get("readiness") if isinstance(policy, dict) else None
    if not isinstance(controls, dict) or not isinstance(readiness, dict) or readiness.get("entryEnabled") is not True or controls.get("enabled") is not True or controls.get("paused") is not False:
        raise ValueError("LIVE account is not enabled and ready")
    ceilings = (("maxRiskBps", 50), ("maxDailyLossBps", 200), ("maxDrawdownBps", 1000), ("maxRiskAmountCents", 100_000_000))
    for name, ceiling in ceilings:
        value = controls.get(name)
        if type(value) is not int or not 1 <= value <= ceiling:
            raise ValueError("LIVE risk policy is invalid")
    return RiskLimits(
        entries_enabled=True,
        maximum_risk_per_trade_fraction=D(controls["maxRiskBps"]) / D(10_000),
        maximum_risk_amount=D(controls["maxRiskAmountCents"]) / D(100),
        maximum_daily_loss_fraction=D(controls["maxDailyLossBps"]) / D(10_000),
        maximum_drawdown_fraction=D(controls["maxDrawdownBps"]) / D(10_000),
        maximum_positions=1,
        maximum_entries_per_day=1,
    )


def evaluate_simulated_premium_risk(premium_paid: Decimal, fees: Decimal, quantity: int, account: AccountRisk, limits: RiskLimits, maximum_premium_risk: Decimal) -> RiskDecision:
    """Apply account exposure limits to a fully paid, long options position."""
    reasons: list[str] = []
    values = (premium_paid, fees, account.equity, account.day_start_equity, account.peak_equity,
              account.open_risk, account.pending_risk, maximum_premium_risk)
    if any(not value.is_finite() for value in values) or premium_paid <= 0 or fees < 0 or quantity < 1 or maximum_premium_risk <= 0:
        return RiskDecision(False, None, None, ("premium, fee, quantity, account, or risk limit is invalid",))
    if account.environment != "SIMULATED": reasons.append("options research requires a simulated account")
    if account.equity <= 0 or account.day_start_equity <= 0 or account.peak_equity <= 0: reasons.append("equity baseline is invalid")
    if account.open_risk < 0 or account.pending_risk < 0: reasons.append("open or pending risk is invalid")
    if account.day_start_equity > 0 and (account.day_start_equity - account.equity) / account.day_start_equity >= limits.maximum_daily_loss_fraction: reasons.append("daily loss limit reached")
    if account.peak_equity > 0 and (account.peak_equity - account.equity) / account.peak_equity >= limits.maximum_drawdown_fraction: reasons.append("drawdown limit reached")
    if account.open_positions >= limits.maximum_positions: reasons.append("maximum open positions reached")
    if account.entries_today >= limits.maximum_entries_per_day: reasons.append("maximum daily entries reached")
    amount = premium_paid * quantity + fees
    if amount > maximum_premium_risk: reasons.append("premium paid plus fees exceeds the configured maximum")
    if account.equity > 0 and amount > account.equity * limits.maximum_risk_per_trade_fraction: reasons.append("per-trade risk limit exceeded")
    if account.equity > 0 and amount + account.open_risk + account.pending_risk > account.equity * limits.maximum_total_risk_fraction: reasons.append("total risk limit exceeded")
    return RiskDecision(not reasons, Decimal(quantity) if not reasons else None, amount if not reasons else None, tuple(reasons))

def _floor_step(value: Decimal, step: Decimal) -> Decimal:
    return (value / step).to_integral_value(rounding=ROUND_DOWN) * step

def evaluate_candidate(candidate: Candidate, account: AccountRisk, contract: ContractSpec, limits: RiskLimits) -> RiskDecision:
    reasons: list[str] = []
    if any(isinstance(value, Decimal) and not value.is_finite() for source in (candidate, account, contract, limits) for value in vars(source).values()):
        return RiskDecision(False, None, None, ("market, account, contract, and limit values must be finite",))
    if not limits.entries_enabled: reasons.append("new entries are disabled")
    if account.environment not in {"DEMO", "LIVE", "SIMULATED"}: reasons.append("unknown account environment")
    if account.environment == "LIVE":
        if not LIVE_ENTRY_EXECUTION_ENABLED: reasons.append("live entry execution is disabled in this build")
        if limits.maximum_risk_amount is None: reasons.append("LIVE maximum risk amount is missing")
    if not candidate.account_bound: reasons.append("broker account binding is unconfirmed")
    if candidate.symbol != contract.symbol or candidate.symbol not in limits.allowed_symbols: reasons.append("exact broker symbol mapping is missing or not allowed")
    if contract.account_currency != account.currency: reasons.append("contract tick value is not in the account currency")
    if not candidate.deterministic_candidate: reasons.append("no confirmed deterministic setup")
    if not candidate.ai_approved: reasons.append("AI approval is absent")
    if not candidate.broker_stop_protection: reasons.append("required broker-side stop protection is unavailable")
    if not candidate.market_session_open: reasons.append("instrument session is closed or unknown")
    if account.snapshot_age_seconds < 0 or account.snapshot_age_seconds > limits.maximum_market_data_age_seconds: reasons.append("market/account snapshot is stale or future dated")
    if candidate.spread < 0 or candidate.spread > limits.maximum_spread: reasons.append("spread exceeds the configured limit")
    if candidate.expected_slippage < 0 or candidate.expected_slippage > limits.maximum_expected_slippage: reasons.append("expected slippage exceeds the configured limit")
    if account.equity <= 0 or account.day_start_equity <= 0 or account.peak_equity <= 0: reasons.append("equity baseline is missing or invalid")
    if account.open_risk < 0 or account.pending_risk < 0: reasons.append("open or pending risk is invalid")
    if limits.maximum_risk_amount is not None and limits.maximum_risk_amount <= 0: reasons.append("maximum risk amount must be positive")
    if account.equity > 0 and account.day_start_equity > 0 and (account.day_start_equity - account.equity) / account.day_start_equity >= limits.maximum_daily_loss_fraction:
        reasons.append("daily equity loss limit reached")
    if account.equity > 0 and account.peak_equity > 0 and (account.peak_equity - account.equity) / account.peak_equity >= limits.maximum_drawdown_fraction:
        reasons.append("account drawdown limit reached")
    if account.open_positions >= limits.maximum_positions: reasons.append("maximum open positions reached")
    if account.entries_today >= limits.maximum_entries_per_day: reasons.append("maximum daily entries reached")
    if candidate.side not in {"BUY", "SELL"}: reasons.append("unsupported order side")
    stop_distance = candidate.entry - candidate.stop if candidate.side == "BUY" else candidate.stop - candidate.entry
    if stop_distance <= 0: reasons.append("stop is on the wrong side of the entry or has zero distance")
    if contract.tick_size <= 0 or contract.tick_value_account_currency <= 0 or contract.volume_step <= 0:
        reasons.append("verified tick size, account-currency tick value, and volume step are required")
    if contract.volume_min <= 0 or contract.volume_max < contract.volume_min or contract.margin_per_lot < 0:
        reasons.append("broker volume or margin specification is invalid")
    if stop_distance > 0 and stop_distance < max(contract.minimum_stop_distance, contract.freeze_distance):
        reasons.append("stop violates broker stop/freeze distance")
    if reasons:
        return RiskDecision(False, None, None, tuple(reasons))

    risk_per_lot = ((stop_distance + candidate.expected_slippage) / contract.tick_size) * contract.tick_value_account_currency
    if risk_per_lot <= 0:
        return RiskDecision(False, None, None, ("computed risk per lot is invalid",))
    per_trade_budget = account.equity * limits.maximum_risk_per_trade_fraction
    if limits.maximum_risk_amount is not None:
        per_trade_budget = min(per_trade_budget, limits.maximum_risk_amount)
    total_budget = max(D("0"), account.equity * limits.maximum_total_risk_fraction - account.open_risk - account.pending_risk)
    margin_volume = candidate.available_margin / contract.margin_per_lot if contract.margin_per_lot > 0 else candidate.requested_volume
    raw_volume = min(candidate.requested_volume, limits.maximum_volume, contract.volume_max, per_trade_budget / risk_per_lot, total_budget / risk_per_lot, margin_volume)
    volume = _floor_step(raw_volume, contract.volume_step)
    if volume < contract.volume_min:
        return RiskDecision(False, None, None, ("minimum broker volume exceeds risk, exposure, or available-margin budget",))
    risk_amount = risk_per_lot * volume
    return RiskDecision(True, volume, risk_amount, ())
