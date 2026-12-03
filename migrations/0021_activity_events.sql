-- A durable, owner-scoped timeline. Earlier records are backfilled only where
-- the application still has their source rows; future changes append events.
CREATE TABLE activity_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('security','connector','account','snapshot','strategy','research','decision','risk')),
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  occurred_at INTEGER NOT NULL CHECK (occurred_at > 0)
);
CREATE INDEX activity_events_owner_id ON activity_events(owner_id,id DESC);

CREATE TABLE activity_read_state (
  owner_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  last_seen_id INTEGER NOT NULL DEFAULT 0 CHECK (last_seen_id >= 0)
);

CREATE TABLE activity_backfill (
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  occurred_at INTEGER NOT NULL
);
INSERT INTO activity_backfill SELECT owner_id,'security','Pairing code created','A one-time connector pairing code was created.',created_at FROM connector_pairing_codes;
INSERT INTO activity_backfill SELECT e.owner_id,'connector',CASE e.state WHEN 'PAIRED' THEN 'Connector paired' WHEN 'SYNCED' THEN 'Connector synced' WHEN 'MCP_OFFLINE' THEN 'Connector offline' WHEN 'MCP_ERROR' THEN 'MT5 read error' ELSE 'Connector paused' END,d.name,e.recorded_at FROM connector_status_events e JOIN connector_devices d ON d.id=e.device_id;
INSERT INTO activity_backfill SELECT owner_id,'connector','Connector revoked',name,revoked_at FROM connector_devices WHERE revoked_at IS NOT NULL;
INSERT INTO activity_backfill SELECT owner_id,'account','MT5 account linked',broker || ' · ' || server || ' · login ' || login || ' · ' || environment,created_at FROM broker_accounts;
INSERT INTO activity_backfill SELECT a.owner_id,'snapshot','MT5 snapshot synced',a.broker || ' · login ' || a.login || ' · observed ' || s.observed_at,s.received_at FROM broker_snapshots s JOIN broker_accounts a ON a.id=s.account_id;
INSERT INTO activity_backfill SELECT owner_id,'strategy','DEMO strategy saved',name,created_at FROM broker_demo_strategies;
INSERT INTO activity_backfill SELECT owner_id,'strategy','DEMO strategy activated',name,updated_at FROM broker_demo_strategies WHERE active=1 AND updated_at>created_at;
INSERT INTO activity_backfill SELECT owner_id,'research','Strategy selected for review',strategy_id,selected_at FROM broker_research_selections;
INSERT INTO activity_backfill SELECT owner_id,'decision',CASE side WHEN 'HOLD' THEN 'DEMO candidate held' ELSE 'DEMO ' || side || ' opinion approved' END,symbol || ' · AI opinion recorded',created_at FROM broker_demo_decisions;
INSERT INTO activity_backfill SELECT owner_id,'risk',CASE WHEN enabled=0 THEN 'LIVE policy disabled' WHEN paused=1 THEN 'LIVE policy paused' ELSE 'LIVE policy enabled' END,'Per-account limits saved',updated_at FROM broker_live_controls;
INSERT INTO activity_backfill SELECT owner_id,'risk','LIVE validation recorded','Broker readiness review recorded',operator_reviewed_at FROM broker_live_validation;
INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) SELECT owner_id,kind,title,detail,occurred_at FROM activity_backfill ORDER BY occurred_at,kind,title;
DROP TABLE activity_backfill;

CREATE TRIGGER activity_pairing_code AFTER INSERT ON connector_pairing_codes BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) VALUES(NEW.owner_id,'security','Pairing code created','A one-time connector pairing code was created.',NEW.created_at);
END;

CREATE TRIGGER activity_connector_state AFTER INSERT ON connector_status_events BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at)
  VALUES(NEW.owner_id,'connector',CASE NEW.state WHEN 'PAIRED' THEN 'Connector paired' WHEN 'SYNCED' THEN 'Connector synced' WHEN 'MCP_OFFLINE' THEN 'Connector offline' WHEN 'MCP_ERROR' THEN 'MT5 read error' ELSE 'Connector paused' END,
    COALESCE((SELECT name FROM connector_devices WHERE id=NEW.device_id),'Connector'),NEW.recorded_at);
END;

CREATE TRIGGER activity_connector_revoked AFTER UPDATE OF revoked_at ON connector_devices WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) VALUES(NEW.owner_id,'connector','Connector revoked',NEW.name,NEW.revoked_at);
END;

CREATE TRIGGER activity_account_linked AFTER INSERT ON broker_accounts BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) VALUES(NEW.owner_id,'account','MT5 account linked',NEW.broker || ' · ' || NEW.server || ' · login ' || NEW.login || ' · ' || NEW.environment,NEW.created_at);
END;

