# WhatsApp 1.3: resolve the selected episode’s case

The customer inbox still has one chat per contact. A linked case card now acts on its own episode even when the sale’s lead link originated in another episode. Opportunity links and notice retries stay on the original sale; this change does not move historical rows.

## Linked case card

Preflight the selected card with `whatsapp_episode_handoff_state(p_opportunity_id uuid, p_conversation_id text) → jsonb`. An eligible case returns `{ "handoff": { "handoff_id": "case-b", "state": "notified" }, "can_manage_handoff": true }`. No eligible open case returns `{ "handoff": null, "can_manage_handoff": false }`. The card enables actions only if the returned ID matches the card.

`POST /api/integrations/whatsapp/handoff` accepts this linked-case body:

```json
{
  "opportunity_id": "00000000-0000-4000-8000-000000000001",
  "conversation_id": "episode-b",
  "action": "resolve",
  "expected_handoff_id": "case-b"
}
```

`action` is `acknowledge` or `resolve`. The pair requires a valid `expected_handoff_id` and does not accept `contact_id`. It calls `whatsapp_episode_handoff_command(p_opportunity_id uuid, p_conversation_id text, p_type text, p_expected_handoff_id text) → jsonb`.

Both RPCs require an active seller or admin, and the seller must be assigned to the named sale. Across episodes, the current case must explicitly store that sale’s ID; a shared contact or phone is not enough. On the selected episode, the command finds and authorizes the current eligible case under the existing transaction lock, then compares the expected ID. The expected ID is never a selector. A replacement returns `409 {"error":"handoff_changed"}` before outbox preparation, dispatch or result recording; no eligible case returns `404 {"error":"no_open_handoff"}`. The route never retries using another alias. Successful preparation uses the existing outbox bytes, retry rules and bot result handling.

## Unchanged callers and rollout

- An unlinked card still sends `conversation_id`, `action`, and `expected_handoff_id`; routed-seller/admin permissions are unchanged.
- Single-key handoff bodies (`opportunity_id` **or** `conversation_id`, `action`, optional `expected_handoff_id`) keep their existing RPCs and behavior. The pair is not valid for chat or message commands.
- Apply `20261128190000_whatsapp_explicit_episode_handoffs.sql` before deploying the CRM API and UI. No bot deployment or historical data rewrite is required.
- For the approved read-only dev refusal check, preflight the explicit pair in the already-authenticated Conversations session. If it exposes the intended live case, call the paired command using PostgREST **GET** with a known nonmatching expected ID. Confirm `handoff_changed` and unchanged scoped handoff/outbox data. Do not call the app POST, send a matching selector, or fall back to a legacy alias.
