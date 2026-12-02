# WhatsApp 1.2c: CRM operation and dev verification

CRM records quote sends, opportunity closes and lost-opportunity reopenings in a dedicated durable queue. No lifecycle action takes chat ownership or changes ClickUp. The bot owns reminders and chat state. See [the database contract](whatsapp-lifecycle-db.md) and [the transport contract](whatsapp-lifecycle-transport.md).

## Activation boundary

Lifecycle schema starts dormant. The CRM lifecycle routes refuse every environment other than the pinned dev Supabase project. Deployment to production does not authorize reenabling them, running an integration test there, or changing which deployment handles the bot.

For a coordinated dev test, confirm the bot's dev destination and identity mapping before enabling any producer. In the dev app only, require the existing dev receiver/command configuration, set `WHATSAPP_LIFECYCLE_BOT_URL` to the exact approved dev `WHATSAPP_CRM_EVENTS_URL`, and set `NEXT_PUBLIC_WHATSAPP_LIFECYCLE_ENABLED=true` for Ventas. Configure an independent, private `WHATSAPP_LIFECYCLE_DISPATCH_TOKEN` (32–256 URL-safe characters) for the dev worker only. Do not reuse a signing or service-role key. Do not expose the dispatch route through the bot ingress. Apply the database opt-in procedure (`SELECT public.whatsapp_lifecycle_activate();`) only after the reviewed app is available and the dev bot supports the protocol, then drain all seeded `opportunity.closed` (`opportunity_version: 1`) heads before enabling `NEXT_PUBLIC_WHATSAPP_LIFECYCLE_ENABLED=true` in Ventas.

## Private CRM operations

All three endpoints are `POST` below `/api/integrations/whatsapp/lifecycle/`; their responses are `Cache-Control: no-store`.

| Path | Authorization and input | Effect |
| --- | --- | --- |
| `reopen` | CRM session and JSON `{ "opportunity_id": "<uuid>" }` | Returns `{ "mode": "legacy" }` if no active lifecycle context applies. Otherwise requires an affirmative signed precheck and a successful transactional recheck, then returns `{ "mode": "linked", "opportunity_id": "<uuid>" }`. An error is never permission to fall back to a direct write. |
| `dispatch` | Dedicated Bearer token; no input | One worker tick leases and sends at most one ready head. It returns only `idle` or the resulting queue status. Run from a private worker on a bounded cadence; do not spin during outages. A gap makes the database select the prior stored version on a later tick, not an automatic resubmission of the same gap. An unrecognized response blocks the stream for reconciliation. |
| `recover` | Active admin CRM session and JSON `{ "opportunity_id": "<uuid>", "event_id": "<crm-event-id>", "reason": "<legitimate change>" }` | Runs a fresh precheck on the immutable blocked head, then transactionally rechecks the actor, current assignment and competing link before recording explicit authorization. If a newer rejection replaced the one being checked, the endpoint refuses with `409 stale_recovery`; review the new rejection rather than repeating the old authorization. `{ "status": "pending" }` means it can be picked up by a subsequent worker tick, not that the bot has applied it. |

## Dev proof before release

1. Link a disposable opportunity in dev; ensure the bot acknowledged the original link. Send the current quote from Ventas and verify the committed `quote_sent` and progression from version 1, without acquiring chat or proactively sending a reminder.
2. Mark it lost, then use the Reabrir action. Verify the precheck against the actual dev bot, the same opportunity UUID at the next version, and no new chat ownership or reminder. Run a separate won-path fixture; do not try to reopen a won sale.
3. Verify a known recoverable rejection stays at the head and requires legitimate repair plus explicit authorization. Exact ID, version and body must match on resend. Verify the real bot's response envelopes; unknown envelopes must not advance the queue.
4. Verify the existing legacy behavior with lifecycle disabled, identify the actual production artifact and migration prerequisites, and review the exact delivery ranges. Keep lifecycle routes dormant in production; do not test them there.
