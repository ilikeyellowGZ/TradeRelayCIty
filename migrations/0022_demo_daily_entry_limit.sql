ALTER TABLE broker_accounts ADD COLUMN demo_daily_entry_limit INTEGER NOT NULL DEFAULT 1
  CHECK (demo_daily_entry_limit IN (1, 2, 3, 4, 5) AND (environment = 'DEMO' OR demo_daily_entry_limit = 1));
