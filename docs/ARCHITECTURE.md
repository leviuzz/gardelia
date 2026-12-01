# Architettura di Floral OS

Stato: Sprint 0 (fondazioni). Le motivazioni delle scelte sono in [`DECISIONS.md`](./DECISIONS.md).

## 1. Vista d'insieme

Modular monolith in un monorepo pnpm. Un solo deployable oggi (l'app Next.js); il worker per i
job AI arriverà nello Sprint 2 riusando gli stessi package.

```text
 Browser (mobile-first, es-MX)
        │  HTTPS
        ▼
 ┌──────────────────────────── apps/web (Next.js 16) ─────────────────────────────┐
 │ proxy.ts   → requestId, CSP con nonce, redirect ottimistico al login            │
 │ /api/auth  → Better Auth (identità, sessioni, rate limit)                       │
 │ pagine RSC + server action (sottili): contesto → validazione → servizio         │
 └───────────────────────────────┬─────────────────────────────────────────────────┘
                                 ▼
 ┌──────────────────── packages/core (casi d'uso, multi-tenant) ───────────────────┐
 │ resolveTenantContext · requirePermission · servizi (catalogo, ricette, team,    │
 │ fiorerie, dashboard) · audit · mailer · logger                                   │
 └───────────────┬───────────────────────────────────────────┬─────────────────────┘
                 ▼                                           ▼
 ┌──── packages/domain (puro) ────┐          ┌──── packages/db ────────────────────┐
 │ denaro · permessi · schemi Zod │          │ Prisma 7 + adapter pg               │
 │ mercati · costi ricette · slug │          │ withTenantContext / withUserContext │
 └────────────────────────────────┘          │ / withSystemContext · seed          │
                                             └───────────────┬─────────────────────┘
                                                             ▼
                                   PostgreSQL 16 — Row-Level Security su ogni tabella tenant
                                   (ruolo runtime floral_app: non superuser, non BYPASSRLS)
```

Servizi esterni attuali: SMTP (email transazionali). Futuri (adattatori): object storage, coda
job, provider AI, pagamenti.

## 2. Struttura del repository

```text
apps/web/
  messages/es-MX.json         testi UI (unica lingua attiva)
  src/proxy.ts                CSP con nonce, requestId, redirect login
  src/instrumentation.ts      verifica all'avvio che il ruolo DB non possa aggirare la RLS
  src/lib/                    auth (server/client), sessione, contesto tenant, env, form,
                              tenant-action (ossatura delle server action), routes (percorsi)
  src/components/             design system (ui/), form/ (campi, gruppi di campi, pulsanti
                              d'azione, quantità), app shell, brand, common/ (immagini private,
                              conferme, badge, colori, list/ per le pagine elenco)
  src/app/                    route (auth), onboarding, app/[tenantSlug]/…, invite, api
  e2e/                        Playwright + pozzo SMTP
packages/core/src/            context, scope (lavori senza utente), authorization, audit, mailer,
                              email-templates, services/*, ai/ (provider, coda, archivio),
                              media/ (validazione immagini, sharp),
                              jobs/ (manutenzione giornaliera: scadenze, cargos e visite di Floral Care)
packages/db/prisma/           schema.prisma, migrations/ (SQL con RLS), seed.ts, seed-data.ts
packages/db/src/              client, tenancy (contesti RLS), errors, testing
packages/db/scripts/          provisioning ruoli/database per sviluppo e CI
packages/domain/src/          regole pure + schemi di validazione
docs/                         spec, decisioni, architettura
```

## 3. Ciclo di vita di una richiesta

Esempio: un gerente modifica il prezzo di un articolo.

1. `proxy.ts` assegna `x-request-id`, genera il nonce CSP; se manca il cookie di sessione
   reindirizza a `/login` (solo UX, non sicurezza).
2. La server action `updateItemAction(slug, itemId, …)` passa da `runTenantAction(slug, …)`
   (`apps/web/src/lib/tenant-action.ts`), che per prima cosa chiama `getTenantContext(slug)`:
   - `getSession()` verifica la sessione con Better Auth (DB, cookie cache firmato di 5 min);
   - `resolveTenantContext` cerca, **dentro `withUserContext`**, una membership `ACTIVE` dell'utente
     su un tenant `ACTIVE` con quello slug. Se non esiste → `notFound()` (404) e, se il tenant
     esiste, evento di sicurezza `security.tenant_access_denied`.
3. L'input del form è validato con `catalogItemFormSchema(currency)` (codici d'errore → es-MX).
4. Il servizio `updateCatalogItem(ctx, id, input)`:
   - `requirePermission(ctx, 'catalog:write')`;
   - rivalida l'input normalizzato;
   - apre `withTenantContext` (transazione con `app.tenant_id`/`app.user_id`), legge l'articolo con
     `where: { id, tenantId }`, calcola il diff, aggiorna, scrive `AuditLog` **nella stessa transazione**.
   - Se l'ID non esiste nel tenant → `notFound()`: 404 e, se l'ID appartiene a un altro tenant,
     evento `security.cross_tenant_access_attempt`.
5. Se il servizio riesce, `runTenantAction` ricarica le pagine indicate dall'azione (percorsi da
   `tenantRoutes`, `apps/web/src/lib/routes.ts`), fa l'eventuale redirect e restituisce il
   messaggio tradotto; se fallisce, l'errore diventa uno stato del form (errori per campo,
   conflitti, permessi, piano) e gli errori inattesi vanno nel log con l'ID della richiesta. Il
   form mostra un toast.

## 4. Modello di tenancy (dettaglio)

### Contesti di accesso al DB (`packages/db/src/tenancy.ts`)

