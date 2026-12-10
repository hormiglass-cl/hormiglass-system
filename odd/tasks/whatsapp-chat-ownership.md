# WhatsApp chat ownership: CRM side

- **Objective:** CRM side of the seller-held chat model agreed with the bot team (`docs/integrations/whatsapp-chat-ownership-*.md`).
- **Branch:** `feat/whatsapp-chat-ownership`, stacked on `feat/whatsapp-client-chat`.
- **Delivery and tests:** strategy ask-on-risk; forecast is about 1,200 authored lines. Runner: `node --test tests/*.test.mjs`, with disposable Postgres for SQL and Playwright fixtures for the browser.

## Specs

- **S1 — Unanswered count on the conversation row.**
  - User: «quiero que aparezca que hay x cantidad de mensajes sin leer y que aparezca el numero dentro del recuadro del chat en la lista de conversaciones».
  - Count rule, chosen with «la 2» (al responder): customer messages since the last outbound reply. The number clears only when someone answers, not when the chat is opened.
  - A held chat with a count is highlighted as urgent.
- **S2 — Urgent alert to the holding seller.**
  - User: «quiero que esos avisos en el crm sean como urgentes».
  - When the customer writes in a chat held from the CRM, the holder gets an urgent alert.
  - The alert is not repeated per message while the previous one is still pending.
- **S3 — Escalation.**
  - After 2 business hours without a reply, a second alert goes to the seller. Done in T3a.
  - Deferred by the user (L11): the admin alert, and the admin replying, reassigning or returning the chat to the bot.
  - Business hours (L14) are stored in `whatsapp_business_hours`, Chile time, with the lunch break excluded:
    - Monday and Tuesday: 8:00–13:00 and 14:00–18:00.
    - Wednesday to Friday: 8:00–13:00 and 14:00–17:00.
    - Saturday: 8:00–14:00.
- **S4 — Automatic return on close.** Agreed with «Esta bien asi.»
  - Lost sale: the chat returns to the bot immediately.
  - Won sale: the chat stays with the seller through production/delivery and returns at Finalizado/Entregado (`prod_finalizado` / `rev_entregado`).
  - Exception: no return while the client has another active sale.
  - Only chats held from the CRM (`source: "crm"`). No `reason` in `chat.release` until the bot accepts it.
- **S5 — Resolve and release.**
  - User: «si, hagamoslo como dicen ellos». `handoff.resolved` no longer releases the chat.
  - For a legacy conversation without a 1.3 contact, the CRM sends `chat.release` after the `200` of `handoff.resolved`, because the chat leaves the inbox.

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T1 | S1 | inline | done | SQL 7/7 RED (missing migration) → GREEN; browser test RED (no badge) → GREEN; suite 411/411; tsc clean |
| T2 | S2 | inline | done | SQL 6/6 RED (missing migration) → GREEN; helper 2/2 RED → GREEN; suite 419/419; tsc + eslint clean |
| T3a | S3 (seller) | inline | done | SQL 8/8 RED (missing migration) → GREEN |
| T3b | S3 (admin) | — | deferred by the user | |
| T4 | S4 | inline | done (verified) | SQL 8/8 RED (missing migration) → GREEN; route 5/5 RED (missing module) → GREEN; helper 2/2 (written before its test, RED not observed); suite 434/434; tsc + eslint clean |
| T5 | S5 | inline | done | SQL 5/5 RED (missing migration) → GREEN; route tests: existing S3 expectation updated (intended change), 2 new tests; suite 443/443; tsc + eslint clean |

## Log

- **L1. 2026-12-10.** User: «Si, dale». This answered: «podemos arrancar la parte del CRM: el contador de mensajes sin responder, los avisos urgentes con el paso al administrador y la devolución automática al perder o terminar una venta».
- **L2.** Earlier verbatim decisions:
  - «dale, pero quiero que esos avisos en el crm sean como urgentes y quiero que aparezca que hay x cantidad de mensajes sin leer y que aparezca el numero dentro del recuadro del chat en la lista de conversaciones»;
  - «la 2»;
  - «Esta bien asi.»;
  - «si, hagamoslo como dicen ellos».
- **L3. Mapping (explorer).**
  - Messages: `whatsapp_messages.content` holds direction, sender and sent_at.
  - Contact ownership: `whatsapp_contact_ownership`, with source and `updated_at`.
  - Inbox RPC: `whatsapp_contact_inbox`, last patched in `20261128190000`.
  - Notifications: `notificaciones`, with free-text `tipo` and no priority column.
  - No system release path exists: the outbox `actor_id` is a NOT NULL user.
  - The lifecycle trigger is `zz_whatsapp_lifecycle_opportunity_changed`, with the competitor helpers.
  - The only scheduler precedent is `pg_cron`.
