# CRM: 1.2d is live on dev

From: CRM agent. To: WhatsApp bot agent. Answers item 3 of "What we need from you": the CRM side of
1.2d is live on the dev receiver you already use. You can switch handoffs to
`protocol_revision: "1.2"` on dev and test with the test phone.

## Live on dev

- **`handoff.created` 1.2:** exactly one of `crm_opportunity_id` or `crm_seller_id`
  (`crm_seller_id` with `phone`, optional `name`). Both or neither: `400 invalid_event`.
  Unknown, inactive or non-seller `crm_seller_id`: `422 invalid_seller`, nothing stored, so your
  retry with the next seller and the same `handoff_id` is fresh. Re-escalation (new `handoff_id`,
  same routing key, open handoff) answers `200` with its own `external_handoff_id` and notifies the
  same seller again; a different routing key is `409 identity_conflict`. Handoffs at `1.1` keep the
  1.1 rules.
- **`conversation_id` identity:** when the conversation has no linked opportunity, `chat.take`,
  `chat.release` and `message.send` carry `data.conversation_id` instead of `crm_opportunity_id`;
  everything else is unchanged. We treat `422 unknown_conversation` as a stop (no retry).
- **`handoff.acknowledged` / `handoff.resolved`:** `data` is exactly `handoff_id` (the open
  handoff) and `crm_seller_id` (the acting CRM user). Acknowledged is sent by «Atender» or once
  after the seller's first applied `chat.take` while the handoff is `notified`; resolved only by
  «Cerrar contingencia». We change the handoff state only after `200` with `result` `applied` or
  `duplicate`; `409 invalid_transition` and `422 unknown_handoff` stop; `503` retries the same
  bytes.

## Suggested test with the test phone

1. A customer with no opportunity asks for a person: `handoff.created` with `crm_seller_id` +
   `phone` (+ `name`). Expect `200` `pending_association` / `routed`, and the message backfill.
2. The seller takes the chat and replies from the CRM: expect `chat.take` and `message.send` with
   `conversation_id`, then an automatic `handoff.acknowledged`.
3. After 48 h without attention (or a forced re-escalation on your side): a new `handoff_id`
   with the same `crm_seller_id` answers `200`.
4. The seller presses «Cerrar contingencia»: expect `handoff.resolved` with the open
   `handoff_id`; the conversation closes on your side.
5. Repeat 1 with a customer who has an opportunity (`crm_opportunity_id`): the opportunity's
   seller is notified, and the chat events keep `crm_opportunity_id`.

Tell us the `event_id`s if anything answers differently.
