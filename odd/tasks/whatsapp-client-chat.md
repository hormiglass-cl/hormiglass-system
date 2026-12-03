# WhatsApp: the chat belongs to the client (option A)

Objective: associate WhatsApp contacts with client records by phone, show the client's chat in every opportunity, and auto-link new Ventas opportunities, without changing the bot contract. Dev only (`hormiglass-dev`); no production.
Branch: `feat/whatsapp-client-chat` (from `feat/whatsapp-lifecycle-1-2c` at `bf90034`). Delivery: `ask-on-risk`. Tests: `node --test tests/<file>.test.mjs` (disposable local PostgreSQL for SQL; fixture entries for React).

## Specs

- S1 — Contact ↔ client by phone. User: «si el cliente tiene el numero en su ficha este automaticamente deberia estar vinculado al chat de whatsapp». A WhatsApp contact is associated with the client whose `clientes.telefono` matches the contact's phone (digits only; a 9-digit Chilean mobile starting with 9 also matches with the `56` prefix). Evaluated when a client is created, when its phone is edited, and when the bot creates or updates a contact; a one-time backfill associates existing contacts. When two or more clients match, nothing is associated automatically. Assumption: a contact whose association came from a bot lead (it has lead links) is never reassigned automatically; only phone-derived associations follow later phone edits.
- S2 — Every opportunity of the client shows the client's WhatsApp history. Agreed option A: «Todas las oportunidades de ese cliente muestran el historial del chat automáticamente, sin vincular nada.» An unlinked opportunity shows the full history of the client's contact(s) read-only, says which sale the chat currently serves, and offers linking when allowed (S3). A linked opportunity shows the full contact history instead of only its own conversation. With several contacts, each contact's history is reachable.
- S3 — Which sale the bot serves, without touching the bot. Agreed: «La venta que atiende el bot se asigna sola a la oportunidad abierta más reciente» limited by the user's decision «no toquemos el bot»: when an opportunity is created from Ventas for a client with exactly one associated contact that has no open linked opportunity, it is linked automatically through the existing link-existing mechanism (same `contact.opportunity_linked` notice, `existing_opportunity_link=true`), reusing the contact's most recent conversation that is free or whose sale is closed. The opportunity panel offers «Este chat atiende esta venta» only under the same conditions. With two open sales the chat keeps serving the first. Otherwise the opportunity is created unlinked, as today.
- S4 — Out of scope, kept for later with the bot: transferring the chat between two open opportunities (memory `whatsapp/future-open-opportunity-transfer`).

## Tasks

| ID | Specs | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1 | inline (dependent units; no writer reason). Risk: item 1 (backfill changes stored associations) | done locally; RED (missing migration) → GREEN 10/10; full suite 375/375; independent verifier pending | see L4 |
| T2 | S2 | inline | pending | — |
| T3 | S3 | inline | pending | — |
| T4 | S1–S3 | inline: dev apply + UI walkthrough with the user | pending | — |

## Log

L1. 2026-12-03 User: «Espera. Estoy haciendo pruebas dentro del crm, y me estoy dando cuenta que al momento de crear una nueva oportunidad desde el crm, y se vincula al cliente (En este caso el de pruebas Juan Pablo von Marttens), no se esta vinculando con el chat del numero del cliente, y eso deberia ser automatico, ya que si el cliente tiene el numero en su ficha este automaticamente deberia estar vinculado al chat de whatsapp.»
L2. 2026-12-03 Dev evidence: `OP-2026-3768` (created from Ventas) had client `ca1f722d…` with phone `+56997093038` = contact `wa-prod-contact-30`, unlinked. Rules-only auto-link proposal rejected: «no me convence mucho esas reglas. Siento que le falta funcionalidad». Option A chosen: «Si, me gusta muchisimo la A». Bot boundary: «Si, no toquemos el bot, pero dejalo guardado en memoria para una futura implementación con el bot cuando terminemos».
L3. 2026-12-03 Map (explorer): Ventas creates via client-side insert `app/ventas/page.tsx:2440`; client phone edited `app/clientes/[id]/page.tsx:559`, created `app/clientes/page.tsx:440` (free text, no normalization); Ventas chat panel `components/whatsapp/OpportunityActivity.tsx` (unlinked fallback shows nothing real); `whatsapp_contact_history` readable by any active user; `whatsapp_contacts.customer_id` set only from bot leads/CRM-first create, no index; link functions require an `auth.uid()` session and the bot send lives in `app/api/integrations/whatsapp/contact-opportunity/route.ts`. Each conversation holds one non-superseded link; `whatsapp_lifecycle_retire_episode` frees an episode whose sale is closed. In dev all 3 episodes of `wa-prod-contact-30` are linked (`28bdbd30` lost, `f19bec06` open — user linked it manually, `92d96411` won).

L4. 2026-12-03 T1: migration `20261203100000_whatsapp_client_contact_association.sql` adds `whatsapp_contacts.customer_source` (`lead`|`phone`), `whatsapp_phone_digits()`, `whatsapp_associate_contact()`, triggers on `clientes` phone, `whatsapp_contacts` phone, `whatsapp_lead_links` insert, and a BEFORE trigger that labels existing receiver/CRM writes as `lead`; backfill. Test `tests/whatsapp-client-contact-sql.test.mjs`: RED (no migration) → GREEN 10/10; full suite `node --test tests/*.test.mjs` 375/375. Read-only dev impact preview: 1 contact (marked `lead`), 0 backfilled, 0 ambiguous. Not applied to dev yet. Risk: item 1 (backfill/labels change stored rows).