| Helper                                                               | Imposta                                                 | Uso                                                                                                                                   |
| -------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `withTenantContext(db, {tenantId, userId}, fn)`                      | `app.tenant_id`, `app.user_id`                          | Tutte le operazioni di un utente dentro una fioreria; creazione di una nuova fioreria (con l'ID pre-generato)                         |
| `withUserContext(db, userId, fn)`                                    | `app.user_id`                                           | Elenco delle proprie fiorerie, risoluzione dello slug; conto del cliente del marketplace (ADR-064)                                    |
| `withSystemContext(db, {reason}, fn)`                                | `app.bypass_rls = on`                                   | Seed, inviti via token, verifiche di sicurezza (whitelist ESLint)                                                                     |
| `withPortalContext(db, {userId, subscriptionId}, fn)`                | `app.user_id`, poi `app.portal_*` da `app_portal_enter` | Pagina del cliente di Floral Care, un contratto per transazione: legge; scrive solo i propri messaggi e il segno di lettura (ADR-084) |
| `withPortalWriteContext(db, {userId, tenantId, subscriptionId}, fn)` | contesto della fioreria più `app.portal_*`              | Solo «Cambiar fecha»: i posti si contano su tutte le visite, la guardia limita l'UPDATE a una visita del contratto (ADR-084)          |

I valori sono impostati con `set_config(…, true)`: valgono solo per la transazione corrente,
anche con pool di connessioni o PgBouncer in transaction mode. Un test verifica che il contesto non
"trapeli" su altre connessioni del pool.
Ogni connessione del pool esegue una query alla volta (`SerialClient` in
`packages/db/src/serial-client.ts`, ADR-053): in una transazione Prisma lancia insieme le query
delle relazioni incluse, e pg 9 non accetterà più query sovrapposte sulla stessa connessione.

### Policy RLS (migrazione `tenant_rls`)

- **Standard** (`app_enable_tenant_rls`): righe visibili/modificabili solo se `tenantId = app_current_tenant_id()`
  (oppure bypass di sistema). `WITH CHECK` impedisce di inserire o spostare righe verso un altro tenant.
- **Tenant:** leggibile dal tenant corrente **o** dai membri attivi (necessario per risolvere lo slug).
- **Membership:** leggibile dal tenant corrente o dall'utente stesso; modificabile solo nel contesto del tenant.
- **AuditLog:** solo SELECT/INSERT → append-only per l'applicazione.
- **CanonicalFlower:** lettura pubblica, scrittura solo di sistema (dati di riferimento allineati
  a ogni rilascio; nomi e sinonimi per lingua, ADR-043).
- **Ricerca delle fiorerie** (ADR-066): `app_public_store_directory()` (SECURITY DEFINER) elenca le
  tiendas pubblicate con i soli dati pubblici; `app_store_places_to_refresh()` dice alla manutenzione
  quali coordinate richiedere di nuovo a Google.
- **Pagina pubblica della fioreria** (ADR-065): senza sessione, `app_public_store_tenant(slug)`
  (SECURITY DEFINER) dà l'ID solo per una tienda pubblicata di una fioreria attiva; poi
  `core/src/public-store.ts` legge in `withTenantContext` (RLS attiva) solo i campi pubblici.
  La vetrina (M1, ADR-087) legge le righe leggere di tutti i prodotti online (al massimo 500) e
  `planStorefront` del dominio decide scheda, ricerca, ordine, pagina e «Destacados»; poi si
  leggono i dettagli dei soli prodotti mostrati. Nel web `lib/public-store.ts` mette le letture in
  `cache()`, così `generateMetadata` e la pagina leggono una volta sola. Il carrello è un cookie
  per fioreria (`gardelia_cart`, percorso `/f/<slug>`, solo ID e quantità): lo scrive il browser,
  lo legge il server per la barra «Tu pedido» e per il modulo d'ordine, che lo riconcilia nel
  contesto della fioreria; prezzi e disponibilità li decide sempre il server.
  **Tamaños e colori (M2-1, ADR-091):** un tamaño è un `CatalogItem` con `sizeOfItemId` (il
  principale) e non è mai online da solo; il suo stato online si deduce dal principale. Due filtri di
  `core/src/public-store.ts`: `onlineItemWhere` (principali e prodotti soli online: griglia, ricerca,
  sitemap, conteggi, tetto dei 500) e `orderableItemWhere` (in più i tamaños attivi di un principale
  attivo e online: carrello, foto, modulo d'ordine, invio). Il carrello `v2`
  (`v2.<id>~<quantità>~c<tag><colore>_…`, `storefront.ts` del dominio) porta i colori scelti con il
  tag dell'ingrediente (le ultime 8 cifre del suo ID); si legge anche il `v1`, i pezzi sconosciuti si
  saltano. All'invio `catalogLineDraft` ricontrolla le scelte sulla ricetta di oggi e le scrive nella
  fotografia della riga (`snapshot.recipe[].color`, `snapshot.item.sizeLabel`) e nella descrizione:
  nessuna colonna nuova sulle righe.
  **Complementi, confezione e Floral Care (M2-2, ADR-091):** i complementi sono righe di
  `CatalogItemExtra` (prodotto → accessorio o florero, ordine 0–5, RLS) che la vetrina legge nel
  contesto della fioreria con `gridItemsTx` (solo quelli online, con il «desde» dei gruppi); un
  tamaño usa quelli del principale. «Ármalo en ramo» sta in `OnlineStore` (`arrangeEnabled`,
  `arrangeFeeMinor`, `arrangePaperItemId`) e si legge con `readStoreArrangeTx`; nel carrello è il
  pezzo `~a` o `~a<colore>` della riga dei fiori, nel modulo il campo `arrange.<id>`. All'invio
  `draftLines` ricontrolla le regole (`arrangeProblem`) e aggiunge dopo i fiori una riga `CUSTOM` al
  prezzo di adesso, con `snapshot.arrangement` (la usa «Pedir de nuevo»); le righe libere non toccano
  l'inventario. L'invito a Floral Care (`careUpsellTx`) riusa l'offerta della prenotazione (servizio
  `CARE` pubblicato, `careOfferReadyTx`, `careBookingPriceFrom`); il link di stato e l'email lo
  chiedono con il negozio pubblicato (`publishedStore`), e il link di stato solo per «¡Listo!»
  (`getPublicOrder` con `{ careUpsell: true }`): le altre letture dell'ordine non lo calcolano. Il
  nome di tamaño di un principale vale solo finché il gruppo ha tamaños attivi
  (`effectiveSizeLabel` del dominio, con il conteggio dei tamaños attivi nelle letture); un
  prodotto collegato come tamaño perde i complementi suoi e quelli in cui compare
  (`detachCatalogExtrasTx`).
  **«Disegna il tuo ramo» (M9-1, ADR-092):** la fioreria dà il consenso articolo per articolo
  (`CatalogItem.isDesignerOnline`, solo componenti del Diseñador attivi, non misure, con una foto) e
  accende la scheda (`OnlineStore.designerEnabled`, solo con gli ordini online; per chi compra vale
  solo con il Designer di bouquet nel piano, `readStoreDesignerStateTx`). Chi compra compone in
  `/f/<slug>/disena`; il disegno è un cookie per fioreria (`gardelia_design`, `d1.<rami>.<id>~
<quantità>[~<colore>]…`, `storefront-designer.ts` del dominio), mai una bozza nel database; le
  pagine lo leggono dal browser con `useStoreDesign` (mai dalle props, che tornando indietro possono
  essere vecchie) e lo scrivono solo ai clic.
  `core/src/storefront-designer.ts` lo rifà sempre nel server (`resolveDesignTx`: solo articoli
  offerti, attivi, non esauriti e con la foto di quella fioreria; colori con `resolveDesignerColor`;
  prezzo con `priceBouquet` e la manodopera del Designer) per la barra «Tu pedido», «Ver mi ramo», il
  modulo d'ordine e l'invio. Il boceto si disegna con il motore del Diseñador
  (`previewSpecForComponentsTx`, `renderSketchForTenant`) solo per chi ha il conto, con un tetto per
  persona (`requestWindow`); all'invio si disegna fuori dalla transazione e si salva prima del commit
  (`OrderLine.sketchKey`) se si riesce: è un aiuto, senza l'ordine parte con la ricetta
  (`storeOptionalFile`). `storefrontDesignLineTx` crea il `BouquetConfiguration` `STOREFRONT` e la
  riga BUILDER con la fotografia del Diseñador, che inventario, sostituzioni, produzione e pagine
  leggono già. Il Designer della fioreria filtra `origin: 'SHOP'`. `Order.submitKey` (unico per
  fioreria) fa di due invii uguali un ordine solo, per tutti gli ordini dalla vetrina: si salva la
  chiave del modulo legata al contenuto dell'invio, così lo stesso modulo riaperto con un ordine
  diverso fa un ordine nuovo.
  **Giorni e orari (M4-1, ADR-093):** le regole dei giorni degli ordini online stanno nel dominio
  (`marketplaceDateProblem`, `marketplaceWindowProblem`, `orderCalendar`, `pendingOrderDeadline`
  con i giorni della fioreria, `zonedClock` per oggi e l'ora nel suo fuso); il core le legge una
  volta con `loadOrderDaysTx` (`core/src/delivery-calendar.ts`: fasce con i loro giorni
  `DeliveryWindow.weekdays`, giorni chiusi, chiusure per data `DeliveryClosure` dei prossimi 60
  giorni, anticipo, ora limite, modi e giorni per accettare di `OnlineStore`) dentro la
  transazione di chi le usa: modulo d'ordine (il calendario `DeliveryCalendar` riceve i 60 giorni
  già calcolati), invio (che ricontrolla tutto sotto il lock), vetrina, anteprima, ricerca
  (`app_public_store_directory()` con modi, ora limite e chiusure) e pagina dell'ordine. La scadenza
  usa `OnlineStore.acceptDays` sia nel dominio sia nelle funzioni SQL del lavoro di ogni giorno;
  `expirePendingOrderIfDueTx` (`core/src/order-expiry.ts`) annulla un ordine scaduto anche quando
  lo tocca qualcuno («Accetta l'ordine», le risposte di chi compra ai cambi), con le stesse email.
  Al banco le chiusure e le fasce fuori giorno sono solo un avviso (`lib/delivery-options.ts`).
  **Capienza e zona (M4-2, ADR-093):** i limiti (`DeliveryWindow.capacity` per fascia,
  `Tenant.deliveryDailyCapacity` per giorno, i giorni preparati `DeliveryDayPlan` con le loro fasce
  `DeliveryDayWindowCapacity`) e i conti degli ordini in programma (`ORDER_LOAD_STATUSES`, per
  giorno e per i minuti della fascia) li leggono `loadCapacityRulesTx` e `loadOrderLoadsTx` dentro
  `loadOrderDaysTx`; il dominio (`delivery-capacity.ts`) dice se giorno o fascia sono pieni
  (`dayLimits`, `capacityProblem`), il calendario li spegne e il primo giorno li salta. L'invio
  riconta dopo un advisory lock per fioreria e giorno (`capacity:<fioreria>:<data>`, preso dopo
  quello della persona): due invii sull'ultimo posto non passano insieme. Al banco i moduli
  ricevono limiti e conti da `getDeliveryLoad` (senza l'ordine che si sta cambiando) e mostrano solo
  un avviso. La zona di consegna è una sola (`deliveryZoneKm`: l'ultima fascia di costo, se no il
  raggio della sede principale) per ricerca, vetrina e invio; la ricerca per indirizzo mette chi fa
  solo il ritiro in un gruppo suo. I giorni per accettare si copiano sull'ordine all'invio
  (`Order.acceptDays`): ogni scadenza (dominio, funzioni SQL del lavoro di ogni giorno, pagine,
  email) legge quelli dell'ordine, poi quelli della fioreria, così un'impostazione cambiata vale per
  gli ordini che arrivano dopo.
  **Clienti che tornano (M8-1, ADR-094):** il consenso alle promozioni lo accende
  `linkBuyerCustomerTx` (`core/src/buyer-customer.ts`) dall'ordine, dalla richiesta o dalla
  prenotazione, con la fonte (`Customer.marketingConsentSource`) e il registro, e non lo spegne mai.
  Le date speciali di chi compra (`BuyerOccasion`, `BuyerOccasionReminder`) sono dati per utente come
  gli indirizzi: servizi in `withUserContext` (`core/src/services/buyer-occasions.ts`), il nome della
  fioreria da `app_buyer_occasion_shops()`. Il promemoria è un lavoro di Gardelia
  (`core/src/jobs/buyer-reminders.ts`): trova le date con `app_buyer_occasion_candidates`, prende in
  carico ognuna nel contesto della persona prima dell'invio e mette nell'email il «no» con un clic
  firmato (`core/src/buyer-reminder-off.ts`). Il codice della promo usato online sta sull'ordine
  (`Order.promoEmailId` con la fotografia del codice e l'indice unico parziale sugli ordini non
  annullati): lo stato del codice si deduce dall'ordine, così chi compra non scrive mai sui codici e
  annullare un ordine libera il codice; l'invio, «Marcar como usado» e l'eliminazione della
  ricorrenza bloccano la riga del codice (`FOR UPDATE`). «Promociones de tus florerías» legge
  `app_buyer_shop_consents()` e scrive la disiscrizione nel contesto della fioreria solo per una
  fioreria di quella lista.
  **Opinioni, ordina di nuovo e report online (M8-2, ADR-094):** l'opinione (`OrderReview`, una per
  ordine) la pubblica e la elimina chi compra solo da `withBuyerOrder`
  (`core/src/buyer-order-reviews.ts`, la tabella è nella guardia di chi compra); la fioreria la legge,
  risponde e la segnala da `core/src/services/order-reviews.ts` (`reviews:manage` per rispondere e
  segnalare), e Gardelia decide solo dalla CLI di piattaforma (`core/src/platform/reviews.ts`). Il
  conto «Da rispondere» è uno solo (`reviewsToAnswerWhere`) per il filtro, «Da gestire» e il menu. La
  vetrina legge le opinioni visibili nel contesto della fioreria senza utente
  (`core/src/public-reviews.ts`: il nome si legge solo nel server per farne il nome pubblico,
  `reviewAuthorLabel`; nessun DTO lo porta intero), dalla terza
  (`orderReviewSummary`); la ricerca le prende da `app_public_store_directory()`. «¿Cómo te fue?» è
  un passo del lavoro di ogni giorno (`core/src/jobs/review-ask.ts`) che sceglie gli ordini con
  `app_orders_to_ask_review` e prende in carico l'avviso (`OrderNotice` `REVIEW_ASK`) prima
  dell'invio. `Order.firstResponseAt` lo scrive `markOrderFirstResponseTx` alla prima risposta della
  fioreria; il report online (`core/src/services/online-report.ts`) legge con SQL nel contesto della
  fioreria e lascia le regole al dominio (`online-report.ts`). «Ripeti l'ordine»
  (`core/src/services/order-repeat.ts`) riusa i pezzi delle righe (`catalogLineDraft`,
  `configurationLineDraft`) e segna la bozza con `Order.repeatedFromOrderId`; «Pedir de nuevo» prende i
  dati di consegna da `getBuyerReorderDelivery` (`withBuyerOrder`), e l'invio riusa le coordinate che
  chi compra ha già per lo stesso luogo di Google in quella fioreria, con la loro data. Le email si
  confrontano con `core/src/customer-email.ts` (`lower(email) = lower($1)`), mai con l'ILIKE di Prisma.
  **Fiori ogni settimana (M7-1, ADR-095):** il piano della settimana sta nel preventivo
  (`QuoteWeeklyPlan`, `core/src/services/quote-weekly-plans.ts`, controllato con le regole di oggi della
  fioreria da `weeklyPlanProblemTx`); dal preventivo accettato nasce un `CustomerSubscription` di tipo
  `DELIVERY` (`core/src/services/delivery-subscriptions.ts`: crea, elenca, salta, annulla il salto,
  termina; lock richiesta → preventivo → abbonamento → ordine). Gli ordini di ogni consegna li crea
  `createSubscriptionOrdersTx` (`core/src/delivery-subscription-internals.ts`), lo stesso pezzo per la
  fioreria e per il lavoro di ogni giorno (`core/src/jobs/delivery-subscriptions.ts`, con il `JobScope` e
  gli ID da `app_delivery_subscriptions_due`); apartados e inventario lavorano su un `WriteScope`
  (persona o lavoro). `Order.subscriptionId` + `subscriptionDate` con l'indice unico: un ordine per
  consegna. Chi compra legge, salta, rimette e annulla solo da `withBuyerRequest`
  (`core/src/buyer-delivery-subscriptions.ts`; abbonamento, voci, salti e piano nella guardia delle
  richieste). Le consegne in programma entrano nei conti della capienza con `loadPlannedDeliveriesTx`
  e `addPlannedLoads` (`core/src/delivery-calendar.ts`), così calendario del modulo d'ordine, invio,
  avvisi al banco, Ordini → Giorno e Calendario le contano allo stesso modo.
  **Pausa e cambi (M7-2, ADR-095):** la pausa è un periodo (`CustomerSubscriptionPause`), non uno
  stato: entra nel contesto del dominio di tutte le consegne (`SubscriptionDeliveryContext.pauses`,
  lo stato `PAUSED`), quindi lavoro, capienza, prossima consegna e giorni chiusi la vedono dallo stesso
  posto (`loadDeliveryStateTx`). Il cambio (`CustomerSubscriptionChange`) salva le condizioni intere
  prima e dopo in JSON (`SubscriptionTerms` del dominio) con la versione di partenza
  (`priceVersion`); lo applica un solo pezzo, `applySubscriptionChangeTx`, per il banco (subito) e per
  il sì di chi compra (`core/src/services/delivery-subscription-changes.ts`,
  `core/src/buyer-delivery-subscriptions.ts`), e un cambio in attesa si ritira a ogni fine
  (`withdrawPendingSubscriptionChangeTx`). Il Report «Abbonamenti» è
  `core/src/services/subscription-report.ts`; «Mi cuenta → Flores cada semana» legge ogni abbonamento
  dalla sua richiesta con `withBuyerRequest` (`listBuyerDeliverySubscriptions`).
  **Email e promemoria (V1 passo 7, ADR-096):** il preventivo per email al cliente del banco ha due
  ingressi in `core/src/services/quote-email.ts` («Segna come inviato» con la casella,
  `markQuoteSent`; «Manda per email», `emailQuoteToCustomer`), che prendono sotto il lock del
  preventivo il posto nel contatore (`Quote.emailCount`, CHECK 0–5) e il link pubblico
  (`ensureQuotePublicLinkTx`, solo allungato fino alla validità) e mandano dopo il commit,
  restituendo il posto se il server di posta non prende l'email; il testo sta in
  `core/src/quote-mail.ts` e `email-templates.ts`, e `acceptPublicQuote` avvisa proprietari e
  gerenti dopo il commit. Il riassunto del giorno per la squadra è un passo di
  `runDailyMaintenance` (`core/src/jobs/daily-summary.ts`, dopo gli ordini degli abbonamenti e prima
  di Floral Care, con un tetto di 8 secondi): le fiorerie dal DEFINER `app_daily_summaries_due`
  (solo ID, LIVE, ordine che cambia ogni giorno), poi per ciascuna una transazione con il `JobScope`
  che legge la giornata (`loadDailySummaryTx` in `core/src/daily-summary-internals.ts`), prende in
  carico una riga `DailySummaryEmail` per persona e giorno (SENDING, o SKIPPED se per lei il giorno
  è vuoto) e prepara le email con il contenuto del dominio (`buildDailySummary`, le parti per
  permesso); l'invio dopo il commit, poi SENT o FAILED (3 tentativi, il secondo subito nello stesso
  giro: su Vercel il lavoro gira una volta al giorno). La scelta della persona è
  `Membership.dailySummary` (vuota = il default del ruolo), cambiata da «Le mie notifiche»
  (`core/src/services/my-notifications.ts`, solo `ctx.membershipId`) o dal link firmato dell'email
  (`core/src/daily-summary-off.ts`: pagina `/avisos/[token]` e POST con un clic su
  `/api/avisos/[token]`, nel contesto della fioreria senza utente).
  **La pausa dei contratti di Floral Care (ADR-097)** usa la stessa tabella delle pause delle
  consegne (`CustomerSubscriptionPause`, un periodo con la ripresa esclusa): `pauseCareContract` e
  `resumeCareContract` (`core/src/services/care-pauses.ts`, lock del contratto e poi delle fasce)
  annullano le visite del calendario ancora da fare nei giorni di pausa con il motivo `PAUSE` e la
  pausa che le ha annullate (`cancelOpenVisitsTx`, `CareVisit.pauseId` con il CHECK
  `CareVisit_pause_check`); una visita extra in quei giorni ferma la pausa. «Riprendi» ricrea
  proprio quelle visite dal giorno della ripresa (`restorePausedVisitsTx`: nel loro giorno e nella
  loro fascia e con la loro versione del calendario, con i blocchi e i posti di `SlotBook`, una per
  data del calendario) e, con un calendario che si ripete, rigenera i giorni che la pausa aveva
  fatto saltare: `generatedUntil` torna al più tardi fra il giorno prima della ripresa e il punto
  dove le visite c'erano già quando la pausa è nata (`careGeneratedUntil` sulla pausa); durante una
  pausa il calendario non si cambia.
  La chiave unica delle visite generate (`CareVisit_generation_key`) non conta le righe annullate
  dalla pausa, così una data torna. I
  giorni di pausa (`pausedDays` e `pausedOnTx` in `core/src/services/care-generation.ts`) entrano nei
  giorni da evitare di `SlotBook` in ogni posto che si cerca (generazione, date a mano, spostamenti,
  visite extra, blocchi con «Mover», fasce con meno posti, «Cambiar fecha»); il portale legge la
  propria pausa con una policy `portal_read` sulla tabella.
  Vetrina e prodotto sono viste condivise (`components/public/storefront-view.tsx`) che ricevono i
  link (`publicStoreLinks` o `previewStoreLinks` di `lib/routes.ts`): l'«Anteprima» della fioreria
  (M1-2) usa le stesse letture (`readStoreHeaderTx`, `readStorefrontTx`, `readStoreItemTx`) nel
  contesto della fioreria con la sua RLS, anche a negozio non pubblicato, con le foto dalle pagine
  private e i pulsanti d'ordine spenti. Google (M1-2): `PUBLIC_INDEXING` decide `robots`,
  `robots.txt` e `sitemap.xml` (`app_public_sitemap`, SECURITY DEFINER come la ricerca), regole pure
  in `lib/indexing.ts`; dati strutturati in `lib/structured-data.ts`.
- **Le richieste dei servizi di chi compra** (M5, ADR-089): l'invio come un ordine online (contesto
  della fioreria con l'utente di chi compra, limite delle aperte sotto advisory lock, foto salvate
  prima della transazione); poi un solo ingresso, `withBuyerRequest` di
  `core/src/buyer-service-requests.ts`: `app_buyer_request_shop(richiesta)` dà la fioreria solo per
  una richiesta della persona, `withBuyerRequestContext` imposta `app.buyer_request_id` e le policy
  RESTRICTIVE `buyer_request_guard` lasciano solo le righe di quella richiesta su `ServiceRequest` e
  `ServiceRequestPhoto`. I servizi della vetrina (`services/storefront-services.ts`) e le richieste
  per la fioreria (`services/service-requests.ts`) stanno nel contesto della fioreria; la vetrina
  legge solo i servizi pubblicati (`readStoreServicesTx`), Floral Care solo con l'offerta pronta.
