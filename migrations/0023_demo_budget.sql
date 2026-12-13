ALTER TABLE broker_accounts ADD COLUMN demo_budget_cents INTEGER
  CHECK (demo_budget_cents IS NULL OR
    (environment = 'DEMO' AND typeof(demo_budget_cents) = 'integer'
      AND demo_budget_cents BETWEEN 1 AND 100000000000000));
