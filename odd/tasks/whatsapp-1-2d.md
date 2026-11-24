# WhatsApp 1.2d — contingency handoffs in the CRM
Objective: route every contingency handoff to one seller, show and answer handed-off conversations without an opportunity, and close handoffs from the CRM. Branch: `feat/whatsapp-webhook-receiver` (to confirm). Delivery: ask-on-risk. Tests: node test suites under `tests/`, SQL probes on dev only.

## Specs
S1. Bot proposal `whatsapp-events-1.2d-bot-proposal.md` (owner decisions): «Claims go to post-sale. Every other contingency handoff goes to sales.» «Post-sale is the sales team.» «One owner per handoff, never a fan-out»: the opportunity's current seller, otherwise the seller in `crm_seller_id`. 1.2 `handoff.created` carries exactly one of `crm_opportunity_id` / `crm_seller_id`; invalid seller `422 invalid_seller`; response `pending_association` + `routed`; no opportunity or case is fabricated. CRM asks for `phone` + optional `name` with `crm_seller_id` (response doc §1; pending bot answer).
S2. Owner choice: «vamos con la 1» — `conversation_id` as the alternative identity for `chat.take`, `chat.release` and `message.send` when there is no opportunity; only the routed seller or an admin can act. The Conversations page lists handed-off conversations without an opportunity, assigned to the routed seller.
S3. `handoff.acknowledged` (button «Atender», or first applied `chat.take` while `notified`) and `handoff.resolved` (button «Cerrar contingencia», confirmed), same outbox/signing as `chat.take`; `409 invalid_transition` / `422 unknown_handoff` stop and are shown.
S4. Constraints: dev only, never production or `main`; no changes to the partner's branches; DB changes as new migrations; live tests only with the test phone.

## Tasks
T0 | — | inline | pending | Send `docs/integrations/whatsapp-events-1.2d-crm-response.md` to the bot; wait for answers to §1 (phone/name) and §4. | commit: —
T1 | S1 | inline | pending | Receiver: 1.2 `handoff.created` validation + routing to `crm_seller_id`, stored phone/name. | commit: —
T2 | S2 | inline | pending | Chat identity by `conversation_id`: state, take/release, send, outbox, history, Conversations list. Risk: items 1–2 (stored data, permissions). | commit: —
T3 | S3 | inline | pending | Acknowledge/resolve outbox events and UI actions. | commit: —
T4 | S1–S4 | verification | pending | Dev e2e with the test phone. | commit: —

## Log
L1. User (2026-11-23): «/Users/juanpablovonmarttens/Downloads/whatsapp-events-1.2d-bot-proposal.md mensaje del agente del bot». Analysis: chat stack keyed by opportunity via `whatsapp_lead_links` (`whatsapp_crm_outbox.opportunity_id NOT NULL`, RPCs take `p_opportunity_id`); handoff without opportunity carries no customer identity.
L2. User (2026-11-23): «vamos con la 1» (conversation_id identity, not a minimal prospect). CRM response drafted.
L3. Base cleaned before 1.2d: 6f54ac8, 56b87dc, cf55ed2. Waiting for the bot answers (T0).
