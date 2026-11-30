# WhatsApp lifecycle: database contract (1.3)

This unit records outbound lifecycle events; it does not send them. All lifecycle behavior is **off by default**, including the linked-reopen guard. There is no data backfill, network call, ClickUp change, or local chat ownership update. The bot remains the authority on chat and reminders.

## Trusted server RPCs

Only `service_role` can execute these entry points. Keep that credential on the server. The browser must never supply a trusted actor subject, seller, bot decision, claim token, or delivery result. All functions below return JSONB except `enabled`.

| RPC (`public.whatsapp_lifecycle_…`) | Contract |
| --- | --- |
| `enabled()` → boolean | Database opt-in state. Not proof that the transport target is dev. |
| `reopen_context(p_actor_auth_id uuid, p_opportunity_id uuid)` | Read-only. Returns `null` when disabled or without a canonical 1.3 contact; use the legacy operation with the ordinary authenticated client and RLS in those cases. Otherwise validates seller/admin scope and returns exactly `contact_id`, `crm_opportunity_id`, `crm_seller_id` for the precheck. Not a reservation. |
| `reopen_prechecked(p_actor_auth_id uuid, p_opportunity_id uuid, p_contact_id text, p_crm_seller_id uuid)` | Call only after the bot's signed-request response is valid HTTP `200 {"eligible":true}` for the exact tuple from `reopen_context`. Actor is the subject of a verified CRM session. Under the shared lock the RPC revalidates scope, canonical contact, competing active opportunity, assignment, an active local seller, and lost state. The bot, not the DB, verifies its seller mapping. Returns `{opportunity_id, opportunity_version, event_id}` after the same UUID is reopened and the event is stored. |
| `head(p_opportunity_id uuid DEFAULT NULL)` | With an ID: first undelivered event, including blocked or leased events. Without one: an available head across streams. `null` if off or none. It does not grant permission to send. |
| `claim(p_opportunity_id uuid, p_expected_event_id text)` | If the requested event is still the sendable head, grants a 60-second lease (`claim_token`, `lease_until`); otherwise returns `null`. Commit the claim before HTTP. After a crash, an expired lease may be reclaimed with a new token and the same bytes. |
| `result(p_event_id text, p_claim_token uuid, p_http_status integer, p_result jsonb)` | Settles with the current claim token; replaced or already-settled tokens raise `stale_claim`. Pass a validated bot response, or `NULL` HTTP status for transport failure. Returns the settled record. |
| `recover_prechecked(p_actor_auth_id uuid, p_event_id text, p_blocked_attempt_id uuid, p_reason text)` | Explicit admin action with an audit reason (1–500 trimmed characters). Only for a blocked head `opportunity.reopened` with `409 identity_conflict` or `422 invalid_seller`. First legitimately resolve the original condition, then run a fresh bot precheck for the tuple in the original `body`. The DB rechecks the current contact, same assigned active seller and lack of competing active opportunity before recording authorization and returning the same head to `pending`. Compare the ID of the blocked attempt read before the remote precheck under the stream lock; a newer rejected attempt returns `stale_recovery` without auditing or unblocking. |

The context RPC is not a fallback on an error: if the linked save raises `contact_mismatch`, `identity_conflict`, `invalid_seller`, `not_reopenable`, or `forbidden`, do not retry via a direct update. Direct linked lost-state clearance raises `whatsapp_reopen_precheck_required` even if a session sets custom variables. SQLSTATE `40001` / `whatsapp_lifecycle_retry` means the full transaction rolled back; retry the whole business operation. For reopen, obtain a fresh precheck before retrying. Never continue a failed transaction by mutating the lifecycle tables.

## Delivery and recovery

A delivery record has `event_id`, `opportunity_id`, `opportunity_version`, `type`, `body`, `status`, `lease_until`, `http_status`, `error_code`, `expected_opportunity_version`, `blocked_attempt_id`, and `link_confirmed`. The blocked attempt ID becomes null on recovery and never goes in the bot envelope. The claim adds `claim_token`. Send the stored **text as UTF-8 bytes**, not JSON parsed and serialized again. Renew only the signature and timestamp on retry; keep the HTTP timeout shorter than the lease. The occurrence time and per-opportunity version are fixed in the original transaction. No producer writes the legacy chat outbox for these events.

- `200` with `result: applied|duplicate` settles a version. `200` with `result: ignored_stale` settles a quote (or an already acknowledged version replayed during gap recovery). An unrecognized success response must not advance the stream.
- `503 opportunity_version_gap` retains the expected version. When it points back into a contiguous previously acknowledged local range, the DB puts those exact stored records back in order before resending this head. If the missing range cannot be proven locally, it blocks for reconciliation. A gap pointing to the current head stays pending. Use bounded retries/backoff for gaps, transient `5xx`, transport failure, and `429`; do not spin on global `head()`.
- `409 opportunity_version_conflict`, `422 contact_mismatch`, and other non-recoverable results block this opportunity. Never skip, resequence, delete, or edit the event. Reconciliation requires a separate contract; there is no force-unblock RPC. Legitimate recovery changes state only, never the original envelope or assignment.
- If a CRM-first link has an unconfirmed `contact.opportunity_linked` notice, `link_confirmed` is false and claims wait. Resolve the original notice through its existing flow first. A rejected or abandoned prerequisite with no bot lead needs operational reconciliation; do not mark it applied by hand. This prevents a lifecycle event from racing ahead of first establishing the association.

## Reviewed activation path — dev only

1. Review the exact three migrations, the paired server dispatch/reopen code and the pinned **`hormiglass-dev`** identities for the CRM database and bot sender. Confirm the production database/project and candidate separately; a reviewed migration deployed dormant is not runtime activation. Leave production's row `enabled=false`. No automatic activation, migrations from this document, or credential changes.
2. Use the isolated SQL regression below. Verify historic links and any unresolved CRM-first notices in dev before opt-in; there is no synthesized history. Confirm the route honors both the DB opt-in and the dev-only bot target guard, the lease/response contract, and the operator audit path. Quiesce relevant dev writes and the sender before activation so no in-flight write crosses the boundary.
3. Only the reviewed dev database owner changes the singleton. The API roles, including `service_role`, cannot update it. After verifying the target and the complete migration set, the operator's SQL is:

   ```sql
   BEGIN;
   SELECT pg_advisory_xact_lock(174931, 1);
   UPDATE public.whatsapp_lifecycle_config SET enabled = true WHERE singleton;
   COMMIT;
   ```

4. Resume dev writes and the dev sender; exercise quote send, close, reopen, blocked-head recovery and existing legacy flows there only. To stop delivery, stop the transport first. If capture must also stop, quiesce dev writes before disabling. Do not resume capture after writes occurred with capture off until the gap is reconciled; toggling the flag is not a stream reset.

Local regression: `node --test tests/whatsapp-lifecycle-sql.test.mjs` uses a fresh Unix-socket-only PostgreSQL cluster with a compact schema fixture and the real quote-current, opportunity-loss and WhatsApp prerequisite migrations. It does not try to reconstruct or contact a deployed Supabase instance.