- **Dal preventivo all'ordine** (M5-2, ADR-089): `Quote.serviceRequestId` lega il preventivo alla
  richiesta (uno aperto per richiesta, indice unico parziale) e la richiesta ne segue lo stato con
  `followQuoteStatusTx` (`service-request-thread-internals.ts`) dovunque il preventivo cambi:
  invio, ritiro, accettazione a mano, link pubblico, risposta di chi compra. Lock sempre richiesta
  → preventivo (`lockRequestOfQuoteTx`). Chi compra legge e accetta il preventivo dal conto, dentro
  la guardia della richiesta, che vale anche su `Quote` e `QuoteLine` (`buyer-service-request-thread.ts`).
  `createOrderFromQuote` dà all'ordine di una richiesta `placedOnline` e il `buyerUserId`, così
  entra nel conto di chi compra con tutto quello di M3. I messaggi delle richieste
  (`ServiceRequestMessage`, segni di lettura e avvisi) ricalcano quelli degli ordini e usano lo
  stesso filo dell'interfaccia.
- **La prenotazione di Floral Care** (M6-1, ADR-090): la richiesta di Floral Care porta una
  `CareBookingRequest` (dentro la guardia della richiesta). Prezzo, fasce «Disponible» e prima
  visita li calcola un solo pezzo, `evaluateCareBookingTx` (`services/care-booking-internals.ts`),
  con le tariffe, le fasce di distanza e `openSlotBook` della fioreria: lo usano l'anteprima del
  modulo (`buyer-care-bookings.ts`, senza scrivere), l'invio, la scheda della fioreria e «Accetta»
  (`services/care-bookings.ts`), che blocca la richiesta e poi le fasce e fa nascere il contratto
  con gli stessi passi di «Nuovo contratto» (`createCareDraftTx`, `confirmCareDraftTx`), più
  l'accesso a Mi Floral Care con un invito già accettato. Il traslado della scheda, della proposta
  e del contratto viene dalla stessa posizione (`bookingDestinationTx`: lo stesso indirizzo già
  nella rubrica con la sua posizione, poi quella della richiesta, poi la distanza misurata
  all'invio, passata anche alla bozza), così il contratto nasce al prezzo visto; se non torna,
  «Accetta» si annulla (revisione di M6).
- **Il prezzo nuovo di un contratto** (M6-2a, ADR-090): `CarePriceChange` tiene il prima e il dopo
  con le parti del prezzo (visita, cura per misura, traslado, una tantum, distanza). I pezzi comuni
  stanno in `services/care-price-internals.ts`: le due fotografie, `writeContractPriceTx` (la
  scrittura del prezzo con una versione nuova, usata da «Aggiorna prezzo» e dal prezzo accettato) e
  i ritiri automatici chiamati da piante, servizi, calendario e fine del contratto. La fioreria
  manda, ritira e tiene il prezzo di prima con `services/care-price-changes.ts`; il cliente risponde
  da Mi Floral Care solo con `app_portal_answer_price_change` (nel contesto di scrittura del portale,
  per il registro). Il lavoro di ogni giorno applica i prezzi accettati prima di emettere gli
  addebiti (`applyCarePriceChanges` in `jobs/care.ts`), così il mese della risposta resta al prezzo
  vecchio e quello dopo nasce già al nuovo.
- **Le date scelte a mano** (M6-2b, ADR-090): la frequenza `CUSTOM` non ha un calendario che si
  ripete. Nella bozza le date stanno in `CareContractDate` (una per giorno, con la fascia, senza
  posti); alla conferma e con «Aggiungi date» le visite nascono subito da `createCareDateVisitsTx`
  (`services/care-generation.ts`), che apre `openSlotBook` fino alla fine del mese dell'ultima data:
  alla conferma ripiega su un'altra fascia dello stesso giorno o «Da riprogrammare», con «Aggiungi
  date» è stretto (fascia piena o giorno bloccato sono errori del modulo). Il lavoro di ogni giorno
  non tocca questi contratti (`app_care_contracts_to_extend` li esclude). Il calendario dei moduli
  chiede le fasce di un giorno a `previewCareDateSlots` dal percorso JSON
  `/app/[slug]/subscriptions/date-slots` (solo lettura, 404 per chi non scrive i contratti); dalla
  vetrina le chiede all'anteprima della prenotazione (`pickDate`). Sulla prenotazione le date sono
  `customDates`, parallele a `slotIds`, con un CHECK per frequenza.
- **L'assistente col prezzo della fioreria** (M6-3a, ADR-085): l'offerta sta su `CareSettings` e il
  contratto ne copia le quattro colonne alla conferma (il portale non legge le Impostazioni);
  `careAssistantOfferTx` la dà solo con l'assistente configurato. Le domande del mese sono righe
  `MONTHLY` di `AssistantCreditAllocation` (periodo e canone, una per contratto e mese): le scrive
  solo `grantMonthlyAssistantCreditsTx` (`services/assistant-credits-internals.ts`), con il lock
  della fioreria e poi del contratto, chiamata dopo il commit di conferma, accettazione e «Attiva»
  (`grantAssistantMonthNow`) e dal lavoro di ogni giorno prima degli addebiti
  (`grantCareAssistantMonthly`, candidati da `app_care_assistant_monthly_due`). Un mese conta solo
  dentro le date del contratto (`careAssistantMonthDue`, nel dominio, nel servizio e nella funzione)
  e la funzione sceglie solo i contratti delle fiorerie con il saldo che basta, così chi non ha
  crediti non ferma gli altri (revisione di M6, `care_assistant_month_rules`). `planCareChargeLines`
  mette le allocazioni con un prezzo e senza riga nel primo addebito del loro mese o dopo, come righe
  `ASSISTANT` legate una volta sola (`CareChargeLine.assistantAllocationId`). La prenotazione salva
  l'offerta vista e `sameBookingAssistant` la confronta all'accettazione, come il prezzo.
- **I pacchetti chiesti dal cliente** (M6-3b, ADR-085): `AssistantCreditRequest`, scritta dal portale
  solo con `app_portal_assistant_request` (domande e prezzo dal contratto, sotto il suo lock; la
  stessa chiave d'invio dà la stessa richiesta). La fioreria decide in `services/assistant-packs.ts`:
  «Approva» prende il lock della fioreria e poi del contratto (lo stesso ordine di «Dar créditos» e
  delle domande del mese) e scrive i crediti `PACK` con il prezzo, che `planCareChargeLines` mette
  nel prossimo addebito. `cancelPendingAssistantPacksTx` chiude le richieste in attesa quando il
  contratto perde l'assistente o finisce. Il portale legge le richieste e le allocazioni con un
  prezzo solo con i prezzi visibili (`app_portal_money()`).
- **L'ordine online di chi compra** (M3, ADR-088): un solo ingresso, `withBuyerOrder` di
  `core/src/buyer-orders.ts`. `app_buyer_order_shop(ordine)` (SECURITY DEFINER, persona da
  `app.user_id`) dà la fioreria solo per un ordine della persona; poi `withBuyerOrderContext` apre il
  contesto della fioreria con `app.buyer_order_id`, e le policy RESTRICTIVE `buyer_order_guard`
  (`app_enable_buyer_order_guard`) lasciano a quella transazione solo le righe di quell'ordine su
  `Order`, righe, pagamenti, passi, foto, link, messaggi, letture, avvisi, richieste di cambio e
  prove di pagamento; per la fioreria non cambia niente. Proprietario e fioreria attiva si
  ricontrollano (sotto lock quando si scrive): la pagina dell'ordine nel conto, i messaggi, il segno
  di lettura, «Cancelar pedido», «Pedir de nuevo», «Confirmar cambios», «No, gracias», le risposte
  «Sí / No» e «Ya pagué» (`buyer-order-money.ts`) passano tutti da qui. I soldi dell'ordine (M3-3):
  ogni pagamento passa da `insertOrderPaymentTx` (`services/order-payment-internals.ts`, il
  pagamento e il pagato nella stessa transazione, con l'ordine bloccato); una prova confermata o dei
  contanti confermati diventano un pagamento in quella stessa transazione
  (`services/order-money.ts`). Chi gestisce un ordine online da accettare lo decide
  `assertCanHandlePendingOnlineTx` sull'ordine bloccato (proprietario e gerente, lo staff con
  `OnlineStore.staffCanAccept`). I cambi su un ordine da accettare (M3-2) stanno in `OrderChangeRequest`: il «prima»
  lo salva il primo cambio (`capturePendingOrderTx` nei servizi che modificano l'ordine), il «dopo»
  la richiesta; un cambio successivo la ritira (`settlePendingOrderEditTx`). Le differenze le
  calcola il dominio (`diffOrderChanges`) e la pagina le mostra con un solo componente per le due
  parti (`components/orders/order-change-list.tsx`), nella lingua di chi guarda. Le email automatiche dell'ordine (passi, promemoria, primo messaggio
  da leggere) si segnano in `OrderNotice` (una riga per ordine e tipo), così nessuna parte due
  volte; i lavori giornalieri chiedono a `app_pending_orders_to_remind`,
  `app_pending_orders_to_expire`, `app_order_message_photos_to_purge` e
  `app_order_payment_proof_photos_to_purge` solo gli ID, e lavorano nel contesto di ogni fioreria.
- **Per persona** (`app_enable_user_rls`, ADR-064): le tabelle del conto cliente del marketplace
  (`BuyerProfile`, `BuyerAddress`) non hanno `tenantId`; righe visibili/modificabili solo se
  `userId = app_current_user_id()`. Le usano solo i servizi `buyer-account` dentro
  `withUserContext`, con il contesto preso dalla sessione (`getBuyerContext`, `runBuyerAction`).
- **Eliminazione di una fioreria** (ADR-074): la fioreria archiviata non si risolve più per
  nessuno; dopo 30 giorni la manutenzione chiede `app_tenants_to_purge(n)`, cancella i file
  dall'archivio e chiama `app_purge_tenant(id)` (SECURITY DEFINER, ricontrolla stato e data), che
  cancella la riga `Tenant`: i dati della fioreria seguono in cascata, registro compreso. Resta
  l'evento di piattaforma `platform.tenant_purged`. `app_buyer_orders()` dice se la fioreria è
  attiva: "Mis pedidos" nasconde quelle in eliminazione.
- **Lavori di Floral Care** (ADR-075): `app_care_contracts_to_extend(giorni, n)` e
  `app_care_contracts_to_close(n)` (SECURITY DEFINER) danno alla manutenzione solo gli ID dei
  contratti da allungare o chiudere; il lavoro avviene poi nel contesto della fioreria, senza utente.
  Allo stesso modo (ADR-078) `app_care_photos_to_purge(giorni, n)` dà i contratti con foto da
  cancellare e `app_care_emails_due(n)` le email dei resoconti da riprovare, e (ADR-082)
  `app_care_contracts_to_charge(n)` quelli con un mese di cargo da emettere (prima di tutti gli
  altri lavori di Floral Care, con il suo tetto di tempo).
- **Modalità portale** (ADR-084, pagina del cliente di Floral Care), chiusa di default:
  - `app_portal_enter(sub)` (SECURITY DEFINER) prende la persona solo da `app.user_id`, controlla
    l'accesso (`app_portal_visible_contracts`: accessi attivi, fioreria e cliente attivi,
    contratto attivo, in pausa o finito da meno di 30 giorni) e imposta `app.portal_tenant_id`,
    `app.portal_customer_id`, `app.portal_subscription_id` e `app.portal_money`. Senza accesso non
    imposta nulla;
  - senza `app.tenant_id` la policy standard fallisce ovunque: danno righe solo le policy
    `portal_read` (FOR SELECT) di 15 tabelle del contratto (con i messaggi dal blocco 5b), i cargos
    solo con `app.portal_money`. `Tenant`, `Membership`, pagamenti, registro e il resto non danno
    niente;
  - le sole scritture: «Cambiar fecha» passa da `withPortalWriteContext`, con la policy
    RESTRICTIVE `portal_write_guard` su `CareVisit`; i messaggi (blocco 5b) entrano in
    `withPortalContext` con le policy permissive `portal_insert` FOR INSERT di `CareMessage` (solo
    un messaggio `CUSTOMER` della persona, sul contratto aperto, attivo o in pausa) e di `CarePhoto`
    (solo la foto di un proprio messaggio); il segno di lettura con la DEFINER
    `app_portal_mark_read()`. Nessun UPDATE né DELETE: ogni altra scrittura è rifiutata;
  - `app_buyer_care_contracts()` dà l'elenco di "Mi Floral Care" fra tutte le fiorerie (con i
    messaggi nuovi), `app_buyer_care_access()` e `app_buyer_care_messages()` gli accessi e i
    messaggi per "Descargar mis datos", `app_care_portal_access_to_close(giorni, n)` gli accessi da
    chiudere alla manutenzione, `app_care_message_digests_due(n)` le fiorerie LIVE a cui tocca il
    riassunto dei messaggi;
  - `rls.test.ts` controlla che ogni policy con `app_portal_` sia una di queste, e che nessun GUC
    del portale passi alla transazione dopo.
