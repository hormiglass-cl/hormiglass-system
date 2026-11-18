# WhatsApp conversations in the CRM (history, message.send, Conversations page)

Objective: sellers work WhatsApp from the CRM: the opportunity's WhatsApp tab shows the full history, they reply with `message.send`, and a Conversations page lists every handed-off conversation. Precondition set by the owner before CRM production.
Branch: `feat/whatsapp-webhook-receiver`. Delivery: `ask-on-risk`. Tests: `node --test tests/whatsapp-*.test.mjs`, SQL tests on dev rolled back, `npm run lint`, `npm run lint:design`, `npm run build`. Dev DB `whbqrracrxmeuyerrbdg` only; no production, no Vercel, no PR to `main` until the user asks.

## Specs

Source: `~/Downloads/whatsapp-events-1.2-conversations-bot-proposal.md` (bot, 2026-11-18).

- **S1 History.** "Opportunity → WhatsApp tab: the full conversation history." Render the `message.new` events of the opportunity in order of the message's `sent_at` (the envelope `occurred_at` is not stored; see L5), with the sender (`customer`, `bot`, `seller`, `system`; `crm_seller_id` when a seller wrote it). Media is placeholder text for now.
- **S2 Read access.** Messages are readable only through a checked server path (same visibility rule as the lead panel and chat state), never by opening `whatsapp_messages` to every client.
- **S3 message.send (bot proposal).** `{"schema_version":1,"protocol_revision":"1.2","event_id":"crm-…","type":"message.send","occurred_at":"…","data":{"crm_opportunity_id":"…","crm_seller_id":"…","client_message_id":"…","ownership_version":4,"text":"…"}}`, same endpoint, signature and outbox rules as `chat.take`. Text only, 1–4,096 characters. Response `200 {"event_id","result":"sent","message_id":"wa-prod-message-…","ownership_version":…}`; the later `message.new` with that `message_id` is the confirmation, not a new message. `503 receiver_unavailable`: not sent, retry the same bytes; the seller sees it as not sent. `409 ownership_conflict` when another seller holds the chat.
- **S4 Implicit take (user, L2).** "Si" to the bot's proposal: the first reply takes the chat when the bot holds it, with the same rules as `chat.take`: only the assigned seller or an admin may send.
- **S5 Conversations page.** "every conversation the bot has handed off, with a chat where the seller reads and replies to the customer." Now: qualified leads. Contingency handoffs arrive with 1.2d (A4).
- **S6 Order (user, L2).** 1 `message.send`; 2 1.2d A4 handoffs; 3 1.2c opportunity events; 4 CRM production.

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T1 | S1, S2 (history read path + WhatsApp tab history) | inline | done | SQL RED (function missing) -> GREEN; UI RED 3 -> GREEN; WhatsApp 107/107; eslint, tsc, lint:design clean; dev apply; 20 messages visible in the Orca browser. See L4. |
| T2 | S3, S4 (message.send: outbox, route, composer in the tab) | inline | pending | |
| T3 | S5 (Conversations page on real data) | inline | pending | |
| T4 | S3–S5 live test with the bot on dev | inline | pending | |

## Log

- L1 (2026-11-18, user): "lee la carpeta de descarga y ve el ultimo archivo del agente del bot" — bot proposal for history, Conversations page and `message.send`.
- L2 (2026-11-18, user): "Si, pero ojo con el tema del historial porque lo estoy viendo en la pagina, y nada se guarda, la pestaña de whatsapp esta vacia" — accepts the new order and the implicit take on the first reply.
- L3: Facts. Messages are stored: `whatsapp_messages` (id, external_message_id, conversation_id, content jsonb {text, sent_at, sender, message_id, direction}, created_at); conversation `wa-prod-conversation-567` has 20 rows, including live 4867 (customer, inbound) and 4868 (bot, outbound). The tab is empty because no UI reads them and the table has RLS with no policy and no `authenticated` grant. `app/conversaciones` is the frontend-only demo. `whatsapp_area_recipients` is empty (needed for A4 in 1.2d).
- L4 (2026-11-18, user): "si, arranca con el historial". Migration `20261118130000_whatsapp_opportunity_messages.sql`: SECURITY DEFINER `whatsapp_opportunity_messages(opportunity)` for active users only (same visibility as the lead panel), null when unlinked, messages of the linked conversation ordered by `sent_at` with sender, direction, text, `crm_seller_id` and seller name; applied to dev as `whatsapp_opportunity_messages`. UI: `lib/whatsapp/history.ts` maps senders (customer, bot -> assistant, seller with their name, system -> event); `ChatThread` gained optional `label` and per-message `author` (demo output unchanged, pinned by test); `WhatsAppHistorySection` re-reads with `watchChatState`; shown under "Atención del chat" in the WhatsApp tab. Observed: the internal-comment composer of the activity panel still shows under the WhatsApp tab (pre-existing); the history opens at the oldest message.
- L5: Independent verifier on 33db81a: S1 PASS, S2 PASS, no blockers (anon denied, direct table read denied, no-user `forbidden`, schema prevents cross-conversation leaks, 20 messages on dev in `sent_at` order, demo output unchanged). Advisories: the bot's wording says `occurred_at` but only `data` (with `sent_at`) is stored, so S1 now names `sent_at`; the `sent_at` cast relies on the receiver's format check (v1.1 lines 271-273), so a manual insert with a bad value would break the history.
- L6 (2026-11-18, user): "dale" — history opens at the newest message and follows new ones only while the reader is at the end (`shouldStickToBottom`, reader distance tracked on scroll, before new messages grow the list). RED (not a function) -> GREEN; WhatsApp 108/108 before the fix of my own first draft (distance measured after growth), UI 14/14 after; eslint, tsc, lint:design clean; Orca browser: scrollTop 1940 of 1940 on open.
