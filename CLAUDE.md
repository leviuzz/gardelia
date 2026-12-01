# CLAUDE.md — istruzioni permanenti per lo sviluppo di Floral OS

Questo file vale per OGNI sessione di Claude Code su questo repository. Leggilo per intero
prima di modificare codice.

## 1. Fonti di verità (in quest'ordine)

1. **Requisiti di prodotto:** `docs/FLORAL_OS_MASTER_SPEC.md` (fonte principale). Le etichette
   DECISO / PROPOSTO / DA VALIDARE vanno rispettate: non trasformare proposte in decisioni.
2. **Decisioni e ADR:** `docs/DECISIONS.md` — aggiornalo quando prendi o cambi una decisione.
3. **Architettura:** `docs/ARCHITECTURE.md` — come è fatto il sistema e perché.
4. **Stato e backlog:** `IMPLEMENTATION_PLAN.md` — cosa è fatto, cosa manca, prossimi task.
   **Perimetro della V1 e criterio di "finito":** `docs/V1_SCOPE.md` (D-22: ai clienti veri arriva solo
   il prodotto finito, nessun pilota).
5. Prompt iniziale storico: `docs/CLAUDE_CODE_START.md`.

Se trovi un conflitto fra richiesta dell'utente, spec e decisioni: **segnalalo prima di implementare**.

## 2. Regole di lavoro

- Ispeziona il codice esistente prima di cambiarlo; non riscrivere architetture senza motivazione scritta in `docs/DECISIONS.md`.
- Lavora per **slice verticali** complete (DB → servizio → UI → test), non per moduli scollegati.
- **Mai funzionalità simulate presentate come reali**: niente pulsanti che promettono funzioni inesistenti, niente pagamenti/AI finti visibili all'utente. Un adattatore finto è ammesso solo in dev/test, etichettato in UI, mai in produzione.
- Nessun segreto nel repo. Ogni nuova variabile va in `.env.example` (con commento) e in `apps/web/src/lib/env.ts` se serve al server web.
- Non inventare fiscalità messicana (IVA, CFDI), split payment o condizioni legali: prepara adattatori e segnala cosa va validato da professionisti.
- A fine sessione aggiorna `IMPLEMENTATION_PLAN.md` (fatto/mancante/prossimi passi) e, se serve, `docs/DECISIONS.md`.
- Lingue: **UI predefinita in spagnolo messicano (es-MX)**, con italiano (it-IT) e inglese (en-US) scelti da ogni persona (ADR-042): **ogni testo nuovo va scritto nelle tre lingue** (`apps/web/messages/*.json`, lo controlla `apps/web/test/messages.test.ts`). Ciò che arriva al cliente finale resta nella lingua del mercato della fioreria. Codice e identificatori in inglese, documentazione tecnica e commenti in italiano.
- Messaggi al founder: il founder usa l'app **in italiano**, quindi pagine, sezioni e pulsanti si nominano con i testi di `apps/web/messages/it-IT.json` (es. «Impostazioni → Floral Care», «Nuovo contratto»), mai con quelli spagnoli.
  Una parola tecnica nuova usata nei messaggi al founder si spiega in `docs/GLOSSARIO.md`, in italiano semplice.

## 3. Mappa del monorepo

| Percorso          | Ruolo                                                                  | Dipendenze consentite                            |
| ----------------- | ---------------------------------------------------------------------- | ------------------------------------------------ |
| `packages/domain` | Regole pure: denaro, permessi, schemi Zod, costi ricette, mercati      | solo `zod` (nessun I/O)                          |
| `packages/db`     | Schema Prisma, migrazioni SQL (RLS), client, contesti di tenancy, seed | `domain`                                         |
| `packages/core`   | Casi d'uso (servizi) multi-tenant, audit, mailer, logger               | `db`, `domain`                                   |
| `apps/web`        | Next.js 16: pagine, server action, auth, i18n, design system           | `core`, `db` (solo tipi/enum e health), `domain` |

La logica di business sta in `domain`/`core`, **mai** nelle pagine o nelle server action.

## 4. Tenancy — regole NON negoziabili

1. Ogni tabella con dati di un merchant ha `tenantId` **e** una policy RLS. Nella stessa migrazione
   che crea la tabella esegui `SELECT app_enable_tenant_rls('"NomeTabella"');`
   (il test `packages/db/test/rls.test.ts` fallisce se lo dimentichi).