- Vincoli aggiuntivi nel SQL: CHECK su importi/quantità/valute/slug, indici univoci parziali
  (una sede primaria per tenant, un invito pendente per email).

### Garanzie verificate dai test

`packages/db/test/rls.test.ts` (database reale, ruolo applicativo): fail-closed senza contesto,
invisibilità/immodificabilità delle righe altrui, rifiuto di INSERT/UPDATE verso altri tenant, FK
composite anche con RLS aggirata, nessuna fuga di contesto nel pool, audit append-only, copertura
RLS di ogni tabella con `tenantId` e della policy per utente di ogni tabella per persona. `packages/core/test/tenant-isolation.test.ts`: gli stessi
principi a livello di servizi e ruoli (TEN-01).

## 5. Autenticazione e autorizzazione

- **Identità (Better Auth):** registrazione → email di verifica (obbligatoria) → accesso automatico dopo la
  conferma; reset password con revoca delle sessioni; sessioni su DB; rate limiting su DB
  (`/sign-in` 10/min, `/sign-up` 5/min, `/sign-in/social` 10/min, reset e verifica 5/5 min per IP);
  utenti sospesi non possono aprire sessioni.
- **Login con Google (ADR-036, facoltativo):** attivo solo con `GOOGLE_CLIENT_ID`/`SECRET`. Email
  obbligatoriamente verificata da Google; collegamento a un account esistente solo se l'email è
  verificata da entrambe le parti; niente foto del profilo; token del provider cifrati. Negli E2E
  Google è simulato nel server di test (`e2e/support/google-oauth-mock.mjs`).