CREATE TRIGGER activity_snapshot_created AFTER INSERT ON broker_snapshots BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at)
  SELECT owner_id,'snapshot','MT5 snapshot synced',broker || ' · login ' || login || ' · observed ' || NEW.observed_at,NEW.received_at FROM broker_accounts WHERE id=NEW.account_id;
END;
CREATE TRIGGER activity_snapshot_updated AFTER UPDATE ON broker_snapshots BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at)
  SELECT owner_id,'snapshot','MT5 snapshot synced',broker || ' · login ' || login || ' · observed ' || NEW.observed_at,NEW.received_at FROM broker_accounts WHERE id=NEW.account_id;
END;

CREATE TRIGGER activity_strategy_saved AFTER INSERT ON broker_demo_strategies BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) VALUES(NEW.owner_id,'strategy','DEMO strategy saved',NEW.name,NEW.created_at);
END;
CREATE TRIGGER activity_strategy_activation AFTER UPDATE OF active ON broker_demo_strategies WHEN OLD.active<>NEW.active BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) VALUES(NEW.owner_id,'strategy',CASE NEW.active WHEN 1 THEN 'DEMO strategy activated' ELSE 'DEMO strategy deactivated' END,NEW.name,NEW.updated_at);
END;
CREATE TRIGGER activity_strategy_deleted AFTER DELETE ON broker_demo_strategies BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) VALUES(OLD.owner_id,'strategy','DEMO strategy deleted',OLD.name,CAST(strftime('%s','now') AS INTEGER)*1000);
END;

CREATE TRIGGER activity_research_selected AFTER INSERT ON broker_research_selections BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) VALUES(NEW.owner_id,'research','Strategy selected for review',NEW.strategy_id,NEW.selected_at);
END;
CREATE TRIGGER activity_research_changed AFTER UPDATE OF strategy_id ON broker_research_selections WHEN OLD.strategy_id<>NEW.strategy_id BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) VALUES(NEW.owner_id,'research','Review strategy changed',NEW.strategy_id,NEW.selected_at);
END;
CREATE TRIGGER activity_research_cleared AFTER DELETE ON broker_research_selections BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) VALUES(OLD.owner_id,'research','Review strategy cleared',OLD.strategy_id,CAST(strftime('%s','now') AS INTEGER)*1000);
END;

CREATE TRIGGER activity_demo_decision AFTER INSERT ON broker_demo_decisions BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) VALUES(NEW.owner_id,'decision',CASE NEW.side WHEN 'HOLD' THEN 'DEMO candidate held' ELSE 'DEMO ' || NEW.side || ' opinion approved' END,NEW.symbol || ' · AI opinion recorded',NEW.created_at);
END;

CREATE TRIGGER activity_live_controls_created AFTER INSERT ON broker_live_controls BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) VALUES(NEW.owner_id,'risk','LIVE risk settings created','Per-account limits saved',NEW.updated_at);
END;
CREATE TRIGGER activity_live_controls AFTER UPDATE OF enabled,paused,max_risk_bps,max_daily_loss_bps,max_drawdown_bps,max_risk_amount_cents ON broker_live_controls
WHEN OLD.enabled<>NEW.enabled OR OLD.paused<>NEW.paused OR OLD.max_risk_bps<>NEW.max_risk_bps OR OLD.max_daily_loss_bps<>NEW.max_daily_loss_bps OR OLD.max_drawdown_bps<>NEW.max_drawdown_bps OR OLD.max_risk_amount_cents IS NOT NEW.max_risk_amount_cents BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at)
  VALUES(NEW.owner_id,'risk',CASE WHEN OLD.enabled<>NEW.enabled AND NEW.enabled=0 THEN 'LIVE policy disabled' WHEN OLD.enabled<>NEW.enabled AND NEW.enabled=1 THEN 'LIVE policy enabled' WHEN OLD.paused<>NEW.paused AND NEW.paused=1 THEN 'LIVE policy paused' WHEN OLD.paused<>NEW.paused AND NEW.paused=0 THEN 'LIVE policy resumed' WHEN OLD.max_risk_amount_cents IS NOT NEW.max_risk_amount_cents THEN 'LIVE loss cap updated' ELSE 'LIVE risk limits updated' END,
    'Trade ' || NEW.max_risk_bps || ' bps · daily ' || NEW.max_daily_loss_bps || ' bps · drawdown ' || NEW.max_drawdown_bps || ' bps' || CASE WHEN NEW.max_risk_amount_cents IS NULL THEN '' ELSE ' · loss cap ' || printf('%.2f',NEW.max_risk_amount_cents/100.0) || ' ' || (SELECT currency FROM broker_accounts WHERE id=NEW.account_id) END,NEW.updated_at);
END;
CREATE TRIGGER activity_live_validation AFTER INSERT ON broker_live_validation BEGIN
  INSERT INTO activity_events(owner_id,kind,title,detail,occurred_at) VALUES(NEW.owner_id,'risk','LIVE validation recorded','Broker readiness review recorded',NEW.operator_reviewed_at);
END;
