# WhatsApp: customer_v1 quote labels
Scope: opt-in descriptive lookup and private HTTPS proof in `hormiglass-dev`; preserve the active contract. No production changes or live bot activation.
Evidence: `docs/integrations/whatsapp-open-quotes-customer-labels-bot-response.md` and the bot team's confirmation.

## Specs

- S1. «Confirmamos el contrato propuesto: el bot nuevo incluirá `label_format: "customer_v1"` dentro del cuerpo firmado. El bot que hoy está activo seguirá enviando la solicitud sin ese campo y necesita que su respuesta actual se mantenga intacta.»
- S2. «Solo datos compartibles:» — source request: «armar la descripción en el CRM a partir del producto/servicio y, si ayuda, la modalidad. Usar fecha solo para distinguir descripciones parecidas. No entregar códigos para mostrar, precios, presupuestos, documentos, adjuntos, notas internas ni texto libre sin revisar.»
- S3. «El bot nuevo aceptará `label: null` y conservará `quote_ref` solo para identificar la opción internamente. Si existe una sola cotización sin descripción, podrá informar su estado sin inventar un nombre. Si hay varias y no puede distinguir todas, no mostrará un selector ambiguo ni usará el folio como reemplazo. La vendedora sigue siendo quien comparte el presupuesto.»
- S4. «consulta de solo lectura, misma resolución inequívoca del cliente, cotizaciones creadas desde Ventas incluidas, referencia estable solo para el bot y estados `borrador` / `enviada`.»
- S5. «Cuando el modo descriptivo esté habilitado en `hormiglass-dev`, avísennos y confirmen que el contacto de prueba tiene dos cotizaciones abiertas con descripciones distinguibles, idealmente una creada desde Ventas. No se activará el modo nuevo en el bot en vivo antes de esa confirmación.»

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T1 | S2–S5 | Read-only evidence: select trusted label sources and dev fixture path; complete | — |
| T2 | S1–S4 | Implement signed opt-in and fail-closed projection with test-first checks passed; independent product checks met; Codex native review approved and acknowledged | `cfec358` |
| T3 | S5 | Apply reviewed dev-only migration and verify legacy and descriptive private HTTPS; document handoff; deployed and verified with two approved synthetic descriptions | `f88c3df` (documentation only) |

Review slices: T2 `fceb655..cfec358` (seven-path product change); T3 `cfec358..f88c3df` changes only handoff documentation in Git. Dev operations are recorded below.

## Log

L1. «hagamos que funcione, hagamos la prueba»

L2. Preliminary read-only finding: quote items provide a catalog UUID, but editable/imported catalog names and review flags do not establish approval for WhatsApp. Do not derive labels from catalog text or opportunity-level modality. Plan an explicit, default-empty vocabulary keyed by catalog identity; use only isolated synthetic mappings for dev proof. Real catalog mappings need explicit approval before they can supply labels. Full explorer evidence confirmed this. Keep the legacy RPC intact and reuse its client resolution and open-quote refs within the same read-only snapshot. New descriptive RPC uses a protected label table, no opportunity modality, and a date only for repeated descriptions; no shipment or quote dispatch.

L3. T2 RED: 7 HTTP cases failed because opt-in was not implemented; disposable PostgreSQL failed on missing new RPC/table while legacy behavior passed. First GREEN: 57 focused passed. TypeScript passed afterward; `npm test` failed because it is not a package script, so run project tests directly with `node --test tests/*.test.mjs`. Dev read-only preflight saw legacy witness and exactly two marked fixtures with zero items, no new objects, and existing service-role SELECT grants. Confirmed catalog column is `categoria` (not `tipo`); aligned migration and fixture before review. Final TypeScript (`--incremental false`), `git diff --check`, and full Node suite (`328/328`, job-10 exit 0) passed. Independent verifier `mx20xycy-9-i8nt` reported S1–S4 met (57 focused checks); supplementary probe failed before assertions due to the TS loader, and the fixture hardcoded `/tmp`. Parent changed fixture to honor the execution environment's temp directory and reran the 57 focused tests successfully. No dev mutations.

L4. Committed the isolated seven-path T2 work unit `cfec358f8ef3529665ceee29b57b432e6a5958f9`, base `fceb65537d494da14b79951f9b4a90d49c50a498`. Native assess was unassessable due to untracked inventory. Committed-only INSPECT excluding all untracked confirmed exact target `sha256:cfe702fff0abc2fbc85d12fd9c5a17e6bb572c84eda8ed0fc18f224e99a3885c` and stopped at `managed_assets_outdated`. No START, consent, or verdict; Pi's prior external-symlink failure on this checkout makes a fresh authorized Codex review the recommended route. Dev database remains unchanged.

L5. Owner granted candidate-specific Codex review. Committed-only `fceb655..cfec358` excluded unrelated untracked and worktree edits. Native four-lens review approved and exact acknowledgement returned `acknowledged`, authority `burned`, lineage `review-284e983fdc2b2573`, target `sha256:cfe702fff0abc2fbc85d12fd9c5a17e6bb572c84eda8ed0fc18f224e99a3885c`. No blocking findings or correction. Two non-blocking warnings: document and route-test the 93-character label cap against SQL's 80-character description plus 13-character date suffix; add an SQL assertion for a quote with two approved catalog identities producing a null label. No source correction, dev migration, bot activation, push, or production change. T3 is now pending separately authorized dev deployment and private HTTPS verification.

L6. Owner «si, dale» authorized the exact reviewed migration and two synthetic labels in dev only. MCP pinned to `whbqrracrxmeuyerrbdg`; applied commit `cfec358` SQL once (SHA-256 `e3a00a2ef464aa031667075a6f76bb5abd57eeaafcee68f32e8c3c2c53a48596`, Supabase ledger `20261129161753`). Verified STABLE SECURITY INVOKER and service_role-only execution, with no service_role write access to the label table. Before fixture attach, private HTTPS returned two null labels (job-11 exit 0). Transaction linked dedicated demo catalog entries `WA-QA-CUSTV1-9901` and `WA-QA-CUSTV1-9902` to the two existing marked dev quotes (not created through Ventas) and wrote the two approved synthetic labels. Afterward private HTTPS (job-12 exit 0) returned `Pastelones` / `borrador` and `Instalación de pastelones` / `enviada` with exactly three fields. The legacy response retained both original references, statuses and COT labels. Signed-format tampering and missing signatures returned 401; unsupported format 400; unknown contact 404; all no-store. No change to Tailscale config, production or live bot; no messages or budgets sent. Live Ventas creation was optional and not exercised; fixture-backed SQL coverage passed.
