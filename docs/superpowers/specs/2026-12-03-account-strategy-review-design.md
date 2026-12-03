# Account strategy review design

## Goal

Let a signed-in user choose a strategy from the Trading page library, read a short explanation, confirm it for one paired MT5 DEMO account, and later close that review selection from a visible account card.

## Boundaries

- Confirmation records a website review selection. It does not activate the connector's EURUSD demo draft, arm a bot, submit an order, or close an MT5 position.
- Closing removes the review selection. It does not affect broker positions or saved EURUSD drafts.
- The options CSV backtester remains a separate action. A library choice can still be selected for backtesting without confirming it for an account.
- LIVE accounts remain read only and cannot be chosen for this flow.

## Interaction

1. A library row offers **Review on account** beside its existing backtest action. With no paired DEMO account, the action is unavailable and the page points to Accounts.
2. One click opens a native confirmation dialog. It names the strategy, selected DEMO broker/server/login, chart interval, signal, stop, exit, and required historical data in plain language. It states that confirmation stores a review selection only.
3. The user may change among paired DEMO accounts, cancel, or press **Confirm selection**. The dialog stays open and shows a request error if saving fails.
4. After success, a prominent account card shows the strategy, exact account identity, selection time, and **Close strategy**. The card labels the state **Selected for review · orders disabled**.
5. **Close strategy** removes only that account's selection. An error leaves the card visible. Selecting a different strategy replaces the current review selection after a fresh confirmation.
6. The selection is restored after refresh and when switching between paired DEMO accounts. Revoked devices and inaccessible accounts are not shown.

## Storage and API

Add `broker_research_selections` with one row per account, owner ID, catalog strategy ID, and selection time. The owner-authenticated API reads, replaces, and deletes that account's row. It validates ownership, active pairing, DEMO mode, same-origin mutations, and membership in the strategy catalog. No connector route reads this table.

## Verification

Test the API's ownership, account mode, allowlist, replacement, refresh, and delete behavior. Test the UI's explanation before confirmation, account identity, persistence view, cancel, and close behavior. Run the affected tests, production build, and React Doctor regression scan.
