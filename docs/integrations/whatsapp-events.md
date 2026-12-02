# WhatsApp inbound receiver — proposed v1 and revision 1.1 contract

**Development database updated through 1.3; this is not a bot activation or a production deployment.** This is a technical proposal for the bot agent to agree and implement. It accepts the four legacy inbound event types atomically, with a proposed opt-in revision 1.1 for richer handoffs and `ownership.taken`. **Revision 1.1 is applied in the development project only (see Development status below); it is not deployed to production.** See [the bot-facing response](whatsapp-events-crm-response.md) for the amendment and remaining blockers. It does **not** establish ClickUp parity or replace the bot's existing workflows.

## Revision 1.3 receiver: customer-keyed thread (schema applied in dev)

Agreed in [the CRM 1.3 response](whatsapp-events-1.3-crm-response.md) and [the closed-history answer](whatsapp-events-1.3-crm-closed-history.md). Events with `"1.1"`, `"1.2"` or no revision keep every rule below; `contact_id` outside `"1.3"` is `400 invalid_event`.

**Envelope.** `contact_id` (same id format as `event_id`) is required on every 1.3 event. `conversation_id` is required on `lead.qualified`, `handoff.created`, `message.new`, `ownership.taken` and `ownership.released`, and absent on `contact.upserted` and `contact.state`. The first 1.3 event that names an unknown `contact_id` creates the thread (no phone or name until `contact.upserted`). A conversation belongs to one contact: naming it under another one is `422 contact_mismatch`, and nothing is stored.

| Type | `data` | 200 result |
|---|---|---|
| `contact.upserted` | `revision` (1–2147483647), `phone` (E.164), optional `name` (1–200; absent or `null` means no name, each revision replaces the previous one) | `{event_id, result}`: `applied`, `ignored_stale` (revision not higher), `duplicate` (same `event_id` replayed) |
| `contact.state` | `state_version`, `state` (`ready_to_quote`, `handed_off`, `seller_held`, `qualifying`, `idle`), `changed_at` (UTC), optional `progress` (integer 0–100 or `null`), `stage` (`^[a-z][a-z0-9_]{0,63}$` or `null`; unknown ids are stored), `conversation_id` (or `null`) | same as `contact.upserted`, ordered only by `state_version` |
| Other types | the 1.2 `data`, plus the backfill fields below | the 1.2 result of the same event |

**Backfill fields** (only `"historical": true`; any other value, or a backfill field on a type that does not take it, is `400`):
- `lead.qualified`: `outcome` is required with `historical` (`won`, `lost`, `open`); `closed_at` (UTC) is required for `won`/`lost` and absent for `open`. `open` creates the opportunity as in 1.2 and notifies nobody. `won`/`lost` are stored in the contact's history only (`whatsapp_historical_leads`), with no customer or opportunity: `{event_id, status: "historical", crm_customer_id: null, crm_opportunity_id: null}` (`status: "duplicate"` on replay).
- `handoff.created`: optional `resolved_at` (UTC), only with `historical`. With it, the handoff is stored `resolved`, without routing keys being required and without notifying: `{event_id, external_handoff_id, crm_case_id: null, crm_opportunity_id, status: "historical"}`; a `crm_opportunity_id` that does not exist is `422 invalid_opportunity`. Without it, the 1.2d rules apply in full.
- `message.new`: stored with `whatsapp_messages.historical = true`; content keeps the 1.2 fields only.

**Ownership.** The customer's counter (`whatsapp_contact_ownership`) decides, whatever conversation the event names. A version higher than the customer's updates it and the named conversation's row, as in 1.2. A lower or equal one changes nothing and answers the customer's current state; the same version with another state is `409 ownership_conflict`. The answer always carries the customer's version.

### Revision 1.3 CRM → bot chat actions (dev schema; bot not activated by this rollout)

