ALTER TABLE broker_live_controls ADD COLUMN max_risk_amount_cents INTEGER CHECK (max_risk_amount_cents BETWEEN 1 AND 100000000);
