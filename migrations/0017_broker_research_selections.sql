CREATE TABLE broker_research_selections (
  account_id TEXT PRIMARY KEY REFERENCES broker_accounts(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  strategy_id TEXT NOT NULL,
  selected_at INTEGER NOT NULL
);
CREATE INDEX broker_research_selections_owner ON broker_research_selections(owner_id, selected_at DESC);
