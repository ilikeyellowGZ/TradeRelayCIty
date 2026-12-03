# LIVE Account Readiness Controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Add owner-scoped LIVE risk settings, explicit enable and pause controls, and a device-bound read-only policy endpoint while broker LIVE submission remains disabled.

**Architecture:** D1 stores one conservative policy per paired LIVE account and a separate operator-reviewed validation record. Owner routes edit limits and pause state; enabling requires a fresh exact LIVE snapshot and validation evidence. A connector route returns the effective policy only to the device bound to that account. The connector will consume this endpoint in the next implementation plan; this plan makes no order call.

**Tech Stack:** Cloudflare D1, Hono, TypeScript, Vitest, React, Vite.

**Spec:** `docs/superpowers/specs/2026-11-19-public-users-live-trading-design.md` (approved for the LIVE feature on 2026-12-03).

## Global Constraints

- LIVE starts disabled and paused for every account. A DEMO account cannot have a LIVE policy.
- Risk settings can only tighten the system ceilings: 50 basis points per trade, 200 basis points daily loss, 1000 basis points drawdown.
- Only the signed-in account owner can edit policy; only the paired device can read its effective connector policy.
- Revoked devices, stale snapshots, missing validation, and account mismatch deny effective entry.
- This plan does not invoke MT5 trading tools or enable LIVE submission.
- Keep unrelated user files and existing DEMO behavior untouched.

## File map

| File | Responsibility |
| --- | --- |
| `migrations/0018_broker_live_controls.sql` | Account policy and operator validation storage |
| `apps/worker/src/broker/live-readiness.ts` | Pure validation and effective-state calculation |
| `apps/worker/src/broker/live-readiness.test.ts` | Policy edge cases and fail-closed behavior |
| `apps/worker/src/broker/routes.ts` | Owner and connector policy routes |
| `apps/worker/src/broker/routes.test.ts` | Auth, ownership, account mode, pause, enable, revocation |
| `src/features/broker/LiveRiskPage.tsx` | Account-specific readiness, limits, enable, pause |
| `src/features/broker/LiveRiskPage.test.tsx` | Render and control requests |
| `src/App.tsx` | Mount the Risk Settings destination |
| `docs/windows-connector.md` | State that LIVE remains execution-disabled pending validation |

---

### Task 1: Define conservative LIVE policy and readiness data

**Files:** Create `migrations/0018_broker_live_controls.sql`, `apps/worker/src/broker/live-readiness.ts`, `apps/worker/src/broker/live-readiness.test.ts`.

**Interfaces:** `parseLiveLimits(value: unknown): LiveLimits`; `evaluateLiveReadiness(account, controls, validation, now): LiveReadiness` with `ready`, `entryEnabled`, and `reasons`.

- [x] **Step 1: Write failing model tests.** Assert that absent controls and validation yield `entryEnabled=false`; 50/200/1000 basis points are accepted; zero, fractional, and over-ceiling settings are rejected; stale or future snapshots, revoked devices, and wrong account mode deny readiness; valid evidence plus enabled and unpaused controls permits `entryEnabled=true`.
- [x] **Step 2: Run `npm test -- --run apps/worker/src/broker/live-readiness.test.ts` and confirm the missing module fails.**
- [x] **Step 3: Add migration and pure model.** The tables use account IDs as primary keys and owner IDs for scoped queries. A validation row is not writable through owner or connector routes:

```sql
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
CREATE TABLE broker_live_validation (
  account_id TEXT PRIMARY KEY REFERENCES broker_accounts(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  demo_account_id TEXT NOT NULL REFERENCES broker_accounts(id),
  demo_order_reference TEXT NOT NULL,
  stop_verified_at INTEGER NOT NULL,
  history_reconciled_at INTEGER NOT NULL,
  live_tools_verified_at INTEGER NOT NULL,
  operator_reviewed_at INTEGER NOT NULL,
  operator_user_id TEXT NOT NULL REFERENCES "user"(id)
);
```

`parseLiveLimits` accepts only the three exact integer keys and checks their ceilings. `evaluateLiveReadiness` denies unless the account is paired LIVE, snapshot age is 0–30 seconds, and the validation row has a DEMO order reference and positive verification timestamps. The route loads validation only when its referenced DEMO account belongs to the same owner and is actually DEMO. `entryEnabled` additionally requires `enabled=1` and `paused=0`.
- [x] **Step 4: Run the model tests and verify they pass.**
- [x] **Step 5: Commit only the migration and model files.** `git commit -m "feat: add live readiness policy model"`.

### Task 2: Add owner and connector policy APIs

**Files:** Modify `apps/worker/src/broker/routes.ts`, `apps/worker/src/broker/routes.test.ts`.

