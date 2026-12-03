# Account Strategy Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A user can review a library strategy, confirm it for one paired DEMO account, see the selected account card, and close that selection.

**Architecture:** Store one website-only research selection per DEMO account in D1. The existing strategy catalog supplies descriptions and valid IDs. A dedicated React component owns the confirmation and selected card; the connector has no route to this record.

**Tech Stack:** React 19, TypeScript, Hono, Cloudflare D1, Vitest, Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-03-account-strategy-review-design.md`

## Global Constraints

- Confirm and close never call a broker tool or activate a EURUSD demo draft.
- Only owned, actively paired DEMO accounts are eligible.
- Preserve the existing CSV backtest selection.
- The UI must say **Selected for review · orders disabled**.

---

### Task 1: Persist and secure review selection

**Files:** Create `migrations/0017_broker_research_selections.sql`; modify `apps/worker/src/broker/routes.ts`, `apps/worker/src/broker/routes.test.ts`.

**Interfaces:** `GET /accounts/:id/research-selection` returns `{ selection: { strategyId, selectedAt } | null }`; `POST` accepts `{ strategyId }` and replaces the selection; `DELETE` clears it. All routes use the existing owner auth middleware.

- [ ] Write a failing route test that pairs a DEMO account, confirms a valid catalog ID, reads it back, replaces it, deletes it, and rejects invalid IDs, another owner, and a LIVE account.

```ts
expect((await request(path, { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ strategyId: 'breakout_v1' }) })).status).toBe(200)
expect((await request(path, { headers: ownerHeaders }).then(r => r.json())).selection.strategyId).toBe('breakout_v1')
```

- [ ] Run `npm test -- apps/worker/src/broker/routes.test.ts` and confirm the new test fails before implementation.
- [ ] Add the table with `account_id` primary key, owner and account foreign keys, catalog ID, and selection timestamp. Validate active pairing, owner, DEMO mode, and catalog ID in each route. Use an upsert for replacement and a scoped delete for close.

```sql
CREATE TABLE broker_research_selections (account_id TEXT PRIMARY KEY REFERENCES broker_accounts(id) ON DELETE CASCADE, owner_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE, strategy_id TEXT NOT NULL, selected_at INTEGER NOT NULL);
```

- [ ] Run the route test and confirm it passes; commit the migration and API changes.

### Task 2: Show explanation, account, confirmation, and close

**Files:** Create `src/features/broker/ResearchSelectionFlow.tsx`, `src/features/broker/ResearchSelectionFlow.test.tsx`; modify `src/features/broker/DemoStrategiesPage.tsx`, `src/features/broker/broker.css`, `DESIGN.md`.

**Interfaces:** The new component accepts the paired DEMO accounts, selected account ID and setter, and a pending catalog strategy ID and dismissal callback. It loads the server selection when the account changes and uses the Task 1 API.

- [ ] Write a failing component test: one click on **Review on account** opens a native dialog with signal, stop, exit, required data, and account identity; cancel does not write; confirm writes and shows a selected card; **Close strategy** deletes and clears the card.

```tsx
fireEvent.click(screen.getByRole('button', { name: 'Review on account' }))
expect(screen.getByRole('dialog')).toHaveTextContent('Broker · Demo · 12345')
fireEvent.click(screen.getByRole('button', { name: 'Confirm selection' }))
expect(await screen.findByText('Selected for review · orders disabled')).toBeTruthy()
```

- [ ] Run `npm test -- src/features/broker/ResearchSelectionFlow.test.tsx` and confirm failure.
- [ ] Implement the dialog and card with explicit pending, error, empty, and saved states. Add a **Review on account** action to each catalog row while leaving **Select for backtest** intact. Use existing design tokens and 44px controls; document the new confirmation/card primitive in `DESIGN.md`.
- [ ] Run both affected component tests, then `npm run build` and `npx react-doctor@latest --verbose --scope changed`. Fix any new diagnostics and commit UI changes.

### Task 3: Final verification

**Files:** No additional files unless verification finds a defect.

- [ ] Run the full `npm test -- --run`, `npm run build`, and `git diff --check`; inspect the final diff for connector or broker-order changes.
- [ ] Check the new flow at phone, tablet, and desktop widths in a browser if a local authenticated test session is available; record any limit clearly.
