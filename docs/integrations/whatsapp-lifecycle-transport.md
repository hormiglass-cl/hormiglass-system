# CRM → WhatsApp bot: lifecycle transport (1.3)

`lib/integrations/whatsapp/lifecycle-transport.ts` is server-only. It does not write to the database, schedule delivery or retry a request.

```ts
checkOpportunityReopen(env, { contactId, opportunityId, sellerId }, deps?): Promise<ReopenCheckResult>
sendLifecycleEvent(env, storedBody, deps?): Promise<LifecycleSendResult>
```

Pass the server's outbound environment record after the caller's existing dev/feature/authorization guard. The transport calls `parseCrmEventsConfig` to check the URL, the outgoing secret and its separation from the incoming secret. It uses the configured endpoint ending in `/crm-events` (including `/webhook/crm-events`); it does not construct a different URL. `deps` accepts `fetch` and `now` for local tests. Both calls sign the exact UTF-8 body, POST at most once, forbid redirects, and use the sender's 10-second timeout and 8 KiB response limit.

## Before reopening

`checkOpportunityReopen` sends only `schema_version: 1`, `protocol_revision: "1.3"`, `type: "opportunity.reopen_check"`, and `data` with `contact_id`, `crm_opportunity_id` and `crm_seller_id`. It sends no event ID, version or occurrence time.

- Only `kind: 'eligible'`, from the exact `200 {"eligible":true}` JSON shape, permits proceeding to the **transactional local recheck**. This is not a reservation.
- `kind: 'ineligible'` returns only the agreed `reason`: `contact_mismatch`, `identity_conflict`, `invalid_seller` or `not_reopenable`. It requires HTTP 200 and exactly the `eligible: false` and `error` fields.
- `not_sent`, `unknown` and `transient` all block the save. Invalid UTF-8, duplicate top-level keys and extra decision fields cannot authorize it.

## After an atomic local transition

`sendLifecycleEvent` takes the persisted 1.3 body text, not a constructed event object. It checks the envelope fields needed for transport and correlation, then signs and sends the original text without reserializing it. The writer is still responsible for validating and storing the whole event in the transition transaction.

| Outcome | Caller action |
| --- | --- |
| `accepted` (`applied`, `duplicate`, `ignored_stale`) | Record the disposition for that row. `ignored_stale` is not a follow-up restart. |
| `version_gap` (`expectedOpportunityVersion`) | Recover the indicated predecessor before another attempt. HTTP 503 alone is not a retry instruction; unreadable or malformed gaps return `unknown`. |
| `recoverable` (`identity_conflict`, `invalid_seller`) | Keep this version and all its successors blocked. Correct the original condition legitimately, explicitly authorize and audit recovery, then send the same event. |
| `permanent` (`contact_mismatch`, `not_reopenable`, `event_conflict`, `opportunity_version_conflict`) | Hold for operational reconciliation; do not rewrite or skip the event. |
| `transient`, `unknown`, `not_sent` | Do not advance the stream. A transient result does not show whether the event was applied. An unknown result needs investigation, not a blind retry. |

Every authorized resend passes the same body, event ID and version. Only the signing timestamp and signature are computed anew. No raw bot response, remote identifiers, arbitrary error text or body fragments leave this module.

### Wire evidence still needed

The 1.2c agreement names `ignored_stale`, deduplication and specific HTTP/error pairs, but does not show complete lifecycle success envelopes. The adapter recognizes only HTTP 200 with the existing bot `result: "applied" | "duplicate" | "ignored_stale"` field, with an optional exact event ID echo and an optional `opportunity_version` echo that must equal the sent version. The dev bot confirmed (`docs/integrations/whatsapp-events-1.2c-crm-first-dispatch.md` reply) that every lifecycle 200 carries exactly `{"result":"applied"|"ignored_stale","event_id":…,"opportunity_version":…}`, and that a same-bytes resend replays the stored status and body (there is no lifecycle `duplicate`). This uses the [observed link response](whatsapp-link-existing-opportunity.md), [observed handoff responses](whatsapp-events-1.2d-crm-closed.md) and [established CRM event envelope](whatsapp-events-1.3-crm-response.md); it does not infer success from HTTP 200 or from a `status` field. Extra success fields and any other response shape stay `unknown` until confirmed. The checked-in 503 availability envelope names `receiver_unavailable`, `persistence_unavailable` or `lifecycle_busy` (with an optional matching `event_id` on lifecycle events); a bare 503 or any other code stays `unknown`. Confirm actual lifecycle success, replay and generic availability envelopes against the approved dev bot before rollout.

Local tests use synthetic IDs and fake fetch only: `node --test tests/whatsapp-lifecycle-transport.test.mjs`.