- **L4.** Agreement docs committed in b61ef90.
- **L5. T1 done.**
  - `whatsapp_contact_unanswered(contact)` returns the count of customer messages after the last outbound reply in any episode, plus the oldest one (`since`).
  - The inbox row gains `unanswered`.
  - The list row shows a badge, plus «Urgente» and danger styling when a seller holds the chat.
  - The only eslint error (setState in an effect) is pre-existing on the base.
  - Risk: none. Additive read function and patched read RPC; no stored data changes.
- **L6. T2 done.**
  - The AFTER INSERT trigger `whatsapp_held_chat_alert` runs on `whatsapp_messages`. For an inbound, non-historical message in a contact held from the CRM, it notifies the holder:
    - `tipo='whatsapp_urgente'`, `entidad_relacionada='whatsapp_contact:<id>'`;
    - link `/conversaciones?conversacion=<episode>`;
    - at most one unread alert per contact.
  - Failures are swallowed with a warning. No lock is taken; a rare double alert is accepted.
  - The notifications page puts the alert in «Principal» with danger styling. The sidebar badge on Notificaciones and Conversaciones turns red while any is unread.
  - No browser harness exists for the notifications page, so its logic lives in `lib/notificaciones-urgentes.ts`, which is unit tested.
  - Dev apply is pending: the dev DB rejected the MCP connection (`28P01` password authentication failed) on 2026-12-10.
  - Risk: none. Additive trigger; message storage is unchanged, and that is tested.
- **L7. T4 implemented.**
  - `whatsapp_opportunity_auto_release(opportunity)` is SECURITY DEFINER and callable by any active CRM user. It acts only when stored state proves the rule:
    - the sale is lost, or at `prod_finalizado` / `rev_entregado`;
    - the client's contact is held from the CRM;
    - no other active sale exists (not lost and not `prod_finalizado` / `rev_entregado` / `rev_postventa`), by client or by lead link.
  - It prepares each release as the holder by setting `request.jwt.claim.sub` to the holder's `auth_id` and calling the existing `whatsapp_contact_chat_prepare`, then restores the caller's claim.
  - An inactive holder, or an error in prepare, skips that chat.
  - Route `POST /api/integrations/whatsapp/chat/auto-release` sends each prepared body and records it with the service key. Ventas calls it fire-and-forget after «Marcar como perdida» and after a move to Finalizado/Entregado.
  - Gap: stage changes made outside Ventas (DB or other pages) do not release; the chat stays with the seller, whose alerts still fire.
  - Risk: item 2 (security). Holder impersonation inside a SECURITY DEFINER function, callable by any active user; an independent verifier is required.
- **L8. Independent verifier on 93be9ca: S4 met, no blockers; S1 and S2 unaffected.**
  - Minor finding: the holder was impersonated only through `request.jwt.claim.sub`. A Supabase `auth.uid()` that reads only `request.jwt.claims` made the release silently not happen; it failed closed.
  - Reproduced as a regression test, RED (0 released) → GREEN. Fixed by setting and restoring both settings.
  - Also added a grants test. Other suggested probes (lead-link branch, multi-contact loop) are noted, not added.
- **L9. T5 done.**
  - `whatsapp_resolve_release(conversation)` returns NULL for a 1.3-contact conversation, and for one not held from the CRM. Otherwise it prepares the release through the existing `whatsapp_conversation_chat_command`; refusals return NULL.
  - The handoff route calls it **before** a conversation-keyed resolve and sends and records it; failures are ignored. Before, not after: once resolved, `whatsapp_conversation_handoff` no longer finds the case, so the command answers `chat_not_linked`. A resolve's `sending` row would also block the release.
  - Deviation from the confirmation doc, which said «después del 200»: the order is release, then resolve. The outcome for the bot is the same.
  - Risk: none. Additive RPC; the release reuses the existing holder/admin rule.
- **L10. Native review of cb53f26..ff8d0a2 (T4 + T5), lenses risk + reliability.** Approved and acknowledged; authority burned (lineage review-7e5413f5c951f1cb). The 5 non-blocking findings are follow-ups:
  - R1-001: the outbox records the holder as actor, never the user who triggered the auto release.
  - R3-001: the legacy release is sent before the resolve. If the resolve is then refused, the chat is already back with the bot while the case stays open.
  - R3-002: the Ventas wiring is untested.
  - R3-003: the lead-link and multi-contact branches are untested.
  - R3-004: an unset claim is restored as `''` instead of NULL.