- **Verifica in due passaggi (ADR-077):** plugin `twoFactor` di Better Auth (app di autenticazione e
  10 codici di respaldo, dispositivo di fiducia per 30 giorni; limite di 3 tentativi ogni 10 secondi
  e blocco del conto dopo 10 codici sbagliati). Il passo `/verificacion` arriva dopo la password;
  Google non lo chiede. Obbligatoria per i titolari con password di una fioreria vera dopo 14
  giorni: `getTenantContext` manda a `/seguridad` le pagine e le azioni della fioreria. Le sessioni
  si chiudono da `/seguridad` (cancellate nel DB, solo quelle della persona).
- **Autorizzazione (nostro dominio):** `Membership(role: OWNER|MANAGER|STAFF, status)` + matrice
  `PERMISSIONS`. Il controllo avviene nei servizi; la UI nasconde soltanto ciò che non è consentito.
- **Pannello della piattaforma (ADR-099):** `/piattaforma`, fuori dalle fiorerie. Entra solo chi ha
  `platformRole = SUPER_ADMIN` (attivo, email confermata) con la verifica in due passaggi; gli altri
  ricevono 404 e un evento di sicurezza. Il contesto (`PlatformContext`) nasce solo da
  `resolvePlatformAccess` di `@floral/core/admin` ed è la prima cosa che controlla ogni servizio
  (`assertPlatformContext`). Ogni modifica passa da `runPlatformAction`: il codice dell'app si
  controlla dal server (`auth.api.verifyTOTP`) dentro `checkPlatformStepUp`, un tentativo alla volta
  per amministratore, e 5 codici sbagliati in 15 minuti bloccano le modifiche per 15 minuti.
  `verify-totp` via HTTP è rifiutato a chi ha già una sessione con la verifica attiva (serve solo
  all'accesso e all'attivazione). La scheda di una fioreria si legge con la RLS accesa nel suo
  contesto senza persona; il contesto di sistema serve solo agli elenchi fra fiorerie e alle
  modifiche della piattaforma, sempre con il registro nella stessa transazione (con la `via`
  `platform-panel`).
- **Inviti:** token casuale da 32 byte (solo l'hash SHA-256 nel DB), validità 7 giorni, legato all'email
  invitata, revocabile; un nuovo invito sostituisce quello pendente; l'accettazione è idempotente.

## 6. Dati (Sprint 0 + Sprint 1)

| Area       | Modelli                                                               | Stato                                                      |
| ---------- | --------------------------------------------------------------------- | ---------------------------------------------------------- |
| Identità   | User, Session, Account, Verification, RateLimit, TwoFactor            | completo; verifica in due passaggi (ADR-077)               |
| Tenancy    | Tenant, Location, Membership, Invitation, AuditLog                    | completo                                                   |
| Catalogo   | CanonicalFlower, CatalogItem, BouquetRecipe, BouquetRecipeLine        | completo; foto con scontorno automatico (ADR-029, ADR-033) |
| CRM        | Customer, CustomerAddress, CustomerOccasion, CustomerImport           | completo; import da CSV con bozza e anteprima (ADR-070)    |
| Preventivi | Quote, QuoteLine (`CATALOG_ITEM`, `CUSTOM`, `BUILDER`), TenantCounter | completo (ordini nello Sprint 3)                           |
| Piani      | SaasPlan (globale), TenantSubscription                                | livelli e utenti extra, dal pannello o dalla CLI (ADR-102) |
| Builder    | BouquetConfiguration, BouquetConfigurationLine                        | deterministico (ADR-023); anteprime AI nello Sprint 2      |
| AI         | AiJob (coda di anteprime e scontorni), AiCreditGrant                  | pipeline completa; provider fal.ai/Nano Banana 2 (ADR-026) |
| Inventario | InventoryItem, InventoryEntry, InventoryMovement, Reservation         | giacenze, movimenti, apartados (ADR-060…062)               |

Flusso del valore (Sprint 1): **catalogo** (prezzi, costi, disponibilità, flag Builder) →
**Builder** (`priceBouquet`, stessa funzione in browser e server) → **preventivo** (riga `BUILDER`
con distinta esatta e prezzi del momento) → stampa/PDF o WhatsApp; il cliente del **CRM** è
obbligatorio per il preventivo. I servizi delle funzioni a pagamento chiamano `requireEntitlement`
dopo `requirePermission`.

Livelli del piano (ADR-102): `resolvePlan` (`core/src/services/billing.ts`) legge l'abbonamento e
decide per fioreria con `allFeaturesIncluded` (senza abbonamento valido o con «Pilota» tutto, finché
dura la fase di prova; con «Attivo» o «Prova» le funzioni del livello); gli entitlements effettivi
servono a `requireEntitlement`, il limite degli utenti (`seatLimit`: livello più extra) a
`inviteMember` e alla riattivazione, che contano sotto `lockTeamSeatsTx` (lock della fioreria). Un
cambio di livello che toglie Floral Care si ferma con contratti o abbonamenti attivi
(`planChangeBlockers`, nel pannello e nella CLI). Il catalogo dei livelli (`getPlanCatalog`) serve
alla pagina «Piano e funzioni» e agli avvisi (`lowestPlanWith`).

Report (ADR-080, ADR-094, ADR-095, ADR-103): sei schede sullo stesso mese o anno, solo
`reports:read`. Le regole sono pure nel dominio (`reports.ts`, `online-report.ts`,
`quote-report.ts`, `customer-report.ts`); il core legge nel contesto della fioreria con `tenantId`
esplicito. Vendite e Margini partono dalla stessa lettura dei pedidos chiusi del periodo con le
righe (`core/src/services/report-internals.ts`); Preventivi legge i preventivi fatti nel periodo
(nell'ora della fioreria, con `Quote.sentAt` per l'invio) con quello che ne è nato (ordine,
abbonamento, visita di Floral Care non annullata) e le richieste della vetrina (anche la
prenotazione di Floral Care diventata contratto); Clienti fa
una sola lettura raggruppata per cliente e giorno di tutti gli ordini consegnati o ritirati e lascia
coorti, valore e migliori al dominio. I CSV (`report-export.ts`) rifanno le stesse letture senza i
limiti della pagina e passano da `toCsv` (BOM, formule disinnescate); la rotta
`reports/export/[kind]` risponde 404 a chi non può, come lo ZIP.

Anteprime AI (Sprint 2, ADR-024/025): il Diseñador chiede l'anteprima del disegno **salvato** →
il servizio calcola la descrizione del ramo (solo composizione) e la sua impronta → se la stessa
fioreria ha già quell'immagine la riusa, altrimenti prenota un credito (prima quota del mese, poi
extra) sotto lock e accoda un `AiJob` → il worker (nel processo web) lo preleva con
`app_claim_ai_job` (SECURITY DEFINER, `SKIP LOCKED`), genera l'immagine col provider configurato
(fal.ai con Nano Banana 2, ADR-026; simulato solo in locale), la salva nell'archivio
(`tenants/{tenantId}/…`, R2 in produzione) e consuma il credito solo a successo. L'immagine si
serve da una route che verifica tenant e permessi.