Requires `20261127100000_whatsapp_contact_chat_commands.sql` and a bot that accepts the [agreed 1.3 command contract](whatsapp-events-1.3-crm-response.md#4-chat-actions-keyed-by-customer). Do not enable on dev or production until coordinated with the bot.

- `chat.take`, `chat.release` and `message.send` carry **exactly one** of `data.contact_id`, `data.crm_opportunity_id` or `data.conversation_id`. Missing or multiple keys are `400 invalid_event` on the bot. Once the CRM knows the contact, it sends `protocol_revision: "1.3"` with **only** `data.contact_id`, even if the request used a linked opportunity or episode. Unmapped targets keep their 1.2 identity and permissions. Signing, transport and retries are unchanged.
- The authenticated CRM routes `POST /api/integrations/whatsapp/chat` (`action: "take" | "release"`) and `POST /api/integrations/whatsapp/messages` (`client_message_id`, `text`) accept exactly one of `contact_id`, `opportunity_id` or `conversation_id`. Missing, multiple or malformed keys are `400 {"error":"invalid_request"}` without preparing or sending an event. An unknown contact is `404 chat_not_linked`.
- Any active seller (CRM business role `ventas`, database role `user`) or admin can act on a contact, even during `qualifying`. The CRM gets `crm_seller_id` from the session's `usuarios.id`; the bot's admin mapping remains `crm_is_admin`, not a client-supplied flag. Another holder blocks take or send with `409 ownership_conflict`; release remains for the holder or an admin on their behalf (using the holder's seller ID).
- The outgoing `ownership_version` is the contact's last confirmed version, floored at the highest known version of any mapped episode (or zero when neither exists). The bot's first new contact version must exceed every version it issued for those episodes. Legacy episode versions do not establish a contact holder: an existing lease needs a 1.3 ownership event before the CRM can release it by contact. A take or release only changes CRM ownership after a confirmed newer version or its webhook echo. A late confirmation cannot roll back that counter. `message.send` does not advance ownership. The command lease and immutable retry bytes are shared across all aliases of one contact. A message ID bound to another target, including a pre-link legacy intent, is never repurposed or resent under a different identity.
- Explicit `handoff.acknowledged` and `handoff.resolved` still use `handoff_id` and their existing permissions. Legacy takes still queue an acknowledgement as before. When a known-contact take starts from an opportunity or conversation alias and the actor may acknowledge that exact episode's notified handoff, the applied take queues that acknowledgement by `handoff_id`. Retries retain the original episode context; a direct-contact take does not select a handoff. An acknowledgement that remains queued can still be sent with «Atender».
- The grouped Conversations inbox uses the confirmed contact holder when available. Unmapped legacy rows retain their episode behavior.

### Conversations by contact (local only)

Requires `20261127130000_whatsapp_contact_inbox.sql` and `20261127140000_whatsapp_guarded_handoff_commands.sql`.

- `whatsapp_contact_inbox` lists each contact once: listo para cotizar → derivado a una persona → en atención por un vendedor → en calificación → inactivo. Within each state the server sorts by descending progress and then latest inbound message, putting missing inbound times last. Outbound messages may change the preview but do not change that ranking. Legacy unmapped rows retain their existing order and notification links; a mapped `?conversacion=` alias opens the contact without selecting a ficha.
- `whatsapp_contact_history` shows messages and won/lost lead history in server order. The closed lead shows its outcome, title, requirement and closing date. `whatsapp_contact_inbox_chat_state`, ownership actions and message sends use the contact ID, not an episode; taking a contact chat does not acknowledge a case.
- The customer card shows each linked opportunity and actionable case separately. **Reintentar aviso** resends only the selected `opportunity_id`. Creation needs a real episode; when there is more than one available episode, the seller chooses the conversation in the creation form.
- **Atender** and **Resolver** post to `/api/integrations/whatsapp/handoff` using `action: "acknowledge"` or `"resolve"`, the selected case's `expected_handoff_id`, and exactly one of `opportunity_id` or `conversation_id`. The server checks the case when preparing the command. `409 handoff_changed` means the case was replaced; `404 no_open_handoff` means it is no longer open on that target. The UI displays the refusal, refreshes, and does not retry against a different case or without the guard. An invalid expected ID returns `400 invalid_request`. Legacy callers omitting the field keep their existing behavior.

### Revision 1.3 `contact.opportunity_linked` (dev schema; no live dispatch tested)

Requires `20261127120000_whatsapp_contact_opportunity_link.sql`. Agreed in [§4.3 of the CRM 1.3 response](whatsapp-events-1.3-crm-response.md#43-an-opportunity-created-in-the-crm) and the bot's 1.3 reply. Same endpoint, signing, outbox and retries as `chat.take`.

- **Where.** Active sellers and admins see «Crear oportunidad» in the Conversations customer card of an eligible 1.3 contact, including after a finished sale. Legacy conversations without a contact cannot create from the card. The dialog uses the same fields as «Nueva oportunidad» in Ventas: title (required, 1–200), sale type, «Sólo material» or «Instalación», and an optional due date. It shows the customer's name and phone; if the contact and handoff lack a phone, the CRM uses the linked customer's existing phone without updating it.
- **Route.** `POST /api/integrations/whatsapp/contact-opportunity` with `{"action":"create","conversation_id","title","sale_type","modality":"solo_material"|"instalacion","due_date":"YYYY-MM-DD"|null}`. Any other shape is `400 invalid_request`. Refusals: `403 forbidden` (only active sellers and admins), `404 contact_not_linked` (the conversation has no 1.3 contact), `409 opportunity_exists` (the contact has any non-lost opportunity in progress, in any episode), `409 ambiguous_customer`, `422 phone_required`, `422 rut_required`. `entregada`, `prod_finalizado`, `rev_entregado` and `rev_postventa` are finished; all other non-lost stages block. On success: `200 {"opportunity_id","code","notice":{"status","http_status","error_code"}}`.
- **What the CRM stores.** One user-session RPC (`whatsapp_contact_opportunity_create`) does it all in one transaction: the customer is the contact's, else the one matching the contact's phone, else a new one with the contact's name and phone (same rules as the receiver); the opportunity has `origen` `WhatsApp`, stage `nueva`, code `OP-WA-<uuid>` and the caller as seller; the conversation gets a lead link at `revision` 0 (no bot lead yet; the «Ficha WhatsApp» panel shows nothing); the outbox keeps the exact body `{"schema_version":1,"protocol_revision":"1.3","event_id":"crm-<uuid>","type":"contact.opportunity_linked","occurred_at":"…","data":{"contact_id":"…","crm_opportunity_id":"<uuid>","crm_seller_id":"<uuid>"}}`.
- **Bot answer.** `200 {"result":"applied"|"duplicate"}` → `applied`; `409 identity_conflict` and `422` (unknown `contact_id`, invalid seller) → `rejected` with the bot's error code; `503` or no answer after three attempts → `retryable`. The opportunity is kept in every case. The existing Conversations read exposes only the persisted notice status, HTTP status and error code to active sellers/admins on mapped rows, so the card shows the outcome even after reload. `{"action":"resend","opportunity_id"}` resends the same stored `event_id` and bytes (`409 nothing_to_resend` when none is pending, `409 command_in_progress` while a send without a recorded result is under 60 seconds old). Neither refusal confirms delivery. A new sale retires the prior sale's unfinished notice without rewriting its bytes. The notice never blocks, cancels or shows as a chat command.
- **Later bot events.** A 1.3 `lead.qualified` may carry `crm_opportunity_id` (not on a `won`/`lost` historical lead). For a lead the CRM does not know yet, the CRM-created link of that opportunity (or, without the key, of the same conversation) takes the lead's id and conversation; the lead is then stored as a correction of that opportunity: `{event_id, crm_customer_id, crm_opportunity_id, status: "updated"}`, values the seller set wait for review, and no second opportunity is created. An unknown or foreign `crm_opportunity_id` is `422 invalid_opportunity`; a known lead naming another opportunity is `409 identity_conflict`. A `handoff.created` with that `crm_opportunity_id` attaches to it as in 1.2d. When a sale succeeds a previous one in the same episode, the old link keeps its opportunity, lead identity and corrections. Explicit late events targeting that link cannot replace the episode's current opportunity; an unkeyed lead can only adopt the current CRM-created link.

## Revision 1.2a wire contract (local; not live on dev yet)

The local validator accepts `protocol_revision: "1.2"` alongside legacy and `"1.1"`. **Do not switch the bot to 1.2 until its SQL migration is applied and development is explicitly confirmed ready.** The sections below describe legacy/1.1 unless overridden here; their request fields and response keys remain unchanged. Unknown fields and unsupported revisions return 400 `invalid_event`.

### Structured `lead.qualified`

All existing required fields remain required. The following additions are optional **only under 1.2**. Text is nonblank, contains no NUL, and is bounded in characters; absent values mean no information, never a request to clear stored values.

| Fields | Accepted values |
|---|---|
| `customer_type`, `tax_document`, `fulfillment`, `urgency` | `natural\|company`; `boleta\|factura`; `delivery\|install\|pickup`; `urgente\|alta\|media\|baja` respectively |
| `company`, `use_case` | Text ≤200 |
| `purchase_order`, `service`, `city`, `commune` | Text ≤100 |
| `address`, `desired_date`, `source_number` | Text ≤300; real calendar date `YYYY-MM-DD`; canonical international phone, respectively |
| `site` | Object with optional `terrain` (text ≤100), `truck_access`/`debris_removal` (booleans), `access_restrictions` (text ≤500) |
| `items` | Array of at most 50 objects; required `product` (text ≤200); optional nullable `variant`/`measurements` (text ≤200), `unit` (text ≤20), `quantity` (finite number >0) |
| `ai_summary` | Object with optional `lead_class`, `next_best_action`, `executive_summary`, `pain`, `scope`, `timing`, `obstacle`, each text ≤4000 |

Nested unknown keys are rejected. Optional top-level additions cannot be null; only the listed optional item properties allow null.

### Authors, ownership and results

- `message.new` requires `sender`: `customer|bot|seller|system`. Only `customer` is inbound; all other senders are outbound. `crm_seller_id` is required exactly for `seller`, and must identify an active `user`/`admin` (otherwise 422 `invalid_seller`).
- `ownership.taken` additionally accepts `source: "crm"`. Input under 1.1 still accepts only `clickup`; a stale 1.1 request can truthfully receive a newer authoritative state whose source is `crm`. Equal-version result checks remain exact.
- `ownership.released` requires `reason`: `seller_released|sla_expired|customer_new_quote|opportunity_closed`. The reason is stored, not added to response keys. Legacy/1.1 requests must not include it.
- `handoff.created` retains the 1.1 rules and response shape.
- A 1.2 lead result adds `status: created|updated|ignored_stale|duplicate`; a 1.2 message result adds `status: created|duplicate`. Identical event replay returns the stored identifiers with `status: "duplicate"`, unlike the exact legacy/1.1 stored-result replay. Equal lead revision with a different raw record remains 409 `revision_conflict`.

### SQL mapping and corrections (requires the 1.2a migration)

Install `supabase/migrations/20261111160000_whatsapp_events_v1_2.sql` after both original receiver migrations. This forward migration fails closed if the prerequisite receiver/completion function bodies have drifted. It has been tested in disposable local Postgres, **not applied remotely**.

- Creation maps `title` to `titulo`, address/commune/city to `direccion_obra` (city omitted when equal to commune), and items to product strings (`product variant quantity unit (measurements)`, absent/null optional parts omitted). `fulfillment` maps install to Instalación/instalacion/null, delivery to Suministro/solo_material/despacho_propio, pickup to Suministro/solo_material/retiro_cliente. Urgent/high priority is retained; media/baja becomes normal. Unsent fields retain database defaults.
- Only a newly created customer receives `customer_type` (`company` → juridica, otherwise natural), `company` (otherwise name) and the supplied RUT. A phone-matched customer is never overwritten on creation.
- Higher revisions, including legacy/1.1 corrections, compare mapped opportunity fields with `last_applied`. Apply only where the current value still matches that proven snapshot; otherwise replace the pending before/after proposal for that field. Customer changes always require review. Pipeline, assignment, amounts and notes remain untouched. The current assigned seller is notified with applied/pending counts.
- `address_components` remembers the bot's separate address/commune/city inputs across partial revisions; omitted components are retained without parsing the human-visible address. It does not change the raw record used for revision identity. A human address edit remains protected and receives a pending proposal instead.
- Existing lead links start with empty provenance; existing human values are not assumed bot-written. New links snapshot their mapped values and defaults. Corrections are bounded to seven opportunity and three customer fields. Tables/helpers remain service-role-only; the browser reaches them only through the panel RPCs below.
- The stored release reason accompanies ownership state. A newly applied `sla_expired` release notifies the previous mapped seller; stale releases and replay do not repeat that notification. Message content retains `sender` and, for seller authors, `crm_seller_id`.


### "Ficha WhatsApp" panel RPCs (requires `20261111170000_whatsapp_lead_panel.sql`)

Install after the 1.2a migration. Both functions are `SECURITY DEFINER`, executable by `authenticated` only, and refuse callers without an active CRM user (`forbidden`).

- `whatsapp_lead_panel(p_opportunity_id uuid)` returns `null` when the opportunity has no lead link, otherwise `{lead_id, revision, record, can_resolve, corrections}`. `record` is the stored bot record (event data without `revision`); `corrections` lists `{entity, field, before, after, revision, updated_at}`, opportunity fields first. `can_resolve` is true for `user`/`admin`.
- `whatsapp_resolve_correction(p_opportunity_id uuid, p_entity text, p_field text, p_expected_after jsonb, p_accept boolean)` requires `user`/`admin`. It takes the receiver's locks (link, opportunity, customer), then refuses with `correction_not_found` (no such pending correction), `correction_changed` (`p_expected_after` no longer matches the queued value; SQL `NULL` means JSON `null`) or `invalid_resolution` (`p_accept` is null). Accept writes the bot value to the opportunity or customer; discard keeps the current value. For opportunity fields both record the bot value in `last_applied`, so a later revision repeating it is not proposed again, while a differing human value keeps later bot changes under review. Customer fields have no snapshot and are proposed again whenever a later revision differs. It returns the refreshed panel.
- The sales page shows the panel in the opportunity summary instead of the "Integración pendiente" placeholder whenever a lead link exists.

These 1.2a rules override the legacy-only correction/replay descriptions below **once the migration is installed**. The rest of this document's operational status remains unchanged until development is explicitly verified.

### CRM → bot sender (1.2b) (requires `20261115120000_whatsapp_chat_commands.sql`; not yet applied to dev)

A seller or admin takes or releases the WhatsApp chat of an opportunity. The CRM never changes ownership optimistically: the chat shows as taken only after the bot replies `200 applied`.

- **Wire.** `POST <WHATSAPP_CRM_EVENTS_URL>` (the bot's `/webhook/crm-events`), `Content-Type: application/json`, `X-CRM-Timestamp` (10-digit Unix seconds) and `X-CRM-Signature: v1=<lowercase hex HMAC-SHA256(secret, timestamp + "." + raw body)>`. Body: `{"schema_version":1,"protocol_revision":"1.2","event_id":"crm-<uuid>","type":"chat.take"|"chat.release","occurred_at":"YYYY-MM-DDTHH:MM:SSZ","data":{"crm_opportunity_id":"<uuid>","crm_seller_id":"<uuid>","ownership_version":<last stored version or 0>}}`.
- **Who.** Take: the opportunity's assigned seller or an admin, sent with the actor's own `crm_seller_id`. Release: the current holder, or an admin on the holder's behalf (sent with the holder's `crm_seller_id`).
- **Outbox.** `whatsapp_crm_outbox` (service-role only) stores one row per event with the exact body text, written in the same transaction as the permission check. Statuses: `sending`, `retryable`, `applied`, `ignored_stale`, `rejected`, `abandoned`. Retrying the same command (same type, seller and base version) resends the same `event_id` and bytes with a fresh timestamp and signature; a different command marks older unsent rows `abandoned`. While a row is `sending` for less than 60 seconds, new commands for that conversation are refused (`command_in_progress`); an older `sending` row is resent as a retry.
- **Retries.** Up to 3 attempts per request, with backoff (250 ms, 750 ms) only on `503` and network errors. Every other status stops immediately. Replies are read up to 8192 bytes; only `status`, `error`, `ownership_version`, `holder_crm_seller_id` and `owner` are stored.
- **Outcomes.** The bot answers 200 as `{"event_id":…,"result":"applied"|"ignored_stale","ownership_version":n}` (key `result`, not `status`). `200 applied` with `ownership_version` → `applied`; ownership moves forward only when that version is higher than the stored one (take → `human`, seller, `source = crm`; release → `bot` with `release_reason = seller_released`), so the bot's `ownership.taken` / `ownership.released` echo at the same version is an identical no-op with no notifications. `200 ignored_stale` → nothing changes. A `200` without a known status and a valid version → `rejected` (`invalid_response`). `400`, `401`, `409` (`ownership_conflict` keeps `holder_crm_seller_id`), `413`, `422` and other statuses → `rejected`. `503` or no response → `retryable`.
- **RPCs.** `whatsapp_chat_state(p_opportunity_id)` and `whatsapp_chat_command(p_opportunity_id, p_type)` are `SECURITY DEFINER` for `authenticated`. State returns `null` without a lead link, otherwise `{ownership_version, owner, source, holder_crm_seller_id, holder_name, can_take, can_release, last_command}`, where `last_command` is `{type, status, http_status, error_code, holder_crm_seller_id, holder_name, updated_at}` or `null`. Command refusals: `forbidden`, `invalid_command`, `chat_not_linked`, `chat_not_taken`, `not_holder`, `already_holder`, `command_in_progress`. `whatsapp_chat_command_result(p_event_id, p_http_status, p_response, p_attempts)` is `service_role` only (`command_not_found`, `command_not_sending`, `invalid_result`).
- **Route.** `POST /api/integrations/whatsapp/chat` with `{opportunity_id, action: "take"|"release"}` and the user's session. Returns `{event_id, type, status, http_status, error_code, holder_crm_seller_id, ownership_version, owner}` with `200` once the outcome is recorded; refusals return `{error}` with `400`/`403`/`404`/`409`; `503 result_unrecorded` when the outcome cannot be stored (the row stays `sending`).
- **Configuration (server-only).** `WHATSAPP_CRM_EVENTS_URL` (`https://`, or `http://127.0.0.1` / `http://localhost` for local testing only) and `WHATSAPP_CRM_EVENTS_SECRET` (at least 32 characters and different from `WHATSAPP_EVENTS_HMAC_SECRET`). The feature also needs the receiver configuration above and `NEXT_PUBLIC_SUPABASE_URL` pointing at the same development project. When anything is missing or invalid the route answers `503 chat_commands_unavailable`.

## Development status (2026-11-06)

- Both migrations are applied to development project `whbqrracrxmeuyerrbdg` only; deployed function bodies match the repository files.
- Revision 1.1 is live in development: `protocol_revision: "1.1"`, `ownership.taken`, and `handoff.created` with `kind` `commercial` | `operational` | `complaint`, required `reason` and `priority`, and `area` per the routing table below.
- `clientes.rut` is verified **NOT NULL** in development. A `lead.qualified` for a phone that matches no existing customer must include `rut`; otherwise the receiver returns 422 `{"error":"rut_required"}` and writes nothing. A phone that matches exactly one existing customer reuses that customer, and `rut` may be omitted.
- Development sellers (`usuarios.id`, all active); any other UUID is rejected with 422 `invalid_seller`:
  - `7b726374-5516-429d-b993-fe18d7d421d6` — Juan Pablo (`admin`)
  - `439b17c7-2623-480a-910e-997a64f72727` — PRUEBA Vendedor 1 (`user`)
  - `bfc11153-a1ed-4c82-9875-38e136944f71` — PRUEBA Vendedor 2 (`user`)
  - `0831b5db-c97d-47d2-a799-fd2f999f0acc` — PRUEBA Vendedor 3 (`user`)

  The `PRUEBA` sellers are development-only test accounts (`@example.invalid`, no password; they cannot sign in).
- No area recipients are mapped yet, so `management`, `finance`, `scheduling` and `claims` handoffs return `routing_status: "pending_routing"`.
- The early development endpoint used a temporary Cloudflare tunnel. Since 2026-11-18, the bot uses a stable, tailnet-only Tailscale Serve URL. Keep the existing URL: if it returns `502`, check the local webhook gate on `127.0.0.1:3901` and the CRM on `127.0.0.1:3000`. See the [1.3 dev handoff](whatsapp-events-1.3-dev-live.md).
- **2026-11-11 update:** after the dev schema sync, `clientes.rut` is **nullable**, so a `lead.qualified` without `rut` for a new phone creates the customer with an empty RUT (the receiver only requires `rut` while the column is NOT NULL). Roles are now `admin`/`user`; the seller check accepts both.
- **2026-11-11 first real bot test (1.1):** `lead.qualified` without `rut` → 200 (customer and opportunity created, assigned to PRUEBA Vendedor 1); identical resend with a fresh signature → 200 with the same response and no new rows; correction as revision 2 → 200 on the same opportunity (stored in the lead link; the opportunity itself is not updated until 1.2a). The bot will prefix its ids per environment before production.

## Before connecting the bot

1. Agree this wire contract and share **development** seller UUID mappings with the bot agent (`usuarios.id`, not `auth_id` or ClickUp IDs). The bot owns rotation.
2. Complete the development schema preflight below; apply the original and amendment migrations in order to that development project only after approval.
3. Provision an independent dev service credential and random shared HMAC secret securely. Neither is currently supplied by this delivery.
4. Deploy an approved **HTTPS development CRM** endpoint; configure the bot to send to `POST /api/integrations/whatsapp/events`. No endpoint is deployed by this delivery.
5. Explicitly enable the receiver and test end-to-end in development. Keep existing ClickUp behavior running until broader parity is independently verified.

No production request, migration, deployment, `.env` edit, real bot change or ClickUp change is part of this work.

### Server-only configuration

| Variable (new) | Required value |
|---|---|
| `WHATSAPP_EVENTS_ENABLED` | Exactly `true`; missing/anything else disables the receiver |
| `WHATSAPP_EVENTS_SUPABASE_URL` | Exactly `https://whbqrracrxmeuyerrbdg.supabase.co` |
| `WHATSAPP_EVENTS_SERVICE_ROLE_KEY` | Explicit development service-role credential, never a browser/public variable |
| `WHATSAPP_EVENTS_HMAC_SECRET` | Independent shared secret, at least 32 non-whitespace characters; use a securely generated high-entropy value |

No shared Supabase client, cookie authentication or fallback URL/key is used. URL equality is literal: even a trailing slash, explicit port 443, credentials, query, fragment, alternative host, custom host or path is rejected **before network access**. The exact proxy path bypass occurs before cookie work; API siblings retain their existing behavior. Importing the route does not initialize a client or read configuration. Disabled/missing/invalid configuration returns `503 {"error":"receiver_unavailable"}` without network activity.

## Authentication and retries

Send `Content-Type: application/json`, UTF-8 body, maximum **65,536 raw bytes** (including whitespace). Unknown fields are rejected. Numeric `schema_version: 1` and signature `v1=` remain unchanged. Omit `protocol_revision` for strict legacy v1; explicitly send `protocol_revision: "1.1"` for the amendment below. Unknown/null revisions reject, including on otherwise valid events.

| Header | Format |
|---|---|
| `X-WhatsApp-Timestamp` | Ten decimal digits: Unix seconds at **delivery time** |
| `X-WhatsApp-Signature` | `v1=` followed by 64 lowercase hexadecimal HMAC-SHA256 characters |

Canonical signed bytes are **ASCII timestamp + ASCII `.` + unchanged raw body bytes**. There is no method, path, newline, JSON sorting, trimming or re-encoding in the signature. Comparison is constant-time after checking signature length/format. The timestamp must be within **±300 seconds**, inclusive, of the CRM clock. Synchronize clocks.

Bot-side Node example (illustrative; no real secrets):

```js
import { createHmac } from 'node:crypto';
const raw = Buffer.from(JSON.stringify(event), 'utf8'); // retain these exact bytes for retries
const timestamp = String(Math.floor(Date.now() / 1000));
const signature = 'v1=' + createHmac('sha256', sharedDevSecret)
  .update(timestamp + '.', 'ascii').update(raw).digest('hex');
// HTTPS POST to the agreed development endpoint, body: raw
// headers: X-WhatsApp-Timestamp: timestamp, X-WhatsApp-Signature: signature
```

**Retry with the same event ID and identical body bytes, but a fresh transport timestamp/signature.** A different JSON serialization is a different event payload, even if semantically equivalent. The receiver hashes raw bytes with SHA256. A committed duplicate returns the exact stored result; changed-byte reuse of an event ID returns 409. Do not regenerate event IDs after transport errors: a timeout can occur after commit. Use exponential backoff with jitter for 503/network errors; reconcile 400/401/409/422 before retrying. There are no automatic server-side retries or redirects.

## Envelope and event examples

All events use this envelope:

```json
{
  "schema_version": 1,
  "event_id": "evt-20261104-001",
  "type": "lead.qualified",
  "conversation_id": "wa-conversation-123",
  "data": {
    "lead_id": "bot-lead-456",
    "revision": 1,
    "phone": "+56912345678",
    "name": "Development Test",
    "rut": "12345678-5",
    "crm_seller_id": "10000000-0000-4000-8000-000000000001",
    "title": "Glass requirement",
    "requirement": "Supply and install glass; dimensions pending"
  }
}
```

Example identity numbers/UUIDs above are placeholders, not provisioned accounts. `event_id`, `conversation_id`, `lead_id`, `handoff_id`, `message_id`: 1–128 ASCII characters, first alphanumeric, remaining alphanumeric or `. _ : -`. IDs are global within this bot integration, not per conversation. Do not reuse them for another entity. Revision/version: integer 1–2,147,483,647.

### `lead.qualified`

The example above shows all allowed fields. `rut` is optional in the protocol **only when the target schema permits it or the phone matches an existing customer**. No RUT is invented, and no schema is relaxed. Name/title: nonblank, up to 200 characters; requirement: nonblank, up to 16,000; supplied RUT: nonblank, up to 32. Phone is canonical international `+` followed by 8–15 digits, first digit nonzero. Seller must be an active `user` or `admin` in `usuarios`; there is no local rotation or fallback seller.

The RPC normalizes stored customer phones to digits. Exactly one match is reused; multiple matches return `ambiguous_customer` without writes. A new customer and new opportunity are created atomically with UUID-based `OP-WA-<full-uuid>` code. External lead and conversation link to the same customer/opportunity permanently. A conflicting identity is rejected. Different external leads may share a customer but not an opportunity.

Corrections use a **new event ID, same lead/conversation/phone and increasing revision**. Same revision/same data is accepted; same revision/different data is `revision_conflict`; older revisions are acknowledged without changing the latest requirement. A SHA256 of normalized JSONB requirement data accompanies the revision. Newer requirements are stored separately in the service-only `whatsapp_lead_links.bot_requirement`, and a notification goes to the opportunity's **current seller**. Pipeline, assignment, financials, products and human notes are never overwritten. A corrected seller field does not reassign the opportunity. The notification is created in the existing table, but a human review screen for this separate requirement is not connected yet.

Result: `{"event_id":"evt-20261104-001","crm_customer_id":"<uuid>","crm_opportunity_id":"<uuid>"}`.

### `handoff.created` — legacy v1

Use the same envelope, replacing `type`, `event_id` and `data`:

```json
{
  "handoff_id": "bot-handoff-1",
  "kind": "complaint",
  "description": "Customer reports damaged glass",
  "crm_opportunity_id": "20000000-0000-4000-8000-000000000001",
  "postventa_type": "dano_transporte"
}
```

`kind`: `complaint` or `operational`; description: nonblank, up to 16,000 characters. Opportunity UUID and Postventa type are optional **for complaints only**. Supported types: `producto_defectuoso`, `problema_fabricacion`, `problema_instalacion`, `dano_transporte`, `uso_incorrecto`, `movimiento_terreno`, `trabajo_adicional`, `dano_terceros`, `faltante`, `defecto`, `cantidad_adicional`, `otro` (default). This event does not authorize quantities/additional works automatically.

A complaint uses the supplied valid opportunity or the conversation's linked opportunity. Conflicting supplied-vs-linked opportunities are rejected. A supplied unknown opportunity, or no linked opportunity, is preserved as `pending_association`: **no fake sale/customer/case**. A valid association inserts existing `postventa_casos`, `estado=recibido`, `tipo` as above, actual seller in `vendedor_id`, customer in `cliente_id`, and no fabricated `responsable_id` or logistics `evento_id`. `PV-WA-<full-case-uuid>` folios avoid collisions without changing/calling the shared count-based generator.

An operational handoff is distinct stored work, not Postventa. Example data: `{"handoff_id":"bot-handoff-2","kind":"operational","description":"Delivery scheduling needs a person"}`.

Result keys: `event_id`, `external_handoff_id`, `crm_case_id` (UUID or null), `crm_opportunity_id` (UUID or null), `status` (`associated`, `pending_association`, `operational`). Retrying the same handoff ID with a new event ID and identical data never creates a second case or resets human management. Changed immutable handoff data returns `identity_conflict`. Original event duplicates always return their stored result, even after later association.

### Controlled pending association (service only)

`public.whatsapp_associate_handoff(p_handoff_id text, p_opportunity_id uuid)` associates one existing complaint with a valid existing opportunity. It uses the **same case insertion path as ingestion**, takes the integration lock, preserves the handoff identity and returns `crm_case_id`, `crm_opportunity_id`, `status=associated`. Same association retries return the same case; reassociation conflicts. Unknown handoff/operational handoff: `invalid_event`; unknown opportunity: `invalid_opportunity`. It never modifies existing case state/management.

This is **not a public HTTP endpoint**. A future authenticated human UI/server action must validate operator authorization and call this RPC server-side with the service credential. That UI is **not connected**; do not put the service key into the browser or grant this RPC to authenticated users to work around it.

### `message.new`

```json
{
  "message_id": "wa-source-message-1",
  "direction": "inbound",
  "text": "Hello, I need a quotation",
  "sent_at": "2026-11-04T12:00:00Z"
}
```

Direction: `inbound` or `outbound` (history projection, **not an outbound send command**). Text: nonblank, up to 16,000 characters. `sent_at`: UTC ISO date-time with seconds, optional 1–3 fractional digits, `Z` suffix. Source message ID is immutable across conversations. A new event ID with the same message returns the same `crm_message_id`; changed content/conversation conflicts. Results: `event_id`, `crm_message_id`. Text messages only in this v1; attachments/read receipts require future contract work. No continuous inbox UI is connected.

### `ownership.released` — legacy v1

```json
{"version": 3}
```

A versioned inbound projection that the bot owns the conversation. Only a higher version updates storage; stale events return the latest `ownership_version`. Result: `event_id`, `ownership_version`, `owner=bot`. It is **not** a scheduler, bot command, SLA timer or proof that an external action occurred. The frontend's existing mock timer is untouched.

## Proposed revision 1.1 (explicit opt-in)

Add `"protocol_revision":"1.1"` at the envelope root. Lead/message schemas and results are unchanged. All unknown fields/types reject, and the HMAC still signs the complete unchanged raw bytes. Do not add amendment fields to legacy envelopes.

### Handoff routing and association

All revision 1.1 handoffs require `handoff_id`, `kind`, `description`, **`reason` and `priority`**. Reason is a stable lowercase snake_case identifier, 1–64 ASCII characters, regex `^[a-z][a-z0-9]*(_[a-z0-9]+)*$` (no leading/trailing/double underscore). Priorities: `urgente`, `alta`, `media`, `baja`.

| Kind | Area | Association and recipients |
|---|---|---|
| `commercial` | Required: `sales` or `management` | Supplied/linked opportunity; notify its **current active** commercial seller, never the original bot assignment. Management additionally requires explicit mapped recipients. |
| `operational` | Required: `finance` or `scheduling` | No opportunity field allowed and no implicit sale link; requires explicit mapped active recipients. |
| `complaint` | Absent implies `claims`; only explicit `claims` allowed | Existing linked/pending Postventa path, including optional supported `postventa_type`. Case creation does not require a recipient mapping and never invents `responsable_id`; claims notifications require explicit active mapped recipients. |

Opportunity UUID remains optional for commercial/complaint only. A supplied UUID conflicting with the conversation link rejects with `identity_conflict`. An unknown UUID/no known sale remains pending; no opportunity is fabricated. Controlled later association cannot replace an already associated sale or conflict with a conversation link. Existing human assignment/stage/financials/notes/case management are untouched.

```json
{
  "schema_version": 1,
  "protocol_revision": "1.1",
  "event_id": "commercial-001",
  "conversation_id": "wa-conversation-123",
  "type": "handoff.created",
  "data": {
    "handoff_id": "commercial-handoff-001",
    "kind": "commercial",
    "area": "management",
    "reason": "manager_requested",
    "priority": "alta",
    "description": "Customer requests a manager"
  }
}
```

Revision 1.1 handoff results have exactly the five legacy keys plus `routing_status` (`pending_routing` or `routed`). Status is `associated` or `pending_association` for commercial/complaint, `operational` for operational. Commercial `crm_case_id` is always null; associated complaints have actual case/opportunity UUIDs. Pending association implies null case/opportunity and pending routing. Missing/inactive recipients are never acknowledged as routed. Management may notify the current seller while still pending the required management route. Mapping multiple recipients means fan-out to all active configured users; inactive mappings do not count as delivery targets. Sales ignores area mappings and requires the current active `user`/`admin` seller. No roles/calendar flags are used to guess recipients.

```json
{"event_id":"commercial-001","external_handoff_id":"commercial-handoff-001","crm_case_id":null,"crm_opportunity_id":null,"status":"pending_association","routing_status":"pending_routing"}
```

### Service-only routing setup and completion

`whatsapp_area_recipients(area, usuario_id)` is an integration-specific directory; **no real identities are seeded**. An authorized service operator must explicitly configure each required area. These illustrative SQL calls are a future approved-dev setup recipe, **not commands executed by this delivery**. Verify the placeholder users exist and are active before substituting approved development IDs:

```sql
-- Service-controlled only; placeholder UUIDs, not provisioned recipients.
INSERT INTO public.whatsapp_area_recipients(area, usuario_id)
VALUES ('management', '10000000-0000-4000-8000-000000000010')
ON CONFLICT (area, usuario_id) DO NOTHING;

-- Retry routing an already associated/operational handoff after configuration.
SELECT public.whatsapp_complete_handoff('commercial-handoff-001');
-- Associate a pending commercial/complaint with a verified existing development sale and route.
SELECT public.whatsapp_complete_handoff(
  'commercial-handoff-001', '20000000-0000-4000-8000-000000000010'::uuid
);
```

Completion returns the handoff result without `event_id`. It uses the same lock and complaint case-creation function as ingestion. Reassociation conflicts; unknown supplied service opportunity returns `invalid_opportunity`; operational cannot be associated. Repeated delivery/completion never duplicates notifications for the same handoff+recipient, even if that user is both seller and mapped manager. Changed current seller/new explicit recipients can be notified on completion, without reassigning any domain record. It does not retract old notifications or automatically select recipients. No background retry worker or UI is added: a service operator must complete pending work. The original event result remains immutable after completion; a different event ID with identical handoff identity can return the current status.

### Ownership projection: taken and released

```json
{"version":4,"crm_seller_id":null,"source":"clickup"}
```

The data above is for `ownership.taken`, revision 1.1 **only**. `crm_seller_id` must be explicitly present: UUID of an active commercial `user`/`admin`, or null (unattributed human, never inferred). Source must be `clickup`. Released retains data `{"version":5}`. Both share one monotonic sequence per conversation:

- Higher version applies the complete requested state. Release clears seller/source to null; take sets human owner.
- Lower version returns the complete current authoritative state without mutation (a provided requested seller must still be valid).
- Equal version/identical complete owner+seller+source returns current state. Equal/different state returns `409 ownership_conflict` with no writes.
- Exact event replay always returns the originally stored acknowledgement, even after later ownership changes or seller deactivation.

Both revision 1.1 ownership event types return exactly `event_id`, `ownership_version`, `owner`, `crm_seller_id`, `source`. Owner can be `bot` (seller/source null) or `human` (nullable seller, source `clickup`), including a stale release whose authoritative state is human:

```json
{"event_id":"release-stale","ownership_version":4,"owner":"human","crm_seller_id":null,"source":"clickup"}
```

**Negotiated compatibility change:** legacy releases retain their exact old result when the authoritative state is representable as bot. If an equal/newer human projection prevents that, legacy releases return `409 protocol_revision_required`, not a false bot acknowledgement and not an overwrite. A higher-version legacy release can still restore bot and returns the old three-key shape. Previously stored legacy event replays remain unchanged. This is not ClickUp takeover implementation, an outbound command, or a scheduler.

## HTTP response semantics

Every response is JSON with `Cache-Control: no-store`. Success is **200 only after the database transaction committed**, including inbox result and domain writes. Exact event duplicates return the original stored result (no changing `duplicate` flag). No response includes an inbound payload.

| Status | Body / action |
|---|---|
| 200 | Stored result for the event type |
| 400 | `{"error":"invalid_event"}`: malformed JSON/UTF-8, unsupported shape/type, invalid fields |
| 401 | `{"error":"unauthorized"}`: missing/invalid HMAC, changed bytes, stale/future timestamp |
| 413 | `{"error":"payload_too_large"}`: over 65,536 raw bytes |
| 409 | `{"error":"event_conflict"}`, `identity_conflict`, `revision_conflict`, `ownership_conflict`, or `protocol_revision_required`; reconcile identity/revision, do not blind retry |
| 422 | `{"error":"rut_required"}`, `invalid_seller`, `ambiguous_customer`, or `invalid_opportunity`; fix prerequisites |
| 503 | `{"error":"receiver_unavailable"}` (configuration) or `persistence_unavailable` (database/network/unexpected error); retry same bytes/ID with fresh signature |

No secrets, headers, raw bodies or database exception details are logged by the receiver. Deployment infrastructure must independently avoid logging PII payloads/credentials. Unsupported HTTP methods use Next's standard 405 behavior.

## Persistence and deployment preflight

Apply in order, only after approval: original `supabase/migrations/20261104120000_whatsapp_events_receiver.sql`, then additive `supabase/migrations/20261104130000_whatsapp_events_v1_1.sql`. The original migration is unchanged. Additive integration tables with RLS enabled; PUBLIC/anon/authenticated data access and function execute explicitly revoked. Only `service_role` receives table/RPC grants. All RPCs, including completion, are **SECURITY INVOKER**, with fixed search path. `whatsapp_receive_event` is the only event-ingress RPC: the amendment replaces its definition in place and preserves the original lead/message/complaint branches behind the canonical validation, transaction lock and replay guards. There is **no** `public.whatsapp_receive_event_v1` compatibility function or replacement alias; direct calls to that absent function fail with PostgreSQL `42883` (`undefined_function`), including for service callers. Revoking a helper while retaining invoker delegation is not used, and no private/exposed-schema configuration change is required. The development service role must already have required domain table grants and RLS bypass. No public security-definer write path is introduced.

All integration deliveries and association calls serialize on one integration-local transaction advisory lock (174931, 1), with an additional normalized phone advisory lock for customer creation. This conservative approach prioritizes correctness at bounded initial traffic; load/queue sizing remains deployment work. It protects concurrent duplicate event IDs and different events for the same lead/handoff. It does not globally serialize unrelated legacy/manual customer creation; do not run another ingester for these same external identities. No trigger or shared folio generator is replaced. Every error rolls back domain writes and inbox insertion together.

### Local test path — no remote connection

```sh
node --test tests/whatsapp-events*.test.mjs
```

The SQL test starts a **brand-new disposable local PostgreSQL** cluster with TCP disabled and a unique short `/tmp/wa-pg-*` Unix socket directory (short path avoids macOS socket length limits). It ignores ambient PG connection variables, bootstraps minimal roles/domain tables, applies the original then additive migration, exercises public RPCs and cleans up in `finally`. No existing database is reset. Installed `initdb`, `pg_ctl`, `postgres`, `psql` are prerequisites; no installer runs. SQL assertions live in `supabase/tests/whatsapp_events_receiver.sql` and `supabase/tests/whatsapp_events_v1_1.sql`. Tests include actual denied role calls, complete public-domain rollback snapshots, concurrent routing dedup and crossed ownership transitions. `tests/whatsapp-events-v1-1.test.mjs` also exercises signed POSTs backed by real disposable PostgreSQL RPC transport: attempted stale/equal/higher compatibility releases cannot write an acknowledgement or change any affected row, and raw-SHA256 retries cannot replay a false bot acknowledgement. Legitimate higher canonical releases clear human seller/source; legitimate legacy domain paths retain their existing SQL assertions.

**Fixture compatibility is a limitation, not deployed-schema proof.** `tests/fixtures/whatsapp-events-schema.sql` deliberately models representative fields/constraints from:

- `supabase/schema.sql`: customer RUT, opportunity assignment/state/financial fields, users and notification columns;
- `20260916165716_catalogo_y_cierre_operativo.sql`: required `postventa_casos.oportunidad_id`, description, `responsable_id` and logistics `evento_id` distinction;
- `20261007200000_modulo_integral_postventa.sql`: supported Postventa states/types, unique folio, `vendedor_id`/`cliente_id`, explicit-folio trigger behavior;
- `0034_oportunidad_origen_modalidad.sql` and the inspected legacy bot migration: opportunity origin and commercial roles (legacy RPC itself is not reused).

### WhatsApp 1.3: dev preflight (not an activation checklist)

**Applied to `hormiglass-dev` (`whbqrracrxmeuyerrbdg`) on 2026-11-27. Do not reapply.** The preflight confirmed 12 prior WhatsApp migrations through `whatsapp_handoff_closure`, nullable `clientes.rut`, and `oportunidades.perdida_at`. The five stages below are now recorded in order as `20261127202704`, `20261127202743`, `20261127202750`, `20261127202758`, and `20261127202805` (17 WhatsApp entries total). Deployed version timestamps differ from repository filenames.

Every stage passed its catalog/permission check. After the fifth, all 180 pre-existing rows in the four backed-up tables matched their original column values by count and SHA-256. The three read RPCs and both named argument shapes for each handoff command denied anonymous HTTPS requests with `401` / SQLSTATE `42501` (7/7). This is **not** an authenticated read or stale-case test. A dedicated active dev seller/admin session and controlled test case are still needed for those API checks. No messages sent, bot activation, history backfill or production changes.

Use the dev-scoped MCP `apply_migration` once per file, in this order. The MCP wraps each call in its own transaction: omit only the file's outer `BEGIN`/`COMMIT`. Check the ledger and the affected objects after each call. On failure or drift, stop at the last confirmed migration; do not replay earlier files, push the entire migrations directory or repair the ledger.

| Order | File under `supabase/migrations/` | Check after apply |
|---|---|---|
| 1 | `20261126100000_whatsapp_contacts_1_3.sql` | Contact/episode tables have RLS; legacy receiver and 1.3 dispatch both exist. |
| 2 | `20261127100000_whatsapp_contact_chat_commands.sql` | Contact commands exist; outbox and send intents support contact identity. |
| 3 | `20261127120000_whatsapp_contact_opportunity_link.sql` | Check the lead-link constraints and partial unique index, and the Realtime signal if present. |
| 4 | `20261127130000_whatsapp_contact_inbox.sql` | Check grants and authenticated reads for `whatsapp_contact_inbox`, `whatsapp_contact_history` and `whatsapp_contact_inbox_chat_state`. |
| 5 | `20261127140000_whatsapp_guarded_handoff_commands.sql` | Check legacy and guarded overloads for both handoff commands via PostgREST. Verify a stale expected handoff refuses without writes or fallback; never send a real message as a probe. |

**Recovery boundary.** Applying these files installs schema and functions; it does not import history. Once invoked, 1.3 commands can write rows incompatible with 1.2d constraints. Use a window without ingress or commands. Do not drop populated contact tables, overwrite live rows from a snapshot, or assume reversing the last SQL file undoes the batch. Recovery must account for the applied prefix, function signatures and grants, data constraints, RLS and triggers. A local replay of four tables checks their data, not the full hosted schema or ledger.

Keep database/API verification separate from bot notification, activation, a test-phone exchange or a history backfill. A successful migration is not authorization for any of those steps.

### Original receiver preflight (1.0/1.1)

The original two receiver migrations were already applied in dev. On 2026-11-06 `clientes.rut` was NOT NULL there; that was a historical observation, not the current 1.3 prerequisite. Do not derive the target from a shared client's fallback.

- Inspect actual `information_schema.columns`, `pg_constraint`, `pg_policies`, triggers, defaults and grants for `clientes`, `oportunidades`, `usuarios`, `notificaciones`, `postventa_casos`. Migrations plus the stale snapshot do not fully reconstruct deployed schema.
- Confirm every inserted column/default and check listed above, commercial roles `admin`/`user`, valid seller UUID mappings, opportunity/customer foreign keys and notification type `sistema`.
- **If `clientes.rut` is NOT NULL and a new phone has no supplied RUT, ingestion intentionally returns 422 `rut_required` with no partial rows.** Agree bot collection of actual RUT or a separately authorized schema decision; never invent one or silently relax constraints.
- Check phone ambiguity, existing RUT/other unique constraints and custom domain triggers; unexpected incompatibility fails closed as sanitized 503. The fixture does not prove compatibility with these.
- Confirm Postventa accepts `recibido`, supported type checks, `PV-WA-<uuid>` folios and explicit folios bypass the shared generator; confirm no additional mandatory fields or incompatible trigger assumptions.
- Confirm service-only function/data access and service-role domain privileges/RLS behavior; run development smoke probes only after explicit approval and with development test records.
- For a fresh target, apply the original two receiver migrations in order only through the approved development migration process. Do not reapply them to the existing dev database. There are intentionally no production CLI commands here.

## Historical scope of the original receiver (not the current 1.3 status)

Not implemented: bot-facing outbound take/release/close/send/history endpoints; bidirectional request signing; ownership SLA/reconciliation scheduler, quote-follow-up parity and versioned workflow coordination; bot seller provisioning/rotation configuration; continuous production inbox/history UI; complaint-association UI; correction-review UI; attachment contracts; live HTTPS deployment and bot connection. This unit prepares S1/S2/S4–S7 inbound behavior and the proposed S9–S10 amendment only; S8 RUT verification remains blocked. Broader ClickUp parity remains the overall target.
