CREATE TABLE broker_live_controls (
  account_id TEXT PRIMARY KEY REFERENCES broker_accounts(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  paused INTEGER NOT NULL DEFAULT 1 CHECK (paused IN (0,1)),
  max_risk_bps INTEGER NOT NULL DEFAULT 50 CHECK (max_risk_bps BETWEEN 1 AND 50),
  max_daily_loss_bps INTEGER NOT NULL DEFAULT 200 CHECK (max_daily_loss_bps BETWEEN 1 AND 200),
  max_drawdown_bps INTEGER NOT NULL DEFAULT 1000 CHECK (max_drawdown_bps BETWEEN 1 AND 1000),
  updated_at INTEGER NOT NULL
);
CREATE INDEX broker_live_controls_owner ON broker_live_controls(owner_id, account_id);

CREATE TABLE broker_live_validation (
  account_id TEXT PRIMARY KEY REFERENCES broker_accounts(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  demo_account_id TEXT NOT NULL REFERENCES broker_accounts(id),
  demo_order_reference TEXT NOT NULL CHECK (length(demo_order_reference) > 0),
  stop_verified_at INTEGER NOT NULL CHECK (stop_verified_at > 0),
  history_reconciled_at INTEGER NOT NULL CHECK (history_reconciled_at > 0),
  live_tools_verified_at INTEGER NOT NULL CHECK (live_tools_verified_at > 0),
  operator_reviewed_at INTEGER NOT NULL CHECK (operator_reviewed_at > 0),
  operator_user_id TEXT NOT NULL REFERENCES "user"(id)
);
CREATE INDEX broker_live_validation_owner ON broker_live_validation(owner_id, account_id);
