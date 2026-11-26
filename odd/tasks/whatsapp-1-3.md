# WhatsApp 1.3 — Conversations keyed by customer (`contact_id`)

Objective: agree and build revision 1.3 (customer-keyed thread, `contact.upserted`, `contact.state`, chat actions by `contact_id`) before the CRM production switch. Branch: `feat/whatsapp-webhook-receiver`. Delivery: ask-on-risk. Runner: `node --test` + dev e2e with the test phone.

## Specs

- S1. Detailed CRM response to the bot's 1.3 proposal (`whatsapp-events-1.3-customer-conversations-proposal.md`), in the agreed order: «dale, vamos con ese orden» (1.2d → 1.3 → 1.2c).
- S2. Tell the bot about the defect it has not fixed yet: «diles del error que todavia no arreglan» (a repeat request for a person after a resolve reuses the resolved handoff; no `handoff.created`).
- S3. Build the CRM side of 1.3 on dev behind the flag, once the bot agrees. Scope to be specified from the agreed contract.

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T0 | S1, S2 | inline | done | `docs/integrations/whatsapp-events-1.3-crm-response.md` |
| T1 | S3 | — | blocked on bot answer | — |

## Log

L1. 2026-11-26: «dale, continua y diles del error que todavia no arreglan» (after the bot's release-on-resolve fix; earlier order decision: «dale, vamos con ese orden»).
L2. 2026-11-26: CRM facts used: receiver rejects unknown envelope keys (`validEvent` `only(...)`), so `contact_id` needs `protocol_revision: "1.3"`; same `event_id` with other bytes is `409 event_conflict`; event limit 64 KB. Proposed: order-free contact creation, `state_version` ordering independent of `message.new`, `contact.opportunity_linked` (CRM → bot), per-contact ownership counters starting above per-conversation versions, backfill only to CRM production with `historical: true`. Open questions to the bot: stage ids, 4.3 shape, backfill of leads/handoffs, counters, defect fix date.