Foto (ADR-029): il browser riduce le foto e le invia una alla volta → la server action le passa
al servizio (`catalog-photos`, `style-references`) → `media/images.ts` le valida e le ricodifica
(niente metadati, 1600 px + miniatura) → i file si salvano nell'archivio privato del tenant
**prima** della transazione (breve, con limiti, riga e audit) e si cancellano se la transazione
fallisce o non trova l'articolo (`media/stored-files.ts`: `storeFilesThenCommit`). Tutte le immagini
private (foto, ritagli, anteprime, boceto, immagine del preventivo) passano da un solo helper per
livello: `readStoredImage` nel core (file mancante → "non trovata" + avviso nel log),
`privateImageRoute` nelle route (404 per "non esiste", "altra fioreria", "ruolo" e "piano"),
`<PrivateImage>` nella UI.

Stile della fioreria (ADR-032): all'accodamento il servizio sceglie una foto di "Mis ramos" (stesso
stile del disegno, poi la prima caricata) e ne mette l'ID nella descrizione del ramo; il worker
usa il testo dello stile già salvato o lo fa scrivere una volta a un modello di visione, e lo
aggiunge al prompt. La foto non va mai al modello delle immagini.

Scontorno (ADR-033): caricando una foto del catalogo il servizio accoda, nella stessa transazione,
un `AiJob` `PHOTO_CUTOUT` (costo della piattaforma, nessun credito del fiorista, dentro il tetto di
spesa) → lo stesso worker chiede il ritaglio al `BackgroundRemover` configurato (BiRefNet via fal;
algoritmo locale per fondi lisi solo in sviluppo), lo controlla e lo rifila (`finishCutout`) e
salva PNG e miniatura accanto all'originale; la foto passa da `PENDING` a `READY` o `FAILED`
(codice di errore). La route della foto serve anche `?size=cutout` / `cutout-thumb`. Le foto di
"Mis ramos" non si scontornano: il fondo fa parte dello stile.

Anteprima esatta (ADR-034): il servizio sceglie per ogni fiore e follaje fino a 3 foto senza fondo
(di frente per prima) e le mette nella descrizione del ramo; se ogni fiore contato ne ha una e il
provider sa partire da un'immagine, la richiesta è in modalità EXACT. Il boceto
(`layoutBouquetSketch` nel dominio: corolle fitte a cupola; disegno SVG + corolle estratte dai
ritagli con sharp in `ai/sketch-renderer.ts` e `ai/bloom-head.ts`) si serve gratis da
`/builder/[id]/sketch?v=…` (il `?v=` viene da `canonicalSketchInput`: versione del disegno,
componenti, forma e proporzioni dei contenitori, stile e misura; la chiave dell'IA è un'altra e
non li contiene). Dalla `sketch-v5` (ADR-098) un contenitore si disegna con la sua forma (florero,
caja, canasta, maceta: `containerShapeOf`, la scelta del catalogo o il nome) e le proporzioni del
catalogo, e la misura del ramo scala tutto il disegno dal basso. Il worker passa al modello
(`nano-banana-2/edit`) le foto dei fiori (dalla v9; fino alla v8 il boceto), fa contare i fiori
(`TwoStepFlowerCounter`: Claude, poi Gemini Pro con i riquadri solo se i numeri non tornano) e
accetta solo numeri identici, con un nuovo tentativo; altrimenti FAILED `count_mismatch` senza
credito.

Immagine nel preventivo (ADR-035, ADR-098): `configurationLineDraft` (preventivo, ordine, «Ripeti
l'ordine») copia sulla riga BUILDER solo la copertina del disegno in quel momento
(`designCoverTx`: la foto vera o un'immagine dell'IA, scelta o automatica); `getQuote` ne espone
lo stato e `getQuoteLineImage` la serve con i permessi dei preventivi dalla route
`/quotes/[id]/lines/[lineId]/image` (`?download=1` per WhatsApp).

Copertina e versioni di un disegno (ADR-098): la scelta sta sul disegno
(`BouquetConfiguration.coverKind` `PHOTO | AI`, `coverJobId` con la chiave composita verso
`AiJob`); vale solo se la foto c'è o se l'immagine è della composizione di oggi, e si decide
leggendo (`designCover` del dominio), mai scrivendo. «Di oggi» vuol dire con gli stessi fiori
(`designCompositionKey`: articoli con ruolo, quantità e colori, stile e misura), non con la stessa
chiave della cache dell'IA: un'altra foto di «Mis ramos», un modello o un prompt nuovi o il
generatore spento non tolgono la copertina. Le immagini «di oggi» di più disegni insieme (l'elenco)
le calcola `currentDesignImagesTx` in poche letture (articoli, ritagli e nomi comuni una volta;
candidate le immagini dei disegni, quelle con la chiave dell'anteprima di adesso, la cache è per
contenuto, e le copertine scelte; poi il confronto dei fiori). «Tutte le versioni»
(`listDesignVersions`) mostra sempre le immagini di oggi, poi le altre del disegno, al massimo 30.
Le miniature delle immagini dell'IA si riducono al volo nella route privata (`?size=thumb`). Il
`?v=` del boceto (route `immutable`) cambia con il disegno, i nomi comuni e l'ora di modifica dei
ritagli (un ritaglio rifatto tiene l'ID della foto).

Colore di carta e nastro (ADR-030): l'editor invia `{catalogItemId, quantity, color}`; il server
calcola il colore effettivo con `resolveLineColor` sui colori attuali dell'articolo, lo salva sulla
riga e lo riporta nella distinta del preventivo e nel prompt dell'anteprima.

Inventario (ADR-060): la fioreria sceglie i prodotti da controllare (`startInventoryTracking`,
existencia inicial al costo del catalogo). Ogni operazione è un registro (`InventoryEntry`) con una
riga per prodotto (`InventoryMovement`); `writeInventoryEntry` scrive registro, righe e giacenza
nella stessa transazione, con le righe di `InventoryItem` bloccate in ordine di id, e salva in ogni
riga la giacenza dopo, il costo reale (medio) e quello del catalogo del momento. Registri e
movimenti non si modificano né si cancellano (RLS solo SELECT e INSERT): uno sbaglio si annulla con
un registro `REVERSAL`. Per gli ordini il core espone `checkStockTx` e `consumeStockTx`, da usare
nella transazione dell'ordine: senza il piano o per i prodotti non controllati non registrano nulla.
La disponibilità del catalogo non dipende dalla giacenza: l'inventario propone il clic. Compras
(ADR-061): un registro `PURCHASE` con proveedor (`Supplier`), giorno e factura, e righe con il
totale pagato; ogni riga aggiorna il costo medio, l'anulación lo toglie. Apartados (ADR-062):
`InventoryReservation` con righe per prodotto; non cambiano la giacenza ma il disponibile
(`reservedQuantities`: apartados ACTIVE con la scadenza da oggi in poi, nel calendario della
fioreria), che usano stato, avvisi e controlli; vencido si calcola alla lettura, senza job. "Usar"
scrive un registro `USE` con quanto si è usato davvero; per gli ordini `reserveStockTx`,
`consumeReservationTx` e `releaseReservationTx`. Avvisi, ramos e riepilogo (ADR-063,
`inventory-insights.ts`): quanti ramos alcanzan e il costo previsto e reale si calcolano nel dominio
(`bouquetsPossible`, `bouquetMaterialCost`) dalla ricetta e dal disponibile; "Registrar ramos
hechos" scrive un registro `USE` con la ricetta × N; il riepilogo del mese somma i movimenti non
annullati nel calendario della fioreria.

Sostituto e approvvigionamento (ADR-081): il sostituto di un ingrediente di un ramo cambia solo lo
snapshot della riga del pedido (il nuovo fiore con `replaces`), mai il prezzo; le proposte e la
regola del ramo sono nel dominio (`substitution.ts`), lettura e cambio in
`services/order-substitutions.ts`, che dopo il cambio riallinea l'apartado dell'ordine
(`syncOrderReservationTx`). `CatalogItem.supplierId` (FK composita a `Supplier`) alimenta "Por pedir"
(`getRestockList` in `inventory-insights.ts`); durata e raggio dei servizi vanno nello snapshot della
riga (`serviceForDisplay` in `line-internals.ts`) e il pedido misura la distanza in linea retta solo
con coordinate di Google ancora valide.

Floral Care (ADR-075): la fioreria imposta l'offerta (tariffa per uscita, care per misura della
pianta, servizi, sovrapprezzo per distanza) e le fasce di uscita con la capienza (`CareSlot`). Il
contratto (`CustomerSubscription`) nasce in borrador dalla scheda del cliente; alla conferma il
server calcola il prezzo (`priceContractNow`, copiato nel contratto) e crea le visite per 60
giorni. Ogni prenotazione passa da `SlotBook` (`services/care-booking.ts`): blocca le fasce della
fioreria in ordine di id (dopo il contratto, prima delle visite) e conta i posti delle visite vive;
con la fascia piena prova un'altra fascia dello stesso giorno, poi il giorno più vicino della stessa
settimana e dello stesso mese, altrimenti la visita resta "Por reprogramar". Ogni cambio che tocca
visite già fissate chiede `customerNotified` ("Sí, avisé al cliente"). La manutenzione allunga le
visite e chiude i contratti finiti un contratto per transazione, in
`withTenantContext({ tenantId, userId: null })`, con un `JobScope` (`core/src/scope.ts`) che solo
`loadJobScope` costruisce rileggendo la fioreria attiva. Le funzioni `…Tx` condivise fra servizi e
lavori ricevono uno `WriteScope` (membro o lavoro); il registro di un lavoro ha attore nullo e il
nome del lavoro (`recordJobAudit`). Un test delle convenzioni vieta `as TenantContext` fuori da
`context.ts`.

La visita dal telefono (ADR-078, `services/care-visit-work.ts`): "Empezar" porta la visita in
corso; ogni passo (servizi, stato delle piante, materiali, nota, avvisi) è un upsert sulla sua
chiave unica, quindi si può ripetere, e blocca solo la visita. "Terminar" blocca contratto →
visita → righe d'inventario (`consumeStockTx`, un registro per visita grazie a
`CareVisit.inventoryEntryId` unico), crea gli avvisi delle piante morte, il link `CARE_VISIT` e la
riga d'uscita `CareEmail` (unica per visita e tipo). L'email parte dopo il commit: la riga passa
PENDING → SENDING in modo atomico, poi SENT o FAILED; la manutenzione riprova con un tetto di
tentativi. Le foto (`services/care-photos.ts`) si salvano prima nello storage e poi nella riga
(`storeFilesThenCommit`), con una `uploadKey` per file che rende innocuo un nuovo tentativo; la
manutenzione cancella i file 30 giorni dopo la fine del contratto e poi segna `deletedAt`. Il
resoconto (`services/care-report.ts`) è un solo DTO per la pagina interna, quella pubblica
`/visita/<token>` e l'email, senza prezzi né materiali. La ruta del día (`services/day-route.ts`)
mette insieme consegne e visite; l'ordine è una funzione pura del dominio (`orderRouteStops`),
usata anche dalla ruta dei Pedidos.

Nomi dei servizi (ADR-042): `CareService.name` è nella lingua del mercato e lo usano rapporto,
email, addebiti ed esportazioni; `translations` tiene le altre lingue ed è copiato con il nome in
`CustomerSubscriptionService`, perché Mi Floral Care legge solo le copie del contratto. Le pagine
della fioreria e del cliente scelgono il nome con `careServiceName(…, locale)` (dominio);
`updateCareService` aggiorna le copie che hanno ancora lo stesso nome principale.

Visite extra e cambio di stagione (ADR-078, blocco 2b, `services/care-extras.ts`): una visita extra
in un orario passa da `SlotBook` come le altre; a un'ora libera ha giorno e ore senza fascia (il
CHECK lo permette solo alle extra) e non entra nel conto dei posti. Il costo si calcola con la
tariffa salvata nel contratto (`careExtraFeeMinor`). "Cotizar" usa `insertDraftQuote` con il
contratto e un titolo nella lingua del mercato. Un avviso si risolve con `resolveCareFollowUpTx`
nella stessa transazione della visita extra o della cotización: `updateMany` sulla riga ancora
aperta, quindi due risoluzioni insieme non passano entrambe. `openVisitsFrom` dice se includere le
extra: il cambio di calendario no, la fine del contratto sì.

