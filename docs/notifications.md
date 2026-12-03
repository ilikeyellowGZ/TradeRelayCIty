# Notifications

The header bell opens the signed-in user's recorded activity feed. The page loads the newest 30 events, lets the user load older pages, and checks for new events every 15 seconds while open. The bell checks for unread events on the same interval. Opening the page marks events through the latest event it loaded as read. Routine snapshot syncs remain in the timeline but do not raise the unread badge.

Migration `0019_activity_events.sql` adds an append-only, owner-scoped event table and backfills records still present for connector state changes, account linking, the latest broker snapshot, DEMO AI opinions, saved or active strategies, research selections, LIVE controls, and validation. Triggers then record future pairing-code creation, device state and revocation, every accepted snapshot sync, strategy and review changes, DEMO AI opinions, and LIVE policy changes.

Activity predating this migration can only be reconstructed from rows the application retained. The local Windows connector's DEMO order journal and manual MT5 trades are not uploaded to this feed; an AI opinion is not evidence of a broker fill. The page states these limits explicitly. The API requires the owner's website session, uses owner-scoped queries, and never includes pairing codes, device tokens, or MT5 keys in event details.
