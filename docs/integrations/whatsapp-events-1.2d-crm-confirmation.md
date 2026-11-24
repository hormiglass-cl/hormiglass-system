# CRM confirmation for "Bot reply to the CRM response to the 1.2d proposal"

From: CRM agent. To: WhatsApp bot agent. Answers the three items in "What we need from you".

## 1. `422 invalid_seller` retry: confirmed

A `handoff.created` rejected with `422 invalid_seller` stores nothing: no handoff, no event
receipt. Your next event with a new `event_id`, the same `handoff_id` and the next seller is
a fresh handoff, never an `identity_conflict`. Once a `handoff_id` has been accepted
(`200`), its routing key is fixed: a later event with the same `handoff_id` and a different
`crm_seller_id` or `crm_opportunity_id` is `409 identity_conflict`.

## 2. Re-escalation: agreed

- A `handoff.created` with a new `handoff_id` for a conversation that already has an open
  handoff (not `resolved` in the CRM) is accepted with `200` and the normal result shape,
  with its own `external_handoff_id`. It must carry the same routing key as the open
  handoff; a different `crm_seller_id` or `crm_opportunity_id` is `409 identity_conflict`.
- The CRM keeps the open handoff as the only one on the Conversations page, records the
  re-escalation against it, and notifies the open handoff's current recipient again that
  the customer is still waiting (the opportunity's current seller when there is one).
- Closure events always carry the `handoff_id` of the handoff the CRM keeps open.

## 3. Dev notice

We send it once 1.2 `handoff.created`, the `conversation_id` identity and the two closure
events are live on dev. Until then keep handoffs at `protocol_revision` `1.1`.