Cargos e pagamenti (ADR-082, `services/care-charges.ts`, `care-payments.ts`, `care-statement.ts`):
`issueNextCareChargeTx` emette un mese alla volta (alla conferma, al cambio di prezzo e nel lavoro
giornaliero). Blocca il contratto, legge le visite non ancora sistemate e chiede al dominio
(`planCareChargeLines`) le righe e cosa cambia per ogni visita; scrive il cargo, le righe e
`CareVisitBilling` (quanto è cobrado adesso per ogni visita, e se è sistemata), mai `CareVisit`.
Un cargo è unico per contratto e mese; il totale, il pagato e il saldo sono controllati dai CHECK
(il pagato resta fra 0 e il totale anche quando il cargo è a favore del cliente). I pagamenti sono
movimenti del cliente (`CarePayment`) distribuiti sui cargos (`CarePaymentAllocation`, il cliente
nelle due FK): bloccano i cargos in ordine di id, rileggono il saldo e non toccano contratti né
visite; lo storno è un movimento di segno opposto, unico per movimento. Lo stato di un cargo
(vencido compreso) si calcola in lettura; le pestañas di "Cobros" filtrano sul saldo salvato.
Blocco 3b (`care-collections.ts`, `care-adjustments.ts`): un incasso alla visita è un `CarePayment`
PENDING con la visita e l'importo segnato, senza distribuzioni; "Confirmar" blocca il movimento e
poi i cargos (come uno storno) e lo distribuisce sui più vecchi. Un ajuste è una riga di
`CareChargeAdjustment` che l'emissione, con il contratto bloccato, mette una volta nel cargo come
riga ADJUSTMENT. Una visita extra gratis può puntare alla visita mancata che recupera
(`recoveryOfVisitId`, stesso contratto, una sola valida). La cancellazione del cliente decide se si
paga quando avviene (`careCancellationCharged`: l'inizio della visita nel fuso della fioreria meno
le ore copiate nel contratto) e lo salva nella visita (`cancelCharged`): l'emissione non guarda mai
l'orologio.
Giorni bloccati (ADR-083, `services/care-blocks.ts`): `openSlotBook` legge i blocchi attivi e il
libro dà 0 posti a una fascia bloccata (un blocco di tutto il giorno chiude anche le ore libere),
così nessuna prenotazione ci entra. Un blocco nuovo si salva bloccando i contratti toccati (in ordine di id:
le righe nuove li referenziano), poi le fasce, poi le visite in ordine di id, e rifà il piano
dell'anteprima (`placeInMonth`, il giorno libero più
vicino del mese): se l'impronta è cambiata chiede di rivedere. Le visite cambiate restano in
`CareBlockVisit` (elenco e testo dell'avviso); l'avviso è una riga di `CareEmail` con `blockId`,
mandata dopo il commit o dal lavoro giornaliero. La generazione segue la scelta del blocco.
Messaggi (ADR-084, blocco 5b; `services/care-messages.ts` per la fioreria, `my-floral-care.ts` per
il cliente): un filo per contratto (`CareMessage`), una foto facoltativa con la catena delle foto
delle visite (prima i file, poi la riga; un `submitKey` unico rende innocuo il doppio invio e
cancella i file del doppione). "Letto" per la fioreria è `readByShopAt` sui messaggi del cliente,
per la persona una riga `CarePortalRead`; il segno parte dal browser dopo il caricamento. Quando la
fioreria scrive, la stessa transazione crea al massimo un `CareEmail` `MESSAGE_NOTICE` per
contratto e giorno (`createManyAndReturn` + `skipDuplicates` sull'indice unico), solo se qualcuno
ha accesso; la consegna dopo il commit (`deliverCareEmailsWithin`) la condividono avvisi di blocco e
messaggi. Il riassunto alla fioreria (`sendCareMessageDigests`, dentro il tetto della manutenzione)
prende la riga del giorno prima di mandare: nasce SENDING con `skipDuplicates`, una FAILED si
riprende con `updateManyAndReturn` finché ha tentativi, una SENDING ferma da un'ora diventa FAILED
senza rimandarla.
Asistente de plantas (ADR-085, blocco 6b): è per i clienti della fioreria, in Mi Floral Care
(`services/my-plant-assistant.ts`, solo modalità portale), con i crediti che la fioreria compra e dà
ai contratti (`services/plant-assistant.ts`; saldi e ritorno a fine contratto in
`services/assistant-credits-internals.ts`, che chi chiude i contratti usa senza caricare l'SDK).
Adattatori in `ai/plant-assistant/`: `ClaudePlantAssistant` è l'unico punto con
`@anthropic-ai/sdk` (output strutturato con gli schemi Zod del dominio, effort basso, sistema in
cache, fallback lato server); due istanze dalla configurazione, `main` (foto e problemi) e `care`
(domande di cura), scelte da `assistantAnswerModel`; `SimulatedPlantAssistant` solo in locale. Le
tabelle sono solo inserimenti: `AssistantCase` (foto e specie candidate), `AssistantAnswer`
(domanda, tipo, specie confermata, risposta), `AssistantCall` (ogni chiamata con token e costo dai
dati veri di `usage`), `AssistantCreditAllocation` (crediti dati e resi), `AssistantCreditHold`
(riserve di 2 minuti). Una risposta: in una transazione del portale i controlli (caso proprio,
contratto aperto, tetto del giorno per contratto, budget del mese con `app_assistant_spend_since`)
e per ultima la riserva del credito (`app_portal_assistant_reserve`, DEFINER, sotto lock del
contratto); il modello FUORI dalle transazioni; poi una transazione che scrive risposta e chiamata
e toglie la riserva (il credito è usato), oppure, se qualcosa va storto, registra la chiamata e
rende la riserva. Il portale scrive solo con le policy `portal_insert` (i propri casi, risposte e
chiamate) e legge solo i propri casi e risposte; i crediti e l'uso del giorno del contratto li
legge con `app_portal_assistant_credits(since)`. «Enviar a la florería» e «Pedir más consultas»
passano da `postMyCareMessage` (5b) con una chiave d'invio calcolata (`uuidFromSeed`). Cura e
tossicità vengono da `CanonicalFlower.care`, mai dal modello. Le foto seguono la catena delle visite
e si cancellano con loro (`app_care_photos_to_purge` include i casi).

Convenzioni: UUID v7, importi in unità minime + valuta, date in UTC, indirizzi strutturati,
archiviazione invece di cancellazione, `AcquisitionSource` su clienti/preventivi per
l'attribuzione delle fee future.

## 7. Sicurezza applicativa (riepilogo)

- Validazione Zod lato server su ogni input; importi mai presi dal client per i calcoli.
- CSP con nonce, `frame-ancestors 'none'`, HSTS quando l'app è in HTTPS, `poweredByHeader` disattivato.
- Server action protette dal controllo di origine di Next.js; Better Auth verifica `trustedOrigins`.
- Redirect post-login solo verso percorsi interni (`safeNextPath`).
- Log JSON con `requestId`, campi sensibili oscurati; errori inattesi mostrati con un riferimento,
  mai con dettagli tecnici. Gli errori non gestiti di pagine, route e server action passano da
  `onRequestError` (`instrumentation.ts` → `lib/request-errors.ts`): una riga con `requestId`
  (anche per le API), `digest` (= "Referencia" mostrata all'utente) e il percorso della route,
  mai quello reale. Confini d'errore: uno per area, dentro il suo layout (fioreria con
  `not-found.tsx`, che conserva il 404; vetrina, «Mi cuenta», pannello, accesso, sicurezza; ADR-101),
  tutti con `ErrorState`, e globale (`global-error.tsx`). Nei form, un errore di validazione su un
  campo che la pagina non mostra diventa un toast (`lib/use-action-toast.ts`).
- All'avvio, se il database non risponde, il controllo della RLS e l'avvio del worker AI si
  ritentano in background con attesa crescente (`instrumentation-node.ts`).
- Segreti solo da variabili d'ambiente. All'avvio si controlla tutta la configurazione: schema del
  web (`src/lib/env.ts`) e della piattaforma (`packages/core/src/config.ts`, diviso in AI, archivio
  ed email; ogni adattatore legge solo la sua parte, già validata). Se qualcosa non va l'app non
  parte ed elenca tutti i problemi (`src/lib/config-check.ts`, `docs/CONFIGURATION.md`).

## 7 bis. Interfaccia: stati, accessibilità, velocità, stampa (ADR-101)

- **Stati:** nessun `loading.tsx` (una frontiera di caricamento fa partire la risposta prima della
  pagina e ogni `notFound()` risponderebbe 200); dopo un clic la barra `NavigationProgress` del
  layout principale. Un `error.tsx` per area con `ErrorState` («Reintentar» = `router.refresh()`).
- **Accessibilità:** un solo `Main` per pagina, arrivo di «Saltar al contenido»; `CardTitle` h2;
  nomi accessibili che cominciano con il testo visibile; `--warning-foreground` per i testi di
  avviso. `e2e/a11y.spec.ts` (axe, WCAG 2.0/2.1 A e AA, «serious» e «critical» fanno fallire) a
  320 px e da computer.
- **Testi al browser per zona:** ogni zona (radice, fioreria, «Mi cuenta», accesso, sicurezza,
  pannello, vetrina) ha il suo `NextIntlClientProvider` con `pickClientMessages` e manda solo i
  percorsi di `src/i18n/client-messages.json`, scritto dal codice (`scripts/client-messages.mjs`,
  `pnpm --filter @floral/web i18n:client`) seguendo gli import dei componenti del browser di ogni
  zona. `test/client-messages.test.ts` (elenco aggiornato, tetto di KB compressi per zona) ed
  `e2e/client-texts.spec.ts` (tutte le pagine senza parti variabili, nessun `MISSING_MESSAGE`).
- **Letture:** `cache()` di React per il record letto da `generateMetadata` e dalla pagina; letture
  indipendenti in `Promise.all`.
- **Foto:** private con `privateImageResponse` (`Cache-Control: private`, solo il browser); quelle
  pubbliche della vetrina con `publicStoreImageResponse`, che aggiunge
  `Vercel-CDN-Cache-Control: max-age=3600` (un'ora nella rete di Vercel, solo rotte senza sessione
  né cookie; per toglierle prima `docs/RUNBOOK.md` §12). Copertina e foto principale del prodotto
  con `fetchPriority="high"`.
- **Stampa:** un solo `PrintButton`; in stampa le azioni di `PageHeader` e ogni `Button`
  (`[data-slot='button']`, `globals.css`) spariscono, il resto con `print:hidden`;
  `PrintLetterhead` nella lingua del mercato; `expectPrintSheet` (`e2e/support/print.ts`) negli
  E2E delle pagine che si stampano.
- **Misura:** `apps/web/scripts/perf-check.mjs` (fuori dalla CI) e `docs/PERFORMANCE.md`.

## 8. Test

| Livello      | Strumento                 | Dove                                     | Cosa                                                                                                                                                                                       |
| ------------ | ------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unit         | Vitest                    | `packages/domain/test`                   | denaro, permessi, slug/ID, mercati, catalogo, ricette, clienti e ricorrenze, preventivi, piani, Builder (BQ-01)                                                                            |
| Unit del web | Vitest (+ happy-dom)      | `apps/web/test`                          | configurazione, percorsi, convenzioni, testi; hook client con React vero in happy-dom (`*.test.tsx`, es. i toast)                                                                          |
| Integrazione | Vitest + PostgreSQL reale | `packages/db/test`, `packages/core/test` | RLS (anche piani/abbonamenti), seed, isolamento A↔B per ogni entità, ruoli, CRM, preventivi, piani, Builder                                                                                |
| End-to-end   | Playwright + pozzo SMTP   | `apps/web/e2e`                           | registrazione e inviti con email reali, catalogo, preventivi, piano, Builder → preventivo, permessi, isolamento, mobile; accessibilità (axe), testi del browser, fogli di stampa (ADR-101) |

## 9. Note di deploy

Guida passo passo per l'ambiente online su Vercel + Neon: `docs/DEPLOY_VERCEL.md` (ADR-038).

1. Due ruoli Postgres: proprietario (migrazioni) e applicativo (`NOSUPERUSER NOBYPASSRLS`, non
   proprietario delle tabelle), con i privilegi di default di
   `packages/db/scripts/grant-app-role.sql` (locale e CI) o `setup-hosted-db.sql` (Neon).
   All'avvio l'app rifiuta un ruolo superuser, BYPASSRLS o proprietario delle tabelle
   (`checkRlsSafety`).
2. `DATABASE_MIGRATION_URL` (proprietario, URL diretto) solo nel passo di migrazione: su Vercel la
   build di produzione (`apps/web/scripts/vercel-build.mjs`), altrove `pnpm db:deploy`.
   `DATABASE_URL` (applicativo, URL con pool) nel runtime.
3. Variabili: `docs/CONFIGURATION.md`; l'app le controlla tutte all'avvio e non serve nulla se
   qualcosa manca.
4. Health check: `GET /api/health`.
5. Operazioni di piattaforma (piani, crediti, persone, sospensioni, interruttori, opinioni): dal
   pannello della piattaforma (`/piattaforma`, ADR-099) o, come riserva, dalla CLI; sull'ambiente
   online la CLI gira dal workflow GitHub "Operazioni di piattaforma"
   (`.github/workflows/platform-ops.yml`). Il primo amministratore si nomina solo dalla CLI
   (`bootstrap-admin`).
6. Mai eseguire il seed demo in produzione (lo script si rifiuta con `NODE_ENV=production`).
7. Affidabilità (ADR-100, cosa fare quando qualcosa non va in `docs/RUNBOOK.md`):
   - **errori:** il logger del core passa a un «reporter» le righe `error`, `fatal` e gli avvisi
     (`warn` con `alert`); nel web il reporter è Sentry (`lib/sentry-server.ts`, solo con
     `SENTRY_DSN`), nel browser Sentry si carica solo con il DSN e dopo la pagina. Prima
     dell'invio `scrubEvent` del dominio (`privacy-scrub.ts`) toglie i dati personali. Il
     reporter, l'SDK di Sentry e chi ascolta il contesto di sistema stanno su `globalThis`, come il
     client del database e il segnale dei lavori IA: Next.js carica lo stesso modulo in più
     pacchetti dello stesso processo;
   - **monitor:** la manutenzione manda i check-in di Sentry Crons (`withCronCheckIn`); il primo
     passo controlla spesa IA e coda delle immagini e scrive gli avvisi (`checkPlatformHealth`);
   - **backup:** `packages/db/scripts/backup.ts` (fotografia, `pg_dump` con il ruolo in sola
     lettura e `app.bypass_rls=on` nella connessione, ripristino in un database vuoto, confronto),
     ogni notte da `.github/workflows/backup.yml` (cifrato, archivio R2 a parte, 30 giorni) e a
     ogni push nella CI dopo gli E2E, sempre con il client di Postgres della versione del database
     (`packages/db/scripts/pg-client.sh`);
   - **dopo il deploy:** il test di fumo (`.github/workflows/smoke.yml`,
     `apps/web/scripts/smoke-test.mjs`); ogni lunedì il controllo delle dipendenze
     (`.github/workflows/audit.yml`, con l'avviso a Sentry se trova vulnerabilità).
