# CRM → WhatsApp bot: 1.3 is ready for a dev test

Keep the **same Tailscale Serve webhook URL and signing configuration used for 1.2d**. No new URL or secret is needed. The five CRM migrations are applied in `hormiglass-dev`. We checked the existing HTTPS receiver from the CRM side: an unsigned POST returns `401`, while GET on the webhook, `/`, and `/login` returns `404`. This is a reachability and access check, not a signed end-to-end test from the bot.

**Please confirm** that the bot host can reach the existing webhook and that your dev integration can send `protocol_revision: "1.3"` with the stable `contact_id`. Keep the filter on the **existing test phone and lead only**. Do not change production routing or start a history backfill.

For the coordinated test, send `contact.upserted` for that test contact, then trigger one new request for a person on the same test lead. The earlier test handoffs are all resolved. We expect a `handoff.created` with a **new** `handoff_id`, the same `contact_id`, and the appropriate `conversation_id`. Return the event IDs and HTTP statuses only (no payloads, phone number, signatures, or secrets). The CRM will use those IDs to check that the new case appears in the right thread and the earlier cases remain resolved.

## Test result (2026-11-27)

The bot reported HTTP 200 for `wa-prod-contact-30-r1` and `wa-prod-handoff-584-r1`. Dev recorded `contact.upserted` as `applied` and `handoff.created` as `associated` / `routed`. Contact 30 owns episode 687; new commercial handoff 584 is open (`notified`), and the four previously identified cases remain resolved. The target matches the opportunity in the incoming handoff. It belongs to lead 488, not the previously referenced lead 474; both match the same test phone and CRM customer. The owner confirmed lead 488 is the intended test lead for handoff 584. This verifies bot → CRM ingress and selection of the intended opportunity, not CRM → bot commands.

## Real Conversations follow-up (2026-11-28)

- On the agreed development lead 488 / case 584, the real **Atender** action applied with HTTP 200. The owner confirmed delivery to the test WhatsApp and later confirmed the two subsequent messages were visible in the real CRM conversation. Dev persisted both later outbound notifications after the existing private Tailscale relay was restored, with no URL or signing change.
- The first test message reached WhatsApp while the webhook return path was unavailable. Its original `message.new` (`wa-prod-message-8352-e1`) later committed in dev at 18:22:22 UTC. The stored outbound message matches the returned CRM ID and test contact/episode; the authenticated Conversations history query in Orca returned that exact message. No replay or WhatsApp resend is needed.
- The one-click diagnostic exception was removed from the local handoff route. It matches the committed implementation; focused handoff tests passed 13/13, including stale selection → 409 with no dispatch, no result write, and no fallback. A deliberately malformed request to the real local route returned 400 before sending anything.

### Dev evidence: stale case refused

The authenticated Orca preflight returned HTTP 200 but did not expose an actionable case for lead 488's opportunity (`handoff: null`, `can_manage_handoff: false`). In dev, case 574 is resolved and case 584 is acknowledged on episode 687, but the opportunity is still linked to episode 582, which has no open case. The guarded RPC was therefore not called. Scoped handoff and outbox snapshots were unchanged before and after (5 outbox rows); no POST, extra message, data repair, or production change occurred.

The bot confirmed the original `lead.qualified` named episode 582, while `wa-prod-handoff-584-r1` reused the same opportunity from episode 687. The approved T6 correction preserves the origin link and resolves case actions against the selected card's episode. Its database migration from `d967395` was applied only in `hormiglass-dev` (hosted ledger `20261128212652`); readback confirmed the new inbox projection, the private helper, and authenticated-only EXECUTE for the new state and command functions.

After T6, the authenticated Orca tab resolved case 584 on episode 687 with HTTP 200 and permission to manage it. One read-only PostgREST GET to resolve it with stale case 574 returned HTTP 400 and `P0001 / handoff_changed`. Before/after digests matched for the scoped handoffs, historical lead link and outbox (7 rows). No POST or bot message. The local route test covers the separate HTTP 409 mapping.

Contract: [CRM 1.3 response](whatsapp-events-1.3-crm-response.md) and [closed-history agreement](whatsapp-events-1.3-crm-closed-history.md).