2. Relazioni fra entità dello stesso tenant: **FK composite** `(tenantId, xId) → (tenantId, id)` con `@@unique([tenantId, id])` sul target.
3. Accesso ai dati: solo dentro `withTenantContext(db, ctx, fn)`; **in più** filtra sempre esplicitamente `where: { tenantId: ctx.tenantId, ... }` e imposta `tenantId: ctx.tenantId` nelle create (difesa in profondità).
   La pagina del cliente di Floral Care legge solo con `withPortalContext` (un contratto) e scrive solo: «Cambiar fecha» con `withPortalWriteContext`; i propri messaggi e le loro foto con le policy `portal_insert`; il proprio segno di lettura con `app_portal_mark_read()`; le proprie consultas dell'Asistente de plantas (casi, risposte, chiamate) con le policy `portal_insert`, e i crediti solo con le funzioni `app_portal_assistant_*` (ADR-085), compresa la richiesta di un pacchetto («Pedir consultas», M6-3b) solo con `app_portal_assistant_request()`, nel contesto di scrittura del portale per il registro; la propria risposta al prezzo nuovo del contratto («Aceptar precio nuevo», «No, gracias», M6-2a) solo con `app_portal_answer_price_change()`, nel contesto di scrittura del portale per il registro (ADR-090). Una tabella nuova si apre al portale solo con una policy `portal_read` (o `portal_insert`) nella migrazione (ADR-084), come la pausa del proprio contratto (`CustomerSubscriptionPause`, solo lettura: la mette e la toglie la fioreria, ADR-097). Fanno eccezione le tabelle globali della piattaforma senza dati di nessuno, che legge chiunque (anche il portale) e scrive solo la piattaforma: `SaasPlan` e `PlatformSettings` (gli interruttori, ADR-099).
   Chi ha fatto un ordine online legge e scrive sul suo ordine (pagina dell'ordine, messaggi, segno di lettura, «Cancelar pedido», «Pedir de nuevo», «Confirmar cambios» e «No, gracias», le risposte «Sí / No», «Ya pagué» con la prova di pagamento, la sua opinione con «Publicar opinión» ed «Eliminar mi opinión», M8-2) solo passando da `withBuyerOrder` di `core/src/buyer-orders.ts`: la fioreria da `app_buyer_order_shop`, mai dal browser, poi `withBuyerOrderContext` con la guardia `buyer_order_guard` (solo le righe di quell'ordine). Una tabella nuova dell'ordine che chi compra deve toccare entra nella guardia (`app_enable_buyer_order_guard`) nella stessa migrazione, come `OrderChangeRequest`, `OrderPaymentProof` (ADR-088) e `OrderReview` (ADR-094); `BUYER_ORDER_GUARD_TABLES` di `packages/db/test/rls.test.ts` le elenca. La vetrina legge le opinioni visibili nel contesto della fioreria senza utente: il nome di chi le ha scritte si legge solo nel server per farne `reviewAuthorLabel` («Lucía L.»), e nessun DTO pubblico, pagina o log porta il nome intero o l'email.
   Le richieste dei servizi della vetrina (M5, ADR-089) si inviano come un ordine online (contesto della fioreria con l'utente di chi compra e filtri espliciti); dopo, chi le ha fatte le legge, le annulla, ne vede le foto, risponde al preventivo («Aceptar cotización», «No, gracias») e scrive i messaggi solo passando da `withBuyerRequest` di `core/src/buyer-service-requests.ts`: la fioreria da `app_buyer_request_shop`, poi `withBuyerRequestContext` con la guardia `buyer_request_guard` (`app_enable_buyer_request_guard`, oggi su `ServiceRequest`, `ServiceRequestPhoto`, `ServiceRequestMessage`, `ServiceRequestBuyerRead`, `ServiceRequestNotice`, `Quote`, `CareBookingRequest` (la prenotazione di Floral Care, M6-1: chi compra risponde alla proposta solo così, ADR-090) e `CustomerSubscription` (l'abbonamento «Flores cada semana», M7-1: un contratto di Floral Care, senza richiesta, resta invisibile a chi compra), più una policy sua su `QuoteLine` e `QuoteWeeklyPlan` (chi compra legge e accetta solo il preventivo della sua richiesta, M5-2 e M7-1) e su `CustomerSubscriptionLine`, `CustomerSubscriptionSkip`, `CustomerSubscriptionPause` e `CustomerSubscriptionChange` (tramite l'abbonamento, M7-2)). La propria suscripción (ADR-095) chi compra la legge, ne salta o rimette una consegna («Saltar esta entrega», «Quiero recibirla»), la mette in pausa e la riprende («Pausar mis entregas», «Reanudar», M7-2), risponde al cambio proposto dalla fioreria («Aceptar cambio», «No, gracias», M7-2) e la annulla («Cancelar suscripción») solo passando da `withBuyerRequest`, con `{ lock: true }` per le scritture. Dove si toccano richiesta e preventivo insieme, si blocca prima la richiesta (`lockRequestOfQuoteTx`); con l'abbonamento l'ordine è richiesta → preventivo → abbonamento → ordine.
   Le date speciali di chi compra («Mis fechas especiales»: `BuyerOccasion` e i suoi promemoria, M8-1, ADR-094) sono dati della persona: si leggono e si scrivono solo con `withUserContext` (RLS per utente), e il lavoro di ogni giorno le trova solo con `app_buyer_occasion_candidates`. «Ya no quiero promociones» di «Mi cuenta» scrive nel contesto della fioreria (con la persona come autore) solo per una fioreria restituita da `app_buyer_shop_consents()`, mai per uno slug arrivato dal browser e basta. Il codice di una promo usato online sta sull'ordine (`Order.promoEmailId`, un solo ordine non annullato per codice): chi compra non scrive mai su `OccasionPromoEmail`.
4. I servizi ricevono un `TenantContext` ottenuto **solo** da `resolveTenantContext` (sessione + membership attiva). Mai accettare `tenantId` dal client.
5. Ogni servizio chiama `requirePermission(ctx, '...')` come prima istruzione. I permessi sono definiti SOLO in `packages/domain/src/permissions.ts`. I pezzi `…Tx` di core (lavorano in una transazione già aperta, senza permessi) restano in core: il web non li importa (lo controlla `apps/web/test/conventions.test.ts`).
6. Ogni pagina e **ogni server action** sotto `/app/[tenantSlug]` chiama `getTenantContext(slug)` (il layout non protegge le action). Le server action lo fanno passando da `runTenantAction(slug, …)` di `apps/web/src/lib/tenant-action.ts` (il test `apps/web/test/conventions.test.ts` fallisce se un'azione lo salta).
7. ID non trovato nel tenant → `notFound(ctx, entity, id)` di `core/src/audit.ts` (404 + evento di sicurezza se l'ID è di un altro tenant). Rispondi 404, mai 403, per risorse di altri tenant.
8. `withSystemContext` (bypass RLS) è vietato da ESLint fuori da: seed/test, `core/src/audit.ts`, `core/src/context.ts`, `core/src/services/team.ts` (inviti via token), `core/src/platform/**` (operazioni di piattaforma, solo CLI: ADR-021; importarlo dal web è vietato), `core/src/admin/**` (il pannello della piattaforma: letture fra fiorerie, il contatore dei codici e le modifiche della piattaforma, mai la scheda di una fioreria; il web lo importa solo da `app/piattaforma/**` e `lib/platform*.ts`, ADR-099). Aggiungerne altri richiede una motivazione in `docs/DECISIONS.md`.
9. L'app deve connettersi con un ruolo **non** superuser e **senza** BYPASSRLS (`DATABASE_URL`); le migrazioni usano il ruolo proprietario (`DATABASE_MIGRATION_URL`).
10. Le funzioni a pagamento chiamano `requireEntitlement(ctx, feature)` nel servizio, dopo `requirePermission`. Il piano non si modifica mai dalle pagine della fioreria: solo dal pannello della piattaforma (con il codice dell'app a ogni modifica, ADR-099) o dalla CLI di piattaforma.
11. Il pannello della piattaforma (`/piattaforma`, ADR-099) non è una fioreria: ogni pagina chiama `getPlatformContext()` di `apps/web/src/lib/platform.ts` (la panoramica `getPlatformAccess()`; il layout non protegge), ogni server action restituisce `runPlatformAction(formData, …)` per le modifiche (contesto, poi `checkPlatformStepUp` del core: blocco dei 15 minuti, formato e codice dell'app, un tentativo alla volta; poi il lavoro) o `runPlatformQuery(…)` per le letture con un modulo, e gli indirizzi si costruiscono con `platformRoutes`. Ogni servizio di `core/src/admin/**` chiama `assertPlatformContext(pctx)` come prima istruzione; un `PlatformContext` nasce solo da `resolvePlatformAccess` (mai un cast). Lo controllano `apps/web/test/conventions.test.ts` e `packages/core/test/conventions.test.ts`.

## 5. Altre convenzioni tecniche

- **Denaro:** interi in unità minime (`priceMinor`), valuta ISO per riga; conversioni solo ai bordi con `parseMoneyInput` / `formatMoney`. Mai `float` per importi. Prezzi e commissioni si calcolano **solo lato server**; mai fidarsi di importi inviati dal client.
- **AI:** il render non determina mai quantità, inventario, costi o prezzi: la distinta (BOM) è la fonte di verità.
- **Asistente de plantas (ADR-085):** mai dosi, concentrazioni o marche di prodotti chimici né calendari fissi; cura e tossicità per cani e gatti vengono SOLO dai nostri dati (`CanonicalFlower.care`, con la fonte), mai dal modello; ogni risposta porta l'avviso dell'IA. Le chiamate al modello stanno fuori dalle transazioni, con tetto del giorno e budget controllati prima; errori e rifiuti non contano come consulta.
- **Validazione:** schemi Zod in `domain`; messaggi = codici (`required`, `invalid_money`…) tradotti in `messages/es-MX.json` → `validation.*`. I servizi rivalidano sempre l'input.
- **Form:** server action + `useActionState` + `preserveOnSubmit` (evita che React 19 azzeri i campi su errore) + `useActionToast`. La server action restituisce `runTenantAction(slug, async ({ ctx, routes }) => …)`: valida (`parseForm`), chiama il servizio e dice solo cosa ricaricare, dove andare e quale messaggio mostrare (chiave es-MX). Argomenti legati con `.bind()` arrivano dal client: non sono affidabili.
- **Percorsi:** ogni URL della fioreria (link, redirect, revalidate, immagini) si costruisce con `tenantRoutes(slug)` di `apps/web/src/lib/routes.ts`; mai `` `/app/${…}` `` a mano (lo controlla lo stesso test).
- **Auth:** Better Auth gestisce solo l'identità; i form auth usano il client (`/api/auth/*`) così si applica il rate limiting.
- **Testi UI:** mai stringhe hardcoded nei componenti: chiavi in `apps/web/messages/es-MX.json`.
- **Testi al browser (ADR-101):** ogni zona con il suo `NextIntlClientProvider` manda al browser solo i testi dei suoi componenti del browser (`apps/web/src/i18n/client-messages.json`). Un componente del browser scrive il namespace (`useTranslations('orders.detail')`, o la chiave intera con `useTranslations()`); dopo un testo nuovo o spostato in un componente del browser, `pnpm --filter @floral/web i18n:client` riscrive l'elenco (lo controllano `apps/web/test/client-messages.test.ts` ed `e2e/client-texts.spec.ts`).
- **Stati delle pagine (ADR-101):** mai `loading.tsx` (fa rispondere 200 a ogni `notFound()`): dopo un clic c'è la barra `NavigationProgress`. Ogni area con un layout ha il suo `error.tsx` con `ErrorState`. Lo controlla `apps/web/test/conventions.test.ts`.
- **Accessibilità (ADR-101):** ogni pagina ha un solo `Main` (`components/common/main.tsx`, l'arrivo di «Saltar al contenido»), mai `<main>` a mano; i titoli delle schede (`CardTitle`) sono h2, con `as` solo dove la scheda è il titolo della pagina; il nome accessibile comincia con il testo visibile (WCAG 2.5.3); i testi di avviso usano `--warning-foreground`. `e2e/a11y.spec.ts` (axe) fallisce con le violazioni «serious» e «critical».
- **Stampa (ADR-101):** si stampa solo con `PrintButton` (`components/common/print-button.tsx`). Sul foglio i contenuti, mai i comandi: le azioni di `PageHeader` e ogni `Button` spariscono da sole; moduli, messaggi e schede di sole azioni prendono `print:hidden`. Una pagina che si stampa ha un E2E con `expectPrintSheet` (`e2e/support/print.ts`).
- **Foto e cache (ADR-101):** `publicStoreImageResponse` (un'ora nella rete di Vercel) solo nelle rotte della vetrina che non leggono sessione né cookie; ogni altra immagine con `privateImageResponse` (lo controlla `apps/web/test/conventions.test.ts`).
- **Audit:** modifiche critiche → `recordAudit(tx, ctx, …)` nella stessa transazione, con diff (`diffFields`). Niente PII o dati fiscali in chiaro nei metadati.
- **Log:** `logger` di `@floral/core` (pino, JSON). Logga ID, non email; nessun token/password.
  Ogni `logger.error`/`fatal` (e `warn` con `alert`) arriva anche su Sentry, ripulito da
  `scrubEvent` (ADR-100): comunque mai dati personali nei messaggi e nei campi.
- **Archiviazione:** nessuna cancellazione fisica di dati commerciali; si usa `status: ARCHIVED`.
  Eccezioni volute dal founder: un disegno del Diseñador mai usato in un preventivo si può
  eliminare con le sue foto (ADR-051); le foto delle visite e dei messaggi di Floral Care si
  cancellano 30 giorni dopo la fine del contratto, e subito se tolte, mentre testi e stati restano
  (ADR-078, ADR-084); le foto dei messaggi degli ordini online 30 giorni dopo consegna, ritiro o
  annullamento (o dopo il giorno dell'ordine, se resta aperto), e subito se tolte; il testo resta
  (ADR-088); con la stessa regola le foto delle prove di pagamento, mentre la prova e il pagamento
  restano (ADR-088, M3-3); le foto di ispirazione delle richieste dei servizi 30 giorni dopo la
  chiusura (rifiutata, annullata, chiusa), mentre la richiesta resta (ADR-089), e con la stessa
  regola le foto dei messaggi delle richieste, mentre il testo resta (ADR-089, M5-2). PROPOSTO
  (ADR-094, M8-2): un'opinione che chi l'ha scritta elimina («Eliminar mi opinión») si cancella
  davvero, con la risposta della fioreria; resta solo la voce del registro.
- **Email:** si confrontano senza badare alle maiuscole ma uguali, con `lower(email) = lower($1)`
  (`core/src/customer-email.ts`, come le funzioni SQL); mai `equals` con `mode: 'insensitive'` di
  Prisma, che è un ILIKE: «_» e «%» varrebbero qualunque carattere (lo controlla
  `packages/core/test/conventions.test.ts`).
- **Migrazioni:** `pnpm db:migrate` (crea + applica); vincoli CHECK, policy e indici parziali vanno nel SQL della migrazione (Prisma li ignora nel diff). Non modificare migrazioni già applicate in ambienti condivisi. Una migrazione che scrive dati (UPDATE, INSERT, DELETE) lo fa fra `SELECT set_config('app.bypass_rls', 'on', false);` e `SELECT set_config('app.bypass_rls', '', false);`: con FORCE ROW LEVEL SECURITY anche il ruolo delle migrazioni è soggetto alle policy e, senza, non vede righe e non fa niente (lo controlla `packages/db/test/migrations-conventions.test.ts`).

## 6. Comandi

```bash
docker compose up -d          # Postgres (ruoli inclusi) + Mailpit
pnpm install
pnpm db:deploy && pnpm db:seed
pnpm dev                      # http://localhost:3000
pnpm lint && pnpm format:check && pnpm typecheck
pnpm test                     # unit + integrazione (DB di test reale, RLS attiva)
pnpm build && pnpm test:e2e   # Playwright sull'app in modalità produzione
```

## 7. Definition of Done (per ogni funzionalità)

- User story chiara (ruolo, scenario principale, almeno un caso d'errore).
- Input validato lato client (UX) e lato server (sicurezza); permessi e tenant verificati nel servizio.
- Test: unit per le regole di dominio, integrazione per servizi/DB **incluso un test di isolamento A↔B**, E2E per il flusso utente critico.
- Stati UI: loading, vuoto, successo, errore; responsive da 320 px; accessibilità di base; testi es-MX.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` (e `pnpm test:e2e` se tocchi flussi UI) eseguiti e **verdi**, con esiti riportati onestamente.
- `.env.example`, documentazione e `IMPLEMENTATION_PLAN.md` aggiornati.

## 8. Git

- Branch di lavoro dedicati; commit piccoli e descrittivi (stile conventional commits: `feat`, `fix`, `chore`, `docs`, `test`).
- Rami stabili (ADR-041): `staging` = ambiente di prova online, ci arriva un blocco finito con tutti i controlli verdi; `prod` = produzione, si aggiorna da `staging` solo con il via libera esplicito del founder. I rami di lavoro (es. `claude/…`) non vanno mai online.
- Rilascio su `staging` (ADR-041, piano Hobby di Vercel): merge `--no-ff` del ramo di lavoro **dopo la CI verde su quel commit**, con autore e committer il founder (`leviuzz <76139421+leviuzz@users.noreply.github.com>`, consenso del 22/11/2026) e `Co-Authored-By` di Claude nel messaggio; solo così Vercel pubblica. Mai per `prod` senza il via libera del founder.
- Mai committare `.env`, dump di database o file in `apps/web/e2e/.auth|.mail`.