**Interfaces:** `GET/PUT /api/broker/accounts/:id/live-controls`; `POST /api/broker/accounts/:id/live-controls/{enable,pause,resume,disable}`; `GET /api/connector/live/controls?accountId=...`.

- [x] **Step 1: Add route tests.** Extend `SqliteD1` to apply migration 0018. Pair one LIVE account through the existing test harness. Verify defaults are disabled and paused; DEMO and foreign account IDs return 404; invalid or loose limits return 400; owner can save stricter limits; enable returns 409 without validation; pause succeeds and takes effect immediately; connector token for another account returns 403; revoked token returns 401. Insert a synthetic validation row only inside tests, then confirm exact broker/server/login confirmation is required to enable and the connector policy returns `entryEnabled=true` only while fresh and unpaused.
- [x] **Step 2: Run `npm test -- --run apps/worker/src/broker/routes.test.ts` and confirm the new route test fails with 404.**
- [x] **Step 3: Implement routes with existing owner-cookie and device-token middleware.** Query a LIVE account with `a.id=? AND a.owner_id=?` and an unrevoked device for owner requests. For the connector route, require `a.id=? AND a.owner_id=? AND a.device_id=? AND a.environment='LIVE'`. Read policy and validation, call `evaluateLiveReadiness`, and set `cache-control: no-store`. Keep a missing policy as the disabled default. PUT accepts only `parseLiveLimits` output and preserves enabled/paused state. Enable requires the exact current broker, server, and login strings in the body plus readiness; pause sets `paused=1`; resume requires enabled and readiness; disable sets `enabled=0,paused=1`. Return 404 for foreign account IDs and 403 for a device bound to another account.
- [x] **Step 4: Run the focused route tests and `npm run build`.**
- [x] **Step 5: Commit only routes and tests.** `git commit -m "feat: add owner-scoped live policy routes"`.

### Task 3: Show LIVE readiness in Risk Settings

**Files:** Create `src/features/broker/LiveRiskPage.tsx`, `src/features/broker/LiveRiskPage.test.tsx`; modify `src/App.tsx` and broker CSS only where the new page needs existing panel styles.

**Interfaces:** The page reads `/api/broker/accounts` and `/api/broker/accounts/:id/live-controls`, then calls the owner policy routes from Task 2. It never sends an MT5 order.

- [x] **Step 1: Add a UI test.** Mock a LIVE account and disabled policy response. Assert the page shows broker/server/login, readiness reasons, three bounded numeric limits, a disabled Enable button while validation is missing, and an available Pause action only after enabling. Assert no order-submit control exists.
- [x] **Step 2: Run `npm test -- --run src/features/broker/LiveRiskPage.test.tsx` and confirm the missing component fails.**
- [x] **Step 3: Implement the page and mount it for the existing `Risk Settings` destination.** Use the current broker page's panel, label, button, and error patterns. Display `LIVE trading is paused` by default, keep reasons visible, require explicit broker/server/login confirmation before Enable, and show the last snapshot time. Save limits with integer basis points and never infer that a successful save armed trading. Refresh state after every mutation. Keep DEMO bot controls on the existing strategy page.
- [x] **Step 4: Run the UI test, the full Vitest suite, and `npm run build`.**
- [x] **Step 5: Commit only UI files.** `git commit -m "feat: show account-specific live readiness"`.

### Task 4: Verify the paused boundary and document the next slice

**Files:** Modify `docs/windows-connector.md` and this plan's completion checkboxes only.

- [x] **Step 1: Run all TypeScript tests and the Python connector suite.** Commands: `npm test -- --run`; `$env:PYTHONPATH='connector'; & connector/.venv/Scripts/python.exe -m unittest discover -s connector/tests -q`.
- [x] **Step 2: Verify schema locally.** Run `npx wrangler d1 migrations apply traderelaycity --config wrangler.jsonc --local`; expected: migration 0018 applies without changing existing account rows. Confirm new accounts have no policy row and evaluate to disabled/paused.
- [x] **Step 3: Update `docs/windows-connector.md` to explain that this slice adds LIVE readiness and pause controls but does not enable connector LIVE submission.** Document the next slice: connector policy check immediately before send, server command ledger, broker history/risk baselines, and guarded LIVE execution.
- [x] **Step 4: Run `git diff --check` and commit documentation.** `git commit -m "docs: record live readiness boundary"`.

## Follow-on implementation plans

After this slice, implement the approved spec's connector command ledger, LIVE strategy and AI routes, broker risk baselines, exact account and pause recheck before send, unknown-outcome reconciliation, broker history, and a versioned release. No LIVE order is enabled until a real DEMO fill and protective stop are verified and the account-specific validation row is operator reviewed. Build and deployment remain separate release actions.