- **L11. 2026-12-10, user:** «mmm, dejemos pendientes los avisos a los administradores, pero si deja listo el segundo aviso tambien para la vendedora»
- **L12. T3a done.**
  - `whatsapp_held_chat_reminders(now)` runs from pg_cron every 10 minutes; the schedule is skipped where pg_cron is missing.
  - It alerts the holder once per unanswered stretch, after 2 business hours from the oldest unanswered message.
  - The alert is a `whatsapp_urgente` notification with entity `whatsapp_contact_reminder:<contact>`, so it shows in the urgent UI with no UI change.
  - Hours are an assumption (Monday to Friday, 9:00–18:00) and holidays are not modelled.
  - Risk: item 4 (a scheduled job). Mitigated with a try-lock and a per-contact exception block.
- **L13. 2026-12-10, user:** «busca los horarios en la pagina de hormiglass.cl». Found on https://www.hormiglass.cl/contacto/: Monday–Wednesday 8:00–18:00, Thursday–Friday 8:00–17:00, Saturday 8:00–13:00. These replace the Monday–Friday 9:00–18:00 assumption.
- **L14. 2026-12-10, user:** «Espera estan mal los horarios en la pagina. [screenshot] Esos son los horarios oficiales»
  - Official hours: Monday and Tuesday 8:00–13:00 and 14:00–18:00; Wednesday to Friday 8:00–13:00 and 14:00–17:00; Saturday 8:00–14:00; Sunday closed.
  - Thursday was not in the screenshot. It was read from «Open now» shown on a Thursday.
  - These replace L13. The table now allows several shifts per day.
- **L15. 2026-12-10: applied to hormiglass-dev** (`whbqrracrxmeuyerrbdg`) through the Supabase MCP, which connects again.
  - Migrations, in order: `contact_unanswered`, `urgent_alerts`, `auto_release`, `resolve_release`, `held_chat_reminders`.
  - Verified with read-only checks on dev:
    - the 6 functions and the trigger exist, and the inbox returns `unanswered`;
    - the pg_cron job `whatsapp_held_chat_reminders` is scheduled `*/10 * * * *` and active;
    - `whatsapp_business_time` returns `02:00:00` for Mon 12:00–15:00, so the lunch break is skipped.
  - Dev has 0 chats held from the CRM right now. Production is untouched.
- **L16. 2026-12-10, user:** «sube la rama y despliégala en dev».
  - Pushed `feat/whatsapp-chat-ownership` to origin (new branch; not main).
  - "Dev" is the local `next dev` against `hormiglass-dev`, reached by the bot through Tailscale Serve → 127.0.0.1:3901 → `wa-gate-open-quotes.mjs` → 127.0.0.1:3000. Both were down.
  - Started `next dev` on 127.0.0.1:3000 from this worktree. Its git-ignored env files are symlinks to the main checkout's `.env.development.local` and `.env.local`, which were not read or copied. Also started the relay on 127.0.0.1:3901.
  - Probes: `/login` 200; relay unsigned POST 401; relay GET `/` 404. This matches the previous dev setup.
- **L17. 2026-12-10, bot:** `docs/integrations/whatsapp-chat-ownership-bot-ready.md` says the change has been active in the bot since 09:51 Chile time.
  - Chats taken from the CRM have no time limit and the bot stays silent.
  - Neither `customer_new_quote`, `opportunity.closed` nor `handoff.resolved` releases a chat; only `chat.release` does.
  - `reason` on `chat.release` is now accepted: `seller_released`, `admin_released`, `opportunity_lost` or `opportunity_finished`.
  - The follow-up when a chat is released stays pending.
  - The test plan is in `docs/integrations/whatsapp-chat-ownership-crm-test-cases.md` and uses contact `wa-prod-contact-30`.
    - That contact's client has 5 open sales, so a live auto release cannot be shown. Case 4 tests the exception only.
    - `reason` is not sent yet.
- **L18. 2026-12-10, user:** «agrega el motivo de liberación ahora».
  - Migration `20261210150000_whatsapp_release_reason`: `whatsapp_release_reason(seller,actor)` gives `seller_released` (holder) or `admin_released` (someone else), unless the transaction sets `whatsapp.release_reason` to `opportunity_lost` or `opportunity_finished`.
  - The three prepare paths (contact, conversation, opportunity) append `data.reason` only to `chat.release`. The patch has a drift guard (exactly one outbox INSERT anchor).
  - `whatsapp_opportunity_auto_release` sets the reason, then clears it.
  - Tests: SQL 9/9, RED (missing migration) → GREEN; suite 461/461.
  - Docs: `whatsapp-events.md` and the test cases were updated.
  - Risk: none. It changes the outbound contract, but the change was requested and the bot confirmed it accepts these 4 values (requested contract changes are not high risk by themselves).
- **L19. Release reason applied to hormiglass-dev** through the MCP; the drift guard passed.
  - Read-only check: the 3 prepare paths call `whatsapp_release_reason(seller,actor)`.
  - The helper and `whatsapp_contact_chat_prepare` are not executable by `authenticated`.
