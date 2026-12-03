# IMPLEMENTATION_PLAN — Floral OS

Documento vivo per la continuità fra sessioni di sviluppo. **Aggiornalo alla fine di ogni sessione.**
Requisiti: [`docs/FLORAL_OS_MASTER_SPEC.md`](docs/FLORAL_OS_MASTER_SPEC.md) · Decisioni:
[`docs/DECISIONS.md`](docs/DECISIONS.md) · Architettura: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)

Legenda: ✅ fatto e testato · 🟡 parziale · ⬜ da fare · ⛔ bloccato da una decisione aperta ·
le parole usate qui sono spiegate in [`docs/GLOSSARIO.md`](docs/GLOSSARIO.md) · cosa serve dal
founder: [`docs/DA_FARE_FOUNDER.md`](docs/DA_FARE_FOUNDER.md)

---

## Stato attuale

**Sprint 1 — CRM → preventivi → Builder deterministico: completato** (21/11/2026), compresi
S1-01…S1-10. Ultima verifica: lint ✅ · format ✅ · typecheck ✅ · test unit + integrazione
187/187 ✅ (89 dominio, 19 DB/RLS, 79 servizi) · build ✅ · E2E 21/21 ✅.

**Sprint 2 — anteprime AI: funzionanti con il provider reale** (21/11/2026): fal.ai con
**Nano Banana 2** (ADR-026), scelto col confronto su 5 ramos demo; quota 25/mese, pacchetti extra via
CLI, cache per fioreria, tetto di spesa, worker, archivio R2/locale; provider simulato solo in
locale. Ultima verifica: lint ✅ · format ✅ · typecheck ✅ · test 262/262 ✅ · build ✅ ·
E2E 28/28 ✅ · una generazione reale dal Diseñador ✅ (12 s, 0,08 USD).

**Foto del catalogo e "Mis ramos"** (21/11/2026, ADR-029): fiori da più angolazioni, carte e
nastri per colore, foto di stile con consenso.

**Colori di carta e nastro nel Diseñador** (21/11/2026, ADR-030): colore obbligatorio quando
l'articolo ne ha più di uno, con la sua foto; arriva in cotización e nell'anteprima.

**Stile della fioreria nelle anteprime** (21/11/2026, ADR-032): lo stile di "Mis ramos",
descritto a parole una volta per foto, accompagna le anteprime; la foto non va mai al modello.

**Scontorno automatico delle foto del catalogo** (21/11/2026, ADR-033): BiRefNet via fal
(~0,002 USD a foto, a carico della piattaforma), stato per foto ("Quitando el fondo…", "Sin
fondo", consiglio per rifarla, "Reintentar"); "Mis ramos" mantiene il fondo. Ultima verifica:
lint ✅ · format ✅ · typecheck ✅ · test 272/272 ✅ · build ✅ · E2E 28/28 ✅.

**Anteprima esatta** (21/11/2026, ADR-034): con la foto di ogni fiore il Diseñador mostra
subito il boceto con il numero esatto di fiori (gratis); la foto realistica parte dal boceto e si
mostra solo se un modello di visione ritrova gli stessi numeri ("Número de flores verificado").
Dopo il giudizio del founder sulla v1 ("sembra un collage") il boceto è stato rifatto come un
ramo vero (v2: corolle fitte a cupola, steli nascosti) e il conteggio ha una seconda opinione.
Ultima verifica: lint ✅ · format ✅ · typecheck ✅ · test 310/310 ✅ · build ✅ · E2E 30/30 ✅.

**Login con Google** (21/11/2026, ADR-036, richiesto dal founder): "Continuar con Google" in
accesso, registrazione e inviti; attivo solo con le chiavi del client OAuth (senza, il pulsante non
compare). Collegamento a un account esistente solo con email verificata da Google e da noi; email
non verificata da Google = nessuna sessione; niente foto del profilo; token cifrati. Negli E2E
Google è simulato nel server di test, il resto del flusso è reale. Ultima verifica: lint ✅ ·
format ✅ · typecheck ✅ · test 329/329 ✅ (+15 unità del web) · build ✅ · E2E 36/36 ✅.
**Per attivarlo serve il founder:** client OAuth su Google Cloud con dominio e account aziendale
(passi in ADR-036) e una riga nell'aviso de privacidad (O-07).

**Prossimo:** niente pilota (D-22, 22/11): si costruisce la V1 completa (`docs/V1_SCOPE.md`) e la
usano solo founder e tester fino al lancio. Vedi "I prossimi task".

---

## Sprint 0 — Fondazioni (completato)

| #   | Elemento                                                                                         | Stato         | Dove                                                               |
| --- | ------------------------------------------------------------------------------------------------ | ------------- | ------------------------------------------------------------------ |
| 1   | Analisi della documentazione, conflitti e decisioni aperte                                       | ✅            | `docs/DECISIONS.md`                                                |
| 2   | Architettura (modular monolith, 4 package)                                                       | ✅            | `docs/ARCHITECTURE.md`                                             |
| 3   | Monorepo pnpm, TypeScript strict, ESLint (type-aware), Prettier                                  | ✅            | root                                                               |
| 4   | PostgreSQL 16 + Prisma 7: schema, 3 migrazioni, RLS, FK composite, CHECK, indici parziali        | ✅            | `packages/db`                                                      |
| 5   | Due ruoli DB (owner/app) + controllo all'avvio contro ruoli che aggirano la RLS                  | ✅            | `packages/db/scripts`, `apps/web/src/instrumentation.ts`           |
| 6   | Autenticazione: registrazione, verifica email obbligatoria, login, reset password, rate limiting | ✅            | `apps/web/src/lib/auth.ts`, `(auth)/*`                             |
| 7   | Fiorerie (tenant): onboarding con sede strutturata (MX), selettore multi-fioreria, impostazioni  | ✅            | `core/services/tenants.ts`, `/onboarding`, `/settings`             |
| 8   | Ruoli OWNER/MANAGER/STAFF, matrice permessi, inviti via email, cambio ruolo, disattivazione      | ✅            | `domain/permissions.ts`, `core/services/team.ts`, `/settings/team` |
| 9   | Design system (token, componenti, shell responsive con navigazione inferiore mobile)             | ✅            | `apps/web/src/components`                                          |
| 10  | Dashboard con soli dati reali (statistiche catalogo, primi passi, attività recente)              | ✅            | `/app/[tenantSlug]`                                                |
| 11  | Catalogo CRUD (filtri, paginazione, archiviazione), tassonomia canonica                          | ✅            | `/catalog`                                                         |
| 12  | Ricette bouquet (BOM) con costi e margini deterministici                                         | ✅            | `/catalog/[id]`                                                    |
| 13  | Audit log append-only + eventi di sicurezza cross-tenant                                         | ✅            | `core/audit.ts`                                                    |
| 14  | i18n es-MX (next-intl), it/en predisposti                                                        | ✅            | `apps/web/messages`                                                |
| 15  | Seed demo idempotente: 2 fiorerie, 4 utenti, 14 SKU, 2 ricette, 3 clienti                        | ✅            | `packages/db/prisma/seed*.ts`                                      |
| 16  | Test: unit, integrazione su DB reale (isolamento A↔B), E2E con email reali                       | ✅            | `*/test`, `apps/web/e2e`                                           |
| 17  | CI GitHub Actions, docker-compose (Postgres + Mailpit), `.env.example`                           | ✅            | `.github/workflows/ci.yml`                                         |
| 18  | Confini dati per CRM, preventivi e job AI (`Customer`, `Quote`, `AiJob`)                         | ✅ (senza UI) | `schema.prisma`                                                    |

### Rimandato consapevolmente (non presente nello Sprint 0)

- ⬜ Upload immagini (catalogo, logo): richiede object storage (P-02).
- ⬜ Orari di apertura della sede, sedi multiple.
- ✅ Piani SaaS / entitlements / pagina "Plan y funciones" (Sprint 1, ADR-021; pagamenti nello Sprint 4).
- ⬜ Pannello admin di piattaforma (fiorerie, piani, eventi di sicurezza).
- ⬜ Import CSV di clienti/catalogo.
- ⬜ Profilo utente (cambio nome/password da dentro l'app), Google login, 2FA.
- ⬜ Deploy (hosting da decidere, O-04), error tracking (P-05).

---

## Sprint 1 — Slice verticale CRM → preventivo → Builder AI (backlog ordinato e stimato)

Stime in **giorni ideali** di uno sviluppatore (incluse test e documentazione). Ogni task si chiude
solo con la Definition of Done di `CLAUDE.md` (incluso un test di isolamento A↔B per ogni nuova entità).

| Ord. | ID    | Task (piccolo e verificabile)                                                                                                                                                                                                                                                                               | Spec             | Stima | Dipende da          |
| ---- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ----- | ------------------- |
| 1    | S1-01 | **Elenco clienti**: ricerca (nome, telefono, email), filtri per tipo/tag, paginazione, stati vuoti                                                                                                                                                                                                          | CRM-01           | 1     | —                   |
| 2    | S1-02 | **Scheda cliente**: creazione/modifica/archiviazione (persona/azienda, telefono E.164, consenso marketing con data, origine), audit                                                                                                                                                                         | CRM-01           | 1,5   | S1-01               |
| 3    | S1-03 | **Indirizzi cliente** multipli (destinatario, indirizzo MX strutturato, istruzioni di consegna)                                                                                                                                                                                                             | CRM-01           | 1     | S1-02               |
| 4    | S1-04 | **Ricorrenze** (compleanno, anniversario, personalizzata; acquirente vs destinatario) + "prossime ricorrenze" in dashboard                                                                                                                                                                                  | CRM-01           | 1     | S1-02               |
| 5    | S1-05 | **Pricing engine v1** (dominio puro): righe, sconti, policy fiscale configurabile (default "IVA incluida", da validare O-06), arrotondamenti documentati, test esaustivi                                                                                                                                    | ORD-01, BQ-01    | 1,5   | —                   |
| 6    | S1-06 | **Numerazione per tenant** (`TenantCounter`, incremento atomico, formato `COT-0001`)                                                                                                                                                                                                                        | P-08             | 0,5   | —                   |
| 7    | S1-07 | **Preventivo in bozza**: righe da catalogo (bouquet con snapshot della distinta) e righe libere, validità, note; totali solo lato server                                                                                                                                                                    | ORD-01           | 2     | S1-02, S1-05, S1-06 |
| 8    | S1-08 | **Stati del preventivo** (DRAFT→SENT→ACCEPTED/REJECTED/EXPIRED/CANCELLED) come macchina a stati nel dominio + audit; test ORD-01 (lo snapshot non cambia se cambia il listino)                                                                                                                              | ORD-01           | 1     | S1-07               |
| 9    | S1-09 | **Piani ed entitlements** v0: `SaasPlan`, `TenantSubscription` assegnata manualmente (stato `PILOT`), `requireEntitlement`, quota AI per periodo; nessun pagamento                                                                                                                                          | BILL-01          | 1,5   | —                   |
| 10   | S1-10 | **Bouquet Builder (merchant)**: flag "usabile nel Builder" sugli SKU, scelta ingredienti/quantità/stile/packaging, prezzo live deterministico calcolato dal server, avvisi di disponibilità (`ON_REQUEST`, `LIMITED`, `OUT_OF_STOCK`), salvataggio `BouquetConfiguration` con snapshot → crea preventivo    | AI-BQ-01…04, 06  | 3     | S1-05, S1-07, S1-09 |
| 11   | S1-11 | **Object storage** (R2/S3, URL firmati, chiavi per tenant, validazione tipo/dimensione) + immagini del catalogo                                                                                                                                                                                             | CAT-01, MEDIA-01 | 1,5   | P-02                |
| 12   | S1-12 | **Pipeline job AI**: coda (P-01), processo `apps/worker`, adattatore provider, stati `queued/generating/ready/failed`, retry limitati, timeout, quota mensile + crediti extra (`AiCreditGrant`, CLI `platform:grant-ai-credits`) consumati solo a successo (ADR-024), caching per hash della configurazione | AI-BQ-05, 11     | 3     | S1-09, S1-11, P-01  |
| 13   | S1-13 | **Provider AI reale**: adattatore, prompt versionato, immagini di riferimento con licenza, moderazione, disclaimer "anteprima illustrativa"                                                                                                                                                                 | AI-BQ-05, 07     | 2     | ⛔ O-01             |
| 14   | S1-14 | **E2E della slice**: cliente → preventivo → Builder → preventivo con distinta esatta; anteprima AI (BQ-02: se l'AI fallisce il preventivo resta e nessuna anteprima viene inventata)                                                                                                                        | BQ-01/02         | 1     | S1-10, S1-12        |

**Totale stimato:** ≈ 21,5 giorni ideali. Una sola iterazione di 2 settimane non basta: si propone
il **taglio** seguente.

- **Sprint 1 (≈ 2 settimane):** S1-01 → S1-10 + E2E parziale (cliente → preventivo → Builder
  deterministico). Risultato vendibile in demo: preventivi reali con distinta e prezzo corretto.
- **Sprint 2 (≈ 1,5 settimane):** S1-11 → S1-14 (immagini, pipeline AI, provider reale). Richiede
  prima le decisioni **O-01** (provider/budget) e **P-01/P-02** (coda e storage).

### Stato dello Sprint 1

| ID    | Stato | Dove                                                                                               |
| ----- | ----- | -------------------------------------------------------------------------------------------------- |
| S1-01 | ✅    | `/customers` (ricerca, filtri, paginazione), `core/services/customers.ts`                          |
| S1-02 | ✅    | `/customers/[id]`: scheda, archiviazione, consenso con data, audit senza PII (ADR-019)             |
| S1-03 | ✅    | indirizzi multipli con predefinito unico (indice parziale)                                         |
| S1-04 | ✅    | ricorrenze (29/02 → 28/02 negli anni non bisestili) + "Fechas especiales próximas" in dashboard    |
| S1-05 | ✅    | `domain/quote.ts` (`priceQuote`), prezzi finali senza IVA finché O-06 è aperta (ADR-020)           |
| S1-06 | ✅    | `TenantCounter` atomico, `COT-0001`                                                                |
| S1-07 | ✅    | `/quotes`, `/quotes/new`, `/quotes/[id]`: righe da catalogo con snapshot, righe libere, sconto     |
| S1-08 | ✅    | stati con macchina a stati di dominio, scadenza "pigra", stampa/PDF, WhatsApp                      |
| S1-09 | ✅    | `SaasPlan`/`TenantSubscription`, `requireEntitlement`, CLI `platform:assign-plan` (ADR-021)        |
| S1-10 | ✅    | `/builder`: prezzo live = prezzo server, disegni salvati, preventivo con distinta esatta (ADR-023) |
| E2E   | ✅    | cliente → preventivo → Builder → preventivo; anteprima (simulata) con cache e privacy              |

### Sprint 2 — stato

| ID    | Stato | Dove                                                                                                              |
| ----- | ----- | ----------------------------------------------------------------------------------------------------------------- |
| S1-11 | ✅    | archivio R2/locale; foto del catalogo (viste, colori, scontorno ADR-033) e "Mis ramos" con consenso (ADR-029)     |
| S1-12 | ✅    | `AiJob` come coda (SKIP LOCKED, lease, retry), worker nel processo web, quota/pacchetti/cache/tetto (ADR-024/025) |
| S1-13 | ✅    | provider reale fal.ai + Nano Banana 2 (`core/src/ai/fal.ts`, ADR-026); alternativa GPT Image 2 con `AI_MODEL`     |
| S1-14 | ✅    | E2E con provider simulato; BQ-02 e errori del provider coperti da test; una generazione reale verificata nell'app |

### I prossimi task (nell'ordine)

**Decisioni del founder (22/11):** **Vercel + Neon** confermati; budget **20 USD/mese** finché lo
usa solo lui (Vercel Hobby gratuito finché lo usa solo lui, Pro quando entrano i tester o prima di
incassare; piani gratuiti di Neon, R2, Resend, Sentry; un solo ambiente online di prova); nome proposto **Gardelia** (da verificare: marchi IMPI e dominio, O-03); intestatario
rinviato (O-02, per ora solo tester); bozze di aviso de privacidad e termini scritte in
`docs/legal/`, revisione dell'avvocato prima del lancio (O-07); **niente pilota: si lancia la V1
completa** (D-22, `docs/V1_SCOPE.md`). Approvato il link pubblico del preventivo (21/11).

**Serve dal founder per l'ambiente online di prova:** account Vercel (Hobby), Neon, Cloudflare
(R2), Resend e fal a suo nome, seguendo passo passo `docs/DEPLOY_VERCEL.md` (circa un'ora); dominio
quando è deciso il nome. Le chiavi vanno nelle variabili di Vercel e nei segreti di GitHub, mai in
chat.

**Fase 0, errori e log (fatto il 22/11):** un errore in una pagina della fioreria non fa più
sparire il menu (confine d'errore con "Reintentar", "Ir al inicio" e riferimento); 404 dentro il
menu con lo stato 404 conservato; errore globale; rotella sulla voce del menu durante la
navigazione; ogni errore non gestito finisce nel log JSON con ID della richiesta, `digest` e route
(senza percorsi reali né token); ID della richiesta anche sulle API. Verificato dal vivo con un
errore provocato apposta (poi rimosso): 500, menu presente, riferimento uguale nel log. Ultima
verifica: lint ✅ · format ✅ · typecheck ✅ · test 333/333 ✅ · build ✅ · E2E 38/38 ✅.

**Fase 0, configurazione unica (fatto il 22/11):** ogni regola sulle variabili d'ambiente è
scritta una volta: schema del web (URL, login, database) e schema della piattaforma diviso in AI,
archivio ed email (`packages/core/src/config.ts`, anche come `@floral/core/config`); gli
adattatori leggono valori già validati. All'avvio l'app controlla tutto e, se qualcosa non va, il log
elenca tutti i problemi e ogni richiesta (anche `/api/health`) risponde con un errore: un rilascio
sbagliato non va in linea (prima alcuni emergevano solo al primo login o al primo invio).
Tabella delle variabili e valori per ambiente in `docs/CONFIGURATION.md`. Cambio di comportamento:
con `AI_PROVIDER=fal` senza chiave, o il simulato con un URL pubblico, anche scontorni, conteggio
e stile ora segnalano l'errore invece di spegnersi in silenzio. Ultima verifica: lint ✅ ·
format ✅ · typecheck ✅ · test 343/343 ✅ · build ✅ · E2E 38/38 ✅ · avvio con tre errori di
configurazione provato dal vivo. Prossimo blocco della fase 0: errori silenziosi (avviso nel form,
riavvio del worker AI).

**Fase 0, errori silenziosi (fatto il 22/11):** un errore di validazione su un valore che il form
non mostra (es. il cliente scelto con un pulsante in "Nueva cotización") restava invisibile: ora
ogni errore per campo che la pagina non mostra diventa un toast, in tutti i form. Se all'avvio il
database non risponde, l'app ritenta in background (2 s, 4 s, 8 s… fino a 60 s) e avvia il worker AI
appena il database torna, senza riavvio (provato dal vivo spegnendo e riaccendendo Postgres).
Ultima verifica: lint ✅ · format ✅ · typecheck ✅ · test 349/349 ✅ · build ✅ · E2E 39/39 ✅.
Prossimo blocco della fase 0: immagini private (un solo helper per route, lettura e `<img>`; file
salvati fuori dalla transazione del database).

**Errori accanto ai campi senza doppione (fatto il 23/11, ADR-022 aggiornato):** il controllo che
decide se un errore per campo è già visibile (e quindi niente toast) aspettava due frame; quando
React impiegava di più (telefono lento, CI) lo stesso messaggio compariva accanto al campo e nel
toast (visto nell'E2E delle fasce di consegna). Ora si controlla dopo il commit del nuovo stato: in
`useActionToast` nell'effetto, in `useToastActionState` con un effetto sullo stato (se il form si
smonta prima, toast). Gli errori di campi che la pagina non mostra restano un toast. Test: hook con
React vero in happy-dom (prima dipendenza di test per il DOM, `apps/web/test/*.test.tsx`) e un
rendering lento, 3 casi su 6 fallivano col codice di prima; E2E con la CPU di Chromium rallentata
20× (`errors.spec.ts`): col codice di prima il toast doppio usciva 5 volte su 5, ora mai. Nel merge
con staging (C1) corretto il commento dell'E2E delle fasce, che dava il doppione per normale. Verifiche locali:
lint ✅ · format ✅ · typecheck ✅ · test 704/704 ✅ (+6) · build ✅ · E2E 76/76 ✅ (+1); dopo il merge
con staging (C1, inventario blocco 4): test 725/725 ✅ · build ✅ · E2E 78/78 ✅.

**Fase 0, immagini private (fatto il 22/11):** un solo helper per livello. Core: `readStoredImage`
(file mancante → "non trovata" e avviso nel log, invece di un 500) e `storeFilesThenCommit` (i
file si salvano prima della transazione, che resta breve, e si cancellano se la registrazione
fallisce o l'articolo non c'è; l'archivio ha ora `delete`). Web: `privateImageRoute` per le 5
route (404 uguale per "non esiste", "altra fioreria", "ruolo" e "piano": prima alcuni casi davano 500) e `<PrivateImage>` per le 7 immagini (pigre nelle liste, subito nella pagina del preventivo da
stampare). Ultima verifica: lint ✅ · format ✅ · typecheck ✅ · test 354/354 ✅ (+5 sui file:
pulizia dopo limite, altra fioreria, rete caduta a metà, Mis ramos, file mancante) · build ✅ ·
E2E 39/39 ✅. Prossimo blocco della fase 0: azioni e percorsi (`defineTenantAction`, `routes.ts`).

**Fase 0, job AI su Vercel (fatto il 22/11, ADR-037):** su Vercel non c'è un processo sempre
acceso, quindi la coda AI (sempre in Postgres) si svuota con una funzione protetta da
`CRON_SECRET`, avviata appena si accoda un job, quando una pagina aspetta un job da troppo e una
volta al giorno da Vercel Cron. Limite globale di 8 job in corso (sotto le 10 richieste di fal),
atomico anche con più funzioni insieme (nuova migrazione `ai_claim_concurrency_cap`). In locale e
nei test resta il worker nel processo. Nuove variabili: `AI_WORKER_MODE`, `AI_MAX_CONCURRENT_JOBS`,
`CRON_SECRET` (`docs/CONFIGURATION.md`). Prossimo: configurazione del deploy su Vercel
(migrazioni, guida passo passo per creare gli account) e limite di 4 MB sui caricamenti.

**Fase 0, rilascio su Vercel (fatto il 22/11, ADR-038):** tutto ciò che serve per mettere l'app
in linea è nel repository; manca solo che il founder crei gli account. La build di produzione su
Vercel applica le migrazioni con il ruolo proprietario prima di `next build` (le anteprime non
toccano il database); regione `iad1`, cron giornaliero dei job AI, Node 22 come in CI, pnpm del
repository. Ruolo dell'app su Neon con `setup-hosted-db.sql`; il controllo all'avvio ora rifiuta
anche il ruolo proprietario delle tabelle. Operazioni di piattaforma dal workflow GitHub
"Operazioni di piattaforma" (primo amministratore con la nuova CLI `platform:bootstrap-admin`,
piani, crediti AI), senza installare nulla. Foto fino a 4 MB (prima 8), sotto il limite di 4,5 MB
delle funzioni, con il nostro messaggio. Guida: `docs/DEPLOY_VERCEL.md`. Ultima verifica: lint ✅ ·
format ✅ · typecheck ✅ · test 366/366 ✅ (+4: primo amministratore e ruolo proprietario) ·
build ✅ · E2E 40/40 ✅.

**Fase 0, azioni e percorsi (fatto il 22/11, ADR-039):** le 39 server action della fioreria
passano da un'unica ossatura, `runTenantAction`: contesto per primo, errori tradotti nel form, poi
pagine da ricaricare, redirect e messaggio. Ogni azione scrive solo validazione (`parseForm`) e
servizio: 190 righe in meno nei file delle azioni. Tutti i percorsi `/app/…` (link, redirect,
revalidate, immagini) vengono da `tenantRoutes` (`lib/routes.ts`). Un test guardiano blocca
un'azione che salta il contesto o un percorso scritto a mano. Ultima verifica: lint ✅ · format ✅ · typecheck ✅ · test 385/385 ✅
(+19 del web: percorsi, ossatura, guardiano) · build ✅ · E2E 40/40 ✅.

**Fase 0, pagine elenco (fatto il 22/11):** catalogo, clienti, preventivi e Diseñador usano gli
stessi pezzi (`components/common/list/`): `FilterBar` (form GET con ricerca, filtri e "Limpiar
filtros"), `SearchInput` (anche nella scelta del cliente della nuova cotización), `ListResults`
("nessun risultato con questi filtri" distinto dall'elenco vuoto, conteggio annunciato) e
`ListPagination` (agli estremi il pulsante è disattivato davvero, non più un link nascosto che
da tastiera portava a una pagina inesistente). L'elenco degli archiviati del Diseñador ora ha lo
stesso stato vuoto degli altri. Nuovo E2E: ricerca, nessun risultato, pulizia e pagina 2 con il
filtro (prima nessun test copriva filtri e paginazione). Ultima verifica: lint ✅ · format ✅ · typecheck ✅ · test 385/385 ✅ ·
build ✅ · E2E 41/41 ✅.
Prossimo blocco della fase 0: altri componenti condivisi (dialoghi di conferma, pulsanti-azione,
campi indirizzo e fiscali, badge di stato).

**Fase 0, altri componenti condivisi (fatto il 22/11):** un pezzo unico per ciò che era copiato:
`ConfirmActionDialog` (archiviare, annullare una cotización, disattivare un membro: la finestra si
chiude solo se l'azione riesce; prima la disattivazione si chiudeva anche con un errore),
`ActionButton` (10 pulsanti di un solo form, con la rotella al posto dell'icona e il toast anche
quando la riga sparisce), `QuantityForm` (righe di cotización e ricetta: errore sotto il campo in
entrambe, prima la ricetta lo segnalava solo con un toast), `AddressFields`, `LegalFields` e
`ShopProfileFields` (onboarding, impostazioni, clienti: stessi campi, stesso autocompletamento),
`QuoteStatusBadge`, `AvailabilityBadge` e `ColorSwatch`. Il numero d'esempio del telefono ora è
un testo di es-MX. Circa 500 righe ripetute in meno. Nuovi E2E: disattivare e riattivare un
membro, cancellare un invito, cambiare la quantità di una riga di ricetta e di cotización.
Ultima verifica: lint ✅ · format ✅ · typecheck ✅ · test 385/385 ✅ · build ✅ ·
E2E 42/42 ✅.

**Fase 0, CI vera (fatto il 22/11):** la CI su GitHub non era mai partita: si attivava solo con
un push su `main`, ramo che nel repository non esiste. Ora gira a ogni push dei rami stabili e di lavoro
(`staging`, `prod`, `claude/**`: ADR-041), sulle pull request e a mano, con in più il controllo che le migrazioni
producano esattamente lo schema Prisma (database "ombra" vuoto), `pnpm audit` delle dipendenze di
produzione ed E2E solo dopo unit e integrazione. La prima esecuzione vera ha trovato un difetto
che in locale non si vedeva: la tassonomia dei fiori la caricava solo il seed demo, che in
produzione non gira (online il catalogo non si sarebbe collegato alla tassonomia e anteprime e
boceto avrebbero perso nomi e misure). Ora è un dato di riferimento allineato a ogni rilascio
(`pnpm db:deploy`, build di Vercel) e prima dei test (ADR-038). Seconda esecuzione: tutto verde su
GitHub, E2E compresi.

**Fase 0, scadenze senza scritture in lettura (fatto il 22/11, ADR-040):** aprire preventivi o team
non modifica più il database. Lo stato scaduto si calcola in lettura, anche nei filtri e nei cambi
di stato; un lavoro giornaliero (funzione SQL `app_expire_overdue`, Vercel Cron alle 06:07 UTC,
ciclo nel processo fuori da Vercel) salva le scadenze di tutte le fiorerie, ognuna nel suo fuso
orario. `CRON_SECRET` ora serve su Vercel anche senza AI. Ultima verifica: lint ✅ · format ✅ · typecheck ✅ ·
test 390/390 ✅ (+5: scadenze, dati di riferimento) · build ✅ · E2E 43/43 ✅ · CI su GitHub ✅.

**Nome e ambiente online (22/11):** su richiesta del founder l'app si chiama già **Gardelia**
(anche email e piani: "Gardelia Plus"); la verifica di marchio e dominio resta aperta (O-03). I
servizi online hanno nomi in inglese (`gardelia-staging`) e il ruolo del database è `gardelia_app`.
**Ambiente online di prova attivo (22/11):** `https://gardelia-staging.vercel.app` (progetto
Vercel `gardelia-staging`, nato come `gardelia`: `gardelia.vercel.app` rimanda lì con un 307 ed è
tenuto per la produzione; piano Hobby, ramo `staging`; Neon `gardelia-staging` in US East, bucket R2
`gardelia-staging` in ENAM, Resend con il mittente di prova, fal), creato insieme al founder con
`docs/DEPLOY_VERCEL.md`. Al primo deploy la build ha preparato il database; all'avvio l'app si è
rifiutata di partire per due segreti troppo corti, elencati per nome nei log (il controllo della
configurazione ha fatto il suo lavoro); corretti, `/api/health` risponde ok. Gli aggiornamenti di
`staging` vanno online con un commit di rilascio firmato dal founder (consenso del 22/11): sul piano
Hobby Vercel ignora i commit non fatti dal titolare dell'account, anche via Deploy Hook (ADR-041). Rami (ADR-041,
richiesta del founder): `staging` va online, `prod` sarà la produzione, i rami di lavoro non
creano deploy. Fatti anche account del founder, amministratore e piano Plus dal workflow.

**Prima prova del Diseñador online (22/11):** lo scontorno falliva al salvataggio su R2 con 411:
nella funzione di Vercel il corpo partiva come flusso senza `Content-Length`. Ora `R2Storage`
firma e invia i byte con la lunghezza esplicita (`packages/core/test/storage-r2.test.ts`) e lo
scontorno funziona; il messaggio dopo troppi tentativi non dà più la colpa alla foto. Nella foto
realistica quattro rose chiamate "Fiore 1", senza specie, sono diventate ortensie: il Diseñador
ora avvisa, con il link alla scheda, quando un fiore non ha la specie e il nome non dice che fiore
è (ADR-034, nota del 22/11). Proposta del founder per dopo: al cliente mostrare la foto originale
del fiore, nel Diseñador quella senza fondo (punto 10 qui sotto, "usa l'originale").

**Lingue dell'interfaccia (fatto il 22/11, ADR-042):** su richiesta del founder l'interfaccia è
anche in italiano e in inglese; lo spagnolo resta la lingua predefinita. Ogni persona sceglie la
lingua dal menu dell'account o dalle pagine di accesso (cookie per browser); il messaggio WhatsApp
al cliente e le email restano nella lingua del mercato della fioreria. Ogni testo nuovo va scritto
nelle tre lingue: lo controlla `apps/web/test/messages.test.ts`. Limite noto: il preventivo
stampato segue la lingua di chi lo stampa fino alla pagina pubblica del preventivo (V1).

**Specie dei fiori (fatto il 22/11, ADR-043, richiesta del founder):** la tassonomia passa da 14 a
72 specie usate in Messico (fiori recisi, fogliami, piante) con sinonimi per lingua (nube,
astromelia, pompón…); il campo Specie del catalogo è una ricerca nella lingua dell'interfaccia,
con una nota che lo spiega, e la specie viene suggerita dal nome del prodotto ("Rosa roja" → Rosa).
L'elenco è una proposta da far controllare a un fiorista (spec §19.6). Il Diseñador avvisa dei fiori
senza specie e con un nome generico (ADR-034, nota del 22/11). Ultima verifica: lint ✅ · format ✅
· typecheck ✅ · test 436/436 ✅ · build ✅ · E2E 49/49 ✅; controllo visivo su desktop e a 320 px.

**Procedure guidate (fatto il 22/11, ADR-044, richiesta del founder):** "Nuevo producto" guida in
cinque passi (cosa è, colori, prezzo, foto facoltativa, listo); la modifica resta un modulo unico.
Il Diseñador va a passi (flores, follaje y empaque, detalles e salvataggio, vista previa
facoltativa, listo con la cotización); un disegno salvato si riapre con i passi come schede.
Sotto la foto realistica c'è "Generar otra versión" (ADR-045): 1 credito, con conferma; senza quel
clic la stessa composizione riusa sempre la foto già fatta.

**Date speciali nel nuovo cliente (fatto il 22/11, richiesta del founder dopo i riscontri dei
fioristi):** il modulo "Nuevo cliente" ha la sezione "Fechas especiales" (compleanni, anniversari,
altre date, anche di un'altra persona, con "avvisa con anticipo"): si salvano col cliente nella
stessa transazione e un errore resta sulla sua riga. Le date si gestivano già nella scheda del
cliente, ma solo dopo averlo creato. I clienti demo hanno qualche data.

**Calendario delle date speciali (fatto il 22/11, richiesta del founder, ADR-046):** sezione
"Calendario" con le viste mese, settimana, giorno e agenda delle date dei clienti attivi; da ogni
data si scrive su WhatsApp, si apre un preventivo o la scheda del cliente. Vista e data stanno
nell'URL.

**Promo delle date speciali (fatto il 22/11, richiesta del founder, ADR-047):** pagina
"Promociones" con lo sconto (percentuale o importo fisso) e l'anteprima dell'email; email
automatica ai clienti con email e consenso, qualche giorno prima di ogni data (il preavviso della
data). Si manda una sola email per data e anno, mai dalle fiorerie demo, e si riprova se fallisce.
L'email ha un link firmato per non ricevere più promozioni, con pagina di conferma e
disiscrizione con un clic. Il calendario mostra lo stato della promo per ogni data. Il cron
giornaliero ora gira alle 9:07 del Messico e fa anche la promo. La promo resta in tutti i piani
(O-11).

**Codici e registro degli sconti (fatto il 22/11, richiesta del founder, ADR-048):** ogni email ha
un codice personale, scritto anche nel messaggio WhatsApp già pronto. La pagina "Descuentos" lo
cerca come lo scrive il cliente e dice se è vigente, usato o scaduto. "Marcar como usado" salva una
nota, chi e quando, e si può annullare. Gli sconti si vedono anche nella scheda del cliente e nel
calendario. Ora parte un'email per data. La pagina Promociones dice chiaramente che l'invio è
automatico ogni mattina e mostra i prossimi invii. La casella del consenso è più esplicita.
Prossimi passi:

- dominio email verificato (P-07; il founder lo compra, passi in `docs/DEPLOY_VERCEL.md` §4);
- parere legale sulle email promozionali;
- poi: sconto collegato al preventivo, promo aggiuntive inviate a mano, marketplace dei clienti.

**Pulsanti attivi solo quando funzionano (fatto il 22/11):** "Continuar con Google", uscita e i
moduli di accesso restano disattivati finché la pagina non ha caricato il JavaScript; i moduli
gestiti solo in JavaScript inviano in POST (prima, un invio anticipato metteva email e password
nell'indirizzo). Un test delle convenzioni lo impone ai moduli nuovi.

**Test E2E instabile del login Google (corretto il 22/11):** in CI, circa 2 esecuzioni su 10, il
ritorno dal Google simulato (`google-login.spec.ts`) non rispondeva entro 10 s, senza errori nel log;
in locale non si riproduceva. La diagnostica del server (`e2e/support/google-oauth-mock.mjs`) ha
mostrato la causa (CI 57): nessuna riga "ritorno da Google ricevuto", che si scrive appena la
richiesta arriva al server, e nessun blocco dell'event loop. La richiesta di ritorno restava ferma
nel browser, dentro l'intercettazione di `accounts.google.com`, che rispondeva con un redirect 302
(`route.fulfill`). Ora al posto di Google c'è una pagina con il link di ritorno: il test toglie
l'intercettazione e segue il link, quindi il ritorno è una navigazione normale, come quella che
parte da Google. Verificato in locale con 15 ripetizioni sotto carico (prima e dopo la modifica:
93 su 93), da confermare con le prossime CI. La diagnostica resta nel server di test.

**Dati di prova di una fioreria (fatto il 23/11, richiesta del founder, ADR-049):** l'operazione
di piattaforma `test-data` (`pnpm platform:test-data`, o il workflow "Operazioni di piattaforma")
riempie una fioreria del founder con 23 clienti inventati e le loro 26 date speciali nei prossimi
giorni e mesi, più "Cliente de prueba (tú)" con la sua email per ricevere la promo vera. Aggiunge 18
prodotti `PRB-…` (fiori e verdi con la specie, carte, nastro) e la foto di ogni fiore generata da
fal (~1,20 USD in tutto), con gli scontorni. Passa dai servizi veri, si può rilanciare e scrive solo
in una fioreria di cui l'operatore è proprietario o manager. Provata in locale su una fioreria vera
(con foto segnaposto): calendario, agenda, catalogo e promo pieni. Per le foto su staging servono i
segreti GitHub `FAL_KEY` e `R2_*` (`docs/DEPLOY_VERCEL.md` §8.6). Verifiche: lint ✅ · format ✅ · typecheck ✅ ·
test 485/485 ✅ (+7: conteggi e rilancio, calendario e consenso, codici e specie, foto fallita,
rifiuti per non amministratore, fioreria altrui e staff, prompt della foto).

**"Non va la generazione AI" su staging (23/11, segnalazione del founder):** nei log di Vercel le
righe rosse sono solo avvisi di Node (modalità SSL di `pg`, query in parallelo sullo stesso client),
non errori. Il job dell'anteprima era arrivato in fondo con una riga informativa: con ogni probabilità
foto realistica scartata perché i fiori non coincidevano con la distinta (ADR-034), senza che lo
schermo dicesse perché. Ora il Diseñador mostra cosa ha contato il controllo nell'ultima foto
(trovati di attesi per ogni fiore, fiori estranei). Funziona anche per i job già scartati e il log
riporta gli stessi numeri. **Causa trovata con il founder:** nel boceto 2 boccioli rosa finivano
dietro 3 rose rosse aperte e sparivano anche dalla foto realistica. Boceto v4 (ADR-034): ogni corolla
deve restare visibile per almeno il 60% dei petali, altrimenti il boceto si ridisegna più arioso.
Da osservare: i prodotti fotografati in bocciolo e il controllo che ignora i boccioli chiusi. Poi, con
tutti i fiori visibili, il controllo non riconosceva "Fiore 1" (nome generico, nessun colore in
catalogo): ora ogni tipo arriva al controllo anche con il colore misurato sulla sua foto. Con i
numeri giusti, la foto era però rigida, una copia del boceto. v7: ramo naturale disposto dal modello,
poi la correzione dei fiori in più sulla stessa foto; sul ramo del founder 4 richieste su 4
verificate, a ~0,24 USD l'una (ADR-034, `docs/AI_BENCHMARK.md`). v8: con la v7 le rose guardavano
quasi tutte verso la fotocamera ("non ci siamo ancora con la direzione delle rose"); ora il prompt
chiede fiori visti da angolazioni diverse e al massimo circa uno su quattro di fronte. Provato su 3
rose + 2 tulipani (3 su 3 verificate al primo colpo) e su 12 rose (6 su 6 verificate).
Il founder ha bocciato anche la v8: rose "orizzontali", girate di lato e ammucchiate. v9: il
modello non riceve più il collage ma le foto scontornate dei fiori del catalogo, una per tipo, e
compone un ramo in cui ogni corolla segue il suo stelo; il boceto resta l'anteprima esatta gratuita.
Prova: 6 rami naturali su 6 con i numeri verificati, contro 3 su 6 partendo dal collage. Codice: il
generatore accetta più immagini (`images`), `loadFlowerReferences` carica i ritagli (fondo bianco,
massimo 1024 px), `buildReferenceRenderPrompt`; la versione del boceto non è più nella chiave della
cache delle foto. Approvata dal founder e pubblicata su staging il 23/11 (CI verde). Il credito
fal, finito durante le prove del 23/11, lo ricarica il founder. Da osservare sulle foto vere dei
tester: fiori diversi dalla rosa e lo spago che a volte compare dove gli steli sono legati.
Primo test del founder con la v9: scartata per una rosa in più. Il modello aggiunge spesso un
fiore e la correzione lo toglie; ora una correzione che ha tolto fiori ma non tutti si ripete sulla
stessa foto invece di rifarla da capo (sempre al massimo 3 immagini, ADR-034).

**Foto vera del ramo (fatto il 23/11, richiesta del founder, ADR-052):** il passo 4 del Diseñador
ora è "Foto del ramo", con le schede "Foto con IA" e "Tu foto". La foto caricata diventa la foto del
disegno e va nei preventivi al posto di quella AI (pagina, stampa/PDF, WhatsApp). Cambiandola, i
preventivi già fatti tengono la loro. Proprietario e manager possono aggiungerla anche a "Mis ramos",
con il consenso. Le foto di "Mis ramos" danno lo stile alle foto AI e non addestrano modelli:
segnalato al founder (spec §6.4). Test: 4 d'integrazione (compresa l'altra fioreria che riceve 404)
e un E2E.

**Query sovrapposte sulla stessa connessione (fatto il 23/11, ADR-053):** l'avviso di pg "client is
already executing a query" (errore in pg 9) veniva dalle letture di Prisma con tre o più relazioni
incluse in una transazione. Ora ogni connessione del pool esegue una query alla volta
(`SerialClient`). Un test fallisce se l'avviso torna; suite completa ed E2E senza avvisi.

**Eliminare un disegno del Diseñador (fatto il 23/11, richiesta del founder, ADR-051):** accanto ad
"Archivar" c'è "Eliminar" (solo proprietario e manager, con conferma). Cancella il disegno e le foto
generate per lui dall'archivio. Se un preventivo lo usa, la finestra spiega che si può solo
archiviare. I crediti già usati non tornano. Le foto che mostra un preventivo o un altro disegno
identico restano. Una foto in preparazione blocca l'eliminazione finché non finisce. Test:
5 d'integrazione (compresa l'altra fioreria che riceve 404) e un E2E.
Ultima verifica: lint ✅ · format ✅ · typecheck ✅ · test 513/513 ✅ · build ✅ · E2E del
Diseñador 8/8 ✅. Nei test d'integrazione il tetto di spesa AI ora è altissimo: il database di
test locale accumulava la spesa finta del mese, finché ogni anteprima rispondeva "tetto raggiunto".
Il test del tetto resta.

**Tester senza email di conferma (fatto il 23/11, richiesta del founder, ADR-050):** operazione di
piattaforma `confirm-user`. L'amministratore conferma a mano l'email di una persona registrata e, se
serve, la aggiunge a una fioreria come manager o staff, con audit. Serve finché il dominio email non
è verificato; poi tornano le email normali.

**Log pubblici del workflow di piattaforma (corretto il 23/11):** il repository è pubblico e
l'email dell'operatore compariva in chiaro nei log delle operazioni (variabili `env:` stampate da
GitHub). Ora gli input si leggono dal file dell'evento e si mascherano (ADR-038, operazioni di
piattaforma). Restano da cancellare i log delle due esecuzioni del 22/11.

**Font Roboto (fatto il 22/11, richiesta del founder):** tutta l'app usa Roboto (testi e titoli) al
posto di Inter e Fraunces, sempre servito dall'app stessa (pacchetto `@fontsource-variable/roboto`,
nessuna richiesta a servizi esterni). I titoli senza peso esplicito ora sono in semibold. Le email
restano con i font di sistema dei programmi di posta.

**Fase 0, sicurezza delle dipendenze (fatto il 22/11):** Better Auth all'ultima versione stabile
(1.7.27). L'avviso alto su `effect` 3.20.0 (ReDoS, GHSA-7589-6fvf-x4pw), arrivato tramite
`prisma` → `@prisma/config`, è chiuso con un override pnpm a ≥ 3.22.1 (`pnpm-workspace.yaml`);
`pnpm audit --prod` non trova vulnerabilità; `prisma generate`, migrazioni e 329 test verdi. Da
togliere quando Prisma aggiornerà la dipendenza.

**Modello economico, listino e roadmap (23/11, solo documenti, richiesta del founder):** analisi di
ricavi, costi e tasse con il founder; nuovi documenti `docs/BUSINESS_MODEL.md` (listino, costi per
fioreria, scenari, fee, aziende, domande per commercialista e contador) e `docs/ROADMAP.md` (tappe
dopo la V1 con le loro condizioni). Decisioni: listino a tre livelli Esencial / Profesional /
Premium al posto di Basic/Plus (D-23, prezzi proposti), fee sugli ordini (D-24), aziende prima come
intermediario e servizio gestito solo dopo (D-25); nuovi punti aperti O-12 (fase gratuita) e O-13
(ruolo della partner); prezzi dei crediti AI da rivedere (ADR-024, costo vero ~0,11 USD). Effetto sul
codice, nello sprint billing: piani ed entitlements (`packages/domain/src/plans.ts`) sui livelli,
quote AI 15 / 30, utenti inclusi per livello. Nessun codice cambiato in questa sessione.

**Ordini, blocco A1a (fatto il 23/11, ADR-054):** "Convertir en pedido" sul preventivo accettato
(righe, snapshot e immagine del ramo copiati), consegna a domicilio o ritiro con data e fascia,
indirizzo dalla rubrica o nuovo (copiato nell'ordine), destinatario, tarjeta (messaggio, firma o
anonimo), note interne; stati con cronologia e un passo indietro, annullamento con motivo; pagamenti
registrati a mano (acconto, saldo, metodo, riferimento) con storno; pagine Pedidos (filtri Próximos,
Hoy, Mañana, Esta semana, Anteriores, Todos, stato, saldo pendiente), scheda con stampa e messaggio
WhatsApp, collegamento dal preventivo. "Pedidos" nella barra in basso, Catálogo nel menu "Más".
Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test unit 279/279 ✅ · integrazione 269/269 ✅
(14 nuovi sugli ordini, con isolamento A↔B) · build ✅ · E2E 59/59 ✅ (3 nuovi); controllo visivo a
320 px. Prossimi: A1b ordine diretto con le righe, A2 impostazioni di consegna e coordinate, A3 stampa
della tarjeta e link pubblici.

**Ordini, blocco A1b (fatto il 23/11, ADR-054):** "Nuevo pedido" senza preventivo dall'elenco Pedidos,
dalla scheda del cliente (nuova scheda "Pedidos" con gli ultimi ordini) e dal Diseñador ("Crear
pedido"); il borrador si compone con lo stesso editor dei preventivi (catalogo, righe libere, sconto),
poi "Confirmar pedido" con consegna e tarjeta; "Descartar borrador" senza motivo; filtro "Borradores".
Dopo la conferma prodotti e sconto si cambiano fino a "En preparación" ("Cambiar productos o
descuento"); il totale non scende mai sotto il già pagato (vale anche per il costo di consegna, buco
di A1a chiuso); un disegno usato da un ordine non si elimina. Selettore del cliente e formattazione
delle righe condivisi con i preventivi (`components/customers/customer-picker.tsx`, `lib/line-ui.ts`).
Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test unit 283/283 ✅ · integrazione 286/286 ✅
(9 nuovi sui borradores con isolamento A↔B, 1 sul Diseñador) · migrazioni = schema ✅ · build ✅ · E2E
62/62 ✅ (2 nuovi); controllo visivo a 1280 e 320 px. Prossimi: A2 impostazioni di consegna e
coordinate, A3 stampa della tarjeta e link pubblici.

**Consegne, blocco A2 (fatto il 23/11, ADR-055):** in Ajustes la scheda "Entregas" con i giorni in cui
la fioreria non apre, il costo di consegna abituale e le fasce orarie (fino a 8). Nei form degli ordini
le fasce sono scelte rapide ("Durante el día", le fasce, "Otro horario"), il costo abituale si propone
nei nuovi ordini a domicilio e un giorno di chiusura dà un avviso senza bloccare. Costo per distanza e
coordinate aspettano Google Places (O-14). Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test
unit 289/289 ✅ · integrazione 292/292 ✅ (6 nuovi con isolamento A↔B) · migrazioni = schema ✅ · build ✅
· E2E 63/63 ✅ (1 nuovo, nella seconda fioreria demo per non cambiare i form degli altri test, ripetibile);
controllo visivo a 1280, 390 e 320 px. Prossimi: A3 stampa della tarjeta e link pubblici.

**Link per il cliente e tarjeta, blocco A3 (fatto il 23/11, ADR-056):** su preventivo e ordine la
scheda "Enlace para el cliente" / "Seguimiento para el cliente" crea, copia, rinnova o disattiva un
link pubblico, e il messaggio WhatsApp lo include. Il cliente, senza account, vede il preventivo e lo
accetta con un clic, oppure segue l'ordine passo per passo con consegna, tarjeta e saldo. Token firmati
(non salvati), scadenza 60 giorni, uno attivo per documento; nessun costo o nota interna esposti.
"Imprimir tarjeta" stampa il biglietto da 10 × 7 cm. Verifiche locali: lint ✅ · format ✅ · typecheck ✅
· test unit 289/289 ✅ · integrazione 302/302 ✅ (10 nuovi con isolamento A↔B) · migrazioni = schema ✅ ·
build ✅ · E2E 67/67 ✅ (4 nuovi); controllo visivo delle pagine pubbliche a 390 px. Prossimi: B1
calendario delle consegne, "Hoy salen", Producción del día.

**Agenda dei pedidos, blocco B1 (fatto il 23/11, ADR-057):** schede "Lista", "Día" e "Calendario" sotto
Pedidos. "Hoy salen" raggruppa gli ordini del giorno per fascia con il prossimo passo a un tocco (gli
usciti in fondo, chiusi); "Producción del día" somma fiori e materiali dalle distinte, anche da
stampare; il calendario mostra consegne e ritiri per giorno. Verifiche locali: lint ✅ · format ✅ ·
typecheck ✅ · test unit 291/291 ✅ · integrazione 306/306 ✅ (4 nuovi, con isolamento A↔B) · build ✅ ·
E2E 69/69 ✅ (2 nuovi); controllo visivo a 1280 e 390 px. Prossimi: B2 ruta del día, repartidor e prova
di consegna.

**Ruta del día e repartidor, blocco B2 (fatto il 23/11, ADR-058):** nella scheda dell'ordine a domicilio
si sceglie il repartidor fra i membri attivi; la scheda "Ruta" mostra le consegne del giorno in ordine
di fascia con indirizzo, chi riceve, chiamata e WhatsApp, cosa incassare e il prossimo passo; "Mis
entregas" per il repartidor; "Ir" e "Abrir ruta en Google Maps" a tratti da 4 fermate, gratis e senza
chiave. Ordine per vicinanza in attesa di Google Places (O-14). Verifiche locali: lint ✅ · format ✅ ·
typecheck ✅ · test unit 294/294 ✅ · integrazione 311/311 ✅ (5 nuovi con isolamento A↔B) · migrazioni =
schema ✅ · build ✅ · E2E 70/70 ✅ (1 nuovo, proprietaria e repartidor); controllo visivo a 390 px.
Prossimi: prova di consegna (foto e chi riceve), poi il marketplace (C1–C5).

**Prova di consegna (fatto il 23/11, ADR-058):** nella scheda dell'ordine la sezione "Prueba de entrega":
da "pronto" in poi si carica la foto del ramo finito (anche dal telefono del repartidor), dopo la
consegna o il ritiro si indica chi l'ha ricevuto; il cliente vede "Así quedó tu ramo" e il nome nel suo
link. Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test unit 294/294 ✅ · integrazione 316/316 ✅
(5 nuovi con isolamento A↔B) · migrazioni = schema ✅ · build ✅ · E2E 70/70 ✅ (flusso del link esteso
fino alla foto). Prossimi: Google Places (deciso dal founder il 23/11, O-14), poi il marketplace.

**Google Places (fatto il 23/11, ADR-059, deciso dal founder):** nei form degli indirizzi (onboarding,
tienda, clienti, consegna dell'ordine) "Buscar dirección": si scrive, si sceglie un suggerimento e i
campi si compilano (via e numero, colonia, CP, municipio, estado); interno, colonia e CP si correggono
senza perdere il luogo, cambiando via, municipio o stato il luogo si toglie. Si salvano place ID e
coordinate (30 giorni, poi le cancella la manutenzione giornaliera); la Ruta del día ordina per
vicinanza le fermate di ogni fascia e lo dice. Chiave solo sul server (`GOOGLE_MAPS_API_KEY`), rotte
`/api/places/*` con sessione, stessa origine e tetto per persona; senza chiave il campo non c'è.
Guida per la chiave in `docs/DEPLOY_VERCEL.md` §9, riga nella bozza dell'aviso de privacidad.
Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test 670/670 ✅ (27 nuovi: dominio, configurazione,
adattatore, manutenzione, 8 d'integrazione con isolamento A↔B) · migrazioni = schema ✅ · build ✅ ·
E2E 73/73 ✅ (senza chiave, come in CI); controllo visivo a 390 e 1280 px con le risposte di Google
simulate nel browser, e con la chiave finta (Google risponde errore → messaggio, form usabile).
Prossimi: il marketplace (C1–C5); costo di consegna per distanza (servono regole per gli indirizzi
scritti a mano); scarico dell'inventario dagli ordini (`consumeStockTx`).

**Catalogo completo (24/11, ADR-081):** il punto "Catalogo" dei resti della V1, con le tre scelte
del founder (regola del ramo per il sostituto, raggio in km per i servizi, elenco dei fiori curato da
Gardelia con la revisione di un fiorista).

- **"Faltan flores" nel pedido:** se un fiore di un ramo è agotado o non basta in inventario, la scheda
  propone fino a 4 sostituti (stessa specie, poi stesso colore, prezzo vicino, con merce) e cambia
  secondo la regola del ramo: no / con l'ok del cliente (WhatsApp pronto) / subito. Il prezzo non
  cambia; distinta, apartado, scarico e costo sì; "(en lugar de …)" nella distinta e nella comanda.
- **Servizi:** durata e raggio in km, nella riga di cotización, pedido, stampe e link; avviso nel
  pedido a domicilio oltre il raggio.
- **Proveedor habitual** nel prodotto e scheda **"Por pedir"** dell'inventario (per proveedor, con
  WhatsApp e "Registrar compra" già compilata); **tempo di preparazione** stimato nella Producción
  del día.
- **Elenco dei fiori (O-09 risolta):** foglio `docs/LISTA_FLORES_REVISION.md` per il fiorista,
  generato dall'elenco e controllato da un test.

Verifiche: lint ✅ · format ✅ · typecheck ✅ · test 1061/1061 ✅
(dominio: proposte e regola del ramo, campi dei servizi e del proveedor, tempo di preparazione;
integrazione: le tre regole, merce che non basta con l'apartado che segue, Diseñador, dopo "Listo",
proveedor archiviato e di un'altra fioreria, "Por pedir", avviso di zona, isolamento A↔B; il foglio dei
fiori aggiornato) · migrazioni = schema ✅ · build ✅ · E2E 109/109 ✅ su database nuovo (3 nuovi:
proveedor e "Por pedir", servizio nella riga, sostituto con l'ok del cliente) · controllo a 320 e
1280 px.

**Reportes (24/11, ADR-080):** nuova voce "Reportes" nel menu, per owner e manager. Mostra il mese
(frecce avanti e indietro) o l'anno, con il confronto sul periodo prima:

- vendite, pedidos consegnati, ticket medio, cobrado e quanto resta da consegnare;
- grafico per giorno o per mese;
- i 10 prodotti più venduti;
- margine lordo solo sulle righe con il costo, con lo sconto ripartito, dicendo su che quota delle
  vendite è calcolato;
- mermas con il costo;
- ricavi ricorrenti stimati di Floral Care (dal 24/11 i cargos e i pagamenti veri, ADR-082) e i
  prossimi 7 giorni (pedidos e visite).

Verifiche: lint ✅ · format ✅ · typecheck ✅ · test 1032/1032 ✅
(dominio: periodo, vendite, prodotti, margine con la quota coperta; integrazione: permessi, pedidos
consegnati, annullati e da consegnare, confronto, cobrado, sconto ripartito, anno, mermas, isolamento A↔B)
· build ✅ · E2E 106/106 ✅ su database nuovo (2 nuovi: mese, mese prima e anno; staff senza accesso)
· controllo a 320 e 1280 px.

Il test E2E delle lingue ha trovato un difetto vero: con "Reportes" il menu laterale non stava più in
uno schermo da 720 px e il pulsante del conto (lingua, sicurezza, uscita) finiva fuori, senza modo di
arrivarci. Ora il menu scorre da solo e il conto resta sempre in fondo, visibile.

**Esportazione dei dati della fioreria (24/11, ADR-079):** la card "Datos de tu florería" in Ajustes
(solo il titolare) scarica uno ZIP con un LEEME e un CSV per area:

- clienti, indirizzi e date speciali;
- catalogo e ricette;
- cotizaciones e pedidos con i loro concetti e i pagamenti;
- inventario, movimenti e fornitori;
- squadra e Floral Care.

I file si aprono con Excel e gli accenti giusti; i nomi dei clienti non diventano formule. Gli
stati usano le parole dell'app e le date sono nel fuso della fioreria. La pagina "Eliminar florería"
ricorda di scaricarli prima. Verifiche: lint ✅ · format ✅ · typecheck ✅ · test 1019/1019 ✅ (dominio: CSV con virgolette, BOM e
protezione dalle formule; integrazione: solo il titolare, contenuto dei file riletti dallo ZIP, isolamento
A↔B, registro senza PII) · build ✅ · E2E 104/104 ✅ su database nuovo (2 nuovi: il titolare scarica lo
ZIP, lo staff non vede la card e la rotta risponde 404).

**Sicurezza del conto (24/11, ADR-077):** voce 1 della V1 e primi due punti di sicurezza della
roadmap. La pagina "Seguridad de la cuenta" (`/seguridad`) è per tutti e ci si arriva dal menu della
persona e da "Mi cuenta".

- **Verifica in due passaggi:** si attiva con password, QR o chiave, primo codice e 10 codici di
  respaldo da copiare o scaricare. All'accesso con password segue il passo del codice (o un codice
  di respaldo), con "Confiar en este dispositivo" per 30 giorni. Si possono rigenerare i codici o
  disattivarla.
- **Obbligo per i titolari:** chi ha una password ed è titolare di una fioreria vera (scelta del
  founder: dopo 14 giorni) vede un avviso nel pannello con la data. Passata la scadenza la fioreria
  non si apre finché non la attiva. Chi entra solo con Google e le fiorerie demo non hanno obblighi.
- **Dispositivi collegati:** elenco con browser e sistema, chiusura di uno o di tutti gli altri.
- **Registro:** eventi `security.*` con il solo ID.
- **Pulizia nel pannello:** tolta la card "Próximamente en Gardelia", che diceva ancora "in sviluppo"
  ordini, pagamenti e consegne, ormai fatti.

Nuova dipendenza `uqr` (QR, senza dipendenze, versione fissa). Supporto: l'operazione di piattaforma
`reset-two-factor` toglie la verifica a chi ha perso telefono e codici (dopo aver verificato chi è).
Verifiche: lint ✅ · format ✅ · typecheck ✅ · test 957/957 ✅ (dominio: obbligo e scadenza, codice,
dispositivi; integrazione: titolare con password, demo e manager esclusi, sessioni solo della persona,
eventi, reset di piattaforma) · migrazioni = schema ✅ · build ✅ · E2E 100/100 ✅ su database nuovo (2
nuovi: attivazione con QR e primo codice, codici di respaldo, accesso con codice sbagliato e con
codice di respaldo, codice di respaldo già usato, chiusura dell'altro dispositivo; fioreria che non si
apre dopo 14 giorni) · controllo a 320 px di avviso, attivazione e passo del codice.

**Dati della fioreria (24/11, ADR-076):** chiesti dal founder dalla voce 2 della V1. Prima di
cominciare: allineamento a staging, con Floral Care (ADR-075) dell'altra chat.

- **Vigencia de las cotizaciones:** la card "Cotizaciones" in Ajustes, da 1 a 90 giorni. Il valore
  esisteva già nel database ma non si poteva cambiare.
- **Orario di apertura:** quante fasce servono per giorno (scelta del founder), con interruttore
  "Abierto" e "Agregar horario"; un giorno che si apre propone le fasce del giorno prima. Si vede nella
  tienda en línea e nella cotización stampata. Se un giorno chiuso accetta ancora consegne, la pagina
  avvisa.
- **Logo e intestazione:** il logo si carica anche da "Perfil de la florería" (è quello della tienda).
  La cotización stampata e la comanda hanno logo, indirizzo, telefono ed email; la cotización anche
  l'orario. Le pagine dei link pubblici mostrano il logo.
- **IVA:** non fatta. Le domande per il contador sono in ADR-076 (O-06).

Verifiche: lint ✅ · format ✅ · typecheck ✅ · test 948/948 ✅ (dominio: vigencia, fasce, orario in poche
righe; integrazione: permessi, sostituzione, audit, tienda en línea, intestazione, logo dei link solo con
link attivo, isolamento A↔B) · migrazioni = schema ✅ · build ✅ · E2E 98/98 ✅ su database nuovo (1 nuovo:
vigencia, lunes con due fasce, errore di sovrapposizione, logo da Ajustes, cotización stampata con logo,
indirizzo e orario) · controllo a 320 px del form (le due ore su una riga) e della stampa.

**Eliminar florería (24/11, ADR-074):** chiesto dal founder; la cancellazione definitiva dopo 30
giorni è una sua scelta (eccezione voluta alla regola "solo archiviare"). In "Ajustes" il titolare trova
la "Zona de peligro" e la pagina "Eliminar florería", che dice cosa succede e quando; si conferma
scrivendo il nome della fioreria. Gli ordini in corso bloccano, con il link agli ordini.

- **Subito:** la fioreria sparisce per tutti (404 anche per il titolare), la tienda si spegne, i link
  di ordini e preventivi non si aprono più. Chi compra non vede più quegli ordini in "Mis pedidos";
  "Descargar mis datos" li tiene. I titolari ricevono un'email con la data.
- **Per 30 giorni:** in `/app` il titolare vede "Florerías en eliminación" e la recupera con un clic.
- **Dopo:** la manutenzione giornaliera cancella prima i file dall'archivio (se non risponde, riprova
  il giorno dopo), poi la fioreria con tutti i dati in cascata. Resta solo l'evento di piattaforma con
  gli ID.

Migrazioni `20261124140000_tenant_deletion` (campi, vincolo, indice, due funzioni SQL) e
`20261124141000_buyer_orders_shop_active`. La cancellazione in cascata è stata provata su tutte le 2.624
fiorerie del database di test e sulle 7 di quello E2E (ognuna in una transazione annullata): nessun
vincolo la blocca. Da
validare con contador e avvocato cosa va conservato (domanda 18 in `docs/legal/README.md`). Manca
l'esportazione dei dati della fioreria. Verifiche: lint ✅ · format ✅ · typecheck ✅ · test 890/890 ✅ (3 di dominio, 9 d'integrazione:
permessi, ordini in corso, nome, effetti, email, recupero con isolamento A↔B, cancellazione con i file,
archivio che non risponde, recuperata non cancellata, "Mis pedidos" di chi compra; link pubblici di una
fioreria archiviata) · migrazioni = schema ✅ · build ✅ · E2E 95/95 ✅ su database nuovo (3 nuovi:
titolare che elimina e recupera con l'email, staff senza accesso, zona di pericolo nella demo; ora ogni
fiorista dei test si registra da un suo IP di prova, il limite di 5 registrazioni al minuto si
sommava) · controllo a 320 px.

**Dominio gardelia.co (24/11, ADR-073):** comprato dal founder su Cloudflare. Nel repository:

- guida passo passo in `docs/DEPLOY_VERCEL.md` §12 (`staging.gardelia.co`, email in arrivo con
  Cloudflare Email Routing, invio da `no-reply@gardelia.co` con Resend, variabili, controlli);
- bozze legali con `gardelia.co`, `soporte@` e `privacidad@`;
- esempio di `EMAIL_FROM`.

Il codice non cambia: tutto passa da `APP_URL` ed `EMAIL_FROM`. Fatto dal founder lo stesso giorno:
Resend verificato, DMARC attivo, **`https://staging.gardelia.co` online**, con i vecchi indirizzi
`vercel.app` che rimandano lì.

**"Tienda en línea" nell'elenco del catalogo (24/11, chiesto dal founder):** una colonna con
l'interruttore per mostrare o togliere un prodotto dalla tienda senza aprirne la scheda. Su telefono è
una riga sotto ogni scheda. Valgono le stesse regole della scheda: solo ramos, piante, fiori e
accessori attivi, solo per chi modifica il catalogo; lo staff vede il badge. Servizio
`setCatalogItemOnline` con audit; ricarica anche "Mi tienda en línea", che conta i prodotti visibili.
Verifiche: integrazione (accendi/spegni, tipi, archiviati, staff, isolamento A↔B), E2E (elenco → scheda
→ spento, staff senza interruttore), controllo a 320 e 1280 px.

**La tienda sulla mappa (24/11, aggiunta ad ADR-059):** il founder non trovava la sua fioreria cercando
il proprio indirizzo. Le cause erano due:

- la sede era senza posizione di Google: scelta la colonia, la via scritta a mano toglieva il punto;
- un difetto vero: React riscriveva i campi nascosti del punto a ogni nuovo disegno del form, quindi il
  punto scelto poteva sparire prima dell'invio, anche nel pedido del cliente fra un passo e l'altro (costo
  per distanza perso).

Ora:

- il punto sta nello stato del componente;
- la via che Google non ha dato si scrive senza perderlo, e se il suggerimento scelto ha un numero
  civico ("Magnolias 59") la via si riempie da sola;
- il form della sede dice se la tienda è sulla mappa;
- "Mi tienda en línea" avvisa quando non lo è.

Verifiche: test del componente con Google simulato (fallisce con il codice di prima), test d'integrazione
del servizio, prova nel browser con Google simulato fino al database e alla scomparsa dell'avviso.

**Pagina rimasta alla versione precedente (24/11):** il founder, cambiando l'indirizzo della tienda su
staging con la pagina aperta da prima di un rilascio, ha visto "Algo salió mal" (l'azione del form non
esisteva più sul server, `UnrecognizedActionError`) con un "Reintentar" inutile. Ora i confini d'errore
riconoscono il caso (anche i pezzi di JavaScript spariti dopo un rilascio) e mostrano "Hay una versión
nueva de Gardelia" con "Recargar la página"; i form con `useToastActionState` restano com'erano, con un
avviso che offre di ricaricare. Testi nelle tre lingue. Verifiche: lint ✅ · typecheck ✅ · test unitari
nuovi ✅ · E2E nuovo (risposta del server dopo un rilascio simulata, due form) ✅ · controllo a 320 px. In
produzione si aggiunge la Skew Protection di Vercel (piano Pro, `docs/ROADMAP.md`).

**Chiave di Google e ricognizione (24/11):** il founder ha creato la chiave di Google Cloud
(`GOOGLE_MAPS_API_KEY`, solo nelle variabili di Vercel): "Buscar dirección", costo per distanza e ruta per
vicinanza sono attivi dove c'è la chiave. Ricontrollati staging e i rami delle altre chat: nessun lavoro non
rilasciato. `docs/V1_SCOPE.md` riallineato al codice (consegne, etichette e politica di sostituzione del
catalogo, email degli ordini online erano già fatti). In `docs/ROADMAP.md` la nuova sezione "Prima della produzione":
le quattro cose per la sicurezza (verifica in due passaggi, sessioni attive, aggiornamenti e avvisi,
revisione esterna) e la lista di infrastruttura, prodotto e regole per il primo rilascio su `prod`.

**Scarico dell'inventario dagli ordini (fatto il 23/11, ADR-071):** quando un ordine diventa "Listo" per la
prima volta i suoi materiali escono dall'inventario (`consumeStockTx`, stessa transazione): prodotti venduti
come tali, ricetta concordata dei ramos (lo snapshot della riga ora porta l'ID degli ingredienti; per le righe
vecchie la ricetta attuale) e componenti dei disegni. Registro di uso con il numero dell'ordine, legato
all'ordine (`Order.inventoryEntryId`): niente secondo scarico. Se la merce non basta la scheda lo dice e il
pulsante diventa "Marcar listo aunque falte"; da Hoy salen e Ruta il passo si ferma con il messaggio di aprire
l'ordine. Riquadro "Inventario" nella scheda: cosa uscirà e cosa manca, poi quando è uscito, e l'avviso se una
parte è apartada (da liberare se è per l'ordine). Senza il piano nulla cambia. Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test 839/839 ✅ (10 nuovi
d'integrazione: scarico unico, conferma, ricette vecchie, disegni, apartados, anulación, due clic insieme,
piano Basic, isolamento A↔B) · migrazioni = schema ✅ · build ✅ · E2E 88/88 ✅ su database nuovo (1 nuovo: dal fiore
controllato all'ordine "Listo" con la conferma e al movimento); controllo visivo a 320 e 1280 px. Prossimi: apartados creati
dagli ordini confermati; chi compra che annulla da solo un ordine in attesa; esportazione e cancellazione per le
fiorerie.

**Costo di consegna per distanza (fatto il 23/11, ADR-069):** in Ajustes → Entregas fino a 8 fasce "hasta X km
→ $Y", con l'avviso se manca Google o la posizione della tienda. Distanza in linea retta dalla tienda
all'indirizzo (coordinate di Google, mai scadute); regola unica nel dominio (fascia, fuori zona, o costo
abituale). Ordini online: il server applica la fascia e rifiuta il fuori zona a domicilio; il pedido mostra
le fasce e il costo con la distanza. Al banco "Calcular por distancia" propone il costo, sempre modificabile.
La pagina della tienda elenca le fasce. La manutenzione rinnova le coordinate anche delle fiorerie con
fasce. Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test 829/829 (nuovi: 3 di dominio, 6 d'integrazione con
fuori zona, coordinate scadute e isolamento A↔B) ✅ · migrazioni = schema ✅ · build ✅ · E2E 87/87 (1 nuovo: fasce
nelle impostazioni) ✅; controllo visivo con coordinate vere a 320 e 1280 px.

**Documenti legali e diritti di chi compra, blocco C5 (fatto il 23/11, ADR-068):** bozza aggiornata
dell'aviso de privacidad (chi compra, dati degli ordini e di chi riceve, condivisione con la fioreria,
cookie dell'attribuzione) e nuova bozza dei **termini per chi compra**, senza regole di legge inventate
(`[validar]` e domande 12–17 per l'avvocato in `docs/legal/README.md`). Pagine `/privacidad`, `/terminos`,
`/terminos/compradores` con il riquadro "BORRADOR" (testi copiati da `docs/legal` con `legal:sync`, un
test li tiene allineati; markdown reso senza HTML iniettato); link in fondo alle pagine pubbliche, avviso
con i link in registrazione e nel pedido, versione dei testi registrata con ogni ordine online. In "Mi
cuenta": "Descargar mis datos" (JSON) ed "Eliminar mi cuenta" con conferma per email (Better Auth),
bloccata per chi ha una fioreria o ordini in corso; gli ordini restano alle fiorerie senza il
collegamento. Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test 820/820 ✅ (10 nuovi: 2 di
dominio, 4 d'integrazione su scarico, blocchi e cancellazione reale col ruolo dell'app, 4 del web) · build
✅ · E2E 86/86 ✅ (1 nuovo: pagine legali, scarico dei dati e cancellazione confermata per email);
controllo visivo a 320 e 1280 px. **Prima della produzione:** revisione dell'avvocato dei testi. Prossimi:
costo di consegna per distanza; scarico dell'inventario dagli ordini; esportazione e cancellazione per le
fiorerie.

**Ordine del cliente dalla tienda en línea, blocco C4 (fatto il 23/11, ADR-067):** in Tienda en línea
"Pedidos en línea" (interruttore, anticipo minimo 0–14 giorni; servono una forma di pagamento e il telefono).
Con gli ordini accesi la pagina della fioreria e quella del prodotto mostrano "Hacer un pedido" / "Pedir en
línea": modulo a passi `/f/<slug>/pedido` (prodotti, consegna o ritiro con giorno, fascia e indirizzo salvato
o nuovo, tarjeta e commenti, riepilogo e telefono), con l'accesso richiesto e i testi per chi compra. Prezzi,
costo di consegna e totali dal server; giorni di chiusura e anticipo bloccano; massimo 3 ordini in attesa per
persona e fioreria. L'ordine nasce "Por aceptar" con link di tracciamento, cliente collegato al CRM per
email; email a chi compra e a proprietari e gerenti. La fioreria lo accetta (email con totale e come pagare)
o lo rifiuta con un motivo che il cliente legge; avviso e filtro "Por aceptar" in Pedidos. Senza risposta in
3 giorni (o col giorno passato) si annulla nella manutenzione giornaliera. "Mis pedidos" in "Mi cuenta".
Attribuzione dalla ricerca (`/buscar/ir/<slug>`, cookie di 30 giorni): `MARKETPLACE_B2C` solo per chi non
era già cliente della fioreria. Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test 793/793 ✅ (23
nuovi: 6 di dominio, 14 d'integrazione con isolamento A↔B fra fiorerie e fra persone, 3 del web) ·
migrazioni = schema ✅ · build ✅ · E2E 84/84 ✅ (1 nuovo: dalla scheda del prodotto alla registrazione,
all'ordine, all'accettazione e a "Mis pedidos"); controllo visivo a 320 e 1280 px. Dopo l'unione con l'import dei clienti (migrazione rinominata a `20261123232000` per seguire
quelle già su staging): test 810/810 ✅ · E2E 85/85 ✅. Prossimi: C5 (termini per
i consumatori e privacy di chi compra); costo di consegna per distanza; scarico dell'inventario dagli
ordini; chi compra che annulla da solo un ordine in attesa.

**Home per chi compra e ricerca delle fiorerie, blocco C3 (fatto il 23/11, ADR-066):** `/` è ora la home di
chi compra fiori ("¿A dónde enviamos tus flores?", come funziona, rimando per i fioristi); la presentazione
del gestionale è su `/floristas`. Ricerca per città per tutti (nessuna chiamata a Google), per indirizzo con
Google e con gli indirizzi salvati solo con l'accesso. `/buscar` mostra prima le tiendas che arrivano
all'indirizzo (raggio della fioreria, 10 km se non indicato), dalla più vicina, poi quelle della stessa città
senza posizione nota. La manutenzione rinnova le coordinate delle tiendas pubblicate prima dei 30 giorni.
Aggiornate anche due righe vecchie di `docs/V1_SCOPE.md` (logo, Google Places). Verifiche locali: lint ✅ ·
format ✅ · typecheck ✅ · test 752/752 ✅ (10 nuovi: 5 di dominio, 5 d'integrazione, ripetibili sul database
condiviso) · migrazioni = schema ✅ · build ✅ · E2E 81/81 ✅ (2 nuovi; il flusso della tienda parte dalla home);
controllo visivo a 390 e 1280 px. Prossimi: C4, l'ordine del cliente online.

**Logo e copertina della tienda en línea, C2b (fatto il 23/11, ADR-065):** in Tienda en línea "Logo y
portada" con anteprima, caricamento (riduzione nel browser e controllo sul server come le foto del catalogo),
"Cambiar" e "Quitar"; nella pagina pubblica la copertina in alto e il logo accanto al nome (anche
nell'intestazione), e la copertina come immagine dell'anteprima quando si condivide il link. L'ID
dell'immagine è nell'indirizzo, così la cache non mostra mai quella vecchia; si serve solo l'immagine
attuale di una tienda pubblicata. Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test 742/742 ✅ (3
nuovi: caricamento, sostituzione, rimozione, permessi e isolamento A↔B) · migrazioni = schema ✅ · build ✅
· E2E 79/79 ✅ (il flusso della tienda carica logo e copertina e controlla che si vedano davvero); controllo
visivo a 390 e 1280 px. Prossimi: C3 home per chi compra e ricerca per indirizzo.

**"Mi tienda en línea", blocco C2 del marketplace (fatto il 23/11, ADR-065):** Ajustes → Tienda en línea
(presentazione, forme di pagamento con i dati per pagare, cosa manca per pubblicare, pubblica/ritira, link
da copiare o mandare su WhatsApp); nel catalogo "Mostrar en mi tienda en línea" per ramos, piante, fiori e
accessori, con il badge "En línea". Pagina pubblica `/f/<slug>` nella lingua del mercato: prodotti con foto
e prezzo, consegne, forme di pagamento; pagina del prodotto con di cosa è fatto e "Pedir por WhatsApp"
(niente ordini finti fino a C4). Accesso senza sessione con `app_public_store_tenant(slug)` e RLS attiva,
solo campi pubblici. Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test 739/739 ✅ (12 nuovi: 4 di
dominio, 8 d'integrazione con isolamento A↔B e nessun costo nei dati pubblici) · migrazioni = schema ✅ ·
build ✅ · E2E (1 nuovo: dalla scheda del prodotto alla pagina pubblica e ritorno) ✅; controllo visivo a
390 e 1280 px. Prossimi: logo e foto della fioreria; C3 home per chi compra e ricerca per indirizzo.

**Flussi a passi (fatto il 23/11, ADR-044 esteso, richiesta del founder):** "Nuevo pedido" in tre passi
(Cliente → Productos → Entrega y tarjeta, con "Continuar" solo quando c'è almeno un prodotto e il riepilogo
sempre visibile) e creazione della fioreria in due (Tu florería → Dirección de la tienda), con l'aiuto
`lib/form-steps.ts`. Corretto anche l'allineamento di "Desde"/"Hasta" nel modulo di consegna. Restano
senza passi i moduli brevi e "Convertir en pedido". Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test 721/721 ✅ (2 nuovi sull'aiuto dei passi) · build ✅ · E2E 77/77 ✅ (i flussi di ordini e onboarding con i passi; l'onboarding controlla anche che senza nome non si va avanti e che "Atrás" non perde i dati); controllo visivo a 390 e 1280 px.

**Conto del cliente, blocco C1 del marketplace (fatto il 23/11, ADR-064):** "Mi cuenta" (`/cuenta`) per
chi compra: nome ed email dell'accesso, telefono, indirizzi di consegna con "Buscar dirección" (la stessa
rubrica della fioreria, spostata in `components/addresses/address-book.tsx`). Login e registrazione
verso `/cuenta` parlano a chi compra e la destinazione resta fino alla verifica dell'email; da quando la
persona ha aperto "Mi cuenta", un accesso senza fiorerie porta lì invece che all'onboarding (i
fioristi non cambiano strada). Dati per persona (`BuyerProfile`, `BuyerAddress`) con RLS per utente,
servizi in `withUserContext`, contesto solo dalla sessione (`getBuyerContext`, `runBuyerAction`);
coordinate anche qui cancellate dopo 30 giorni. Gli ordini in "Mi cuenta" arrivano con C4. Verifiche
locali: lint ✅ · format ✅ · typecheck ✅ · test 694/694 ✅ (nuovi: 9 d'integrazione con isolamento fra persone
A↔B e salvataggi contemporanei, 1 di RLS per utente, 1 di manutenzione, 1 sui percorsi) · migrazioni = schema ✅ ·
build ✅ · E2E 75/75 ✅ (1 nuovo: registrazione del cliente fino al rientro in "Mi cuenta"; quello delle fasce di consegna ora controlla l'errore sotto il campo, perché con una pagina lenta lo stesso testo compare anche in un toast: correzione proposta a parte); controllo
visivo a 390 e 1280 px. Prossimi: C2 "Mi tienda en línea" e pagina pubblica della fioreria.

**Inventario, blocco 1 (fatto il 23/11, ADR-060, richiesta del founder):** voce "Inventario" nel menu
(su telefono in "Más") con Existencias e Movimientos. "Elegir productos": si scrive quanti ce ne sono
di ogni prodotto fisico del catalogo da controllare e, se si vuole, il minimo ("Avísame con"); la
existencia inicial entra al costo del catalogo. Scheda del prodotto: uso e merma (se la merce non
basta, avviso e "Registrar de todos modos", la giacenza può andare sotto zero), conteggio fisico
(registra la differenza), aviso, "Dejar de controlar", storico con "Anular" (registro opposto, una
volta sola). Avvisi "Por agotarse" e "Agotado" con i filtri; il clic proposto cambia la disponibilità
nel catalogo (mai da sola). Riquadro nella scheda del catalogo, riga nella pagina del piano. Decisioni
del founder: unità del catalogo, avviso con conferma, movimenti solo proprietario e manager (lo staff
vede le quantità senza costi), piano Plus, niente resi né lotti; le organizzazioni per le catene sono
registrate per dopo (D-28). Per gli ordini (altra sessione) sono pronti `checkStock`/`checkStockTx` e
`consumeStockTx`, da usare nella transazione dell'ordine, senza effetti per chi non usa l'inventario.
Registri e movimenti non si modificano né si cancellano (RLS), la giacenza è sempre la somma dei
movimenti. Testi nel namespace `inventory` delle tre lingue. Verifiche locali, dopo l'integrazione di staging (consegne, link pubblici, ruta): lint ✅ · format ✅ · typecheck ✅ · test 638/638 ✅ (33 nuovi: 15 di dominio, 14 d'integrazione con isolamento A↔B, concorrenza e invarianti, 1 sui permessi, 3 del web) · build ✅ · E2E 73/73 ✅ (3 nuovi: proprietario, staff, fioreria Basic); controllo visivo a 1280 e 320 px. Prossimi: blocco 2 compras y proveedores (costo reale),
blocco 3 apartados con vencimiento, blocco 4 avvisi nel pannello e costo dei ramos.

**Inventario, blocco 2 (fatto il 23/11, ADR-061):** scheda "Compras" (solo proprietario e manager).
"Nueva compra" con proveedor esistente, nuovo o nessuno, giorno, nota e righe con quantità ("100" o
"4x25") e totale pagato, con il costo per unità e il totale mentre si scrive. La merce entra e il
costo reale (media ponderata) si aggiorna; "Anular compra" lo riporta com'era. Pagina dei
proveedores (aggiungere, modificare, archiviare). Nella scheda del prodotto il costo reale accanto a
quello del catalogo, con la differenza, e "Usar este costo en el catálogo" (un clic, valore letto dal
server). Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test 650/650 ✅ (12 nuovi: 5 di
dominio, 7 d'integrazione con isolamento A↔B) · build ✅ · E2E 74/74 ✅ (1 nuovo: compra con proveedor nuovo, costo reale, anulación); controllo a 1280 e 320 px. Prossimi: blocco 3
apartados con vencimiento, blocco 4 avvisi nel pannello e costo dei ramos.

**Inventario, blocco 3 (fatto il 23/11, ADR-062):** scheda "Apartados" (tutti la vedono, la usano
proprietario e manager): merce messa da parte per un evento o un cliente fino a una data (proposta
fra 3 giorni, al massimo 90). La giacenza non cambia: cambia il disponibile, che decide avvisi,
stato e controlli degli usi e degli ordini. Il giorno dopo la scadenza l'apartado è vencido e non
tiene più merce (calcolato alla lettura, senza job). "Usar" scarica quanto si è usato davvero (il
resto resta in giacenza), "Extender" cambia la data, "Liberar" restituisce la merce; avviso e
conferma se la merce non basta. Scheda del prodotto con i suoi apartados e "Apartar"; disponibile
nell'elenco e nel riquadro del catalogo; quattro schede dell'inventario, su telefono in due righe.
Per gli ordini: `reserveStockTx`, `consumeReservationTx`, `releaseReservationTx`. Verifiche locali:
lint ✅ · format ✅ · typecheck ✅ · migrazioni allineate allo schema ✅ · test 671/671 ✅ (16 nuovi: 6
di dominio, 10 d'integrazione con isolamento A↔B e due "Usar" nello stesso istante) · build ✅ · E2E
75/75 ✅ (1 nuovo: apartar, extender, usar e liberar; lo staff vede ma non crea); controllo a 320 px.
Prossimo: blocco 4 avvisi nel pannello e costo dei ramos (ADR-063).

**Inventario, blocco 4 (fatto il 23/11, ADR-063):** riquadro "Inventario" nel pannello (agotados,
por agotarse sul disponibile, apartados in scadenza e vencidos). Nella scheda di un ramo con ricetta:
quanti ramos alcanzan con la merce disponibile, ingredienti con disponibile, costo dei materiali
previsto e reale con la differenza (chi vede i costi) e "Registrar ramos hechos" (la ricetta × N
esce con un registro di uso, avviso e conferma se non basta). Riepilogo del mese nei Movimientos
(compras, usato al costo reale e ai costi del catalogo, mermas; senza i registri annullati). Testi
della pagina del piano aggiornati. Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test
707/707 ✅ (9 nuovi: 3 di dominio, 6 d'integrazione con piano, ruoli e isolamento A↔B) · build ✅ ·
E2E 76/76 ✅ (1 nuovo: ramo con ricetta, ramos hechos, pannello e riepilogo); controllo a 320 px.
L'inventario della V1 è completo; restano consumo e apartados dagli ordini (sessione degli ordini).

**Clienti completi, blocco 1 (fatto il 23/11, ADR-070):** sezione "Historial" nella scheda del
cliente con preventivi, ordini (creato, confermato, consegnato o ritirato, annullato col motivo),
pagamenti, promozioni inviate e codici usati, dalla più recente, ognuno col suo link; "Ver más" di
20 in 20. Solo lettura sulle tabelle degli altri moduli. Decisioni del founder per l'import (blocco
3): senza consenso marketing, tutti i piani, proprietario e manager. Verifiche locali: lint ✅ ·
format ✅ · typecheck ✅ · test 728/728 ✅ (4 nuovi d'integrazione con isolamento A↔B) · build ✅ ·
E2E 79/79 ✅ (1 nuovo: il preventivo creato dalla scheda compare nell'Historial); controllo a 320 px.
Prossimi: blocco 2 etichette e filtri, blocco 3 import da CSV con anteprima.

**Clienti completi, blocco 2 (fatto il 23/11, ADR-070):** lista clienti con i filtri per etichetta,
consenso alle promozioni e "Fecha especial en 30 días" (nel database, dai giorni del calendario della
finestra); etichetta aggiunta o tolta a più clienti insieme (caselle, "Seleccionar todos", fino a 100
per volta, solo proprietario e manager), chi ha già 15 etichette viene saltato e contato; una voce di
audit per gruppo senza il testo dell'etichetta. Correzione: i testi di "Actividad reciente" della
dashboard non si trovavano (chiavi col punto) e mostravano sempre il testo generico; ora sono
annidati, con un test che lo controlla. Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test
770/770 ✅ (15 nuovi: 4 di dominio, 5 d'integrazione con isolamento A↔B, 6 sui testi dell'attività)
· build ✅ · E2E 83/83 ✅ (1 nuovo: etichetta a più clienti e filtri); controllo a 320 px.
Prossimo: blocco 3 import da CSV con anteprima.

**Clienti completi, blocco 3 (fatto il 23/11, ADR-070):** "Importar" nella lista clienti
(proprietario e manager, tutti i piani): modello da scaricare nella lingua di chi lo usa, CSV con
separatore e codifica riconosciuti (anche Excel in spagnolo), colonne riconosciute nelle tre lingue e
correggibili a mano, anteprima con righe pronte, errori campo per campo e duplicati per telefono o
email (clienti già presenti o righe ripetute), poi import nella stessa transazione con origine
IMPORT, compleanni e aniversarios come date speciali e **senza consenso marketing**. La bozza
(`CustomerImport`, RLS) tiene il file solo finché non si importa o si annulla; quelle dimenticate
si chiudono con la manutenzione giornaliera dopo un giorno. Verifiche locali: lint ✅ · format ✅ ·
typecheck ✅ · test 787/787 ✅ (17 nuovi: 9 di dominio, 5 d'integrazione con isolamento A↔B, 3 sulle
intestazioni del modello nelle tre lingue) · build ✅ · E2E 84/84 ✅ (1 nuovo: import con anteprima;
aggiornato quello dei lavori giornalieri per il nuovo conto); controllo a 320 px.
Resta per CRM-01: abbonamenti e interventi nella cronologia (con SUB-01 e CARE-01).

**Fase di prova senza piani (fatto il 24/11, D-29):** su decisione del founder, finché la usano poche
fiorerie tester ogni fioreria ha tutte le funzioni: un solo interruttore nel dominio
(`PLAN_FEATURES_ENFORCED = false`) accende Diseñador, inventario e il resto per tutti; il codice dei
piani resta, spento, per i livelli di D-23. Le anteprime con IA si pagano sempre: quelle incluse
restano del piano assegnato (nessuna in quello predefinito), il resto con i crediti che la
piattaforma assegna dopo il pagamento (GitHub → Actions → "Operazioni di piattaforma" →
`grant-ai-credits`, con l'indirizzo della fioreria e il numero di anteprime). La
pagina del piano dice "Todo incluido" con i crediti rimasti; quando i crediti finiscono, il
Diseñador e la pagina del piano mostrano "Comprar créditos por WhatsApp" verso il numero in
`PLATFORM_WHATSAPP` (variabile dell'hosting, mai nel repo). Verifiche locali: lint ✅ · format ✅ ·
typecheck ✅ · test 844/844 ✅ (5 nuovi: 2 di dominio, 3 sulla configurazione; 13 d'integrazione
riscritti da "senza Plus è bloccato" a "senza abbonamento funziona", isolamento fra fiorerie
invariato) · build ✅ · E2E 88/88 ✅ (4 aggiornati: piano, Diseñador, inventario e Mis ramos senza
abbonamento); controllo a 320 px. In locale i test degli ordini scadevano perché i clienti creati
dai test precedenti spingono "Hotel Casa Fuentes" fuori dalla prima pagina: archiviati, ripassano
(in CI il database è nuovo a ogni giro).

**Resti degli ordini (fatto il 24/11, ADR-072):** tre pezzi chiesti dal founder ("si vai col
punto 1").

- **Chi compra annulla da solo** un ordine online ancora "Por aceptar": pulsante "Cancelar pedido"
  in "Mi cuenta", con conferma. Email a chi compra e alla fioreria; dopo l'accettazione non si può
  più.
- **Conferma per email al cliente degli ordini del banco:** casella "Enviar la confirmación del
  pedido a …" (già spuntata) quando si crea l'ordine dal preventivo o si conferma un borrador.
  L'email ha il riepilogo e il link "Ver mi pedido". Il modulo dice quando il cliente non ha email
  o la fioreria è demo (lì non parte mai nulla).
- **Apartados dagli ordini confermati:** i materiali dell'ordine restano messi da parte e il
  disponibile scende, ma solo negli ultimi 7 giorni prima della consegna (PROPOSTO: un ordine di
  San Valentino preso a gennaio non blocca le rose di oggi). L'apartado segue righe e giorno
  dell'ordine; a "Listo" i materiali escono da lì con un solo movimento; se l'ordine si annulla la
  merce si libera. Fra gli apartados si vede di quale ordine è, senza i pulsanti manuali.

Verifiche locali:

- lint ✅ · format ✅ · typecheck ✅ · build ✅;
- test 866/866 ✅: 22 nuovi, 6 di dominio e 16 d'integrazione, con isolamento fra fiorerie;
- E2E 88/88 ✅: 3 aggiornati (annullamento da "Mi cuenta", avviso demo nel modulo, apartado
  dell'ordine nell'inventario). In locale gli ordini "di oggi" lasciati dai giri precedenti spingono
  quello nuovo alla seconda pagina, come i clienti: spostati indietro, ripassano.

Resta: il preventivo per email al cliente (V1_SCOPE riga 13).

**Floral Care, blocco 1 (fatto il 24/11, ADR-075):** la visione del founder ("l'offerta floral
care deve essere configurabile… pensala bene nel profondo") è diventata un piano in sette blocchi,
approvato e salvato in `docs/FLORAL_CARE_PLAN.md`. Il blocco 1:

- **Ajustes → Floral Care:**
  - tariffa per visita, cura per pianta secondo la misura, frequenze offerte, zona di servizio,
    aviso minimo, regole (cliente che non apre, pianta morta) e i termini scritti dalla fioreria;
  - un simulatore del canone con le tariffe salvate;
  - orari di visita per giorno con i posti; servizi, con la nostra lista più quelli del fiorista;
  - cargo per distanza.
- **Contratti (Floral Care nel menu):**
  - si crea dalla scheda del cliente: sede, frequenza e orari, primo giorno, servizi, dati
    pratici della sede;
  - si aggiungono le piante della diagnosi, anche a gruppi;
  - "Confirmar": il server calcola e salva il prezzo, poi agenda le visite dei prossimi 60 giorni;
  - dopo: cambio di calendario, servizi e dati, prezzo aggiornato, fine.
- **Agenda (nuova voce):** il giorno con le visite per orario (posti occupati) e i pedidos, il
  mese, le visite da riprogrammare, la pagina della visita ("Hecha", "No se pudo", sposta,
  cancella, assegna).
- **"Sí, avisé al cliente":** il server lo chiede su ogni cambio che tocca visite già fissate.
- **Capienza:** un solo percorso per prenotare. Con l'orario pieno la visita va in un altro
  orario della stessa settimana e mese, altrimenti resta "Por reprogramar". Due conferme insieme
  non superano mai la capienza (test).
- **Manutenzione:** allunga le visite e chiude i contratti finiti come lavoro senza utente
  (`JobScope`, registro con attore nullo e nome del lavoro). Un test vieta i `TenantContext` finti.

Verifiche locali:

- lint ✅ · format ✅ · typecheck ✅ · build ✅;
- test 933/933 ✅ (con l'eliminazione delle fiorerie dell'altra sessione): 43 nuovi, 18 di dominio,
  24 d'integrazione (isolamento fra fiorerie, due conferme insieme sulla capienza, lavori senza
  utente, cancellazione definitiva di una fioreria con contratti e visite) e 1 di convenzioni;
- E2E 97/97 ✅, con i 2 nuovi di Floral Care (offerta, orario, contratto con piante, conferma,
  visita nell'Agenda, spostamento con la casella; il banco vede ma non cambia); controllo a 320 px
  di tutte le pagine nuove (Ajustes → Floral Care sbordava di 3 px: corretto).

**Floral Care, blocco 2a (fatto il 24/11, ADR-078):** "ok vai col blocco 2" del founder, diviso in
due rilasci. Il founder ha deciso l'Agenda nella barra in basso al posto di Clientes e la visita
extra in un orario o a un'ora libera (per il 2b). Il 2a:

- **La visita dal telefono** (anche lo staff): "Empezar visita", poi servizi della checklist
  ("Hecho" / "No se hizo"), stato di ogni pianta con "Todas bien", foto una alla volta dalla
  fotocamera o dalla galleria (al massimo 20, un nuovo tentativo non crea doppioni), materiali che
  escono dall'inventario solo a "Terminar", nota per il cliente, avvisi per chi gestisce. "Terminar"
  chiede lo stato di ogni pianta e la conferma se manca giacenza; "No se pudo" con la nota.
- **Resoconto:** nella pagina della visita, per email al cliente (tabella d'uscita, "Reintentar" e
  nuovi tentativi della manutenzione; mai dalla fioreria demo) e con il link `/visita/<token>`
  (60 giorni, stampabile, con il logo), senza prezzi né materiali.
- **Avvisi del equipo:** reposición (anche automatica per una pianta morta), extra, altro; chi
  gestisce li segna "Atendido". L'Agenda li conta.
- **Foto cancellate** 30 giorni dopo la fine del contratto (la manutenzione, prima i file poi la
  riga; errore nel log dopo 7 giorni di ritardo), subito se tolte; anche con l'eliminazione di una
  fioreria.
- **Ruta del día con le visite:** scheda "Ruta" dell'Agenda con consegne e visite in un solo giro,
  per fascia e vicinanza (la stessa regola, ora nel dominio, ordina la ruta dei Pedidos).
- **Barra in basso:** Inicio, Pedidos, Cotizaciones, Agenda, Más (Clientes in "Más").
- **Cronologia del cliente:** le visite hechas e no realizadas.

Verifiche locali, dopo l'unione con staging (verifica in due passaggi, dati della fioreria):

- lint ✅ · format ✅ · typecheck ✅ · migrazioni = schema ✅ · build ✅;
- test 995/995 ✅: 38 nuovi del 2a, 16 di dominio (checklist, conteggio delle piante, data di
  cancellazione delle foto anche a cavallo di mese e anno, `careEmailsAllowed`, ordine della ruta,
  schemi) e 22 d'integrazione (avvio e passi, foto con doppioni e limite, due "Terminar" insieme =
  un registro d'inventario e un'email, email fallita e nuovi tentativi, link pubblico, permessi,
  isolamento A↔B, cancellazione delle foto con storage che fallisce, eliminazione di una fioreria);
- E2E 101/101 ✅, con il nuovo "la visita dal telefono" (staff su un telefono 360×740: Empezar,
  servizi, Todas bien e un Problema, foto, nota, Terminar; il link pubblico senza sessione con la
  foto; la proprietaria vede l'avviso e la visita nella Ruta). In locale il test dei 14 giorni
  della verifica in due passaggi vuole `DATABASE_URL` nell'ambiente, come in CI: da solo con la
  variabile è verde;
- controllo a 320 px delle pagine nuove (visita in tutti gli stati, ruta, avvisi, resoconto
  pubblico).

**Floral Care, blocco 2b (fatto il 24/11, ADR-078):** il resto del blocco 2.

- **Visita extra** dal contratto (chi gestisce): lavoro extra, reposición, installazione o ritiro di
  stagione, in un orario di visita (conta i posti) o a un'ora libera (scelta del founder: niente
  posti, i clienti non la scelgono). Costo dal server: tariffa per visita del contratto con il
  viaggio, "Sin costo" o "En la cotización". Si sposta anche a un'ora libera; il nuovo calendario
  la lascia, la fine del contratto la cancella; nell'Agenda ha l'etichetta "Extra".
- **Piante morte e altri avvisi:** si risolvono una volta sola. Una pianta morta: "Reposición sin
  costo" (apre il modulo della visita extra nel contratto), "En la próxima visita", "Cotizar", "No
  se repone"; gli altri: "Atendido" o "Cotizar". La regola della fioreria mette in evidenza la
  scelta suggerita.
- **Cotización dal contratto:** "Cotizar" crea la bozza legata al contratto, con il titolo nella
  lingua del mercato, e apre l'editor. Lo staff no.
- **Cambio di stagione:** piante "De temporada" fuori dal prezzo; la scheda del contratto guida
  cotización, piante, installazione e ritiro, e mostra le cotizaciones del contratto; alla fine del
  ritiro le piante di temporada si archiviano (casella attiva).
- I due dialoghi lunghi (visita extra, piante) ora scorrono dentro lo schermo (poi esteso a tutti
  nel blocco 3a).

Verifiche locali:

- lint ✅ · format ✅ · typecheck ✅ · migrazioni = schema ✅ · build ✅;
- test 1014/1014 ✅: 19 nuovi del 2b, 11 di dominio (moduli della visita extra e dello spostamento
  a un'ora libera, costo per tipo, scelte e suggerimento degli avvisi, casella di temporada) e 8
  d'integrazione (posti in un orario e no a un'ora libera, Agenda per ora, calendario nuovo e fine
  del contratto, cotización del contratto e permessi, piante morte risolte una volta sola, piante di
  temporada fuori dal prezzo e archiviate al ritiro, isolamento A↔B);
- E2E 102 ✅: il nuovo "visite extra e cambio di stagione" (visita extra a un'ora libera nella
  Agenda, pianta di temporada, cotización dal contratto con il titolo, ritiro "en la cotización").
  Nel giro completo 101/102: il test del 2a non trovava posto per l'orario casuale (uno uguale
  rimasto da un'esecuzione interrotta); l'aiutante ora salta gli orari esistenti e lo spec di
  Floral Care passa due volte di fila;
- controllo a 320 px di contratto, dialogo della visita extra, avvisi e Agenda (la riga di una
  visita extra nel contratto sbordava di 6 px: corretta).

**Floral Care, blocco 3a (fatto il 24/11, ADR-082):** "ok vai col blocco 3" del founder, con le
sue quattro decisioni del 24/11 ("Días para pagar" della fioreria, 10 di default; il cliente che
non apre paga la visita e il recupero è gratis; un solo pagamento sull'estado de cuenta per tutte
le sedi; lo staff segna gli incassi "por registrar"). Diviso in 3a (questo) e 3b.

- **Cargo del mese** (`CAR-0001`): nasce alla conferma per il mese in corso, con le visite che
  restano, e poi ogni mese dal lavoro giornaliero (prima degli altri lavori di Floral Care, con il
  suo tetto di tempo; un contratto rimasto indietro recupera un mese alla volta). Non cambia più:
  crediti (visite tolte dalla fioreria, "No pudimos ir", visite cobrate che diventano "Por
  reprogramar"), debiti (visite dovute mai cobrate), visite extra fatte e servizi "una sola vez"
  fatti vanno sul cargo del mese dopo. Prezzo copiato in ogni cargo: un cambio di prezzo emette
  prima il mese in corso al prezzo vecchio. Con il contratto attivo un cargo non va sotto zero (il
  saldo a favore passa al cargo dopo); il cargo dopo la fine può restare a favore del cliente e si
  chiude con "Registrar devolución".
- **Pagamenti:** su un cargo o sull'estado de cuenta (distribuito sui cargos più vecchi), "Anular"
  con lo storno (una volta sola), devolución; chiave del modulo contro il doppio invio; il cliente
  nelle chiavi esterne delle distribuzioni.
- **Pagine:** Floral Care → Cobros (por cobrar, vencidos, pagados, a favor; mese, ricerca, totali);
  pagina del cargo con le righe, i pagamenti e la stampa (intestazione e lingua del mercato,
  "Precios finales, sin impuestos"); estado de cuenta del cliente (tutte le sedi, stampabile); card
  "Cargos" e "Reglas del contrato" nel contratto; "Vencido" negli elenchi; riquadro nel pannello;
  cargos e pagamenti nella cronologia del cliente; "Días para pagar" nelle impostazioni; la causa in
  "No se pudo". I soldi li vede solo chi ha `subscriptions:payments` (PROPOSTO).
- **Regole copiate nel contratto** alla conferma (cliente che non apre, piante morte); i contratti
  già confermati hanno preso quelle di oggi con la migrazione.
- Il dialogo condiviso ora scorre da solo negli schermi bassi (chiusa la nota del 2b).
- **Unione con staging:** nel frattempo l'altra linea di lavoro ha portato su staging l'esportazione
  dei dati (ADR-079), i Reportes (ADR-080) e il catalogo completo (ADR-081), quindi l'ADR dei
  cargos è diventato ADR-082. Lo ZIP dell'esportazione ora contiene anche cargos, loro righe e
  pagamenti di Floral Care.

Verifiche locali:

- lint ✅ · format ✅ · typecheck ✅ · migrazioni = schema ✅ · build ✅;
- test 1056/1056 ✅: 23 nuovi di dominio (visita dovuta, mesi da emettere, righe del mese con
  proporzione, spostamenti, "Por reprogramar", crediti e debiti, extra e "una sola vez", cargo
  finale, scadenza, stati, distribuzione, moduli) e 18 d'integrazione (cargo alla conferma, lavoro
  idempotente e senza utente, mesi saltati, crediti del mese dopo, extra e servizi una volta, cambio
  di calendario, cargo finale e devolución, cambio di prezzo, pagamenti parziali e oltre il saldo,
  storno una volta anche in parallelo, due pagamenti insieme, chiave del modulo, estado de cuenta
  su due sedi, permessi, isolamento A↔B con evento, FK sul cliente, emissione insieme a
  "Terminar", spostamento e cambio di fascia, vencidos nel pannello e negli elenchi);
- E2E: esecuzione completa 94/103. I 9 falliti (ordini, cotizaciones, link pubblici) cercavano
  "Hotel Casa Fuentes" fra i primi 20 clienti dell'elenco, ma il DB locale, dopo molte esecuzioni,
  ne aveva 186. Ora quei test cercano il cliente per nome (`e2e/support/customers.ts`). Gli 8 file
  rilanciati: 28/28 ✅; cotizaciones e link pubblici ripetuti 3 volte: 24/24 ✅. Floral Care 5/5 ✅,
  compreso il nuovo "cargos y pagos";
- dopo l'unione con staging (reports ed esportazione): lint ✅ · format ✅ · typecheck ✅ · test
  1074/1074 ✅ (nello ZIP anche cargos, righe e pagamenti) · build ✅ · E2E 107/107 ✅; dopo quella
  del catalogo completo: lint ✅ · format ✅ · typecheck ✅ · test 1103/1103 ✅, E2E nella CI;
- controllo a 320 px di pannello, Cobros, cargo, dialogo del pagamento, estado de cuenta, contratto,
  elenco e impostazioni: nessuno sbordo.

**Floral Care, blocco 3b (fatto il 24/11, ADR-082):** "vai col 3b" del founder, con le sue
decisioni del 24/11 (il cliente che non apre paga la visita e il recupero è gratis; lo staff segna
gli incassi "por registrar").

- **"Cobré en la visita":** chi fa la visita (in corso o fatta) segna importo, forma e nota. Resta
  "Por registrar": uno alla volta per visita, senza toccare i cargos, visibile in Cobros, nel
  pannello e nell'estado de cuenta (fuori dal saldo). Chi gestisce lo conferma, anche per meno
  (sui cargos più vecchi del cliente), o lo rifiuta con il motivo, che lo staff vede nella visita.
- **"Por recuperar":** la visita "No se pudo" per il cliente, con «Se agenda otra visita», resta
  cobrada e si recupera con una visita extra "Sin costo" legata ("Agendar recuperación" nella
  visita; "Recuperada el …" e "Recuperación de la visita del …"); l'Agenda le conta e le elenca.
- **"Ajuste para el próximo cargo":** a favore o a carico del cliente, con il motivo; entra una volta
  nel cargo dopo come "Ajuste: motivo"; prima si può togliere.
- Migrazione M5; i test E2E del catalogo cercano il cliente del seed per nome.

Verifiche locali:

- lint ✅ · format ✅ · typecheck ✅ · migrazioni = schema ✅;
- test 1116/1116 ✅: 4 nuovi di dominio (ajustes nel cargo e saldo che passa avanti, regola "Por
  recuperar", moduli) e 9 d'integrazione (incasso alla visita una volta per visita e per modulo,
  conferma per meno sui cargos più vecchi e mai di più, due conferme insieme, rifiuto con il motivo,
  isolamento A↔B con evento, ajustes nel cargo dopo e tolti prima, permessi e contratto chiuso,
  recupero gratis una volta e mai cobrato, niente recupero con «Cuenta como hecha» o se la fioreria
  non è andata);
- build ✅ · E2E: esecuzione completa 110/111. Il fallito (blocco 1) cercava il messaggio «Tarifas
  guardadas», che è anche nella descrizione del simulatore («…con tus tarifas guardadas»): ora lo
  cerca esatto. Floral Care rilanciato 6/6 ✅, compreso il nuovo «cobro en la visita y ajustes»
  (lo staff segna dal telefono, la proprietaria conferma per meno, un ajuste si aggiunge e si
  toglie);
- controllo a 320 px di visita (staff, prima e dopo la conferma), dialoghi dell'incasso, della
  conferma e dell'ajuste, Cobros con "Por registrar", contratto con gli ajustes e "Visitas por
  recuperar": nessuno sbordo.

**Floral Care, le risposte del founder dopo il 3b (fatto il 24/11, ADR-082):** i soldi li vedono
solo proprietario e gerente; un incasso confermato senza cargos resta "por registrar"; e due modifiche.

- **Cancelación del cliente con orario limite:** in Ajustes → Floral Care "Si el cliente cancela
  con menos de [12] horas" (0 = mai), copiato nel contratto alla conferma e mostrato fra le regole
  del contratto. Cancellando "La pidió el cliente" la finestra dice se si paga ("no se cobra si
  avisa antes del …" oppure "se cobra") e, se è tardi, offre "No cobrar esta vez" (PROPOSTO). In
  tempo: credito "el cliente avisó a tiempo" nel cargo dopo. La visita ricorda "se cobra" o "no se
  cobra". Migrazione con il nuovo motivo di credito e i contratti già confermati a 12 ore.
- **Reportes con i soldi veri:** la card "Floral Care" del periodo (cargos, cobrado, quanto manca,
  vencido di oggi con il link a Cobros) al posto della stima; solo per chi gestisce i soldi.

Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · migrazioni = schema ✅ · test 1124/1124 ✅
(nuovi: regola dell'orario limite nel fuso della fioreria, 0 ore e visita senza ora, credito con il
suo motivo, campo delle impostazioni; integrazione: cancellazione tardiva pagata, in tempo con il
credito, "No cobrar esta vez" con il registro, Reportes con cargos, cobrado, vencido e una
fioreria vuota) · build ✅ · E2E Floral Care e Reportes 11/11 ✅ (nuovi controlli: regola nel
contratto, cancellazione in tempo "no se cobra", card dei Reportes) · controllo a 320 px di
Reportes, impostazioni, contratto e finestra della cancellazione: nessuno sbordo.

**Floral Care, blocco 4 (fatto il 24/11, ADR-083):** "passa al blocco 4" del founder.

- **Agenda → Bloqueos:** "Bloquear días" (dal–al, tutto il giorno o un orario, un nome) con la
  scelta per le visite già fissate: «Moverlas a otro día» (il giorno libero più vicino dello
  stesso mese, da domani; senza posto "Por reprogramar") o «Cancelarlas sin cobrar» (come tolte
  dalla fioreria: credito nel cargo dopo se erano già cobrate).
- **Anteprima:** "Ver visitas afectadas" elenca i clienti toccati, contratto per contratto, con la
  data nuova e chi non ha l'email. "Guardar bloqueo" vuole "Sí, avisé al cliente" e rifà lo stesso
  piano: se nel frattempo è cambiato qualcosa chiede di rivedere.
- **Email facoltativa:** una per contratto, nella lingua del mercato, dalla coda delle email di
  Floral Care (il lavoro giornaliero riprova); "Enviar aviso" e "Reintentar" nella pagina del blocco.
- **Nessuna prenotazione nei giorni bloccati** (generazione, spostamenti, visite extra); le visite
  che nascono dopo seguono la scelta del blocco. "Quitar bloqueo" libera i giorni.
- **Giorni di punta proposti** (Messico: 14 feb, 10 mayo, 1–2 nov, 12 dic) con "Bloquear";
  "Alguien no puede ir" passa le visite di una persona a un'altra senza avviso.
- **Agenda:** riquadro del giorno bloccato, orario segnato, giorni bloccati nel mese. Esportazione:
  `floral_care_bloqueos.csv`. Migrazione `care_blocks`.

Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · migrazioni = schema ✅ · test 1149/1149 ✅
(nuovi: 13 di dominio su modulo, giorni toccati, posto nel mese, impronta e giorni di punta; 12
d'integrazione su «Mover» con l'avviso e l'email, giorni chiusi a spostamenti e visite extra,
"Quitar", «Cancelar» con il credito, visite generate dopo, impronta cambiata, date, permessi,
isolamento A↔B con evento, blocco e spostamento insieme, "Enviar aviso", cambio di persona) · build
✅ · E2E Floral Care 10/10 ✅ con il nuovo «días bloqueados» · controllo a 320 px di Bloqueos,
anteprima, pagina del blocco e mese: nessuno sbordo (la barra delle schede dell'Agenda scorre).
Il test di concorrenza nella suite completa ha trovato uno stallo possibile (le righe nuove puntano
ai contratti): ora il blocco tiene prima i contratti toccati, poi le fasce, poi le visite.
E2E completo in locale 111/112: l'unico fallito era il test dei sostituti del catalogo (ADR-081),
solo sul database locale già usato. A parità di specie e prezzo i sostituti si ordinano per nome, e
le rose di prova delle esecuzioni precedenti (stesso prezzo) riempivano i 4 posti proposti. Ora il
test usa un prezzo diverso a ogni esecuzione: 6/6 due volte di seguito sullo stesso database. CI
verde su `59f8701` (run 218, E2E compreso) e rilascio su staging.

**Floral Care, blocco 5a (fatto il 25/11, ADR-084):** "ok vai col blocco 5" del founder, con le
sue risposte del 24/11: il contratto finito resta visibile 30 giorni in sola lettura, la fioreria
sceglie in ogni invito se la persona vede prezzi e cobros, i messaggi (5b) li legge tutta la
squadra, al cliente al massimo un'email al giorno (5b).

- **Invito:** card «Acceso del cliente» nella pagina del contratto (proprietario e gerente): email,
  «Solo este contrato» o «Todos sus contratos», «Puede ver precios y cobros». Link firmato di 7
  giorni sempre da copiare o mandare per WhatsApp; l'email solo da una fioreria LIVE. «Reenviar»,
  «Revocar», «Quitar acceso»; la riga «Mi Floral Care» nella scheda del cliente.
- **Accettazione:** `/cuenta/floral-care/invitacion/[token]`, anche senza sessione (login,
  registrazione e Google tornano al link); solo con la stessa email; apre il conto cliente.
- **Mi Floral Care** (`/cuenta/floral-care`): i contratti fra tutte le fiorerie, la pagina del
  contratto (cosa comprende, regole, visite, resoconti con foto, piante, contatti e termini),
  cargos con le righe solo se la fioreria lo sceglie. Contratto finito: sola lettura fino alla
  cancellazione delle foto.
- **«Cambiar fecha»:** nello stesso mese, fra le fasce libere, dopo il preavviso del contratto
  (`minNoticeHours`, ora copiato alla conferma). La fioreria riceve un'email e vede «Cambiada por
  el cliente» nell'Agenda e nella visita.
- **Sicurezza:** modalità portale nel database, chiusa di default (`withPortalContext`,
  `app_portal_enter`, policy `portal_read` su 13 tabelle, `portal_write_guard`); dal portale
  sempre 404. Revoche a mano, con il cliente archiviato e dal lavoro giornaliero 30 giorni dopo la
  fine.
- **Dati:** migrazione `care_portal`; `floral_care_accesos.csv` nell'export della fioreria; gli
  accessi in «Descargar mis datos»; eliminando il conto l'accesso sparisce. Bozza dell'aviso de
  privacidad e domanda 19 per l'avvocato in `docs/legal/`.

Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · migrazioni = schema ✅ · `pnpm audit` ✅ ·
test 1180/1180 ✅ (nuovi: 10 di dominio su invito, stato, confine dei 30 giorni nell'ora della
fioreria, termine per cambiare anche con l'ora legale, stesso mese; 5 RLS su inventario delle
policy del portale, nessun accesso, solo le righe ammesse, nessuna scrittura né GUC che passa,
fioreria del contesto di scrittura; 15 d'integrazione su inviti, accettazione, visibilità e
isolamento A↔B, soldi nascosti anche nel database, resoconto e foto, regole di «Cambiar fecha»,
concorrenza, revoche, sola lettura e chiusura dal lavoro, fioreria cancellata, dati della persona),
poi il portale 16/16 ✅ con l'export della fioreria e il blocco creato mentre il cliente sceglie la
fascia · build ✅ · E2E del portale ✅ (invito, registrazione dal link con la verifica dell'email,
accettazione, «Cambiar fecha», segno nell'Agenda, «Quitar acceso» → 404, link scaduto, conto
sbagliato) · controllo a 320 px di invito, contratto, «Cambiar fecha» e card della fioreria: nessuno
sbordo.
E2E completo in locale 113/113. La CI 223 su `bbb753e` era rossa solo per `legal-content.test.ts`:
la bozza dell'aviso con Mi Floral Care non era stata copiata nella pagina `/privacidad`
(`legal:sync`). Corretto in `5391ba4`; test 1181/1181 in locale; CI verde su `5391ba4` (run 224,
E2E compreso) e rilascio su staging (merge `61764cb`).

**Floral Care, blocco 5b (fatto il 25/11, ADR-084):** "ok vai col 5b" del founder dopo il rilascio
del 5a. Messaggi fra cliente e fioreria, con le decisioni del 24/11 (li legge e risponde tutta la
squadra; al cliente al massimo un'email al giorno per contratto).

- **Fioreria:** card «Mensajes» nella pagina del contratto (gli ultimi 30, «Ver mensajes
  anteriores», il modulo con una foto, l'avviso se nessuno del cliente ha accesso, «Quitar foto»
  per chi gestisce); scheda «Mensajes (N)» accanto a Contratos e Cobros, per tutti i ruoli
  (permesso nuovo `care:messages`), con i fili e prima quelli da leggere; riquadro «Mensajes sin
  leer» in cima al pannello. Aprire il filo lo segna letto per tutta la squadra.
- **Cliente:** sezione «Mensajes con …» nella pagina del contratto di Mi Floral Care, dopo le
  prossime visite; «Nuevos» dopo l'ultima lettura; i nuovi nell'elenco e nella card di «Mi
  cuenta»; a contratto finito si legge e basta. Massimo 30 messaggi al giorno per persona e
  contratto.
- **Avvisi:** al cliente un'email al giorno per contratto quando la fioreria scrive (solo LIVE,
  solo a chi ha accesso, senza il testo); a proprietari e gerenti un riassunto giornaliero dei non
  letti, solo con novità, fino a 3 tentativi, una volta al giorno anche con più giri della
  manutenzione.
- **Database:** due migrazioni (`care_messages_enum`, `care_messages`): `CareMessage`,
  `CarePortalRead`, `CareMessageDigest` con RLS; la foto del messaggio in `CarePhoto`; dal portale
  le policy `portal_insert` (solo i propri messaggi e le loro foto, sul contratto aperto) e la
  DEFINER `app_portal_mark_read()`; nessun UPDATE né DELETE dal portale.
- **Dati:** `floral_care_mensajes.csv` nell'export della fioreria; i messaggi in «Descargar mis
  datos»; eliminando il conto i messaggi restano alla fioreria con «Cuenta eliminada»; le foto dei
  messaggi si cancellano con quelle delle visite. Bozza dell'aviso de privacidad e domanda 19
  aggiornate (`legal:sync` fatto).

Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · migrazioni = schema ✅ · `pnpm audit` ✅ ·
test 1200/1200 ✅ (nuovi: 5 di dominio su schema, limiti, pagine del filo, codici e il permesso per
tutti i ruoli; 2 RLS: dal portale solo i propri messaggi CUSTOMER con la loro foto sul contratto
aperto, mai SHOP, a nome di un altro o su un altro contratto, nessun UPDATE né DELETE, il segno di
lettura solo per sé, niente più messaggi a contratto finito, più l'inventario delle policy; 10
d'integrazione: tutti e due scrivono (staff compreso), letti e nuovi dai due lati, doppio invio,
tetto al giorno, foto vista e tolta, isolamento A↔B con la sonda, contratto finito, avviso al
cliente uno al giorno e solo con accesso e LIVE, nuovo tentativo dal lavoro, riassunto una volta
al giorno solo con novità e ritentato, CSV, dati della persona, conto eliminato, cancellazione
delle foto a fine contratto; 1 dei percorsi) · build ✅ · E2E dei messaggi e del portale ✅ (la
persona scrive con una foto, la proprietaria vede il non letto nel pannello e in «Mensajes (1)»,
risponde, la foto solo dalla route privata e 404 per chi non è della fioreria, lo staff vede il
filo letto senza «Cobros» né «Quitar foto», la persona vede la risposta come nuova e poi letta,
«Quitar foto» lascia il testo) · controllo a 320 px del filo nel portale, dell'elenco «Mensajes» e
della card della fioreria: nessuno sbordo.
E2E completo in locale 114/114. CI verde su `ad9b1d0` (run 230, E2E compreso) e rilascio su
staging (merge `4b0c3d6`).

**Floral Care, blocco 6a (25/11, ADR-085):** "ok vai col blocco 6"
del founder, con le decisioni del 25/11 (solo foto libere per la prova; Opus 5.5, Sonnet 5.5 e Haiku
5.5 con un tetto di 15 USD; consultas del fiorista pagate da Gardelia, al massimo 20 al giorno per
fioreria dentro un budget mensile; per i clienti 0–10 incluse al mese per contratto, poi a
pagamento).

- **Dati:** 19 piante d'interno nuove (91 specie, 36 in vaso); `CanonicalFlower.care` con luce,
  acqua, umidità e tossicità per cani e gatti dall'ASPCA (`reviewed: false`); colonne di cura nel
  foglio di revisione. DA VALIDARE da un fiorista.
- **Database:** migrazioni `plant_assistant` e `plant_assistant_purge`: `AssistantCase`,
  `AssistantAnswer`, `AssistantCall` (solo inserimenti, RLS, FK composite, CHECK), la DEFINER
  `app_assistant_spend_since` per il budget e i casi nella cancellazione delle foto.
- **Motore:** `ClaudePlantAssistant` (`@anthropic-ai/sdk` 1.14.0 fissato: output strutturato,
  effort basso, sistema in cache, fallback lato server, costo dai token veri) e
  `SimulatedPlantAssistant` (solo locale); configurazione `ASSISTANT_PROVIDER`,
  `ANTHROPIC_API_KEY`, `ASSISTANT_MODEL`, `ASSISTANT_MONTHLY_BUDGET_USD` (Opus 5.5 e 20 USD finché
  il founder non sceglie).
- **Servizi:** permesso `care:assistant` per tutti i ruoli; tetto del giorno (20 risposte e 40 foto
  per fioreria) e budget del mese controllati prima della chiamata, fatta fuori dalle transazioni;
  errori e rifiuti registrati col costo ma non contati; registro `care.assistant_answered` senza
  testi.
- **Interfaccia:** pagina `subscriptions/[id]/assistant` (foto ridotta nel browser → specie
  candidate con la scheda per prima, «Otra», «No sé» → domanda → risposta con i passi, cura e
  avviso per cani e gatti dai nostri dati, avviso dell'IA; «Otra pregunta» fino a 3 per foto;
  contatore del giorno); card nel contratto, icona su ogni pianta, «Preguntar al asistente» sulle
  piante con un problema nella visita; niente link senza assistente configurato.
- **Legale:** Anthropic fra i fornitori dell'aviso de privacidad e la clausola dell'assistente nei
  termini (bozze, `legal:sync` fatto).
- **Prova pagata:** script `packages/core/scripts/assistant-benchmark.ts` pronto (tetto 15 USD con
  riserva per il giudice, piante fuori dalla lista, domande per foto). Le foto arrivano da Commons
  con `thumb.php` a 960 px (le miniature di `upload.wikimedia.org` rispondono 400/429 se non sono
  in cache, `thumb.wikimedia.org` non è raggiungibile), lentamente per i 429 dell'IP condiviso.
  **Manca la chiave di Anthropic:** il modulo sicuro non accetta gli host di Anthropic; serve la
  variabile `ANTHROPIC_API_KEY` dell'environment (letta da una sessione nuova o dopo un riavvio).

Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · migrazioni = schema ✅ · test 1229/1229 ✅
(dominio: schemi, costi con e senza cache e con il fallback, prompt, pulizia delle risposte,
permesso; DB: dati di cura validi; adattatore con l'SDK finto: forma della richiesta, costo,
rifiuti ed errori; integrazione: caso e risposta, specie fuori dalle candidate, cura e tossicità
nostre, tetto del giorno, budget finito, errore non contato, staff ammesso, isolamento A↔B con la
sonda, foto del contratto del percorso, cancellazione a fine contratto + 30 giorni) · build ✅ ·
E2E dell'assistente ✅ (dalla pianta del contratto: foto → candidate → «Otra» → risposta con la
tossicità ASPCA → «Otra pregunta», contatore, card del contratto) · controllo a 320 px del caso e
del contratto: nessuno sbordo.

E2E completo in locale 115/115. CI verde su `0acc4cd` (run 239, E2E compreso) e rilascio su
staging con il via libera del founder (merge `cbdfa5c`): l'assistente resta spento finché su Vercel
non ci sono `ASSISTANT_PROVIDER=anthropic`, `ANTHROPIC_API_KEY` e `ASSISTANT_MODEL`.

Prova pagata: la lancia il founder sul suo computer (25/11), con 6,56 USD di credito: script
`assistant:photos` per le foto (Commons, `thumb.php` a 960 px) e `assistant:benchmark` con tetto
predefinito 5 USD, giudice a effort medio e stop subito se la chiave o il credito non vanno.

Prova fatta dal founder (3,94 USD, `docs/AI_BENCHMARK.md`) e sue decisioni del 25/11 pomeriggio:
l'assistente è per i clienti della fioreria, con crediti che la fioreria compra da Gardelia; mix
dei modelli (foto e problemi Opus 5.5, cura Haiku 5.5); budget di piattaforma 2 USD fino a
dicembre, poi 10; niente 6c.

**Floral Care, blocco 6b (25/11, ADR-085): l'Asistente de plantas per i clienti, con i crediti
della fioreria.**

- **Dominio:** regole dei crediti (saldi calcolati, 1–500 per volta, riserva di 2 minuti), tipo di
  domanda «Cómo cuidarla» / «Tiene un problema» che sceglie il modello (`assistantAnswerModel`),
  proposta dalla foto (`assistantDefaultKind`), tetto di 10 foto e 10 risposte al giorno per
  contratto, prompt v2 (luce bassa corretta, «tú», ~70 parole e 4 passi, piante in terra, la riga
  del tipo); `care:assistant` solo a proprietario e gerente.
- **Database:** migrazioni `assistant_credits_enum` e `assistant_credits`:
  `AssistantCreditAllocation` (dati e resi, solo inserimenti) e `AssistantCreditHold` con RLS;
  `portal_read`/`portal_insert` sui propri casi, risposte e chiamate; DEFINER
  `app_portal_assistant_credits(since)`, `_reserve` (sotto lock del contratto, mai sotto zero),
  `_release`; `app_buyer_assistant_answers()` per «Descargar mis datos».
- **Core:** crediti della fioreria (`getAssistantCreditsPanel`, `getContractAssistantCredits`,
  `giveAssistantCredits` in fila con un lock per fioreria); servizi del portale
  (`my-plant-assistant.ts`: foto, risposta con riserva e resa, caso e foto della persona,
  «Enviar a la florería» e «Pedir (más) consultas» con `postMyCareMessage` e una chiave d'invio
  calcolata); ritorno dei crediti non usati a fine contratto (a mano e dal lavoro giornaliero);
  operazione di piattaforma `grant-ai-credits --feature plant-assistant` (workflow:
  `grant-assistant-credits`); due modelli dalla configurazione (`ASSISTANT_CARE_MODEL`).
- **Interfaccia:** card «Asistente de plantas» nel contratto (dati, usati, rimasti, «Dar
  créditos», avviso senza accesso al portale) e in Ajustes → Floral Care (comprati, dati,
  disponibili, «Comprar créditos por WhatsApp», nessun prezzo nel codice); in Mi Floral Care la
  sezione del contratto e la pagina `/cuenta/floral-care/[id]/asistente`; tolta la consulta del
  fiorista del 6a. Testi nelle tre lingue; crediti di prova nel seed della fioreria demo.
- **Legale (bozze):** aviso (foto e domande dei clienti, chi vede cosa), termini della fioreria
  (crediti, rivendita a suo carico, ritorno a fine servizio), termini per chi compra (risposte
  orientative), domande per l'avvocato; `legal:sync` fatto.

Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · migrazioni = schema ✅ · test 1236/1236 ✅
(dominio: crediti, tipo e modello, prompt v2; RLS: solo i propri casi e risposte, crediti solo con
le funzioni, due riserve insieme sull'ultimo credito; integrazione: «Dar créditos» fino al saldo e
in fila, staff escluso, isolamento A↔B con la sonda, foto → risposta con il modello giusto, 1
credito solo se riesce, gara sull'ultimo credito, solo i propri casi, tetto del giorno per
contratto, rifiuti e budget senza crediti usati, «Enviar a la florería» una volta, «Pedir más
consultas» una volta al giorno, dati della persona, crediti resi a fine contratto a mano e dal
lavoro, foto cancellate dopo 30 giorni) · build ✅ · E2E completo 115/115 ✅ (dall'Ajustes ai
crediti dati, alla consulta del cliente, a «Enviar a la florería» e alla card della fioreria) ·
controllo a 320 px di Ajustes, del caso, del contratto del cliente e della card: nessuno sbordo.

CI verde su `a169c06` (run 245, E2E compreso) e rilascio su staging con il via libera del founder
(merge `5142e81`, CI run 246 verde): l'assistente resta spento finché su Vercel non ci sono le sue
variabili.

**Floral Care, «Nuevo contrato» senza giri a vuoto (25/11 sera):** il founder non riusciva ad aprire
un contratto su staging: «Nuevo contrato» dell'elenco portava a Clientes, il riquadro Floral Care
della scheda del cliente è in basso e, senza tarifas o horarios, il modulo rimandava ad Ajustes →
Floral Care, che sembrava la pagina di partenza. Ora «Nuevo contrato» apre «¿Para qué cliente es?»
(ricerca ed elenco dei clienti attivi, come per una cotización, più «Registrar cliente»); finché
l'offerta non è pronta, l'elenco dei contratti, la scelta del cliente e il modulo mostrano «Antes
del primer contrato» con i due passi (tarifas, almeno un horario), fatti o da fare, e il link ad
Ajustes (`getCareSetupStatus`, `CareSetupChecklist`). Nessun cambio al database. Test del servizio
nel test dell'offerta, percorso in `routes.test.ts`, E2E `floral-care-new-contract.spec.ts` (le due
strade, controllo a 320 px). Verifiche locali: lint ✅ · format ✅ · typecheck ✅ · test 1236/1236 ✅ ·
build ✅ · E2E completo 117/117 ✅. Poi i testi della lista allineati alle Impostazioni (`d8a3eb9`: in
italiano «fascia di visita»; la frase in cima non dice più che mancano tutti e due i passi): CI verde
su `d8a3eb9` (run 249, E2E compreso). **Su staging** con il via libera del founder (25/11): merge
`fd10bce`, CI run 250 ✅, nessuna migrazione. Il founder usa l'app in italiano: nei messaggi al
founder pagine e pulsanti si chiamano con i testi it-IT (`CLAUDE.md` §2).

**Floral Care, feedback del founder sul modulo del contratto (25/11 sera), rilascio 1 di 3:**

- **«Usa i dati del cliente»** nella sede del contratto (nuovo, bozza, dialogo dei dettagli):
  persona e telefono del destinatario dell'indirizzo scelto o del cliente (`careSiteContact`),
  campi bloccati mentre è acceso, aggiornati cambiando indirizzo, scrivibili a interruttore
  spento; acceso di default nel contratto nuovo, nella bozza solo se i dati salvati sono quelli
  del cliente (`careSiteContactMatches`). Il server non cambia.
- **Servizi in tre lingue:** `CareService.translations` e la copia sul contratto
  (`CustomerSubscriptionService.translations`), con CHECK (oggetto, sole lingue note, testi);
  migrazione `care_service_translations` con le traduzioni dei servizi predefiniti già creati
  (solo fiorerie MX e solo se non rinominati) e delle loro copie. I servizi della nostra lista
  hanno i nomi nelle tre lingue (`CARE_SERVICE_PRESETS.names`); il dialogo del servizio chiede il
  nome principale (lingua del mercato, lo leggono i clienti) e le traduzioni facoltative.
  Impostazioni, modulo e pagina del contratto, lista della visita e Mi Floral Care mostrano la
  lingua di chi guarda; rapporto pubblico, email, addebiti ed esportazioni restano nella lingua
  del mercato (ADR-042).
- **Test:** dominio (nomi nelle tre lingue, scelta della traduzione, JSON dal database, modulo,
  contatto della sede); integrazione (Impostazioni in italiano, servizio con traduzione, copia sul
  contratto che segue la traduzione, Mi Floral Care con le traduzioni); E2E
  `floral-care-contract-details.spec.ts` (interruttore con due indirizzi e bozza; servizi in
  italiano con un servizio nuovo tradotto; controllo a 320 px). Backfill e CHECK provati anche a
  mano sul database di sviluppo.
- **Su staging** con il via libera del founder (approvazione del piano, 25/11): merge `f475b61`
  (CI run 254 verde); la migrazione delle traduzioni parte con il deploy.
- **Rilasci 2 e 3** (assistente fra i servizi, date scelte a mano): fermati il 25/11 sera ed entrati
  nel blocco M6 del marketplace qui sotto. Il founder: l'assistente ha un prezzo al mese deciso dal
  fiorista (Gardelia lo vende al fiorista come add-on).

**Marketplace completo: il giro di chi compra e di chi vende (25/11 notte, D-30, ADR-086):** il
founder vuole che il cliente faccia tutto nell'app (ramos e fiori, il suo ramo, i servizi della
fioreria, Floral Care prenotato) e il fiorista gestisca tutto nell'app, senza WhatsApp né email
avanti e indietro. Studio in `docs/MARKETPLACE_FLOWS.md`, fatto leggendo pagina per pagina il codice
di chi compra e del fiorista (oggi, manca, proposta per ogni passo). Decisioni: prezzo di Floral
Care dalle piante dichiarate, pagamento diretto (D-26), servizi predefiniti Floral Care, Eventi e
matrimoni, Decorazione di locali, Fiori ogni settimana più quelli del fiorista, «Disegna il tuo
ramo» dopo servizi e Floral Care. Blocchi in ordine: M0 correzioni, M1 vetrina, M3 ordine tutto
nell'app, M5 servizi e richieste, M6 Floral Care prenotabile, M2 opzioni ed extra, M9 Disegna il tuo
ramo, M4 calendario e capienza, M8 clienti, marketing e report, M7 Fiori ogni settimana.

**M0, correzioni subito (25/11 notte, fatto sul ramo di lavoro):**

- **Cliente:** il telefono dell'ordine online arriva sul cliente della fioreria che non ne aveva uno
  (mai sovrascritto; `customerPhoneAdded` nel registro); nel pannello «Da accettare» la riga
  «Cliente:» con telefono ed email cliccabili; canale `online_store` («Negozio online») fra quelli
  del cliente, così il modulo della scheda non lo cancella.
- **Accettare:** a domicilio con la consegna a 0 si accetta solo dalla finestra «Consegna gratis?»
  (`onlineOrderNeedsFreeDeliveryConfirmation`, `order_free_delivery_unconfirmed`, `freeDelivery`
  nel registro).
- **Chi compra:** errore `checkout_item_unavailable` più `checkout_item_gone` sulla riga del
  prodotto (`qty.<id>`), al posto di «no se puede cotizar»; pagina «Este producto ya no está
  disponible» per un prodotto tolto; link di stato fino a 30 giorni dopo la consegna
  (`orderLinkExpiry`), anche nella conferma degli ordini del banco, e allungato quando la consegna
  si sposta (`extendOrderPublicLinkTx`).
- **Testi** nelle tre lingue: home, Impostazioni → Negozio online con gli ordini accesi, pannello
  «Da accettare», finestra della consegna gratis, errori, prodotto tolto, canale.
- **Test:** dominio (`public-link.test.ts` nuovo, `marketplace-order`, `customer`); integrazione
  (`marketplace-orders.test.ts`: telefono, canale, link, consegna a 0, errore per riga); E2E
  `marketplace-orders.spec.ts` (riga del cliente, finestra a 320 px, ramo tolto mentre si ordina,
  prodotto che non c'è più). In locale 1254 test ed E2E 119/119. Gli helper `addSlot` degli E2E di
  Floral Care guardano solo gli orari attivi (`care-slots-active`): su un database locale usato a
  lungo gli archiviati non bloccano più la scelta di un orario libero.
- **Su staging** con il via libera del founder (approvazione del piano di M1, 25/11): merge
  `74e47d7` (CI run 258 verde); nessuna migrazione.
- **Prossimo:** M1 «Vetrina che vende», piano approvato il 25/11 (due rilasci: M1-1 «Vetrina e
  prodotto», M1-2 «Strumenti e visibilità»).

**M1-1 «Vetrina e prodotto» (25/11 notte, ADR-087, fatto sul ramo di lavoro):**

- **Dominio:** `storefront.ts` (schede, ricerca senza accenti, ordini, pagine da 24, «Destacados»,
  `firstOrderableDate`, riassunto del costo, carrello nel cookie, ordine delle foto);
  `STORE_LIMITS` con 500 prodotti online, 8 in evidenza, politiche fino a 1000 caratteri.
- **Database:** migrazione `storefront` (`CatalogItem.featuredAt` con CHECK e indice parziale; tre
  politiche su `OnlineStore` con CHECK). Nessuna tabella nuova: valgono le RLS che ci sono.
- **Core:** `getPublicStore` (testata con primo giorno, costo, politiche), `getPublicStorefront`
  (pagina e carrello ai prezzi di oggi), `getPublicStoreItem` (cura delle piante, carrello),
  `getCheckoutForm` con il carrello riconciliato e senza il tetto di 120; strumenti del fiorista
  in `storefront-tools.ts` (`setCatalogItemFeatured`, `moveCatalogItemPhoto`,
  `updateStorePolicies`, `listFeaturedItems`, limite dei 500); evidenza tolta in ogni uscita dal
  negozio.
- **Web:** vetrina, prodotto (galleria, riquadro d'ordine), barra «Tu pedido», modulo d'ordine
  (carrello in cima, avviso dei prodotti tolti, riepilogo completo, carrello svuotato dopo
  l'invio), stella nel Catalogo, copertina e frecce nelle foto, schede «Politiche del negozio» e
  «In evidenza»; titolo della vetrina corretto; testi nelle tre lingue; aviso de privacidad §7
  con il cookie del carrello (bozza).
- **Test:** dominio (`storefront.test.ts`), integrazione (`storefront.test.ts`: pagine, ricerca,
  evidenza con il limite e due clic insieme, uscite dal negozio, foto, politiche, carrello,
  limite dei 500, A↔B; `marketplace-orders.test.ts`: carrello riconciliato e primo giorno aperto),
  E2E `storefront.spec.ts` (fiorista e cliente, galleria, cura della pianta, carrello attraverso
  la registrazione, prodotto tolto, riepilogo, 320 px) e `marketplace-orders.spec.ts` con
  «Pedir ahora». In locale 1284 test e gli E2E toccati verdi.
- **CI e staging:** CI run 260 verde su `969bcda`, E2E compreso. Con il via libera del founder
  (approvazione del piano di M1-2, 25/11): merge `7e7308d` su `staging`, CI run 261 verde. La
  migrazione `storefront` la applica il deploy di Vercel.
- **Prossimo:** M1-2 «Strumenti e visibilità», piano approvato il 25/11 (nota sotto).

**M1-2 «Strumenti e visibilità» (25/11 notte, ADR-087, fatto sul ramo di lavoro):**

- **Dominio:** `storeReadiness` (8 passi), filtro «Negozio online» e `parseCatalogBulkIds` (fino a
  20), occasioni (`occasions.ts`: 9 identificativi, nomi nell'indirizzo in spagnolo), filtro e chip
  della vetrina per occasione, `directoryFee` per le schede della ricerca.
- **Database:** migrazione `storefront_visibility`: `CatalogItem.occasions` con CHECK;
  `app_public_store_directory` con ordini online, anticipo, giorni chiusi, fuso, valuta, costo e
  occasioni; `app_public_sitemap`. Nessuna tabella nuova.
- **Core:**
  - `setCatalogItemsOnline` (salta e conta, limite dei 500, stella tolta, registro, A↔B);
  - conteggi di «Completa la tua vetrina» in `getOnlineStoreSettings`;
  - anteprima (`getStorePreview`, `getStorePreviewItem`) con le letture della vetrina nel
    contesto della fioreria;
  - schede della ricerca e occasioni in `public-directory.ts`;
  - `listSitemapEntries`, `listPublicStoreOccasions`.
- **Web:**
  - Impostazioni → Negozio online: lista «Completa la tua vetrina», link sempre visibile con QR in
    PNG e «Anteprima» (pagine `settings/store/preview`);
  - Catalogo: filtro, caselle e barra «Mostra nel negozio / Togli dal negozio», «Senza foto»;
  - vetrina e prodotto come viste condivise; chip delle occasioni; «Mis pedidos / Entrar»;
  - `/buscar`: schede, occasioni, scelta della città; home: scorciatoie per occasione;
  - Google: `PUBLIC_INDEXING`, `robots.ts`, `sitemap.ts`, canonici, dati strutturati;
  - correzioni: «tienda» nel testo italiano della mappa, scheda della ricerca larga a 320 px.
- **Test:**
  - dominio: passi della lista, filtro e ID, occasioni, costo della scheda;
  - web: indicizzazione, dati strutturati, percorsi;
  - integrazione: più prodotti insieme, anteprima con i permessi, ricerca con occasioni e
    schede, sitemap, CHECK delle occasioni, A↔B;
  - E2E `storefront-tools.spec.ts`: link e QR prima di pubblicare, anteprima (sì il
    proprietario, no lo staff), 25 prodotti accesi e spenti insieme con la pagina 2, filtro
    «senza foto», occasioni nella vetrina, nella home e nella ricerca, «Entrar», staging fuori da
    Google, 320 px.
  - In locale 1313 test; E2E toccati verdi (18/18).
- **Da fare per Google in produzione:** `PUBLIC_INDEXING=on` solo nel progetto Vercel di
  produzione, quando ci sarà (staging resta `off`).
- **CI e staging:** CI run 268 verde su `9b9b1af`, E2E compreso; la run 267 era rossa per un errore
  di tipi in un test, corretto in `9b9b1af`. Con il via libera del founder («sì portalo», 25/11):
  merge `87cd2e4` su `staging`, CI run 269 verde. La migrazione `storefront_visibility` la applica il
  deploy di Vercel.
- **Prossimo:** piano di dettaglio di M3 «Ordine tutto nell'app», da approvare.

**M3 «Ordine tutto nell'app» (26/11, ADR-088):** piano di dettaglio approvato dal founder il 26/11,
in tre rilasci (M3-1 «Messaggi e avvisi», M3-2 «Cambi da confermare», M3-3 «Soldi e squadra»).

**M3-1 «Messaggi e avvisi» (26/11, su staging):**

- **Correzione insieme:** nei Report e in `pagos.csv` uno storno contava al contrario (era già
  negativo nel database); test che prima mancavano.
- **Dominio:** `order-messages.ts` (limiti, filo aperto fino a 7 giorni dopo la chiusura, avviso al
  primo da leggere e dopo 6 ore, foto da cancellare, email dei passi); scadenza
  (`pendingOrderDeadline`, promemoria, `pendingOrderDeadlineShown` per l'ultimo minuto utile);
  motivi di rifiuto pronti; `mergeIntoCart` per «Pedir de nuevo»; permesso `orders:messages`.
- **Database:** migrazione `order_messages`: `OrderMessage` (foto nella riga, chiave contro i doppi
  invii, «letto dalla fioreria»), `OrderBuyerRead`, `OrderNotice`, tutte con RLS e FK composite; la
  guardia `buyer_order_guard` su nove tabelle dell'ordine; funzioni `app_buyer_order_shop`,
  `app_buyer_order_messages`, `app_order_message_photos_to_purge`,
  `app_pending_orders_to_remind`, `app_pending_orders_to_expire` con la regola del dominio e
  `app_buyer_orders` con i messaggi nuovi.
- **Core:** `withBuyerOrder` (un solo ingresso per chi compra; lo usa anche «Cancelar pedido»),
  pagina dell'ordine del conto, messaggi nei due sensi con foto, segni di lettura, avvisi per
  email, email dei passi una volta sola, «Cambió tu pedido» (casella o pulsante), motivi pronti,
  «Da gestire» e numero del menu, promemoria e email alla fioreria alla scadenza, cancellazione
  delle foto, «Descargar mis datos», `pedidos_mensajes.csv`, conto eliminato.
- **Web:**
  - chi compra: `/cuenta/pedidos/<id>` (passi, consegna, prodotti, come pagare, messaggi,
    «Cancelar pedido» con la scadenza, «Pedir de nuevo», link di stato da condividere); «Mis
    pedidos» apre questa pagina con «N mensajes nuevos»; immagini da rotte del conto; il link di
    stato rimanda al conto; `POST /f/<slug>/pedido/repetir` rimette i prodotti nel carrello;
  - il fiorista: «Por atender» in cima alla Home (al posto di «Mensajes sin leer»), numero su
    «Pedidos» nel menu, filtro «Con mensajes por leer», «En línea» in Elenco, Giorno e Percorso,
    scadenza visibile, scheda «Mensajes» nell'ordine, «Rechazar» con i motivi, casella «Avisar al
    cliente por correo» e «Avisar al cliente de los cambios»;
  - filo e modulo dei messaggi diventano componenti comuni con Floral Care
    (`components/messages`), con i testi in `thread.*`.
- **Test:**
  - dominio: regole dei messaggi, scadenza e ultimo minuto, motivi, carrello;
  - integrazione (`order-messages.test.ts`): avvisi al primo da leggere e dopo 6 ore, doppio invio,
    limite del giorno, filo chiuso, foto tolte e cancellate, email dei passi una volta sola, «Cambió
    tu pedido», motivi nel registro, «Da gestire» e numero del menu, promemoria una volta sola, la
    regola SQL della scadenza uguale al dominio, «Pedir de nuevo», conto eliminato, dati della
    persona e ZIP della fioreria, A↔B fra persone e fra fiorerie (404 con l'evento); la guardia nel
    database in `rls.test.ts`;
  - E2E `marketplace-messages.spec.ts`: messaggi nei due sensi con foto e avvisi, «Por atender» e
    numero del menu, filtro, accettazione e passi con le email, «Pedir de nuevo», rifiuto con un
    motivo pronto, 320 px.
- **DA VALIDARE:** termini per chi compra e aviso de privacidad (bozze aggiornate: messaggi, foto,
  avvisi, annullare da «Mis pedidos»).
- **CI e staging:** CI run 274 verde su `dd7dcb2`, E2E compreso; la run 273 su `e74706e` era rossa
  solo perché un E2E non conosceva i due contatori nuovi del lavoro giornaliero, corretto in
  `dd7dcb2`. In locale 1367 test ed E2E 124/124. Con il via libera del founder (piano del rilascio
  approvato il 26/11): merge `7bfb158` su `staging`, CI run 275 verde, E2E compreso. La migrazione
  `order_messages` la applica il deploy di Vercel; nessuna variabile nuova.
- **Prossimo:** M3-2 «Cambi da confermare» (sotto).

**M3-2 «Cambi da confermare» (26/11, su staging):** piano di esecuzione approvato dal
founder il 26/11, in cinque passi come M3-1.

- **Dominio:** `order-changes.ts` (fotografia dell'ordine e differenze, stati, chi può rispondere,
  schemi della richiesta, di «Proponi un'altra data» e della risposta); scadenza con l'ultima
  richiesta e l'ultima risposta e un promemoria per scadenza; domande «sì / no» (la domanda senza
  foto, la risposta, il contesto della sostituzione); `substitutionQuestionText`; le righe di un
  ordine da accettare si cambiano.
- **Database:** migrazione `order_changes`: `OrderChangeRequest` (una per ordine, RLS e guardia di
  chi compra); `OrderMessage` con `kind`, `answer`, `answersMessageId` (FK composita verso la
  domanda dello stesso ordine, una risposta per domanda) e `questionContext`, CHECK riscritti;
  `app_pending_orders_to_expire` e `app_pending_orders_to_remind` con la base nuova;
  `app_buyer_orders` con i cambi da confermare; `app_buyer_order_messages` con tipo e risposta;
  `app_buyer_order_change_answers` per «Descargar mis datos».
- **Core:** `askOrderChange`, `proposeOrderDate`; il «prima» salvato dal primo cambio e la richiesta
  ritirata da un cambio dopo, in tutti i servizi che modificano l'ordine; `acceptOnlineOrder`
  rifiuta con dei cambi; `confirmBuyerOrderChange` (accetta senza toccare l'inventario) e
  `declineBuyerOrderChange` da `withBuyerOrder`; `answerBuyerOrderQuestion`; `postOrderMessage` con
  la domanda; `askSubstitutionInApp`; email dei cambi a chi compra, promemoria a chi compra,
  risposta alla fioreria, annullamento «No confirmaste los cambios»; «Da gestire» e menu senza gli
  ordini che aspettano chi compra, con i «no» a parte; elenco con il filtro `changes=declined`; ZIP
  con `pedidos_cambios.csv` e le risposte.
- **Web:**
  - il fiorista: nel riquadro «Da accettare» «Hai cambiato» (com'era → com'è), «Chiedi conferma al
    cliente», «Proponi un'altra data», i segni «In attesa del cliente», «Il cliente ha detto no»
    (con il motivo) e «Richiesta ritirata»; l'editor dei prodotti anche sugli ordini da accettare;
    la casella «Domanda sì / no» nei messaggi; «Chiedi nell'app» in «Mancano fiori» con la casella
    già spuntata al «Sí»; riga «no ai cambi» in «Da gestire», filtro e segni nell'elenco;
  - chi compra: la scheda «{Florería} cambió tu pedido» con «Confirmar cambios» e «No, gracias»,
    il segno «Confirma los cambios» in cima e in «Mis pedidos», «Sí» e «No» sotto le domande; il
    link di stato rimanda al conto;
  - un solo componente per i cambi (`components/orders/order-change-list.tsx`) nella lingua di chi
    guarda; giorno e fascia condivisi fra «Cambia consegna e biglietto» e «Proponi un'altra data».
- **Test:**
  - dominio: fotografia e differenze, stati e risposte, scadenza e promemoria, schemi, domande;
  - integrazione (`order-changes.test.ts` più i casi in `order-messages.test.ts`,
    `marketplace-orders.test.ts`, `tenant-export.test.ts`, `tenant-deletion.test.ts`): «prima»
    salvato una volta, «Accetta» rifiutato con dei cambi, consegna a 0, richiesta ritirata e giro
    vecchio rifiutato, «Confirmar» senza inventario, «No, gracias» e i conteggi, scadenza e
    promemoria a chi compra, domanda con una sola risposta, «Chiedi nell'app», A↔B; la guardia e i
    CHECK in `rls.test.ts`;
  - E2E `marketplace-changes.spec.ts`: quantità cambiata e «Chiedi conferma» → chi compra conferma;
    «Chiedi nell'app» → «Sí» → casella spuntata → fiore cambiato; «Proponi un'altra data» → «No,
    gracias» → «Da gestire» → rifiuto; 320 px. Gli aiuti dell'E2E di M3-1 sono in
    `e2e/support/store.ts`.
  - In locale: 1408 test ed E2E 125/125.
- **PROPOSTO (ADR-088):** promemoria a chi compra; email alla fioreria anche alla conferma;
  biglietto, chi riceve, note e fattorino non contano come cambi; link di stato senza pulsanti;
  ordini che aspettano chi compra fuori da «Da gestire»; con il conto eliminato «Accetta l'ordine»
  resta.
- **DA VALIDARE:** termini per chi compra (bozza aggiornata: cambi confermati nell'app,
  sostituzioni con una domanda, annullamento senza risposta).
- **CI e staging:** CI run 282 verde su `a91c7c0`, E2E compreso (la 281 su `850e08f` annullata dal
  push dopo). Con il via libera del founder («si porta tutto su», 26/11): merge `90645bd` su
  `staging`, CI run 283 verde. La migrazione `order_changes` la applica il deploy di Vercel; nessuna
  variabile nuova.
- **Prossimo:** M3-3 «Soldi e squadra», con il piano già approvato il 26/11.

**M3-3 «Soldi e squadra» (28/11, su staging):** piano di esecuzione nel file del piano e in
`docs/MARKETPLACE_FLOWS.md` §6, con il modo di lavorare «tutto di fila» chiesto dal founder il 28/11
(piano di dettaglio, costruzione a passi, revisione minuziosa a blocco finito, recap).

- **Dominio:** `order-money.ts` (schemi e problemi delle prove di pagamento, del rimborso, dello
  storno sotto zero, dei contanti e della loro conferma; chi vede i dati per pagare; chi gestisce
  gli ordini online da accettare); permesso `orders:accept` per tutti i ruoli; `staffCanAccept`
  nelle impostazioni degli ordini online; filtro `money` dell'elenco; frasi del registro.
- **Database:** `order_money_enum` (`REFUND`) e `order_money`: `OrderPaymentProof` (guardia di chi
  compra, CHECK su stati, chiavi delle foto e motivi), `OrderCashCollection` (uno in attesa per
  ordine), `OnlineStore.staffCanAccept`, `OrderPayment_amount_check` riscritto,
  `app_order_payment_proof_photos_to_purge`, `app_buyer_order_payment_proofs`.
- **Core:** `services/order-money.ts` (prove e contanti della fioreria, foto privata, lavoro
  giornaliero), `buyer-order-money.ts` («Ya pagué» da `withBuyerOrder`), `refundOrderPayment`,
  `insertOrderPaymentTx` per ogni pagamento, «Registramos tu pago» dopo ogni pagamento su un ordine
  online, staff con l'impostazione in accettare, rifiutare, chiedere, proporre e cambiare, dati per
  pagare tolti dalle letture pubbliche, email a chi riceve un'assegnazione, `getDayPrintout`,
  «Da gestire» e filtri, esportazioni e cancellazione della fioreria.
- **Web:** scheda «Pagos» di chi compra (prova con la foto ridotta nel browser, stati, rimborso);
  schede «Prove di pagamento» e «Contanti» nell'ordine con «Confermo», «Non lo trovo», «Ho
  incassato» (solo per chi non registra i pagamenti, cioè lo staff), conferma e rifiuto dei contanti;
  «Registra rimborso» e «Rimborsato»; «Ho incassato» in Percorso; «Stampa le comande» e «Stampa i
  biglietti» in Ordini → Giorno; la casella dello staff in Impostazioni → Negozio online; righe di
  «Da gestire» e filtri dell'elenco; vetrina e modulo d'ordine senza i dati per pagare; rimborsi
  nella cronologia del cliente; testi nelle tre lingue.
- **Test:** dominio (`order-money.test.ts`), RLS (guardia e CHECK delle tabelle nuove), integrazione
  (`order-money.test.ts`: dati per pagare, prove, rimborso e storno, contanti, staff, avviso di
  assegnazione, stampa del giorno, esportazioni, A↔B e persona sbagliata; la cancellazione della
  fioreria con prove e contanti), E2E `marketplace-money.spec.ts` a 320 px. E2E completo in locale
  127/127: ogni persona che si registra nei test arriva da un suo IP di prova
  (`e2e/support/network.ts`), così il limite di 5 registrazioni al minuto per IP non si somma fra
  test di fila.
- **PROPOSTO e DA VALIDARE:** in ADR-088 (M3-3).
- **Revisione di tutto M3 (28/11):** `/code-review` su `46762a5..af8f950` (M3-1, M3-2, M3-3) più
  l'elenco fisso; cinque correzioni con i loro test (dettaglio in ADR-088): «Por aceptar»
  dell'elenco e delle Impostazioni come il numero del menu, con il filtro nuovo «In attesa del
  cliente»; il filtro delle prove conta le prove come «Da gestire»; «Confirmar cambios» ricontrolla
  l'ordine chiesto; chiave del modulo per «Registra pagamento» e «Registra rimborso» (migrazione
  `order_payment_submit_key`); un commento doppio.
- **CI e staging:** CI run 289 verde su `b881c9a`, E2E compreso (in locale 1438 test ed E2E
  127/127); la run 287 su `9a57e68` era rossa solo perché le pagine arrivavano nel commit dopo. Con
  il «tutto di fila» del founder: merge `81dc573` su `staging`, CI run 290 verde. Le migrazioni
  `order_money_enum`, `order_money` e `order_payment_submit_key` le applica il deploy di Vercel;
  nessuna variabile nuova.
- **Prossimo:** M5 «Servizi in vetrina e richieste», col piano di dettaglio del 28/11
  (`docs/MARKETPLACE_FLOWS.md` §7): prima M5-1.

### Marketplace M5-1 «Servizi in vetrina e richieste» (28/11, ADR-089) — su staging

- **Dominio** (`packages/domain/src/storefront-services.ts`): i quattro predefiniti e i servizi
  della fioreria, lo schema del servizio (nome solo per quelli della fioreria, «Desde $X» in unità
  minime), Floral Care solo con l'offerta pronta; il modulo della richiesta per tipo (evento,
  locale, ogni settimana, Floral Care, servizio della fioreria), l'indirizzo nuovo con le regole
  della rubrica, le date da domani a 12 mesi, le risposte nel JSON validate, il limite delle 5
  aperte, i motivi del rifiuto con il testo nella lingua del mercato, i filtri dell'elenco; permessi
  `requests:read` (tutti) e `requests:write` (proprietario e gerente).
- **Database** (migrazione `storefront_services`): `StorefrontService` (un predefinito per tipo con
  l'indice unico parziale) e le sue foto, `ServiceRequest` (numero «SOL-», stati con CHECK, motivo
  ⇔ rifiutata, JSON oggetto, indirizzo intero o niente, `submitKey` unica) e le sue foto (chiavi
  con CHECK); RLS su tutte, la guardia `buyer_request_guard`, le funzioni per chi compra
  (`app_buyer_request_shop`, `app_buyer_service_requests`, `..._export`) e
  `app_service_request_photos_to_purge`.
- **Servizi:** Impostazioni dei servizi (salva, crea fino a 20, pubblica, sposta, archivia, foto
  fino a 6), la vetrina pubblica con la sezione «Servicios» e la pagina del servizio, l'invio della
  richiesta (foto prima del commit, doppio invio, lock e limite, cliente del CRM collegato con
  `linkBuyerCustomerTx` estratto dagli ordini online, email dopo il commit senza il messaggio),
  «Mis solicitudes», pagina, annullamento e foto da `withBuyerRequest`; per la fioreria elenco,
  pagina, «Rifiuta», foto private, i numeri per il menu e «Da gestire»; ZIP della fioreria
  (`servicios_tienda.csv`, `solicitudes.csv`), «Descargar mis datos», foto nella cancellazione della
  fioreria, cancellazione delle foto 30 giorni dopo la chiusura nel lavoro giornaliero.
- **Web:** Impostazioni → Negozio online → «Servizi in vetrina» e la scheda di ogni servizio; la
  sezione «Servicios» della vetrina (anche nell'anteprima), la pagina pubblica del servizio con il
  modulo e «Entrar o crear cuenta»; «Mis solicitudes» e la pagina della richiesta nel conto; la voce
  «Richieste» nel menu col numero, «Da gestire», l'elenco con i filtri e la pagina con «Rifiuta» e il
  link a «Nuovo preventivo»; testi nelle tre lingue e le frasi del registro.
- **Test:** dominio (`storefront-services.test.ts`), RLS (guardia nuova e CHECK), integrazione
  (`storefront-services.test.ts`, `service-requests.test.ts`: predefiniti, limiti, Floral Care
  pronto o no, foto, vetrina, invio con foto e doppio invio, date, frequenze, fasce, indirizzi, 5
  aperte, annullamento, rifiuto con email, conteggi uguali fra menu, «Da gestire» ed elenco, staff,
  isolamento A↔B e fra persone, cancellazione delle foto, esportazioni; la cancellazione della
  fioreria con servizi e richieste), E2E `marketplace-services.spec.ts` a 320 px. In locale 1479
  test ed E2E 127/128: l'unico rosso, la verifica in due passaggi (`account-security.spec.ts`),
  passa da solo (5/5); nel giro lungo lo ferma il limite degli accessi per IP, non M5.
- **PROPOSTO e DA VALIDARE:** in ADR-089; bozze legali aggiornate (aviso de privacidad, termini per
  chi compra §6 bis) e `legal:sync`.
- **CI:** run 299 verde su `a79770e`, E2E compreso.

### Rimozione dell'Asistente de plantas e dei suoi crediti (03/12, ADR-104) — su staging

- **Perché:** il founder (03/12) ha deciso che l'assistente esce dall'app web prima del lancio e
  torna dopo come Gardelia Care, un'app sua; le prove su staging non devono più tenerne conto.
- **Fatto** (commit `fb520e9`): via dominio, migrazione `remove_plant_assistant`, servizi, lavoro di
  ogni giorno, avvisi di spesa, interruttore del pannello, operazioni di piattaforma, script della
  prova, pagine, testi nelle tre lingue, E2E, `@anthropic-ai/sdk`, le variabili `ASSISTANT_*` e
  `ANTHROPIC_API_KEY`. Le righe `ASSISTANT` degli addebiti già emessi diventano ajustes con lo
  stesso importo (totali invariati, provato a mano su una copia del database; nessun test
  automatico, perché il valore `ASSISTANT` non esiste più dopo la migrazione). Restano i dati di
  cura e tossicità nella vetrina (`core/src/services/plant-species.ts`).
- **Documenti:** ADR-104 (attuazione), CLAUDE.md §4.3 e §5, ARCHITECTURE, CONFIGURATION,
  DEPLOY_VERCEL, RUNBOOK, GLOSSARIO, V1_SCOPE (righe 10, 14, 17 e Gardelia Care dopo il lancio),
  MARKETPLACE_FLOWS, ORDERS_MARKETPLACE_PLAN, FLORAL_CARE_PLAN, AI_BENCHMARK, DA_FARE_FOUNDER (§1.2
  ora sono i dati di prova), bozze legali senza l'assistente e Anthropic (`legal:sync`).
- **Controlli:** typecheck, lint e formato verdi; `pnpm test` 2572 (i due rossi del primo giro
  corretti: un indice della storia del pannello dopo il credito tolto, e un controllo del
  preventivo che cercava «18» e cadeva sul giorno 18 del calendario).
- **Revisione:** funzioni SQL ripristinate uguali alle versioni di prima (nessuna migrazione dopo le
  aveva cambiate per altro); le prenotazioni aperte con l'assistente perdono solo la scelta (il
  prezzo non lo conteneva); canoni e pacchetti non ancora addebitati spariscono (scritto in
  ADR-104); le variabili `ASSISTANT_*` rimaste su Vercel non bloccano l'avvio.
- **E2E:** in locale 140 su 158: i 18 rossi venivano dalla fioreria demo del database locale,
  sporcata dalla prova di `test-data` del 02/12 (una «Rosa roja» in più e altri dati di prova); la
  CI parte da un database pulito: run 510 verde su `3b23357` con 158 E2E su 158. Il database
  locale va ricreato prima del prossimo E2E in locale.
- **CI e staging:** CI run 510 verde su `3b23357` (lint, tipi, unit, integrazione, E2E); merge
  `dc1d08c` su `staging` (founder come autore, albero uguale a `3b23357`), CI run 511 verde. La
  migrazione `remove_plant_assistant` la applica il deploy di Vercel. Le run 506 e 507, rosse,
  erano il test del preventivo che dipendeva dalla data (corretto qui).
- **Prossimo:** il founder può togliere da Vercel `ASSISTANT_*` e `ANTHROPIC_API_KEY` e riprende le
  prove, anche di Floral Care; poi i «Da fare dopo le prove» qui sotto.

### Dati di prova completi (02/12) — su staging

- **Perché:** il founder prova staging passo passo e non aveva dati per Floral Care, negozio e
  ordini; ha chiesto uno script e scelto «Tutto per le prove». Niente SQL a mano: si allarga
  l'operazione `test-data` (ADR-049), che passa dai servizi veri.
- **Cosa aggiunge** (`packages/core/src/platform/test-shop-flows.ts`): Floral Care con tariffe e
  fasce (solo se mancano) e un contratto confermato con 4 piante per «Cliente de prueba (tú)»;
  fasce e costo di consegna se mancano; telefono, descrizione e pagamenti solo dove mancano, 4
  ramos con ricetta online (2 in evidenza), ordini online accesi e negozio pubblicato; 6 ordini al
  banco in stati diversi con i pagamenti; 3 preventivi (bozza, inviato, accettato). Ogni parte va
  per conto suo e il riepilogo della riga di comando dice cosa ha fatto.
- **Prove:** `packages/core/test/test-data.test.ts` (primo giro con i numeri esatti, secondo giro
  senza doppioni, fioreria già configurata non toccata, piano senza Floral Care, l'altra fioreria
  intatta); prova di mutazione sulle guardie che non sovrascrivono.
- **CI e staging:** commit `7e5bdbb`, CI run 497 verde (E2E compreso); merge `841bf3a` su
  `staging` (founder come autore, albero uguale a `7e5bdbb`), CI run 498 verde. Nessuna migrazione,
  nessuna variabile nuova.
- **Primo lancio del founder (run 12 di «Operazioni di piattaforma»): fallito** con «Unable to start
  a transaction in the given time», 5 secondi dopo la prima connessione (il 25/11 la stessa
  connessione aveva risposto in un secondo): il database di Neon si stava svegliando. Nessun dato
  scritto. **Correzione:** ogni operazione di piattaforma aspetta prima che il database risponda
  (`waitForDatabase` di `@floral/db`: `SELECT 1` ogni 2 secondi, fino a 30), con il suo test; provata
  in locale sulla fioreria del seed (primo giro, poi secondo giro senza doppioni). Commit `60d2442`,
  CI run 501 verde; merge `fffd74b` su `staging`, CI run 502 verde.
- **Lanciata dal founder (03/12, run 13 verde):** Floral Care 7 cose nuove (indirizzo, contratto, 4
  piante, conferma: tariffe e fasce c'erano già e non sono state toccate), consegne 4, negozio 5,
  ordini 6, preventivi 3; clienti e prodotti già presenti.
- **Prossimo:** le prove del founder su staging, a partire dalla prenotazione di Floral Care dalla
  vetrina (M6-1); poi i passi di
  `docs/DA_FARE_FOUNDER.md` (Sentry).
- **Da fare dopo le prove (founder, 03/12):** «Manda al cliente» per i contratti di Floral Care fatti
  dal banco: oggi li conferma solo la fioreria («Sì, ho avvisato il cliente») e il cliente entra in
  Mi Floral Care solo con un invito a parte. Con «Manda al cliente» riceve la proposta per email,
  accetta nell'app e l'accesso si apre da solo, come quando la fioreria accetta una prenotazione
  dalla vetrina; «Conferma» senza app resta. Piano di dettaglio prima di partire, insieme alle
  correzioni delle prove (`docs/DA_FARE_FOUNDER.md` §5).
- **Fatto (ADR-104, 03/12):** tolti dall'app web l'assistente delle piante e tutti i suoi crediti
  (sezione sopra).
- **Dopo il lancio (ADR-104): Gardelia Care**, app mobile separata (Expo) con lo stesso database e
  conto; chat libera con le foto, barra dei consumi a token comprati, riconoscimento universale con
  il grado di certezza; poi «chiedi a uno dei tuoi fioristi».
- **Da fare dopo le prove (idea del founder, 03/12):** (1) un calendario unico con i filtri
  (consegne, ritiri, visite, blocchi, date speciali), solo lettura; (2) l'impostazione «Consegne e
  visite usano la stessa squadra», spenta di default: tempo stimato per consegna (es. 20 minuti) e
  per visita contro le persone del giorno, letto da modulo d'ordine, prenotazione di Floral Care,
  avvisi al banco e calendario. Oggi le due capienze sono separate (M4-2 per gli ordini, posti delle
  fasce per Floral Care). Piano di dettaglio prima di partire (`docs/DA_FARE_FOUNDER.md` §5).

### Cosa serve dal founder (01/12) — su staging

- **Perché:** dopo i Report P1 il codice della V1 che non dipende dal founder è finito. Il founder
  ha chiesto l'elenco passo passo di cosa serve da lui: è in `docs/DA_FARE_FOUNDER.md` (le cose da
  fare con i nomi dell'app in italiano, le domande con la proposta, le prove su staging, i
  professionisti).
- **Fatto senza aspettare le risposte:**
  - il budget dell'assistente è 10 USD al mese anche quando `ASSISTANT_MONTHLY_BUDGET_USD` manca
    (decisione del 25/11: 2 USD fino al 1° dicembre, poi 10; prima il valore di riserva era 20):
    `packages/domain/src/plant-assistant.ts`, la prova in `plant-assistant-adapter.test.ts`,
    `.env.example`, `docs/CONFIGURATION.md` e la nota in ADR-085. Così su Vercel bastano
    `ASSISTANT_PROVIDER` e `ANTHROPIC_API_KEY`;
  - `docs/GLOSSARIO.md`: le parole delle impostazioni (i servizi, la verifica in due passaggi, la
    variabile, chiave API e token, segreti e variabili di GitHub, workflow, contenitore, connection
    pooling, monitor Uptime, indirizzo di ritorno, inoltro delle email) e delle domande aperte
    (OXXO, contador, IVA e CFDI, PROFECO, aviso de privacidad, IMPI ed EUIPO).
- **Controlli e rilascio:** ogni nome di pagina e pulsante della lista ricontrollato in
  `apps/web/messages/it-IT.json` (e i nomi dei workflow, i numeri di D-23, D-24, D-25, O-12, O-13 e
  di M9-2 nei documenti). In locale lint, formato, tipi e test (tutti i progetti, integrazione
  compresa: 2636); l'E2E nella CI. CI run 493 verde su `0dff594` (E2E compreso). Merge `b8a2b54` su
  `staging`, CI run 494 verde su `staging`. Nessuna migrazione né variabile nuova.
- **Prossimo:** aspetta il founder (`docs/DA_FARE_FOUNDER.md`); a ogni risposta il blocco che
  sblocca, con il suo piano di dettaglio prima di partire.

### Report P1 (01/12, ADR-103) — su staging

- **Perché:** riga 11 di `docs/V1_SCOPE.md`, i P1 di BI-01 che mancavano alla V1 (dal preventivo
  all'ordine, clienti che tornano e il loro valore, profitto per ramo e per commessa) e l'export dei
  report (ADR-080, «Non fatto»). Non aspetta nessuno.
- **Il founder e le fiorerie (Report, solo proprietario e gerente):**
  - **Margini:** per prodotto (vendite, costo, margine solo dove c'è il costo, «su 8 di 10 venduti»,
    «Manca il costo») e per ordine (i 20 più grandi; niente margine se manca un costo);
  - **Preventivi:** fatti, inviati, accettati, convertiti (in ordini, abbonamenti o visite di
    Floral Care), con i valori; com'è andato ognuno, da dove arriva, «Il cliente decide in» e le
    richieste del negozio online (anche le prenotazioni di Floral Care diventate contratto);
  - **Clienti:** nuovi e tornati, «Quanti tornano» (90, 180, 365 giorni per mese del primo
    acquisto), il valore di un cliente, i 10 migliori, come hanno conosciuto la fioreria i nuovi;
  - «Scarica CSV» in ogni scheda, anche in Vendite.
- **Sotto:** regole in `packages/domain/src/reports.ts`, `quote-report.ts`, `customer-report.ts`;
  migrazione `quote_sent_at` (`Quote.sentAt` con il recupero dal registro); servizi
  `report-internals.ts`, `margin-report.ts`, `quote-report.ts`, `customer-report.ts`,
  `report-export.ts`; le pagine `reports/margins`, `reports/quotes`, `reports/customers` e la rotta
  `reports/export/[kind]`.
- **Prove:** unit (`report-insights.test.ts` del dominio, con le prove di mutazione della fine della
  finestra), il recupero della data d'invio con il ruolo delle migrazioni
  (`packages/db/test/quote-sent-at.test.ts`), il primo invio nel servizio (`quotes.test.ts`),
  integrazione (`packages/core/test/report-insights.test.ts`: numeri esatti di maggio 2026, staff
  no, CSV, A↔B), E2E `reports-insights.spec.ts` a 320 px e axe sulle tre pagine nuove.
- **Revisione (01/12):** 9 punti (l'elenco in ADR-103): 7 corretti, ognuno con una prova (le coorti
  dell'anno in corso senza i mesi futuri, le prenotazioni di Floral Care diventate contratto, «In
  bozza» al posto di «Bozze (mai inviate)», i preventivi di Floral Care diventati visita, «da
  sempre» con tutti gli ordini, il tempo del test del recupero, l'ordine per numero a parità di
  totale); 2 scritti in ADR-103 senza cambiare il codice (l'ordine annullato resta convertito; il
  preventivo inviato durante il deploy). In più il nome dei disegni nel CSV dei prodotti.
- **Controlli e rilascio:** in locale lint, formato, tipi, test (tutti i progetti, integrazione
  compresa: 2636), build, E2E completo (161 su 161; quello della capienza rifatto su un database
  pulito: i giri di prima avevano riempito tutti i giorni del database locale). CI run 490 verde su
  `94a966c` (E2E compreso; la 489 su `271fdc5` era rossa solo per il formato di un file di prova).
  Merge `d8797dd` su `staging`, CI run 491 verde su `staging`; la migrazione `quote_sent_at` la
  applica il deploy di Vercel. Nessuna variabile nuova.
- **Prossimo:** quello che resta della V1 aspetta il founder o i professionisti: il conto Stripe di
  prova con O-02, O-06 e O-12 per l'abbonamento a pagamento; le tre risposte sui costi per M9-2; il
  sì alla distanza su strada (costa le API di Google); la revisione dei fiori (O-09); avvocato e
  contador; la prova con i tester. Più le due domande dei livelli (ADR-102).

### Livelli del piano (01/12, ADR-102) — su staging

- **Perché:** V1, passo 8 di `docs/V1_SCOPE.md` §5, prima metà: i livelli di D-23 senza pagamenti
  (Stripe in modalità di prova aspetta il conto del founder). Prima c'erano solo Basic e Plus, nessun
  livello con Floral Care, nessun limite di utenti e l'interruttore della fase di prova uguale per
  tutte le fiorerie.
- **Il founder e le fiorerie:**
  - **i tre livelli:** Esencial (2 utenti), Profesional (inventario, Floral Care e «Fiori ogni
    settimana», Designer con 15 immagini, 3 utenti), Premium (in più «Disegna il tuo ramo», 30
    immagini, 5 utenti);
  - **la fase di prova per fioreria:** senza piano o con «Pilota» tutto come oggi; con un livello
    «Attivo» o «Prova» valgono già le sue funzioni e i suoi utenti, così si provano i livelli su
    staging;
  - **le pagine:** «Piano e funzioni» con «Confronta i livelli»; gli avvisi con il livello giusto
    («Nel Profesional»); il Team con «Utenti: 2 su 3» e lo stop al limite; nel pannello «Cambia
    piano» con «Utenti extra», la scheda con utenti e funzioni, e il blocco se il livello nuovo
    toglie Floral Care con contratti o abbonamenti attivi.
- **Sotto:** migrazioni `plan_tiers_enum` e `plan_tiers`; `packages/domain/src/plans.ts` (livelli,
  `allFeaturesIncluded`, posti, `lowestPlanWith`, `planChangeBlockers`); `billing.ts`, `team.ts`
  (posti sotto un lock della fioreria), `platform/plans.ts` e `admin/shops.ts` (utenti extra e
  blocchi), «Disegna il tuo ramo» con `storefrontDesigner`, «Fiori ogni settimana» con Floral
  Care; le pagine; «Operazioni di piattaforma» con i livelli nuovi.
- **Prove:** unit, RLS, integrazione (`plan-tiers.test.ts`, `billing.test.ts`,
  `storefront-designer-plan.test.ts`), testi (`plan-tier-texts.test.ts`), E2E `plan-tiers.spec.ts`
  a 320 px e il pannello; le prove di mutazione del controllo dei posti, del lock, del blocco e del
  filtro di «Fiori ogni settimana».
- **PROPOSTO e DA VALIDARE:** in ADR-102, con le due domande al founder (il Premium al lancio;
  Floral Care e «Fiori ogni settimana» nel Profesional).
- **Revisione (01/12):** 6 punti corretti, ognuno con una prova (l'elenco in ADR-102): il Catalogo
  che offriva «Disegna il tuo ramo» fuori livello, «Fiori ogni settimana» pubblicabile senza Floral
  Care, due E2E che leggevano le righe sbagliate, una lettura in più nelle Impostazioni del
  negozio, il testo nascosto del selettore della fioreria che allargava la pagina a 320 px con un
  nome lungo, il messaggio dell'invito perso con l'ultimo posto.
- **Controlli e rilascio:** in locale lint, formato, tipi, test (tutti i progetti, integrazione
  compresa), build, E2E completo (159 su 159). CI run 484 verde su `22b97bb` (E2E compreso). Merge
  `af11bb0` su `staging`, CI run 485 verde su `staging`; le migrazioni `plan_tiers_enum` e
  `plan_tiers` le applica il deploy di Vercel. Nessuna variabile nuova.
- **Prossimo:** i Report P1 (riga 11 della V1: preventivi → ordini, clienti che tornano, margini per
  prodotto e per ordine, «Scarica CSV»; piano di dettaglio scritto il 01/12, ADR-103), poi Stripe
  in modalità di prova quando c'è il conto del founder.

### Rifinitura generale (01/12, ADR-101) — su staging

- **Perché:** V1, passo 10 di `docs/V1_SCOPE.md` §5 (testi, accessibilità, prestazioni) e i criteri
  di «finito» di §3 (stati, velocità su 4G, stampa). Lo studio del 01/12: nessuno stato di
  caricamento, pagine d'errore solo alla radice e nella fioreria, tutto il catalogo dei testi
  mandato al browser a ogni primo caricamento, titoli delle schede da h1 a h3, nessun controllo
  automatico dell'accessibilità, contratto di Floral Care e visita senza stampa, pulsanti sul
  foglio.
- **Il founder, i fioristi e chi compra:** dopo un clic una barra in alto; un errore lascia
  intestazione e menu, e «Reintentar» funziona; la 404 porta all'inizio; da tastiera «Saltar al
  contenido» e il punto in cui si è sempre visibile; pagine più leggere sul telefono (su 4G lenta
  chi compra sotto i 2 secondi); si stampano anche il contratto di Floral Care e la visita, e sul
  foglio non escono più pulsanti; il preventivo pubblico si stampa o si salva in PDF; in spagnolo
  «Enlace de pago» e «Correo».
- **Sotto:**
  - R0 `469f20f`: lo strumento di misura `apps/web/scripts/perf-check.mjs` e i numeri prima in
    `docs/PERFORMANCE.md`;
  - R1 `c8ad691`: `error.tsx` per area con `ErrorState`, `NavigationProgress`, niente
    `loading.tsx` (le 404 diventavano 200), la 404 verso `/`;
  - R2 `cc56cc5`: `CardTitle` h2, `Main` unico con «Saltar al contenido», nomi accessibili, fuoco
    visibile, `--warning-foreground`, `e2e/a11y.spec.ts` con axe;
  - R3 `c7b36d4`: i testi al browser per zona (`client-messages.json`, `i18n:client`,
    `client-messages.test.ts`, `e2e/client-texts.spec.ts`), `cache()` e letture in parallelo,
    priorità delle foto della vetrina, le foto pubbliche un'ora nella rete di Vercel (PROPOSTO),
    la misura dopo;
  - R4 `dc5c323`: un solo `PrintButton`, niente comandi sul foglio, la scheda del contratto e la
    visita, le foto del resoconto subito, il preventivo pubblico stampabile, `expectPrintSheet`;
  - R5 `c413da0`: «Enlace de pago» e «Correo» in es-MX;
  - `9962732`: negli E2E in locale i crediti dell'assistente della fioreria demo si ricaricano;
  - R6: questi documenti (ADR-101, CLAUDE.md §5, ARCHITECTURE §7 bis, V1_SCOPE §3 e §5,
    RUNBOOK §12, GLOSSARIO).
- **Prove fatte a ogni passo:** lint, formato, tipi, test (1274 di domain e web dopo R4), build,
  gli E2E toccati (R4: Floral Care, link pubblici, giorno degli ordini, soldi, testi del browser,
  accessibilità: 25 su 25), una controprova del controllo di stampa (senza le regole di stampa il
  pulsante torna sul foglio e la prova se ne accorge).
- **PROPOSTO e DA VALIDARE:** in ADR-101 (la velocità vera dal telefono su staging).
- **Revisione (01/12):** la CI su un database nuovo (run 475 e 479) e `/code-review xhigh` con
  l'elenco fisso: 9 punti corretti, ognuno con un test (`d913ee1`, `e7bc58e`; l'elenco in ADR-101).
- **Controlli dopo la revisione:** lint, formato, tipi, 2554 test (tutti i progetti, integrazione
  compresa), build.
- **Controlli e rilascio:** E2E completo in locale (158 su 158). CI run 480 verde su `3d2de42`
  (E2E compreso). Merge `ed9cb2e` su `staging`, CI run 481 verde su `staging`. Nessuna migrazione
  e nessuna variabile nuova: le foto pubbliche della vetrina restano un'ora nella rete di Vercel dal
  primo deploy (si svuota da Vercel → CDN → Caches, «Purge CDN Cache», o con
  `vercel cache purge --type cdn --yes`).
- **Prossimo:** i livelli del piano (D-23, senza pagamenti, con il suo piano di dettaglio), Stripe
  in modalità di prova quando c'è il conto del founder, e la prova con i tester.

### Affidabilità (01/12, ADR-100) — su staging

- **Perché:** V1 riga 16 (`docs/V1_SCOPE.md`): «Sentry e monitor, backup con prova di ripristino,
  scansione dei segreti e aggiornamenti». Prima: errori solo nei log di Vercel (con Hobby poche ore),
  nessun backup nostro, nessuno sapeva se i cron giravano, nessun avviso sulla spesa IA, nessun
  controllo dopo un deploy.
- **Il founder:** ogni errore del sito e del telefono arriva su Sentry (email al primo errore
  nuovo), senza email, telefoni, token, testi e IP; monitor del sito, della manutenzione del mattino
  e del backup della notte; avvisi all'80% e al 100% della spesa IA del mese e con la coda delle
  immagini ferma da un'ora. Nella «Panoramica» del pannello la scheda «Controlli» (coda delle
  immagini e «Manda un errore di prova»). Ogni notte una copia del database, ripristinata e
  confrontata in un database vuoto, poi cifrata e messa in un archivio R2 a parte per 30 giorni.
  Dopo ogni deploy di staging un test di fumo; ogni lunedì il controllo delle dipendenze. Cosa fare
  quando qualcosa non va: `docs/RUNBOOK.md`. Fioristi e clienti non vedono niente di nuovo.
- **Sotto:**
  - A1 `e2740e3`: il «reporter» del core e il ponte dal logger, le regole pure di pulizia
    (`privacy-scrub.ts`, server e browser) e degli avvisi (`platformSpendAlert`,
    `platformQueueAlert`);
  - A2 `0e0ffc2` e `0a0aee1`: `@sentry/nextjs` 11 (server all'avvio solo con il DSN, browser con
    `import()` dopo la pagina, confini d'errore, monitor della manutenzione, CSP, variabili);
  - `29e3d72`: le righe di codice dello stack e i nomi dei file ripuliti, trovato provando le buste
    vere contro un Sentry finto in locale;
  - A3 `3345e6e`: migrazione `platform_health` (`app_ai_queue_health`, solo numeri), il passo
    degli avvisi nella manutenzione (`platformAlerts`), «Controlli» nella «Panoramica»;
  - A4 `a51b168`: `pnpm db:backup` (fotografia, `pg_dump` con il ruolo in sola lettura e
    `app.bypass_rls=on` nella connessione, ripristino, confronto; log senza indirizzi, righe contate
    o valori), il ruolo `floral_backup`/`gardelia_backup`, il backup con il ripristino anche in CI a
    ogni push, i lavori `backup.yml`, `smoke.yml`, `audit.yml`;
  - A5: questi documenti (ADR-100, `docs/RUNBOOK.md`, DEPLOY_VERCEL §13, CONFIGURATION, PLATFORM_PLAN,
    V1_SCOPE riga 16, ARCHITECTURE, GLOSSARIO, CLAUDE.md §5, README) e l'aviso de privacidad in bozza
    con Sentry e i 30 giorni dei backup (`legal:sync`).
- **Prove fatte a ogni passo:** lint, formato, tipi, test (domain, web, db e i test nuovi del core:
  1403 dopo A3, più 25 dei backup e dei lavori), migrazioni uguali allo schema, actionlint sui
  lavori, il backup su `floral_dev` con i casi rotti (database di prova non vuoto, tabella non
  leggibile, password sbagliata, variabile mancante, righe nascoste a pg_dump), il test di fumo
  contro la build di produzione, E2E del pannello e degli errori.
- **Passi del founder:** `docs/DEPLOY_VERCEL.md` §13 (account Sentry e DSN su Vercel e GitHub, il
  monitor del sito, il ruolo del backup su Neon, l'archivio R2 e i sei segreti, `SMOKE_URL`, gli
  avvisi di Dependabot e la scansione dei segreti).
- **PROPOSTO e DA VALIDARE:** in ADR-100 (Sentry e i 30 giorni dei backup nell'aviso: domande in
  `docs/legal/README.md`).
- **Revisione (01/12, `/code-review xhigh` e l'elenco fisso): 12 punti corretti** (dettagli in
  ADR-100), ognuno con un test dove c'è un comportamento: lo stato di Sentry, del reporter e di chi
  ascolta il contesto di sistema su `globalThis` (Next.js carica lo stesso modulo in più pacchetti:
  gli errori di pagine, azioni e lavori non sarebbero arrivati a Sentry); la pulizia di telefoni,
  email accentate, IPv6 e righe di Postgres; niente sessioni di Sentry; i clic senza gli attributi
  del selettore; il test di fumo che non crolla per un errore di rete; l'avviso a Sentry del
  controllo delle dipendenze; i documenti del ruolo del backup; `VERCEL_GIT_COMMIT_SHA` da
  `env.ts`. La CI (run 466) ha trovato che la copia di un client di Postgres più nuovo non si
  rimette in un Postgres più vecchio: il backup ora usa il client della versione del database
  (`packages/db/scripts/pg-client.sh`) e si ferma prima della copia se le versioni non tornano
  (`7daf751`); correzioni in `3cb8fe5`.
- **Controlli e rilascio:** in locale lint, formato, tipi, 2520 test (dopo aver ricreato vuoto il
  database dei test: con quasi 43 mila fiorerie accumulate dalle prove di prima i lavori di ogni
  giorno superavano i 30 secondi), migrazioni uguali allo schema, build, E2E completo (148 su
  148). CI run 469 verde su `5b30e8e` (E2E 148 su 148; il backup con la prova di ripristino con il
  client di Postgres 16 installato da `pg-client.sh`). Merge `941d226` su `staging`, CI run 470
  verde su `staging`. La migrazione `platform_health` la applica il deploy di Vercel; senza
  `SENTRY_DSN` e senza i segreti del backup non cambia niente per nessuno.
- **Prossimo:** i passi del founder (`docs/DEPLOY_VERCEL.md` §13); Stripe in modalità di prova
  quando c'è il suo conto; intanto la rifinitura generale (V1, passo 10 di `docs/V1_SCOPE.md` §5),
  con il suo piano di dettaglio.

### Pannello della piattaforma (01/12, ADR-099) — su staging

- **Perché:** V1 riga 14 (`docs/V1_SCOPE.md`): «pannello: fiorerie, piani, supporto, audit,
  interruttori delle funzioni». Il founder (01/12) ha scelto il pannello che legge e modifica dal
  web, solo per lui con la verifica in due passaggi e con il codice dell'app a ogni modifica, con
  GitHub come riserva e quattro interruttori (pausa delle immagini con l'IA, pausa dell'Asistente de
  plantas, sospendere una fioreria, sospendere una persona).
- **Il founder (it-IT, `/piattaforma`, dal menu della persona o in cima a `/app`):** «Panoramica»
  (fiorerie per stato e per modo, spesa dell'IA del mese contro i tetti, i due interruttori con
  «Metti in pausa» e «Riprendi», opinioni da decidere, eventi di sicurezza della settimana);
  «Fiorerie» (ricerca, filtri, scheda con piano, crediti, numeri, negozio, squadra e storia;
  «Cambia piano», «Aggiungi crediti», «Sospendi la fioreria», «Riattiva»); «Persone» («Cerca per
  email», scheda; «Conferma l'email», «Aggiungi a una fioreria», «Azzera la verifica in due
  passaggi», «Sospendi», «Riattiva»); «Opinioni» («Nascondi» o «Tieni»); «Registro» (Tutto,
  Sicurezza, Modifiche). Ogni modifica chiede il codice a 6 cifre dell'app; 5 codici sbagliati in 15
  minuti bloccano le modifiche per 15 minuti. Senza la verifica, la panoramica spiega come
  attivarla; chiunque altro riceve 404.
- **Gli altri:** la squadra di una fioreria sospesa vede «Fiorerie sospese» con «Scrivi a
  Gardelia» e i titolari ricevono l'email senza il motivo; vetrina, ricerca e pagine di chi compra
  non la mostrano; una persona sospesa non entra più. Con le immagini in pausa il Designer e le foto
  del catalogo dicono che sono in pausa (la coda aspetta, nessun credito consumato); con l'assistente
  in pausa Mi Floral Care lo dice e non apre consulte nuove (i crediti non cambiano).
- **Sotto:** migrazione `platform_panel` (`PlatformSettings`, la policy che lascia la sospensione
  alla sola piattaforma, `app_claim_ai_job` con la pausa e solo fiorerie attive, l'indice del
  registro); il modulo `@floral/core/admin` (`resolvePlatformAccess`, `PlatformContext` con
  `assertPlatformContext`, servizi delle schede, del registro e delle modifiche, `checkPlatformStepUp`
  con un tentativo alla volta per amministratore e l'ora del database); le operazioni di oggi su
  nuclei `…Tx` condivisi con la CLI; le operazioni nuove della riserva su GitHub; nel web
  `runPlatformAction` e `runPlatformQuery`, il dialogo del codice, `verify-totp` via HTTP rifiutato
  a chi ha già sessione e verifica. Commit `dceab39` (dominio), `07285b7` (migrazione con i test
  RLS), `9acdb95` (core, con i test d'integrazione), `2f6f0ca` (pagine, testi ed E2E
  `platform-panel.spec.ts` a 320 px), poi i documenti (ADR-099, CLAUDE.md §4.8, §4.10 e §4.11,
  ADR-021 e ADR-038, ARCHITECTURE, V1_SCOPE riga 14, DEPLOY_VERCEL §8 punto 10, GLOSSARIO, domande
  per l'avvocato).
- **Controlli di S4:** lint, formato, tipi, 2406 test (anche il nuovo test in parallelo del codice:
  12 tentativi insieme → 5 controllati, 5 sbagliati, 7 bloccati), build, E2E dei flussi toccati
  36/36 (pannello, sicurezza del conto, Designer, foto, assistente, accesso con Google, eliminazione
  della fioreria, onboarding, errori).
- **Revisione** (`/code-review xhigh` più l'elenco fisso): 7 punti, tutti corretti (elenco in
  ADR-099), con un test dove c'è un comportamento. I più importanti: la panoramica mostrava l'inizio
  della spesa del mese il giorno prima (il mese dei tetti è in UTC); i codici sbagliati si
  scrivevano con l'ora del server dell'app e il blocco li leggeva con quella del database (con
  l'orologio dell'app avanti un tentativo poteva non vedere l'errore appena scritto); il «Mese in
  corso» dei crediti finiva il primo del mese dopo. In più: errori del controllo del codice nel
  dialogo, anteprime ferme che non fanno più ricaricare la pagina durante la pausa,
  `DATABASE_POOL_MAX` almeno 2, l'eccezione di `PlatformSettings` scritta in CLAUDE.md §4.3.
- **PROPOSTO e DA VALIDARE:** in ADR-099 (le domande per l'avvocato in `docs/legal/README.md`).
- **Controlli e staging:** dopo la revisione lint, formato, tipi, 2420 test, build ed E2E completo
  in locale 148/148; CI run 458 verde su `062e2b5`, E2E compreso. Merge `a66fbc2` su `staging`
  (a nome del founder), CI run 459 verde. La migrazione `platform_panel` la applica il
  deploy di Vercel. Nessuna variabile nuova (`DATABASE_POOL_MAX`, se c'è, deve essere almeno 2).
- **Prossimo:** il blocco «Affidabilità» (riga 16 della V1: errori su Sentry, avvisi della
  piattaforma, backup ogni notte con la prova di ripristino, test di fumo dopo i deploy), che non
  aspetta il founder; Stripe in modalità di prova quando c'è il suo conto Stripe di prova; poi la
  rifinitura generale.

### Diseñador: vasi e misura nel boceto, copertina e versioni (01/12, ADR-098) — su staging

- **Perché:** V1 riga 12 (`docs/V1_SCOPE.md`, spec AI-BQ-11): contenitori e misura del ramo nel
  boceto, la foto di copertina di un disegno e lo storico delle immagini.
- **Il fiorista (it-IT):** Catalogo → un contenitore: «Forma» (Vaso, Scatola, Cesto, Fioriera; vuota
  = «Dal nome: …»). Designer: il bozzetto con il contenitore nella sua forma (il vetro lascia vedere
  i gambi) e nelle proporzioni del catalogo, la misura del bouquet che cambia la grandezza del
  disegno con «Alto circa 45 cm»; «Copertina» / «Copertina automatica» sulla foto vera e
  sull'immagine con l'IA, «Usa come copertina», «Torna automatica», «Tutte le versioni» (la foto
  vera e le ultime 30 immagini, con «Composizione di prima», «Apri» e «Scarica»); la miniatura della
  copertina nell'elenco dei disegni.
- **Il cliente (es-MX):** preventivi e ordini creati dal disegno con l'immagine scelta come
  copertina; in «Diseña tu ramo» il boceto con la forma del florero o della caja.
- **Sotto:** migrazione `designer_cover_history` (`CatalogItem.containerShape`,
  `BouquetConfiguration.coverKind` e `coverJobId` con la chiave composita verso `AiJob`, l'indice
  delle immagini per disegno); il dominio (forme, `sketch-v5`, `canonicalSketchInput` per il `?v=`
  del boceto, `designCover`); i servizi `design-covers.ts` (`setDesignCover`,
  `listDesignVersions`, le copertine dell'elenco in poche letture con `currentDesignImagesTx`), le
  righe dei preventivi e degli ordini che copiano solo la copertina, la miniatura delle immagini
  con l'IA (`?size=thumb`), la forma in `catalogo.csv` (con alto e ancho). Commit `73d21c3`
  (dominio), `256f244` (migrazione con i test RLS), `1a182f7` (servizi e
  `designer-cover.test.ts`), `377b67f` (pagine, testi ed E2E `designer-cover.spec.ts` a 320 px),
  `a01ad44` (documenti: ADR-098, ADR-034 con i limiti superati, V1_SCOPE riga 12, ARCHITECTURE).
- **Revisione** (`/code-review xhigh` più l'elenco fisso), `b0a5958`: 8 punti, tutti corretti con
  un test (elenco in ADR-098). I più importanti: la copertina scelta tornava automatica cambiando
  la foto di «Mis ramos», il modello o il prompt (ora «la composizione di oggi» sono i fiori, non
  la chiave dell'IA); la scheda della foto vera diceva che va nei preventivi anche quando la
  copertina è un'altra; «Tutte le versioni» ora si apre sempre (testata del disegno e passo della
  foto); il boceto si ridisegna anche con un ritaglio rifatto o un nome comune cambiato.
- **PROPOSTO e DA VALIDARE:** in ADR-098 (niente di nuovo da validare).
- **Restano della riga 12:** la prova da ~100 immagini con foto vere (costa: decide il founder,
  O-01) e M9-2 (le tre domande sui costi).
- **Controlli e staging:** lint, formato, tipi, 2297 test, build ed E2E completo in locale 147/147
  (la prima corsa si era fermata a 97 prove per un riavvio del container, senza errori); CI run 448
  verde su `67c9789`, E2E compreso. Merge `99f85e7` su `staging` (a nome del founder). La CI di
  staging (run 451) è stata rossa per due cause fuori dal blocco: un avviso di sicurezza nuovo su
  `cross-spawn` (una libreria usata da Prisma: override a `^7.1.0`) e due test di Floral Care che
  dipendevano dal giorno del mese (il 1° dicembre). Corrette in `2161efc` sul ramo di lavoro (CI
  run 453 verde, che lo contiene) e portate su staging da sole, sopra il Diseñador, senza il lavoro
  del pannello: merge `5bfe8e0`, CI run 454 verde. La migrazione `designer_cover_history`
  la applica il deploy di Vercel. Nessuna variabile nuova.
- **Prossimo:** il pannello della piattaforma (V1 riga 14, ADR-099): piano approvato il 01/12, S1–S3
  fatti (dominio, migrazione, servizi del core), poi le pagine.

### Pausa dei contratti di Floral Care (30/11, ADR-097) — su staging

- **Perché:** V1 righe 4 e 9 (`docs/V1_SCOPE.md`): la pausa dei contratti di Floral Care (spec
  SUB-01 P0) e l'inizio e la fine dei contratti nella cronologia del cliente.
- **Il fiorista (it-IT):** nella pagina del contratto «Metti in pausa» (dal giorno scelto, fino a un
  giorno compreso o finché non lo riprende; il dialogo dice quante visite saltano; «Sì, ho avvisato
  il cliente»), l'avviso della pausa con «Riprendi» o «Annulla la pausa»; i segni «In pausa» e
  «Pausa in programma» nell'elenco e nella scheda del cliente; nei giorni di pausa nessuna visita
  (spostare, visita extra, «Aggiungi date», blocchi, fasce con meno posti); la cronologia del cliente
  con conferma, pausa, ripresa e fine dei contratti.
- **Il cliente (es-MX):** in Mi Floral Care «Tus visitas están en pausa del … al …»; «Cambiar fecha»
  non propone i giorni di pausa.
- **Sotto:** migrazioni `care_pause_enum` (`PAUSE` fra i motivi di annullamento e di credito) e
  `care_pauses` (la chiave delle visite generate senza le righe della pausa, `portal_read` sulla
  tabella delle pause), poi `care_pause_visits` e `care_pause_generated` dalla revisione (la pausa
  su ogni visita che ha annullato, e fin dove le visite c'erano già quando è nata); il dominio `floral-care-pause.ts`; i servizi `care-pauses.ts` con i giorni
  di pausa evitati in ogni posto che cerca un giorno; `floral_care_pausas.csv` nell'esportazione.
  Commit `7f0c5ca` (dominio), `7d38a64` (migrazioni), `dd7ceaa` (servizi e
  `care-pause.test.ts`), `a5571da` (pagine, testi ed E2E `floral-care-pause.spec.ts` a 320 px),
  poi i documenti (ADR-097, V1_SCOPE righe 4 e 9, FLORAL_CARE_PLAN, ARCHITECTURE, CLAUDE.md §4.3).
- **Revisione (30/11, `/code-review xhigh` e l'elenco fisso):** 9 punti (4 importanti, 5 minori),
  tutti corretti con un test ciascuno (in ADR-097). I più importanti: «Riprendi» ora rimette solo
  le visite annullate da quella pausa, nel giorno e nella fascia dove erano (una nuova migrazione,
  `care_pause_visits`, lega ogni visita annullata alla sua pausa), così niente visite doppie con le
  date scelte a mano e nessuna visita spostata persa; una visita extra nei giorni di pausa ferma la
  pausa (il dialogo lo dice); durante una pausa il calendario non si cambia («Cambia calendario»
  non c'è). Poi: una fine prima di una pausa in programma la toglie, le visite tornate in un giorno
  chiuso si contano nel messaggio, la cronologia dice «ripresa» per una pausa da oggi ripresa oggi.
  Dal ripasso con l'elenco fisso un decimo punto: una pausa dopo un cambio di calendario che parte
  più avanti creava alla ripresa le visite del calendario nuovo prima del suo giorno; ora la pausa
  ricorda fin dove le visite c'erano già (migrazione `care_pause_generated`) e ogni visita torna con
  la sua versione. Test: `care-pause.test.ts` 20 (9 nuovi, con la prova di mutazione sui più
  delicati), i testi della pausa nelle tre lingue in `care-pause-texts.test.ts`.
- **PROPOSTO e DA VALIDARE:** in ADR-097 (niente di nuovo da validare).
- **Controlli e staging:** lint, formato, tipi, 1029 test del core, 142 del database, 1086 di
  dominio e web, build ed E2E completo in locale 145/145; CI run 439 verde su `82d9f33` (E2E
  compreso). Merge `98de616` su `staging` (a nome del founder), CI run 440 verde; le migrazioni
  `care_pause_enum`, `care_pauses`, `care_pause_visits` e `care_pause_generated` le applica il
  deploy di Vercel. Nessuna variabile nuova.
- **Prossimo:** il Diseñador (V1 riga 12): i contenitori con la loro forma e la misura del ramo nel
  boceto, la foto di copertina di un disegno e «Tutte le versioni» (lo storico delle immagini);
  piano di dettaglio pronto, poi i passi S1–S5.

### V1 passo 7 «Email e promemoria» (30/11, ADR-096) — su staging

- **Perché:** il passo 7 di `docs/V1_SCOPE.md` §5 («Impostazioni della fioreria ed email ai clienti
  e al team»); restavano le due voci della riga 13: il preventivo per email al cliente (prima solo
  WhatsApp e link pubblico) e i promemoria interni (consegne del giorno, ricorrenze, manutenzioni;
  spec ORD-01 P0).
- **Il fiorista (it-IT):** «Segna come inviato» apre un dialogo con «Mandalo anche per email a …»
  già spuntata, solo quando un'email può partire (fioreria reale, cliente con l'email, preventivo del
  banco); nella scheda «Condividi il link» «Mandato per email il … (N volte)», «Puoi rimandarlo
  dalle …» e «Manda per email» (non prima di 10 minuti, al massimo 5 volte); l'email «Aceptaron la
  cotización COT-…» a proprietari e gerenti quando il cliente accetta dal link. «Le mie notifiche»
  dal menu della persona, con «Ricevi il riassunto del giorno per email» (acceso di default per
  proprietario e gerente, spento per lo staff). Ogni mattina, con il lavoro di ogni giorno, il
  riassunto: gli ordini di oggi da fare con «(tú)» su quelli assegnati, le visite di Floral Care, i
  numeri di domani, le date speciali dei clienti dei prossimi 7 giorni; niente se il giorno è vuoto;
  in fondo «Ya no quiero este resumen», che lo spegne con un clic senza accedere.
- **Il cliente (es-MX):** l'email «{Florería} te envía la cotización COT-…» con le righe, il totale,
  la validità, le note, il piano «Se repite cada semana» se c'è e «Ver y aceptar la cotización»; la
  pagina pubblica del preventivo mostra il piano della settimana e il testo prima di «Aceptar
  cotización» (mancava, M7-1).
- **Sotto:** migrazione `quote_email_daily_summary` (`Quote.emailCount` e `lastEmailedAt` con il
  CHECK, `Membership.dailySummary`, `DailySummaryEmail` con l'enum `SENDING | SENT | FAILED |
SKIPPED` e la RLS, `app_daily_summaries_due` con l'ordine che cambia ogni giorno); il dominio
  (`quoteEmailRecipient`, `quoteEmailProblem`, `buildDailySummary` con le parti per permesso); i
  servizi `markQuoteSent` ed `emailQuoteToCustomer` (posto nel contatore e link sotto il lock,
  l'email dopo il commit, il posto restituito se la posta non parte), il lavoro
  `jobs/daily-summary.ts` dentro la manutenzione (8 secondi, presa in carico per persona e giorno, 3
  tentativi), «Le mie notifiche» (`tenant:read`, solo la propria riga) e il link firmato per
  spegnere. Commit `ef73a75` (dominio), `0026c79` (migrazione), `ecace7f` (servizi e lavoro),
  `94a9e37` (pagine, testi ed E2E `email-reminders.spec.ts` a 320 px), poi i documenti (ADR-096,
  V1_SCOPE riga 13, ARCHITECTURE).
- **Limiti noti** (ADR-096): il tetto di 8 secondi dentro i 60 della rotta, con la Cron una volta al
  giorno (una fioreria che il giro non raggiunge salta quel giorno); `DailySummaryEmail` senza
  pulizia; il link del preventivo allungato solo dall'email.
- **PROPOSTO e DA VALIDARE:** in ADR-096 (niente di nuovo da validare).
- **Revisione del blocco** (`/code-review xhigh` e l'elenco fisso): 11 punti, tutti corretti con un
  test ciascuno (ADR-096, «Revisione del blocco»). I più importanti: una bozza con «Valido fino al»
  già passato non si invia più; un riassunto fallito si riprova subito nello stesso giro; la
  giornata si legge tutta (prima con dei tetti) e le date speciali si filtrano nel database; il link
  dell'email vale come uno nuovo; un errore dopo l'invio non fa più dire «non partita» a un'email
  arrivata; l'accettazione dal link resta anche se l'email alla fioreria non si prepara; l'email di
  un preventivo settimanale ha il subtotale e la consegna. Commit `44593b5` (preventivi) e `819b2f1`
  (riassunto).
- **Controlli della chiusura:** lint, formato, tipi, 2215 test, migrazioni uguali allo schema,
  build; E2E completo in locale 144 su 144. CI run 430 verde su `819b2f1`, E2E compreso.
- **Staging:** merge `69d2f57` su `staging` (autore il founder, ADR-041), CI run 431 verde. La
  migrazione `quote_email_daily_summary` la applica il deploy di Vercel; nessuna variabile nuova.
- **Prossimo:** la pausa dei contratti di Floral Care (V1 righe 4 e 9), con il suo piano di
  dettaglio (ADR-097).

### Marketplace M7-2 «Cambi, pausa e numeri» (30/11, ADR-095) — su staging

- **Chi compra:** in «Tu suscripción» «Pausar mis entregas» (dalla consegna che può ancora cambiare,
  fino a una consegna o finché non la riprende), lo stato della pausa (sua o della fioreria) con
  «Reanudar» o «Cancelar la pausa» per la sua, le consegne «En pausa»; in cima «{Florería} te propone
  un cambio» con il messaggio, prima e dopo, da quale consegna vale, «Aceptar cambio» e «No, gracias»
  con un motivo facoltativo, poi la risposta data; «Mi cuenta → Flores cada semana» con la prossima
  consegna, «Activa / En pausa / Terminada» e «Cambio por revisar»; le email della pausa e della
  ripresa della fioreria e del cambio proposto.
- **Il fiorista:** nella pagina dell'abbonamento la scheda «Pausa» («Metti in pausa», «Riprendi»,
  «Annulla la pausa», «Sì, ho avvisato il cliente» per il banco) e la scheda dei cambi (in attesa con
  «Ritira», il «no» con il motivo e «Tieni com'era», l'ultimo applicato); la pagina «Cambia
  l'abbonamento» (voci, prezzi, voci nuove, sconto, consegna o ritiro con l'indirizzo, costo di
  consegna, fascia dello stesso giorno, messaggio, il totale prima e dopo; «Manda al cliente» o
  «Applica il cambio» al banco); nell'elenco i segni «In pausa», «Pausa in programma», «Cambio in
  attesa», «No al cambio» e il filtro dei «no» usato da «Da gestire»; Report → «Abbonamenti»; la
  cronologia del cliente; le email della pausa e della ripresa di chi compra e della sua risposta.
- **Sotto:** migrazione `subscription_pauses_changes` (`CustomerSubscriptionPause`,
  `CustomerSubscriptionChange` con i CHECK, un cambio in attesa per abbonamento, RLS e la guardia
  delle richieste, le funzioni di «Descargar mis datos»); la pausa nelle regole di tutte le consegne
  (lavoro, capienza, prossima consegna, giorni chiusi); `applySubscriptionChangeTx` comune; il ritiro
  del cambio alle quattro fini; esportazioni `suscripciones_pausas.csv` e
  `suscripciones_cambios.csv`. Commit `0ad43ec` (dominio), `c39d12b` (migrazione), `581d9d0` (pausa),
  `b3c6cce` (cambio), `4e01e68` (numeri, «Mi cuenta», cronologia, esportazioni), `a261379` (pagine
  della fioreria), `807b51f` (pagine di chi compra), poi E2E `marketplace-weekly.spec.ts` allungato
  (cambio accettato, pausa tolta dalla fioreria, «Mi cuenta», Report) a 320 px e documenti.
- **Rispetto al piano:** gestire un abbonamento già nato (salti, pausa, cambio, fine) non chiede il
  piano, solo crearlo (ADR-095); chi compra riprende solo una pausa sua.
- **PROPOSTO e DA VALIDARE:** in ADR-095 (M7-2); bozze legali aggiornate (termini per chi compra
  §6 bis, aviso de privacidad) e `legal:sync`.
- **Revisione di tutto M7** (`/code-review xhigh` su `e2b8c17^..HEAD` e l'elenco fisso): 5 punti,
  4 corretti con un test ciascuno (ADR-095, «Revisione di tutto M7»): il lavoro di ogni giorno ora
  salta le consegne in pausa (prima tornavano a ogni giro e potevano lasciare gli altri senza
  ordine); il Report non conta più «In pausa» dopo la fine di un abbonamento; una consegna in pausa
  non si salta, con il messaggio giusto; alla cancellazione del conto finiscono tutti gli
  abbonamenti aperti, anche oltre le ultime 100 richieste. Il quinto (il piano non chiesto per
  gestire gli abbonamenti già nati) resta per scelta, scritto in ADR-095.
- **Controlli della chiusura:** lint, formato, tipi, 2154 test (domain, db e web 1176, core 978),
  migrazioni uguali allo schema, build; E2E completo in locale 143 su 143. CI run 421 verde su
  `a7aeac4`, E2E compreso.
- **Staging:** merge `0090e13` su `staging` (autore il founder, ADR-041), CI run 422 verde. Le
  migrazioni nuove (`delivery_subscriptions`, `subscription_review_rule`,
  `subscription_pauses_changes`, `subscription_due_pauses`, `buyer_open_subscriptions`) le applica
  il deploy di Vercel; nessuna variabile nuova.
- **Prossimo:** il giro del marketplace approvato il 25/11 è finito, tranne M9-2 (aspetta le tre
  risposte del founder sui costi). Poi il resto della V1 (`docs/V1_SCOPE.md`), con il piano di
  dettaglio del blocco dopo prima di partire.

### Marketplace M7-1 «L'abbonamento e gli ordini automatici» (30/11, ADR-095) — su staging

- **Chi compra:** nel modulo «Flores cada semana» «Así funciona», solo le fasce del giorno scelto e
  la prima consegna detta subito (con l'avviso se cade in un giorno chiuso); «Tu cotización» con il
  piano, il costo di consegna e il prezzo a consegna; accettata, «Tu suscripción» nella pagina della
  richiesta con le prossime 8 consegne, «Saltar esta entrega» e «Quiero recibirla» fino a 3 giorni
  prima, «Ver pedido», gli ordini dell'abbonamento e «Cancelar suscripción»; i segni in «Mis
  solicitudes» e «Mis pedidos»; nell'ordine «Es una entrega de tu suscripción» con «Ver mi
  suscripción»; le email (inizio, l'ordine della settimana, consegna saltata o rimessa, fine).
- **Il fiorista:** la scheda «Ogni settimana» nel preventivo (già compilata da una richiesta;
  «Si ripete ogni settimana» per i clienti del banco); «Crea l'abbonamento» dalla richiesta o dal
  preventivo accettato, con le prime 8 consegne e «Conferma l'abbonamento»; Ordini → «Abbonamenti»
  (attivi e finiti, ricerca) e la pagina dell'abbonamento con «Salta questa consegna», «Annulla il
  salto», gli ordini nati e «Termina l'abbonamento»; il filtro «Solo abbonamenti» e il segno negli
  ordini; Ordini → Giorno e Calendario con le consegne in programma (contate nella capienza); le
  chiusure dicono quante consegne di abbonamenti saltano; «Da gestire» dice «crea l'ordine o
  l'abbonamento».
- **Sotto:** migrazioni `delivery_subscriptions` (piano nel preventivo, abbonamento `DELIVERY`, voci,
  salti, `Order.subscriptionId`/`subscriptionDate` con l'indice unico, guardia delle richieste,
  funzioni del lavoro e di «Descargar mis datos») e `subscription_review_rule`; apartados e inventario
  sullo scope senza utente; il lavoro di ogni giorno `jobs/delivery-subscriptions.ts`; Report,
  archivio, conto e fioreria eliminati, esportazioni. Commit `e2b8c17` (dominio), `df83d26`
  (migrazione), `59ab8f6` (apartados), `34ce6ea`, `6e17334`, `2169564`, `1a0c430`, `a81c1e8`
  (servizi), `7a70564` (pagine della fioreria), `15e65be` (pagine di chi compra), poi E2E
  `marketplace-weekly.spec.ts` a 320 px e documenti.
- **Trovato con l'E2E e corretto:** con un piano che parte fra qualche settimana «le prossime 8
  consegne» erano meno di 8 (si contavano entro 8 settimane da oggi) e l'elenco poteva dire «nessuna
  consegna»: ora si contano dalla prima. La «prossima consegna» dell'elenco e della pagina segue le
  stesse regole: né saltata, né in un giorno chiuso, né con l'ordine annullato. Con i test (dominio e
  servizio).
- **PROPOSTO e DA VALIDARE:** in ADR-095; le quattro domande al founder con i default (si paga per
  consegna, prezzo dal preventivo, solo ogni settimana, l'entitlement di Floral Care).
- **Dopo:** M7-2 «Cambi, pausa e numeri» (sopra).

### Marketplace M8-2 «Opinioni, ordina di nuovo e report online» (30/11, ADR-094) — su staging

- **Chi compra:** nella pagina dell'ordine consegnato o ritirato, fino a 30 giorni dopo, «¿Cómo te
  fue?» con le stelle e un commento facoltativo, poi «Eliminar mi opinión»; l'email «¿Cómo te fue con
  tu pedido PED-…?» il giorno dopo (una volta, solo senza opinione); «Pedir de nuevo» anche dalle
  righe di «Mis pedidos», con il modulo d'ordine che riparte dagli stessi dati di consegna. Nella
  vetrina «★ 4,8 · 23 opiniones» dalla terza opinione visibile, la sezione «Opiniones» e la pagina
  `/f/<slug>/opiniones`; nella ricerca «★ 4,8 (23)».
- **La fioreria:** nell'ordine «Opinione del cliente» con «Rispondi» (pubblica) e «Segnala a
  Gardelia»; Ordini → «Opinioni» con la media e i filtri «Da rispondere», «Segnalate», «Tutte»; in
  «Da gestire» le opinioni da rispondere; un'email ai gestori per ogni opinione nuova (senza il
  testo); «Ripeti l'ordine» in ogni ordine (una bozza ai prezzi di oggi che riparte da modo,
  indirizzo e chi riceve, e dice da dove nasce); Report → «Negozio online» accanto a «Vendite».
- **Gardelia:** le operazioni di piattaforma `reported-reviews`, `hide-review` e `keep-review`
  (`docs/DEPLOY_VERCEL.md` §8.9).
- **Tecnica:** migrazioni `order_reviews` (`OrderReview` con la RLS e la guardia di chi compra,
  `Order.firstResponseAt` ricostruito per gli ordini di prima, `REVIEW_ASK` fra gli avvisi, le
  funzioni per l'email del giorno dopo, «Descargar mis datos» e la ricerca), `buyer_orders_reorder`
  (`can_reorder` in «Mis pedidos») e `order_repeat_source` (`Order.repeatedFromOrderId`); permesso
  nuovo `reviews:manage`; il lavoro di ogni giorno ha il passo `orderReviewsAsked`. Nessuna variabile
  nuova.
- **Passi:** S1 `86dc446` dominio, S2 `43c85c9` migrazione, S3 `079434a`…`a87c269` servizi
  (`order-reviews.test.ts`, `online-report.test.ts`, `repeat-order.test.ts`), S4 `c3dc45e`
  (chi compra), `774e5a1` (la fioreria), `05625d9` (vetrina e ricerca), poi i testi degli errori
  (`review-texts.test.ts`) e l'E2E `marketplace-reviews.spec.ts` a 320 px; S5 documenti (ADR-094,
  CLAUDE.md §4.3, ARCHITECTURE, MARKETPLACE_FLOWS §12, V1_SCOPE, DEPLOY_VERCEL, bozze legali).
- **Controlli:** lint, formato, tipi, 1990 test (189 file), migrazioni uguali allo schema, build. E2E
  in locale: `marketplace-reviews.spec.ts` verde (al primo giro solo l'indirizzo atteso di «Pedir de
  nuevo» nel test era scritto male) e 27 su 27 delle pagine toccate (vetrina, ricerca, Ordini,
  Report, Home, telefono).
- **PROPOSTO e DA VALIDARE:** in ADR-094 (M8-2), con quattro cambi dal piano: la colonna
  `repeatedFromOrderId` (senza, una bozza ripetuta col ritiro non si distingueva da una nuova), le
  schede dei Report, il mese delle opinioni nel fuso della fioreria, «Ver todas» nell'anteprima verso
  Ordini → «Opinioni».
- **Revisione di tutto M8 (30/11, ADR-094 «Revisione di tutto M8»):** `/code-review` xhigh e
  l'elenco fisso, 14 punti (7 importanti), corretti ognuno con il suo test: le email confrontate
  uguali (Prisma `insensitive` è un ILIKE: `customer-email.ts`, anche nelle operazioni di
  piattaforma, e la regola in `conventions.test.ts`); il riempimento della prima risposta ripetuto
  con la RLS aperta (`20261130235000_order_first_response_backfill`) e la regola per tutte le
  migrazioni di dati (`migrations-conventions.test.ts`); «Pedir de nuevo» con `isPublished` e solo
  con qualcosa da rimettere nel carrello (`20261130234500_buyer_orders_reorder_rule`); il luogo di
  Google con «Pedir de nuevo» e «Ripeti l'ordine»; «Armado en ramo» solo con i suoi fiori; i telefoni
  «+55 …» messicani e +1 di 11 cifre; nessuna risposta a un'opinione nascosta; il dialogo di
  «Eliminar mi opinión» senza date passate; il riepilogo delle opinioni letto una volta; CLAUDE.md
  §4.3 e §5 allineati. Due lasciati come sono, con il perché (ADR-094).
- **Controlli della chiusura:** lint, formato, tipi, 2004 test (190 file), migrazioni uguali allo
  schema, build; E2E completo in locale 141 su 142 al primo giro (`marketplace-services.spec.ts` si
  fermava ai massimi di 20 servizi e 6 foto lasciati dalle esecuzioni di prima nel database locale:
  ora li archivia prima di partire, `018cf8e`), poi verde. CI run 397 verde su `018cf8e`,
  E2E compreso.
- **Staging:** merge `c82893a` su `staging` (autore il founder, ADR-041), CI run 398 verde. Le
  migrazioni nuove (`buyer_marketing`, `buyer_occasion_shops`, `order_reviews`,
  `buyer_orders_reorder`, `order_repeat_source`, `buyer_orders_reorder_rule`,
  `order_first_response_backfill`) le applica il deploy di Vercel; nessuna variabile nuova.
- **Prossimo:** M7 «Fiori ogni settimana», con il piano di dettaglio in `docs/MARKETPLACE_FLOWS.md`
  §13; M9-2 aspetta le tre risposte del founder sui costi.

### Marketplace M8-1 «Consenso, date speciali e codici online» (30/11, ADR-094) — su staging

- **Chi compra:** nel modulo d'ordine «Código de descuento» con «Aplicar» (il codice personale della
  promo arrivato per email vale online, lo sconto lo calcola il server), «¿Es para una fecha
  especial?» con «Recordármela cada año», la casella spenta «Quiero recibir promociones de
  {florería}» e, con lei, «Y que {florería} me mande una promoción para esa fecha»; la stessa
  casella nelle richieste dei servizi e nella prenotazione di Floral Care; il nome dell'indirizzo
  salvato; i telefoni di altri paesi con «+». In «Mi cuenta» le pagine «Mis fechas especiales» (fino
  a 30, con il promemoria e i giorni prima) e «Promociones de tus florerías» con «Ya no quiero
  promociones». Il promemoria di Gardelia arriva qualche giorno prima di una data, con «Pedir en
  {florería}» e il «no» con un clic.
- **La fioreria:** nella scheda del cliente da dove viene il consenso e le date «Del cliente en
  línea» (anche nel Calendario); in Promociones → «Descuentos» il codice «En un pedido» con il link
  all'ordine; nell'ordine il riquadro del codice con «Quitar el código»; le email dell'ordine con lo
  sconto accanto al totale; l'email della promo con «Úsalo en tu pedido en línea».
- **Tecnica:** migrazioni `buyer_marketing` (fonte del consenso, date e promemoria di chi compra con
  la RLS per utente, il codice sull'ordine con la fotografia e un indice unico sugli ordini non
  annullati, due funzioni DEFINER) e `buyer_occasion_shops` (il nome della fioreria delle date e un
  indice per i consensi per email); il lavoro di ogni giorno ha un terzo passo, `runBuyerReminders`
  (`buyerReminders` nella risposta del cron). Nessuna variabile nuova.
- **Passi:** S1 `defc543` dominio, S2 `812aeaa` migrazione, S3 `49eeb08` servizi
  (`buyer-marketing.test.ts`, `online-promo-codes.test.ts`, `buyer-reminder-email.test.ts`), S4
  `2b666ad` pagine ed E2E `marketplace-loyalty.spec.ts` a 320 px, S5 documenti (ADR-094, CLAUDE.md
  §4.3, ARCHITECTURE, MARKETPLACE_FLOWS §12, V1_SCOPE, ORDERS_MARKETPLACE_PLAN, bozze legali).
- **Controlli:** lint, formato, tipi, 1933 test (182 file), migrazioni uguali allo schema, build.
  E2E completo in locale: 137 su 141 al primo giro. I 4 rossi:
  - «Mi cuenta» cercava il vecchio testo dell'errore del telefono (`c24957e`);
  - le due prove delle richieste dei servizi hanno trovato un errore vero: l'aiuto delle caselle nuove
    stava dentro l'etichetta e ne allungava il nome (anche per i lettori di schermo); ora è una
    descrizione collegata (`CheckboxField`, `34168f4`);
  - i messaggi di Floral Care: un'attesa a tempo, passa da sola;
  - dopo le correzioni, rifatte le 6 prove toccate (conto, richieste, messaggi, ordine online,
    prenotazione, M8-1): 10 su 10.
- **PROPOSTO e DA VALIDARE:** in ADR-094 (con quattro scostamenti dal piano: niente «Quitar» per il
  codice nel modulo, niente limite di prove su «Aplicar», i promemoria falliti riprovati al giro
  dopo, la data dell'ordine già scritta); aviso de privacidad e termini per chi compra aggiornati.
- **Prossimo:** il piano di dettaglio di M8-2 «Opinioni, ordina di nuovo e report online», poi M8-2,
  poi la revisione minuziosa di tutto M8, staging e il recap; poi M7.

### Marketplace M4 — chiusura: revisione minuziosa di tutto M4 (30/11, ADR-093) — su staging

- **Revisione:** `/code-review` a livello xhigh su tutto il diff di M4 (M4-1 e M4-2, da `07c1925`),
  più la mia rilettura con l'elenco fisso. 11 punti dalla revisione (10 corretti, 1 lasciato com'è
  perché è il PROPOSTO 7) e 2 trovati da me, ognuno con il suo test (`df3892b`):
  - i giorni per accettare copiati sull'ordine all'invio (`Order.acceptDays`, migrazione
    `order_accept_days`): cambiarli vale per gli ordini che arrivano dopo, come prometteva il
    servizio (prima un ordine a cui avevamo scritto «3 giorni» si annullava dopo 1);
  - «Accetta» dopo la scadenza risponde `order_expired` anche senza email da mandare;
  - i testi del giorno e della fascia pieni all'invio (le chiavi non tornavano: chi compra vedeva
    «dato non valido»), con un test su tutti i codici d'errore di consegne e modulo d'ordine;
  - una fascia con tutti i giorni tolti è un errore, non «tutti i giorni»;
  - nella ricerca per indirizzo chi fa solo il ritiro ha un gruppo suo («para recoger en la
    tienda»);
  - fuori zona, a chi consegna soltanto non si propone il ritiro;
  - gli errori accanto al modo di consegna e alle fasce di «Prepara il giorno»;
  - le stesse date di una chiusura due volte sono una chiusura sola (mio);
  - `tenantId` esplicito nelle scritture nuove; tolta una funzione che nessuno usava.
- **Trovati dall'E2E completo:**
  - l'E2E della capienza non reggeva gli ordini lasciati dai giri di prima nel database locale:
    ora sceglie due giorni senza ordini (`118f367`);
  - di prima (ADR-081): con più di 200 fiori compatibili un fiore mancante mandava in errore la
    pagina dell'ordine; i sostituti si controllano a gruppi di 200, con il test.
- **Controlli:** lint, formato, tipi, 1867 test (177 file), build; E2E completo in locale.
- **CI e staging:** CI run 370 verde su `a31408f` (commit delle correzioni), E2E compreso; le run
  368 e 369 annullate dai push dopo, la 367 su `7aea206` (documenti di M4-2) verde. Merge `189ba64`
  su `staging` (`--no-ff`, autore il founder), CI run 371 verde su `staging`. Le migrazioni
  `delivery_calendar`, `delivery_capacity` e `order_accept_days` le applica il deploy di Vercel;
  nessuna variabile nuova.
- **Prossimo:** M8 «Clienti che tornano», con il piano di dettaglio in `docs/MARKETPLACE_FLOWS.md`
  §12; M9-2 dopo le risposte del founder sui costi.

### Marketplace M4-2 «Capienza, giorni di punta e zona» (30/11, ADR-093) — su staging

- **Piano:** `docs/MARKETPLACE_FLOWS.md` §11 (piano di dettaglio del 30/11, dopo M4-1).
- **Fatto:**
  - S1 dominio (`9d64b99`): limiti per fascia e per giorno, i limiti di una data con il giorno
    preparato al posto di quelli di sempre, giorno e fascia pieni, il calendario con i pieni, il
    primo giorno che salta i pieni, l'avviso del banco, lo schema di «Prepara il giorno», una zona di
    consegna (`deliveryZoneKm`) per ricerca, vetrina e ordine;
  - S2 migrazione `delivery_capacity` (`8ece9a4`): `DeliveryWindow.capacity`,
    `Tenant.deliveryDailyCapacity`, `DeliveryDayPlan` e `DeliveryDayWindowCapacity` con CHECK, FK
    composite e RLS; 3 test RLS (i CHECK e la fascia cancellata che porta via i suoi limiti,
    l'isolamento fra fiorerie, la fascia di un'altra fioreria rifiutata anche nel contesto di
    sistema), più l'inventario delle tabelle che le controlla da solo;
  - S3 servizi (`31aa08f`): limiti e conti in `loadOrderDaysTx`, l'invio che riconta sotto il lock
    per fioreria e giorno, Impostazioni (capienza delle fasce e del giorno, giorni preparati, giorni
    di punta), `getDeliveryLoad` per il banco, Ordini → Giorno e Calendario, la zona in vetrina,
    ricerca e invio; `delivery-capacity.test.ts` (13 test, con due invii insieme sull'ultimo posto e
    l'isolamento A↔B);
  - S4 pagine (`29d6a65`, `3b85910`): Impostazioni → Consegne («Ordini al massimo», «Ordini al
    giorno al massimo», «Giorni speciali» con «Prepara il giorno»), il calendario e le fasce «Sin
    lugar» nel modulo d'ordine, gli errori dell'invio, Ordini → Giorno («1 su 1», «Piena») e
    Calendario (pieni e preparati), gli avvisi al banco, la zona in vetrina; testi nelle tre lingue;
    E2E `delivery-capacity.spec.ts` a 320 px;
  - S5 documenti: ADR-093 con M4-2, ARCHITECTURE, MARKETPLACE_FLOWS §11, V1_SCOPE,
    ORDERS_MARKETPLACE_PLAN, termini per chi compra (§3) e `docs/legal/README.md` punto 12,
    `legal:sync`.
- **Controlli:** lint, formato, tipi, 1840 test (176 file); E2E toccati verdi in locale
  (`delivery-capacity` e i 39 dei flussi di consegna, ordini, vetrina e negozio online).
- **Da confermare dal founder:** i PROPOSTO di M4-2 (ADR-093).
- **Prossimo:** la revisione minuziosa di tutto M4 (`/code-review` xhigh e l'elenco fisso), le
  correzioni con un test ciascuna, i controlli completi con l'E2E completo, la CI, staging e il
  recap; poi il piano di dettaglio di M8.

### Marketplace M4-1 «Giorni e orari» (30/11, ADR-093) — su staging

- **Piano:** `docs/MARKETPLACE_FLOWS.md` §11. Due rilasci: M4-1 «Giorni e orari» (qui) e M4-2
  «Capienza, giorni di punta e zona», con il suo piano di dettaglio prima di partire.
- **Fatto:**
  - S1 dominio (`07c1925`): fasce con i loro giorni, chiusure per data, ora limite per gli ordini di
    oggi (anche nel fuso della fioreria), il calendario dei 60 giorni con lo stato di ogni giorno, la
    scadenza con i giorni della fioreria, gli schemi delle Impostazioni;
  - S2 migrazione `delivery_calendar` (`fb49939`): `DeliveryWindow.weekdays`, `DeliveryClosure` con
    RLS, `OnlineStore` con modi, ora limite (14:00 a chi aveva già l'anticipo 0) e giorni per
    accettare, le funzioni della scadenza e del promemoria con i giorni della fioreria, la ricerca
    con modi, ora limite e chiusure; test RLS e le funzioni SQL contro il dominio;
  - S3 servizi (`b463bf9`, `06d640a`, `db81510`): Impostazioni (giorni delle fasce, chiusure con il
    conteggio degli ordini, «Ordini online»), il lettore unico `loadOrderDaysTx`, modulo d'ordine con
    il calendario e invio che ricontrolla modo, giorno e fascia, vetrina e ricerca, «Accetta» e le
    risposte di chi compra dopo la scadenza che annullano l'ordine (`expirePendingOrderIfDueTx`),
    Ordini → Giorno e Calendario con le chiusure; `delivery-calendar.test.ts`;
  - S4 pagine (`72fa958`, `901ab53`): Impostazioni → Consegne e → Negozio online → «Ordini online»,
    il calendario del modulo d'ordine, vetrina e ricerca con modi e chiusure, i testi con i giorni
    della fioreria, Ordini → Giorno e Calendario, gli avvisi al banco (data chiusa, fascia fuori
    giorno); testi nelle tre lingue; E2E `delivery-calendar.spec.ts` a 320 px e gli aiuti del
    calendario negli E2E di prima;
  - S5 documenti: ADR-093, ARCHITECTURE, MARKETPLACE_FLOWS §11, V1_SCOPE, termini per chi compra
    (§3) e `docs/legal/README.md` punto 12, `legal:sync`.
- **Controlli:** lint, formato, tipi, 1814 test (174 file), build; E2E toccati verdi in locale
  (`delivery-calendar`, `delivery`, `errors`, `marketplace-*`, `storefront*`, `online-store`,
  `orders`, `orders-day`, `public-links`, `buyer-privacy`).
- **Da confermare dal founder:** i PROPOSTO di M4-1 (ADR-093), fra cui la prossima chiusura in
  vetrina sui 60 giorni del calendario invece dei 14 del piano.
- **Prossimo:** M4-2 (sopra), poi la revisione minuziosa di tutto M4, i controlli completi, la CI,
  staging e il recap.

### Marketplace M9 «Disegna il tuo ramo» (29/11, ADR-092) — M9-1 su staging (30/11)

- **Piano:** `docs/MARKETPLACE_FLOWS.md` §10. Due rilasci: M9-1 «Componi e ordina» (il fiorista
  sceglie cosa offrire con un consenso per articolo; chi compra compone con le foto, vede prezzo e
  boceto, ordina; nessuna IA) e M9-2 «Vista realistica con l'IA» sui crediti della fioreria, con i
  limiti al giorno e un budget suo.
- **M9-1 fatto:**
  - S1 dominio (`1bd9e7b`): cosa si può offrire, il cookie `gardelia_design`, il colore di carta e
    nastro, la descrizione della riga, lo schema dell'ordine con il ramo e la chiave d'invio;
  - S2 migrazione `storefront_designer` (`210600f`): `CatalogItem.isDesignerOnline`,
    `OnlineStore.designerEnabled`, `BouquetConfiguration.origin`, `Order.submitKey`,
    `OrderLine.sketchKey`, con i CHECK e 6 test RLS;
  - S3 servizi (`cbf9efd`, `e7d013c`): consenso e scheda della fioreria, pagina, boceto e foto per
    chi compra, l'invio con il ramo (disegno `STOREFRONT`, riga del Diseñador, boceto salvato,
    chiave d'invio), i lettori (immagine della riga, Designer solo `SHOP`, «Pedir de nuevo», barra
    «Tu pedido», `catalogo.csv`, cancellazione della fioreria);
  - S4 pagine (`b989842`, `0ee72ac`): Impostazioni → Negozio online, Catalogo (filtro, segno,
    «Offri» e «Togli»), la scheda dell'articolo; la scheda in vetrina, `/f/<slug>/disena`, «Ver mi
    ramo», le rotte del boceto e delle foto, il blocco nel modulo d'ordine; testi nelle tre lingue;
    E2E `storefront-designer.spec.ts` a 320 px;
  - S5 documenti: ADR-092, ARCHITECTURE, MARKETPLACE_FLOWS §10, V1_SCOPE, ORDERS_MARKETPLACE_PLAN,
    aviso de privacidad §7 e termini per chi compra.
- **Da confermare dal founder:** se M9 serve per il lancio (`docs/V1_SCOPE.md` §4 lo metteva dopo la
  V1, l'ordine dei blocchi del 25/11 subito dopo M2); i PROPOSTO di M9-1 (ADR-092); per M9-2 il
  budget delle viste dei clienti, i tentativi non verificati pagati dalla piattaforma, i crediti
  compresi nel piano o solo quelli comprati.
- **Revisione di M9-1** (`/code-review` xhigh e l'elenco fisso, 30/11): 13 correzioni, ognuna con
  il suo test dove si può provare:
  - il ramo disegnato vive con il Designer di bouquet nel piano (la scheda resta per spegnerlo;
    `storefront-designer-plan.test.ts` con i piani veri);
  - il modulo d'ordine con il solo ramo (`checkoutView`); dopo «Tu ramo cambió» la pagina si
    rilegge da sola (E2E con il prezzo cambiato mentre chi compra è nel modulo);
  - il disegno letto sempre dal cookie (`useStoreDesign`), scritto solo dai clic;
  - la chiave d'invio legata al contenuto: lo stesso modulo con un ordine diverso fa un ordine nuovo;
  - «Pedir de nuevo» per un ordine con il solo ramo, solo con il designer acceso, e l'avviso quando
    sostituisce un ramo in corso;
  - il boceto come aiuto (un errore nel disegnarlo o nel salvarlo non ferma l'ordine), un tetto di
    30 boceti al minuto per persona (`requestWindow`, lo stesso di Google Places);
  - niente scheda né pagina con tutti i fiori offerti esauriti; la chiave React per articolo; il
    `tenantId` esplicito nell'aggiornamento del consenso.
- **Controlli:** lint, formato, tipi, 1774 test (172 file), build ed E2E completo in locale (138 su
  138).
- **CI e staging:** CI run 352 verde su `e45dcbb` (commit delle correzioni), E2E compreso; la run 351
  su `d986851` era verde. Merge `54b4e20` su `staging` (`--no-ff`, autore il founder), CI run 353
  verde su `staging`. La migrazione `storefront_designer` la applica il deploy di Vercel; nessuna
  variabile nuova.
- **Prossimo:** M9-2 con il suo piano dopo le risposte del founder; intanto M4 «Calendario e
  capienza», con il piano di dettaglio in `docs/MARKETPLACE_FLOWS.md` §11.

### Marketplace M2 — chiusura: revisione minuziosa di tutto M2 (29/11, ADR-091) — su staging

- **Revisione:** `/code-review` a livello xhigh su tutto il diff di M2 (M2-1 e M2-2, da
  `f832053`), più la mia rilettura con l'elenco fisso (isolamento A↔B e 404, permessi in ogni
  servizio e azione, guardia di chi compra, RLS e CHECK, denaro in interi e solo dal server, doppi
  invii, conteggi, tre lingue e 320 px, email dopo il commit e senza testi privati, registro senza
  PII, documenti).
- **Dieci segnalazioni, tutte corrette** (nessuna migrazione nuova):
  1. la barra «Tu pedido» non contava la confezione: ora è uguale al modulo d'ordine;
  2. un prodotto collegato come misura restava fra i complementi degli altri, dove non si vedeva
     più: ora ne esce e perde i suoi, con il conteggio nel registro;
  3. con le sole misure archiviate il principale si chiamava ancora «Ramo · Chico» in ordini,
     preventivi e report: ora torna un prodotto solo;
  4. il nome di una misura si calcolava da un nome letto prima del blocco: ora si rilegge;
  5. «Principale · Misura» poteva superare i 120 caratteri: ora il principale si accorcia con «…»;
  6. «Pedir por WhatsApp» portava alla misura più economica: ora a quella scelta;
  7. «Pedir de nuevo» non diceva che una confezione senza i suoi fiori restava fuori: ora la conta;
  8. l'invito a Floral Care si calcolava a ogni apertura del link di stato e della pagina
     dell'ordine: ora solo per «¡Listo!»;
  9. la scheda «Complementi» non contava gli esauriti fra quelli che non si vedono: ora li dice, con
     la regola della vetrina;
  10. le due caselle della ricetta non usavano `preserveOnSubmit` (CLAUDE.md §5).
- **Test nuovi:** la barra con la confezione, il prodotto che diventa misura (complementi tolti e
  rinumerati), il principale con le sole misure archiviate, il nome della misura cambiato durante
  il salvataggio (fallisce con il codice di prima), il nome lungo, «Pedir de nuevo» con la
  confezione rimasta sola, l'invito solo per «¡Listo!», i complementi esauriti e il gruppo con una
  misura disponibile; nell'E2E `storefront-options.spec.ts` il link di WhatsApp con la misura.
- **Controlli:** lint, formato, tipi, 1714 test (166 file), build ed E2E completo in locale (137 su
  137).
- **CI e staging:** CI run 341 verde su `e86b08f` (commit delle correzioni), E2E compreso; la run 340
  su `190b251` era verde. Merge `6eaa169` su `staging` (`--no-ff`, autore il founder), CI run 342
  verde su `staging`. Le migrazioni `catalog_sizes_colors` e `catalog_extras_arrange` le applica il
  deploy di Vercel; nessuna variabile nuova.
- **Prossimo:** M9 «Disegna il tuo ramo» (sopra).

### Marketplace M2-2 «Complementi, confezione e Floral Care» (29/11, ADR-091) — su staging

- **Fatto (Catalogo → un prodotto):** la scheda «Complementi» per ramos, piante e fiori: «Aggiungi
  complemento» (un accessorio o un vaso attivo, fino a 6), le frecce per l'ordine e «Togli»; il
  segno dei complementi fuori dal negozio o archiviati; su una misura il rimando al principale. I
  vasi (`CONTAINER`) possono andare nel negozio, nella scheda «Accesorios».
- **Impostazioni → Negozio online → «Confezione a mazzo»** (es-MX «Ármalo en ramo»): accesa, prezzo
  per mazzo (anche 0), carta facoltativa con i suoi colori; l'avviso se la carta salvata non è più
  attiva.
- **Chi compra:** «Complementos» sotto il prodotto; sui fiori sciolti «Ármalo en ramo (+ $80)» con
  «Desde 3 tallos» e il colore della carta; nel modulo d'ordine «Agrega a tu pedido», la confezione
  sulla riga dei fiori e nel totale; «¿Te la cuidamos?» sulle piante e «¿Tienes plantas?» in
  «¡Listo!» con il link al servizio di Floral Care; l'email di accettazione con lo stesso invito.
- **Dominio** (`catalog-extras.ts`, `arrange.ts`, `storefront.ts`, `marketplace-order.ts`,
  `online-store.ts`): regole dei complementi e dei suggeriti, la confezione (steli minimi, carta,
  colore, descrizione nella lingua del mercato, fotografia), il pezzo `~a` del carrello, il campo
  `arrange.<id>`, i vasi online.
- **Database** (migrazione `catalog_extras_arrange`): `CatalogItemExtra` con RLS, FK composite e
  CHECK; le tre colonne della confezione su `OnlineStore` con CHECK e FK composita; il CHECK del
  negozio e le funzioni della ricerca e della sitemap con i vasi.
- **Servizi:** `catalog-extras.ts` (elenco, aggiungi, togli, sposta, con il prodotto bloccato),
  `updateStoreArrange`, la vetrina (complementi, confezione, invito), il modulo d'ordine (suggeriti,
  confezione), l'invio con la riga `CUSTOM` della confezione al prezzo del server, «Pedir de
  nuevo», il link di stato e l'email con l'invito (solo con il negozio pubblicato),
  `catalogo_complementos.csv`; le frasi del registro nelle tre lingue.
- **Web:** la scheda «Complementi», la scheda della confezione, la pagina del prodotto, la scatola
  dell'ordine, il modulo d'ordine, «¡Listo!»; testi nelle tre lingue.
- **Test:** dominio, RLS (FK di un'altra fioreria rifiutata anche nel contesto di sistema, CHECK,
  vasi online, funzioni), integrazione (`catalog-extras.test.ts`, `marketplace-extras.test.ts`:
  regole, doppio clic e ultimo posto insieme, staff, isolamento A↔B con l'evento, vetrina,
  suggeriti, la riga della confezione con il prezzo di adesso, colore strano, regole all'invio,
  inventario, invito, «Pedir de nuevo», esportazione; cancellazione della fioreria con complementi
  e carta), E2E `storefront-extras.spec.ts` a 320 px. In locale 1706 test verdi; E2E dei flussi
  toccati 27 su 27.
- **Correzione durante il lavoro:** un test del portale di Floral Care contava le chiusure di
  accesso del lavoro di ogni giorno, che un altro file poteva fare prima; ora controlla l'esito.
- **PROPOSTO e DA VALIDARE:** in ADR-091; bozze legali aggiornate (aviso de privacidad §7 con la
  confezione nel cookie, termini per chi compra con il prezzo della confezione) e `legal:sync`.
- **Commit:** `28680fc` dominio, `7bdf18e` migrazione, `894eadb` test del portale, `18c4488`
  servizi, `0e25953` pagine ed E2E, `190b251` documenti.
- **Prossimo:** la chiusura di M2 (sopra).

### Marketplace M2-1 «Tamaños e colori» (29/11, ADR-091) — su staging

- **Fatto (Catalogo → un prodotto):** la scheda «Misure» con «Aggiungi una misura» (una copia del
  prodotto con il prezzo nuovo, o un prodotto da solo dello stesso tipo), «Cambia nome» e «Togli
  dalle misure»; una misura ha il nome «Principale · Misura», segue negozio, occasioni e archivio
  del principale e dice di chi è. Nella ricetta le caselle «Il cliente sceglie il colore» (al
  massimo 3 righe, ingredienti con almeno due colori) e «Mostra in "Incluye"». Nell'elenco del
  Catalogo il segno della misura.
- **Chi compra:** la vetrina mostra il gruppo una volta con «Desde» ed «Elegir»; la pagina del
  prodotto ha le misure (`?tamano=`, l'indirizzo di una misura porta al principale) e i colori con
  i campioni; la scatola aggiorna quantità e colori di un prodotto già nel carrello; modulo d'ordine
  con misura, colori e «Cambiar»; «Pedir de nuevo» rimette i colori.
- **Dominio** (`catalog-sizes.ts`, `color-choices.ts`, `recipe.ts`, `storefront.ts`,
  `marketplace-order.ts`): limiti, nomi, riassunto del gruppo, le regole della scelta del colore e
  il suo tag, il carrello `v2` (con la lettura del `v1`), le scelte nel modulo d'ordine.
- **Database** (migrazione `catalog_sizes_colors`): `sizeOfItemId` e `sizeLabel` con la FK
  composita, tre CHECK e l'indice unico del nome per gruppo; le due caselle di
  `BouquetRecipeLine`. Nessuna tabella nuova e nessuna funzione SQL cambiata.
- **Servizi:** `catalog-sizes.ts` (elenco, aggiungi, cambia nome, togli, con i lock), `catalog.ts`
  (nome e negozio che seguono il principale, archivio a cascata e ripristino), `recipes.ts`
  (`updateRecipeLineOptions`), la vetrina con `orderableItemWhere`, l'ordine che ricontrolla le
  scelte e le scrive nella fotografia della riga, «Pedir de nuevo», esportazioni e report; le frasi
  del registro nelle tre lingue.
- **Web:** pagine del catalogo e della ricetta, vetrina, pagina del prodotto, scatola dell'ordine,
  modulo d'ordine, anteprima della fioreria, la ricetta con i colori nella pagina dell'ordine, i dati
  per Google (`AggregateOffer`); testi nelle tre lingue.
- **Test:** dominio, RLS (FK di un'altra fioreria rifiutata anche nel contesto di sistema, CHECK,
  nome per gruppo), integrazione (`catalog-sizes.test.ts`, `marketplace-sizes.test.ts`: copia e
  collegamento, archivio, staff, isolamento A↔B con l'evento, scelte strane, ordine, «Pedir de
  nuevo», cancellazione della fioreria), percorsi (`?tamano`), E2E `storefront-options.spec.ts` a
  320 px (misura e carta a colore, indirizzo della misura, «Cambiar» senza raddoppiare, ordine con
  l'email della fioreria, «Pedir de nuevo»).
- **PROPOSTO e DA VALIDARE:** in ADR-091; bozze legali aggiornate (aviso de privacidad §7 col
  cookie, termini per chi compra §5.3) e `legal:sync`.
- **Commit:** `f832053` dominio, `cec282d` migrazione, `00d89cc` e `a9aff0e` servizi, `14a352a`
  pagine, `81b9818` documenti. CI run 337 verde su `81b9818`, E2E compreso.
- **E2E completo in locale:** 135 su 136; l'unico rosso, «Approva» in
  `floral-care-assistant-offer.spec.ts`, veniva dai 100 crediti dell'assistente della fioreria di
  prova finiti dopo molti giri in locale (nella CI il database è nuovo). Ricaricati in locale, 5 su
  5 verdi. Da valutare: ricaricarli nel seed.
- **Prossimo:** M2-2 (sotto), poi la revisione minuziosa di tutto M2, staging e il recap.

### Marketplace M6 — chiusura: revisione minuziosa di tutto M6 (29/11, ADR-085, ADR-090) — su staging

- **Revisione:** `/code-review` a livello xhigh su tutto il diff di M6 (da `fdf594c`), più la mia
  rilettura con l'elenco fisso (isolamento A↔B e 404, permessi in ogni servizio e azione, guardia di
  chi compra, RLS e CHECK, denaro in interi e solo dal server, doppi invii, conteggi coerenti fra
  menu, «Da gestire» ed elenco, tre lingue e 320 px, email dopo il commit e senza testi privati,
  registro senza PII, documenti).
- **Undici segnalazioni, nove corrette con un test ciascuna** (commit `d1233f2`):
  1. una prenotazione con la proposta rifiutata dal cliente si poteva accettare: ora «Accetta» si
     ferma e la scheda dice di proporre di nuovo o rifiutare;
  2. domande del mese e canone anche dopo l'ultimo giorno del contratto;
  3. canone dei mesi prima del primo giorno (contratto confermato in anticipo). Per la 2 e la 3: un
     mese conta solo se il contratto è in corso almeno un giorno (`careAssistantMonthDue`);
  4. il lavoro di ogni giorno poteva restare fermo sulle fiorerie senza saldo: migrazione
     `care_assistant_month_rules`;
  5. il contratto di una prenotazione poteva nascere a un prezzo diverso da quello visto
     (indirizzo già in rubrica con un'altra posizione, coordinate cancellate dopo 30 giorni): una
     sola regola per la posizione (`bookingDestinationTx`) e «Accetta» annullato se il prezzo non
     torna;
  6. il riassunto delle piante di una prenotazione grande (oltre 500) spariva: tetto 1500;
  7. «Crea il contratto» lato servizio accettava una prenotazione: ora la rimanda ad «Accetta»;
  8. non cambiata, limite noto: le coordinate arrivano dal browser come per gli ordini online
     (ADR-059); la fioreria vede indirizzo, distanza e traslado prima di accettare; la verifica sul
     server è un lavoro a parte;
  9. i pezzi `…Tx` esportati da core: un test delle convenzioni impedisce al web di importarli
     (regola in CLAUDE.md §4.5);
  10. nessun cambio: la richiesta del pacchetto in sola lettura era già respinta;
  11. «Rifiuta» un pacchetto vuole anche `subscriptions:payments`, come «Approva».
- **E2E:** `floral-care-assistant-offer.spec.ts` segue la regola nuova: le domande del mese alla
  conferma solo se il contratto parte questo mese (l'ultimo giorno del mese «domani» è già il mese
  dopo).
- **Rilettura con l'elenco fisso:** nessun altro errore; conteggi di «Da gestire» uguali agli
  elenchi filtrati (prezzi rifiutati, pacchetti), registro con soli numeri, codici e sì/no.
- **Controlli:** lint, formato, tipi, 1603 test (158 file), build ed E2E completo in locale
  (134 su 135 al primo giro: l'E2E della prenotazione con l'assistente supponeva che il contratto
  partisse il giorno della fascia, mentre parte dal primo giorno della prenotazione; corretto in
  `c907bc8` e ripassato).
- **CI e staging:** CI run 330 verde su `5385ed9` (il piano di M2, sopra `c907bc8`: la run
  329 su `c907bc8` l'ha annullata quel push), E2E compreso; merge `17a2df7` su
  `staging` (`--no-ff`, autore il founder), CI run 331 verde su `staging`. Le migrazioni da
  `care_bookings` a `care_assistant_month_rules` le applica il deploy di Vercel; nessuna variabile
  nuova.
- **Prossimo:** M2 «Opzioni ed extra», piano di dettaglio in `docs/MARKETPLACE_FLOWS.md` §9.

### Marketplace M6-3b «Pacchetti chiesti dal cliente» (29/11, ADR-085, ADR-090) — su staging

- **Fatto:** in Mi Floral Care chi vede i prezzi trova il pacchetto del contratto («¿Necesitas más
  consultas? 10 consultas por $99») e lo chiede con «Pedir consultas», dopo l'avviso che le domande
  comprate non si rimborsano; poi vede «Pediste…: tu florería lo revisa» e la risposta. La fioreria
  la trova in «Da gestire» («N clienti chiedono domande»), nell'elenco dei contratti filtrato e nella
  card dell'assistente del contratto: «Approva» dà i crediti dal suo saldo e mette il prezzo nel
  prossimo addebito («Paquete de 10 consultas del Asistente de plantas»), «Rifiuta» con un motivo
  facoltativo. «Togli l'assistente» e la fine del contratto annullano la richiesta in attesa. Email
  ai gestori e a chi ha chiesto (fiorerie LIVE), mai il motivo; le richieste nell'esportazione e in
  «Descargar mis datos».
- **Commit:** `8bd9b91` dominio e migrazione `care_assistant_packs`, `e7a9f16` e `25133d1` servizi;
  poi pagine, testi ed E2E; poi documenti e bozze legali.
- **Test:** unit (schemi della richiesta e del rifiuto, codici, filtro), RLS (CHECK, una in attesa,
  la funzione con e senza i prezzi, niente scritture dirette dal portale, letture con i prezzi, dati
  della persona), integrazione `care-assistant-packs.test.ts` (5 casi: richiesta e doppio clic,
  approvazione con la riga nell'addebito, saldo che non basta e rifiuto, annullamento, isolamento
  A↔B), E2E `floral-care-assistant-offer.spec.ts` allungato (la persona chiede, la fioreria approva
  da «Da gestire» e dal contratto, a 320 px).
- **PROPOSTO e DA VALIDARE:** in ADR-085; bozze legali aggiornate e `legal:sync`.
- **Prossimo:** la revisione minuziosa di tutto M6 (`/code-review xhigh` più l'elenco fisso),
  correzioni con un test ciascuna, controlli completi, CI, staging e il recap; poi il piano di M2.

### Marketplace M6-3a «L'assistente col prezzo della fioreria: offerta, contratto e canone» (29/11, ADR-085, ADR-090) — su staging

- **Fatto:** in Impostazioni → Floral Care, nella scheda dell'assistente, la fioreria scrive la sua
  offerta: domande comprese ogni mese (1–100), il prezzo al mese (anche 0) e un pacchetto
  facoltativo. «Nuovo contratto» e la bozza hanno la casella «Assistente delle piante»; alla
  conferma il contratto copia l'offerta e le domande del mese arrivano subito dal saldo della
  fioreria; nella pagina del contratto «Attiva l'assistente» e «Togli l'assistente» con «Sì, ho
  avvisato il cliente», i crediti per tipo e l'avviso quando il saldo non basta. Il lavoro di ogni
  giorno dà le domande del mese prima degli addebiti; il canone è la riga «Asistente de plantas ·
  {mes}» nel primo addebito del suo mese o dopo (il primo va nel mese dopo la conferma); niente
  domande, niente canone. Dalla vetrina chi prenota sceglie l'assistente e vede il canone nel
  riepilogo; la fioreria accetta solo con l'offerta ancora uguale (se non la offre più, lo dice e
  propone). In Mi Floral Care «Cada mes recibes N consultas», con il canone per chi vede i prezzi.
  `floral_care_asistente.csv` nell'esportazione.
- **Commit:** `29f6115` dominio e migrazioni (`care_assistant_enum`, `care_assistant_offer`),
  `aa041f3` servizi, lavoro e prenotazione; poi pagine, testi ed E2E; poi documenti e bozze legali.
- **Trovato e corretto rileggendo:** con l'offerta tolta dopo una prenotazione, «Accetta» diceva «la
  fascia è piena» (ora `care_booking_assistant_unavailable`, con un test); dopo «Togli
  l'assistente» il dialogo «Attiva l'assistente» riusava lo stesso componente e non si apriva (una
  `key` per modo, coperto dall'E2E).
- **Test:** unit (schema dell'offerta, righe `ASSISTANT` nell'addebito, problema della
  prenotazione), RLS (CHECK di offerta, contratto, prenotazione e allocazioni per tipo, un `MONTHLY`
  per mese, la funzione del lavoro), integrazione `care-assistant-offer.test.ts` (7 casi: offerta e
  conferma, domande del mese una volta e «short», canone nell'addebito, «Attiva» e «Togli», fine
  del contratto, isolamento A↔B) e `care-bookings.test.ts` (2 casi con l'assistente), E2E
  `floral-care-assistant-offer.spec.ts` a 320 px (offerta, contratto, Mi Floral Care, «Togli» e
  «Attiva», prenotazione dalla vetrina accettata; alla fine l'offerta si toglie).
- **PROPOSTO e DA VALIDARE:** in ADR-085; bozze legali aggiornate (termini per chi compra §7 bis,
  termini per la fioreria) e `legal:sync`.
- **Prossimo:** fatto M6-3b (sopra).

### Marketplace M6-2b «Date scelte a mano» (29/11, ADR-090, ADR-075) — su staging

- **Fatto:** «Date scelte a mano» è una frequenza in più (Impostazioni → Floral Care, «Frequenze che
  offri»). Nel contratto il fiorista sceglie le date una per una su un calendario che mostra le
  fasce del giorno con «C'è posto» o «Piena» (fino a 24, da oggi a 12 mesi); la bozza le tiene
  senza posti, «Conferma contratto» crea una visita per data (fascia piena: un'altra dello stesso
  giorno o «Da riprogrammare»; giorno bloccato: come la generazione). Dopo, «Aggiungi date» crea
  subito le visite con i controlli stretti e «Sì, ho avvisato il cliente»; al mese contano le visite
  del mese; il lavoro di ogni giorno non le estende; «Cambia calendario» funziona nei due versi.
  Dalla vetrina chi compra sceglie da 1 a 12 date («Fechas que tú eliges») e vede il totale; la
  fioreria accetta solo con posto in tutte, se no «Proponi altre date».
- **Commit:** `f2bbf9e` dominio, migrazioni (`care_custom_frequency_enum`, `care_custom_dates`) e
  servizi; poi pagine, testi ed E2E; poi documenti.
- **Test:** unit (schemi, date, mesi, prenotazione con le date), RLS (CHECK della prenotazione per
  frequenza, date della bozza isolate, frequenze offerte, lavoro di ogni giorno), integrazione
  `care-custom-dates.test.ts` (8 casi: bozza e conferma, controlli, fascia piena e giorno chiuso,
  data passata, «Aggiungi date», calendario del giorno, cambio di calendario, isolamento A↔B) e
  `care-bookings.test.ts` (2 casi nuovi con le date), E2E `floral-care-custom-dates.spec.ts` a 320 px
  (il test archivia le fasce che crea: la fioreria demo ne ha al massimo 40 attive).
- **Controlli in locale:** lint, formato, tipi, build; 618 + 74 + 758 + 116 test; E2E di Floral
  Care, prenotazione, servizi ed errori 29/29.
- **CI:** run 319 verde su `9de6f42`, E2E compreso (la 318 su `f2bbf9e` verde).
- **Prossimo:** fatto M6-3a (sopra).

### Marketplace M6-2a «Prezzo nuovo dopo aver corretto le piante» (29/11, ADR-090) — su staging

- **Fatto:** il fiorista corregge le piante del contratto (anche dalla visita, «Correggi le piante»)
  e, con il prezzo di adesso diverso da quello salvato, «Manda il prezzo nuovo al cliente» a chi vede
  i prezzi in Mi Floral Care, con l'email (fiorerie LIVE); «Aggiorna prezzo» resta per i cambi
  concordati a voce. Il cliente vede prima e dopo e le piante contate, e risponde «Aceptar precio
  nuevo» o «No, gracias» con un motivo facoltativo. Accettato, lo applica il lavoro di ogni giorno
  prima degli addebiti: il mese della risposta resta al prezzo vecchio, dal mese dopo vale il nuovo.
  Il «no» va in «Da gestire» con l'elenco dei contratti filtrato; il fiorista tiene il prezzo di
  prima o ne manda un altro. Un prezzo mandato si ritira da solo con piante, servizi o calendario
  cambiati, con «Aggiorna prezzo» e alla fine del contratto.
- **Commit:** `f8a69d6` dominio, `b5d3a94` migrazione `care_price_changes`, `6bd8a32` migrazione
  `care_price_changes_followup` (il «no» gestito, candidati del lavoro, dati della persona, il
  segno nel conto), `09703dd` servizi e lavoro, `35efd28` pagine ed E2E, poi documenti e bozze
  legali.
- **Test:** unit `floral-care-price-change.test.ts`; RLS (CHECK, lettura del portale solo con i
  soldi, la risposta una volta, candidati del lavoro, dati della persona, il segno); integrazione
  `care-price-changes.test.ts` (8 casi: invio, ritiri, risposta solo con i soldi, applicazione una
  volta e dal mese dopo, accettato il mese prima, «Da gestire» e prezzo di prima, fine del
  contratto, isolamento A↔B); E2E `floral-care-price-change.spec.ts`.
- **Prossimo:** fatto M6-2b (sopra).

### Marketplace M6-1 «Prenota Floral Care» (28/11, ADR-090) — su staging

- **Fatto:** dalla vetrina chi compra prenota Floral Care dichiarando le piante per misura, con la
  frequenza, una fascia «Disponible» e il primo giorno, e vede subito il prezzo per visita e al mese
  (traslado dalla distanza) calcolato dal server; accetta i termini della fioreria e invia. Nel conto
  vede la prenotazione, risponde alla proposta di un'altra fascia e, accettata, apre Mi Floral Care.
  La fioreria la trova in Richieste: «Accetta la prenotazione» (indirizzo in rubrica, contratto con
  le piante, visite, addebito, accesso a Mi Floral Care, richiesta chiusa) o «Proponi un'altra
  fascia» (obbligata con la fascia piena o le tariffe cambiate).
- **Commit:** `6eccf3c` dominio, `a8642fb` migrazione `care_bookings` (RLS, guardia, CHECK,
  posizione cancellata dopo 30 giorni), `712524e` servizi, `d71b3a4` pagine ed E2E, poi documenti e
  bozze legali.
- **Test:** unit `floral-care-booking.test.ts` (prezzo, fasce del primo mese, primo giorno,
  problemi, proposta), RLS (CHECK, guardia, isolamento, coordinate), integrazione
  `care-bookings.test.ts` (6 casi: anteprima e prezzo, invio col prezzo del server, accettazione
  una volta sola, fascia piena e tariffe cambiate → proposta, la risposta sul giro visto,
  isolamento A↔B e fra persone), E2E `marketplace-care-booking.spec.ts`.
- **CI:** run 312 verde su `da9934d`, E2E compreso.
- **Prossimo:** M6-2 «Correggi le piante e date scelte a mano», con il piano di dettaglio del 29/11
  (sopra).

### Marketplace M5-2 «Dal preventivo all'ordine» (28/11, ADR-089) — su staging

- **Fatto:** il preventivo nasce dalla richiesta (legato, uno aperto per richiesta, titolo e note
  dalla richiesta) e la richiesta ne segue lo stato ovunque cambi; chi compra lo vede nel conto e
  risponde «Aceptar cotización» o «No, gracias» solo sulla versione vista e valida; «Crear el
  pedido» parte dai dati della richiesta e l'ordine segue chi compra nel conto (con l'email di
  accettazione) chiudendo la richiesta; «Crear el contrato» per Floral Care con l'indirizzo in
  rubrica; «Cerrar la solicitud»; rifiuto, annullamento e chiusura annullano il preventivo aperto;
  i messaggi nei due sensi con foto, avvisi e segni; «Da gestire» con accettate e messaggi, il menu
  con nuove + accettate, il filtro «Accettate»; esportazioni, «Descargar mis datos», cancellazioni.
- **Commit:** `dead571` dominio, `8f37afb` migrazione `service_request_quotes` (guardia anche su
  `Quote` e `QuoteLine`), `5e299ad` servizi, `6b20e20` pagine ed E2E, poi documenti e bozze legali.
- **Test:** unit (stati dal preventivo, filtri, risposta, messaggi), RLS (guardia, CHECK, funzioni),
  integrazione `service-request-quotes.test.ts` (14 casi: doppio clic, invio con email, versione
  vecchia, «no», scaduto, link pubblico, ordine nel conto, chiusura, rifiuto e annullamento,
  Floral Care, messaggi con foto e avvisi, finestra chiusa e cancellazione delle foto, conteggi,
  dati, isolamento A↔B e fra persone), E2E `marketplace-services.spec.ts` con il giro intero.
- **Revisione di tutto M5** (`/code-review` xhigh su `3509401^..HEAD` e l'elenco fisso): 7 punti,
  6 corretti con un test ciascuno nella migrazione `service_request_quotes_followup` e nei
  servizi (foto tolte riprovate dal lavoro giornaliero; preventivo scaduto dal lavoro che riporta
  la richiesta fra le nuove e resta visibile a chi compra; «Crea il contratto» solo con Floral
  Care nel piano; foto di Floral Care nascoste in vetrina senza offerta pronta; indice delle
  aperte con le accettate; «Crea l'ordine» che ricarica richieste e Home). Lasciato com'è: con il
  conto eliminato l'errore di un messaggio dice «chiusa» (la pagina mostra già il testo giusto,
  come negli ordini).
- **Controlli e staging:** in locale lint, formato, tipi, 1504 test, migrazioni uguali allo
  schema, build ed E2E 129/129 (un E2E di M3-1 cercava il primo numero del menu: con le richieste
  aperte anche «Solicitudes» ne ha uno, corretto in `28315d0`). CI run 305 verde su `28315d0`,
  E2E compreso (la 304 annullata dal push dopo). Merge `54466cd` su `staging` con il via libera
  del «tutto di fila», CI run 306 verde su `staging`. Le tre migrazioni (`storefront_services`,
  `service_request_quotes`, `service_request_quotes_followup`) le applica il deploy di Vercel;
  nessuna variabile nuova.
- **Prossimo:** M6 «Floral Care prenotabile dal cliente», dal rilascio M6-1 «Prenota Floral Care»
  (piano di dettaglio in `docs/MARKETPLACE_FLOWS.md` §8).

Prossimo: da parte del founder le variabili su Vercel (`ASSISTANT_PROVIDER=anthropic`, una chiave solo per staging,
`ASSISTANT_MODEL=claude-opus-5-5`, `ASSISTANT_CARE_MODEL=claude-haiku-5-5`,
`ASSISTANT_MONTHLY_BUDGET_USD=2`, 10 a dicembre), i crediti alla sua fioreria di prova con
l'operazione `grant-assistant-credits` e una consulta vera da un conto cliente invitato. Serve
ancora `~/gardelia-prova/manifest.json` per le fonti delle foto in `docs/AI_BENCHMARK.md`.

Ordine verso la V1 (dettagli e stato per area in `docs/V1_SCOPE.md`):

1. Resto della fase 0: **ambiente online di prova** (configurazione pronta, ADR-038: appena ci
   sono gli account); con gli account, deploy dalla CI e staging, Sentry e monitor, backup con
   prova di ripristino; scansione dei segreti e aggiornamenti automatici delle dipendenze;
   divisione dei file grandi insieme alle funzionalità che li toccano; immagini con URL firmati e
   caricamento diretto su R2 quando serviranno (Studio, immagini 2K).
2. Ordini, pagamenti registrati e consegne con calendario; link pubblici di preventivo (approvato)
   e ordine; aggiungere un disegno del Diseñador a un preventivo in bozza. Poi il marketplace per i
   clienti (D-26, deciso il 23/11: registrazione obbligatoria, pagamento diretto alla fioreria) e la
   ruta del día gratuita (D-27). Blocchi A1–C5 in `docs/ORDERS_MARKETPLACE_PLAN.md`; si parte da A1.
3. Inventario: fatto (blocchi 1–4, ADR-060…063), con lo scarico (ADR-071) e gli apartados
   (ADR-072) dagli ordini.
4. Clienti completi (ADR-070): fatto (cronologia, etichette e filtri, import da CSV).
5. Abbonamenti dei clienti e Floral Care: blocchi 1 (ADR-075), 2 (ADR-078), 3 (ADR-082), 4
   (ADR-083) e 5 (ADR-084) fatti; 6a e 6b (ADR-085) fatti e su staging; il 6c non si fa; il 7
   (consegne periodiche) in `docs/FLORAL_CARE_PLAN.md`.
6. Report: fatti (ADR-080); restano i P1 dello spec (funnel, retention, profitto per ramo).
   Catalogo completo (ADR-081): fatto; manca la revisione dell'elenco dei fiori da un fiorista.
7. Impostazioni della fioreria complete (logo, orari, consegne) ed email ai clienti e al team.
8. Abbonamento a pagamento sui livelli Esencial e Profesional (D-23; Stripe in modalità di prova) e
   pannello della piattaforma (fatto: ADR-099).
9. Privacy nell'app: pagine e diritti di chi compra fatti (ADR-068), eliminazione (ADR-074) ed
   esportazione dei dati della fioreria (ADR-079) fatte; mancano consensi se l'avvocato li chiede e testi definitivi.
10. Rifinitura generale; Diseñador con foto vere (contenitori, dimensione del ramo, copertina,
    "usa l'originale"); prova da ~100 immagini → prezzi dei pacchetti (ADR-024); prova con i tester.
    Contador: IVA e fatturazione (O-06, O-02). Poi il lancio.

---

## Roadmap tecnica (indicativa)

| Sprint | Obiettivo                                                                                                                                                         | Moduli spec                              |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| S0 ✅  | Fondazioni: monorepo, DB con RLS, auth, tenant, ruoli, inviti, catalogo, ricette, dashboard                                                                       | CORE-01, CAT-01 (parziale)               |
| S1 ✅  | CRM + preventivi + Builder deterministico + entitlements v0                                                                                                       | CRM-01, ORD-01 (preventivi), AI-BQ-01…06 |
| S2 🟡  | Immagini + pipeline AI + provider reale + quote (pipeline e quote fatte; manca il provider reale)                                                                 | AI-BQ-05/07/11, MEDIA-01                 |
| S3     | Ordini (da preventivo, stati, pagamenti registrati a mano, consegne, calendario) + inventario base (saldi, movimenti, riserve)                                    | ORD-01, INV-01                           |
| S4     | Billing Basic/Plus (adattatore Stripe, webhook idempotenti, "Plan y uso"), admin di piattaforma minimo, form lead B2B con coda manuale (NET-00), Google login/2FA | BILL-01, NET-00                          |
| S5     | Floral Care: abbonamenti cliente, visite programmate, checklist; report P0                                                                                        | SUB-01, CARE-01, BI-01                   |
| S6+    | Floral Network (profili, lead strutturati, offerte, contratti, ledger fee) → Flora Studio                                                                         | NET-01…03, AI-RM                         |

---

## Registro delle sessioni

### 2026-11-21 — Sprint 0

- Repo vuoto all'inizio: creato il monorepo da zero.
- Implementati tutti gli elementi della tabella Sprint 0.
- Verifiche eseguite: `pnpm lint` ✅, `pnpm format:check` ✅, `pnpm typecheck` ✅,
  `pnpm test` 113/113 ✅ (57 unit, 17 DB/RLS, 39 servizi), `pnpm build` ✅, `pnpm test:e2e` 12/12 ✅.
- Problemi trovati e risolti durante lo sprint: reset automatico dei form in React 19 (ADR-017);
  link di verifica email senza `callbackURL` dopo un login non verificato (ora conserva la destinazione);
  HSTS/`upgrade-insecure-requests` ora solo con HTTPS.
- Prossimo passo: decisioni O-01, O-06 e P-01/P-02, poi Sprint 1 (S1-01).

### 2026-11-21 — Sprint 1 (S1-01 → S1-10)

- **Slice A — CRM:** clienti (persona/azienda, telefono E.164, consenso con data, origine sempre
  `MERCHANT_DIRECT`), indirizzi di consegna, ricorrenze con prossime date in dashboard.
- **Slice B — Preventivi:** motore prezzi puro, numerazione per tenant, righe da catalogo con
  snapshot (prezzo, costo, distinta), righe libere, sconto ≤ subtotale, stati e scadenza, stampa/PDF,
  condivisione WhatsApp generata dal server, scheda cliente con i suoi preventivi.
- **Slice C — Piani:** `SaasPlan`/`TenantSubscription` con RLS (il merchant legge, non scrive),
  `requireEntitlement`, assegnazione solo da CLI di piattaforma con operatore SUPER_ADMIN.
- **Slice D — Builder:** componenti abilitati dal catalogo, prezzo live con la stessa funzione del
  server (BQ-01), disegni salvati, preventivo con distinta esatta e prezzi attuali, cargo per armado
  configurabile, invito all'upgrade per Basic.
- Trasversale: toast emessi alla fine dell'azione (ADR-022), menu "Más" su mobile, stampa pulita.
- Verifiche: `pnpm lint` ✅, `pnpm format:check` ✅, `pnpm typecheck` ✅, `pnpm test` 187/187 ✅,
  `pnpm build` ✅, `pnpm test:e2e` 21/21 ✅ (anche 320 px verificato a mano con screenshot).
- Problemi risolti: toast persi quando il componente si smonta dopo l'azione; `ALTER TYPE … ADD VALUE`
  non utilizzabile nella stessa transazione (vincolo spostato in una migrazione separata);
  aggiornamento dati in migrazione con FORCE RLS (bypass solo per quello statement).

### 2026-11-21 — Decisione sul costo dell'AI

- Il founder ha scelto (D-21, ADR-024): quota mensile inclusa nel Plus + pacchetti extra pagati
  alla piattaforma, che sblocca X anteprime (CLI auditata nel pilota). Nessun collegamento di
  account AI del fiorista.
- Da definire: numero di anteprime incluse, taglie/prezzi dei pacchetti, scadenza dei crediti,
  tetto mensile di spesa; restano aperte O-01, P-01, P-02 per iniziare lo Sprint 2.

### 2026-11-21 — Sprint 2: pipeline delle anteprime AI

- Decisioni (delegate dal founder): 25 anteprime/mese nel Plus, extra senza scadenza, tetto 50 USD/mese,
  pacchetti 25/50/100 (prezzi dopo il benchmark), coda su PostgreSQL, archivio R2, provider fal.ai.
- Cache per fioreria (idea del founder): ramo identico = stessa immagine per qualsiasi cliente, senza
  consumo; mai fra fiorerie (spec 6.6). Il prompt non contiene dati del cliente.
- Fatto: regole di dominio (periodo nel fuso, saldo, prompt), `AiCreditGrant` + funzioni SQL della
  coda, servizio anteprime, worker, CLI `platform:grant-ai-credits`, pannello nel Diseñador, uso nel
  piano, route privata delle immagini, provider simulato etichettato (rifiutato in produzione).
- Verifiche: lint ✅, format ✅, typecheck ✅, `pnpm test` 206/206 ✅ (due esecuzioni), build ✅ (senza
  avvisi Edge), E2E 22/22 ✅ (due esecuzioni della parte Builder).
- Bloccato: provider reale (serve la chiave del founder).
- Revisione (domanda del founder): fal.ai non è necessario adesso. Scelta del modello in 3 passi
  (`docs/AI_BENCHMARK.md`): prova manuale gratuita in ChatGPT/Gemini con i nostri prompt, poi
  account diretto del vincitore con ~10 € prepagati, poi prova da ~100 immagini prima del pilota.

### 2026-11-21 — Sprint 2: provider reale (fal.ai)

- Founder: account fal.ai con 10 € prepagati; chiave salvata nel modulo sicuro dell'ambiente
  cloud (il proxy la inserisce nelle richieste a `fal.run`, mai vista né salvata nel repo).
- Confronto di 3 modelli sui 5 ramos demo (15 immagini, ~0,80 USD): scelto **Nano Banana 2**,
  alternativa GPT Image 2, escluso FLUX.2 pro (`docs/AI_BENCHMARK.md`, ADR-026).
- Fatto: `FalImageProvider` (`sync_mode`, tipo dai byte, limiti di dimensione, download solo da
  `*.fal.media`, chiave in campo privato), errori `content_rejected`/`invalid_request` senza nuovi
  tentativi, `AI_PROVIDER=fal` + `AI_MODEL` + `FAL_KEY` in `env.ts` e `.env.example`; tipi comuni
  in `core/src/ai/provider-types.ts`.
- Verifiche: lint ✅, format ✅, typecheck ✅, `pnpm test` 222/222 ✅ (+16: adattatore fal con
  `fetch` finto, fabbrica da env, worker senza retry su `invalid_request`), build ✅, E2E 22/22 ✅.
  Generazione reale dal Diseñador (server di produzione locale con `AI_PROVIDER=fal`): immagine in
  12 s, job SUCCEEDED, 1 credito, costo stimato 0,08 USD; rose 8 invece di 7 e un fiocco in più
  (limite noto, avvertenza già presente).
- Nota per le sessioni cloud: il `fetch` di Node passa dal proxy solo con `NODE_USE_ENV_PROXY=1`;
  `FAL_KEY` può essere un segnaposto perché la chiave la inserisce il proxy.
- Spesa fal finora: ≈0,90 USD su 10 € (stima da listino).

### 2026-11-21 — Prompt v2 e direzione "conteggio esatto"

- Founder: il fiorista caricherà foto dei singoli fiori (più angolazioni); il cliente comporrà il
  ramo e sceglierà colore di carta e nastro; l'immagine deve avere il numero esatto di fiori.
- Prove (~0,70 USD, `docs/AI_BENCHMARK.md`): prompt v2 esatto in 2 ramos su 3 (v1: 0 su 3);
  conteggio automatico con modelli di visione utile ma non infallibile; la composizione fatta dal
  sistema e resa foto dall'AI è risultata esatta al primo colpo, le sole foto di riferimento no.
- Fatto: prompt `bouquet-preview-v2` (ADR-027) con nome comune inglese dalla tassonomia,
  conteggi espliciti, colori di carta e nastro, niente nastro se non in distinta; test di dominio e
  di integrazione. ADR-028 (requisito del founder + approccio proposto) registrato.
- Verifiche: lint ✅, format ✅, typecheck ✅, `pnpm test` 225/225 ✅, build ✅, E2E 22/22 ✅.
- Spesa fal totale: ≈1,6 USD su 10 € (stima da listino).

### 2026-11-21 — Naturalezza, stile del fiorista, carte e nastri

- Founder: anche carte e nastri hanno tipi diversi → foto anche per loro; le immagini sono troppo
  simmetriche; domanda se addestrare l'AI con i ramos del fiorista.
- Prove (~0,40 USD, `docs/AI_BENCHMARK.md`): prompt "fatto a mano" esatto su 3 + 3 e più
  naturale; composizione asimmetrica resa foto esatta (serve scontorno pulito); foto di stile del
  fiorista ripresa senza copiarne fiori e carta.
- Fatto: prompt `bouquet-preview-v3` (ADR-027). ADR-028 aggiornato: foto per carte e nastri,
  stile tramite riferimenti, niente addestramento per ora (motivi nell'ADR).
- Verifiche: lint ✅, format ✅, typecheck ✅, `pnpm test` 226/226 ✅, build ✅, E2E 22/22 ✅.
- Spesa fal totale: ≈2 USD su 10 € (stima da listino).

### 2026-11-21 — Foto del catalogo e "Mis ramos" (S1-11, ADR-029)

- Founder: foto dei singoli fiori da più angolazioni, foto anche per carte e nastri (tipi e colori
  diversi), foto dei propri ramos come stile, con consenso.
- Fatto: tabelle `CatalogItemPhoto` e `StyleReferencePhoto` (RLS, FK composita, CHECK sulle chiavi
  dell'archivio), normalizzazione con sharp (tipo dai byte, limiti, EXIF/GPS eliminati, 1600 px +
  miniatura), servizi con limiti sotto lock, audit e attività in dashboard, route private, sezione
  "Fotos" nella scheda dell'articolo (vista, colore obbligatorio per carte/vasi/nastri), copertina
  nell'elenco, pagina "Mis ramos" (Plus, consenso obbligatorio), caricamento una foto alla volta
  con riduzione nel browser e avanzamento.
- Verifiche: lint ✅, format ✅, typecheck ✅, `pnpm test` 245/245 ✅ (+19: dominio, RLS/chiavi,
  servizi con immagini vere, isolamento A↔B), build ✅, E2E 27/27 ✅ (+5: caricamento reale, privacy
  fra fiorerie, colore del nastro, staff in sola lettura, consenso, piano Basic).
- Nota: le foto non entrano ancora nelle anteprime AI (prossimi passi in "I prossimi task").

### 2026-11-21 — Colore di carta e nastro nel Diseñador (ADR-030)

- Founder: il cliente sceglie il colore della carta e del nastro; carte e nastri hanno tipi e
  colori diversi.
- Fatto: regola unica del colore di riga (dominio), colonna `BouquetConfigurationLine.color`,
  validazione sul server a salvataggio/preventivo/anteprima, foto per colore nel catalogo del
  Builder, selettore con foto o campione, riepilogo "1 × Papel coreano · Lila", distinta della
  cotización "(lila)", prompt con il solo colore scelto; nuovi colori (negro, dorado, plateado,
  café, transparente), fino a 12 colori per articolo; demo: "Papel coreano" (4 colori) e
  "Listón de organza" (3 colori).
- Verifiche: lint ✅, format ✅, typecheck ✅, `pnpm test` 252/252 ✅ (+7: regola del colore, schema,
  servizi, preventivo, catalogo con foto per colore, prompt e cache), build ✅, E2E 28/28 ✅ (+1:
  colore obbligatorio → salvataggio → cotización).

### 2026-11-21 — Prova: "Mis ramos" come riferimento nelle anteprime (ADR-031)

- Criterio del founder: attivare solo se i numeri dei fiori non peggiorano.
- Prova (9 immagini, ~0,72 USD): con la foto di stile ramos esatti 1 su 6 contro 1 su 3 senza; in
  4 immagini su 6 è comparso il vaso di vetro della foto di stile. **Non attivato**; nessuna
  modifica al codice di produzione (la variante del prompt usata per la prova è stata tolta).
- Prossimo: provare lo stile descritto a parole, oppure passare allo scontorno e alla composizione.
- Spesa fal totale: ≈2,9 USD su 10 € (stima da listino).

### 2026-11-21 — Stile di "Mis ramos" a parole nelle anteprime (ADR-032)

- Prova (~0,50 USD): stile descritto a parole da Claude Sonnet 4.5 → ramos esatti 4 su 6, nessun
  oggetto copiato (con la foto: 1 su 6 e vaso copiato). Criterio del founder rispettato.
- Fatto: `cleanStyleDescription` e prompt v4 (dominio), colonne della descrizione su
  `StyleReferencePhoto`, `FalStyleDescriber` e simulato, scelta stabile della foto per stile,
  worker che descrive una volta e ripiega senza stile se qualcosa fallisce, costo nel job, UI
  ("Estilo: …" in "Mis ramos", nota nell'anteprima).
- Verifiche: lint ✅, format ✅, typecheck ✅, `pnpm test` 262/262 ✅ (+10: pulizia del testo, chiave
  di cache, descrittore fal, descrizione una sola volta, scelta per stile, ripiego, isolamento),
  build ✅, E2E 28/28 ✅; anteprima reale nell'app: 3 girasoli esatti, carta lilla, nastro dorato,
  stile ripreso, 19 s, 0,09 USD.
- Spesa fal totale: ≈3,5 USD su 10 € (stima da listino).

### 2026-11-21 — Scontorno automatico delle foto (ADR-033)

- Richiesta del founder: togliere il fondo alle foto di fiori, carte, nastri e ramos del catalogo,
  chiedendo al fiorista un fondo liso che contrasti; valutare remove.bg e i costi.
- Confronto (~0,08 USD): BiRefNet v2 e Bria RMBG 2.0 via fal ugualmente puliti anche su fondi non
  lisi; BiRefNet ~0,002 USD a foto contro 0,018 → scelto. remove.bg scartato (più caro, e a mano
  sarebbe un passaggio in più per il fiorista). Algoritmo locale solo per sviluppo e test.
- Fatto: `judgeCutout` e `canRequestCutout` (dominio, limite di 3 richieste per foto); stato del
  ritaglio su `CatalogItemPhoto` con vincoli SQL; `BackgroundRemover` (fal BiRefNet, locale);
  job `PHOTO_CUTOUT` accodato nella stessa transazione del caricamento, senza crediti e dentro il
  tetto di spesa (`fitsMonthlyAiBudget`, ora condiviso con le anteprime); worker con controllo di
  qualità, rifilatura, PNG e miniatura; route con `?size=cutout|cutout-thumb`; UI con fondo a
  scacchi, stati, consigli, "Reintentar" e aggiornamento automatico; nota in "Mis ramos".
- Verifiche: lint ✅, format ✅, typecheck ✅, `pnpm test` 272/272 ✅ (+10: regole del dominio,
  ritaglio vero con l'algoritmo locale, foto vuota, errore del servizio e limite dei tentativi,
  tetto di spesa, nessun servizio, isolamento A↔B, adattatore fal), build ✅, E2E 28/28 ✅ (il
  test delle foto ora verifica il ritaglio PNG e la privacy di originale e ritaglio); controllo
  visivo a 1280 e 320 px (nessuno scorrimento orizzontale) e del "Reintentar".
- Verifica reale nell'app (fal, BiRefNet): rosa su un tavolo di negozio con oggetti dietro →
  ritaglio pulito, "Sin fondo" 3,1 s dopo il caricamento, PNG di ~400 KB.
- Spesa fal totale: ≈3,6 USD su 10 € (stima da listino).

### 2026-11-21 — Anteprima esatta: boceto, foto realistica, conteggio verificato (ADR-034)

- Richiesta del founder ("vai"): l'anteprima con il numero esatto di fiori costruita dai ritagli.
- Fatto: dominio (`exactPreviewPlan`, `layoutBouquetSketch` deterministico con ritagli
  specchiati, prompt v5 dal boceto, prompt e confronto del conteggio, chiave di cache con
  modalità e ritagli); core (disegno del boceto con sharp, variante "edit" di Nano Banana 2,
  `FlowerCounter` fal/simulato, worker con controllo, un nuovo tentativo e `count_mismatch`
  senza credito, limite di 2 richieste scartate per ramo, lease del job a 300 s, costi nel
  tetto); web (route privata del boceto, pannello con boceto, "Generar foto realista", bollino
  "Número de flores verificado", fiori da fotografare con link, messaggi es-MX).
- Prove reali (~0,70 USD): 3 ramos di prova e uno nell'app, 4 su 4 esatti al primo tentativo,
  confermati anche a occhio; foto ~13 s, controllo ~5 s.
- Verifiche: lint ✅, format ✅, typecheck ✅, `pnpm test` 301/301 ✅ (+29: disposizione, limiti,
  prompt, conteggio e chiave nel dominio; boceto, foto verificata, nuovo tentativo, scarto senza
  credito e limite, controllo assente, foto tolta, anteprima a parole, isolamento A↔B nel core;
  variante "edit" e contatore fal), build ✅, E2E 30/30 ✅ (+2: boceto, foto verificata e
  privacy; fiori da fotografare); controllo visivo del pannello a 1280 e 320 px.
- Spesa fal totale: ≈4,3 USD su 10 € (stima da listino).

### 2026-11-21 — Anteprima esatta v2 (dopo il giudizio del founder)

- Il founder ha bocciato la v1 ("sembra un collage, fiori innaturali"): aveva ragione, fiori
  sparsi su steli dritti copiati alla lettera dal modello.
- Confronto (~1,7 USD): solo testo 1/3 esatti, testo + foto dei fiori 1/3, boceto nuovo 3/3;
  "reinventare" i fiori 1/3. Contatori: Claude 5/6 sulla dozzina, Gemini 2.5 Pro 6/6, Gemini
  Flash inutilizzabile.
- Fatto: boceto `sketch-v2` (corolle senza stelo, cupola fitta, esterne dietro, fino a 3
  angolazioni alternate, luce/rotazione/specchio), `extractBloomHead` (erosione + componente più
  grande, cache), prompt v6, `TwoStepFlowerCounter` (Claude, poi Gemini Pro con riquadri solo se
  serve), costo reale del controllo nel job, lease e tempi del conteggio adeguati.
- Verifiche: lint ✅, format ✅, typecheck ✅, `pnpm test` 310/310 ✅ (+9: angolazioni e ordine
  del boceto, riquadri con doppioni e JSON rovinato, seconda opinione, corolla senza stelo),
  build ✅, E2E 30/30 ✅; nell'app con fal: 12 rose in carta nera esatte, 18,6 s.
- Spesa fal totale: ≈6,0 USD su 10 € (stima da listino).

### 2026-11-21 — Proporzioni dei fiori e immagine del ramo nel preventivo (ADR-034 v3, ADR-035)

- Founder: "ok meglio così, vai avanti".
- Boceto v3: diametro tipico della corolla riconosciuto dal nome (girasole 15 cm, rosa 8,
  margarita 5…), fiori grandi al centro e piccoli intorno, carta davanti sotto ogni corolla.
  Prove (~0,30 USD): 3 rose + 3 margherite esatte; 3 girasoli + 5 margherite esatti grazie alla
  seconda opinione.
- Immagine nel preventivo: `QuoteLine.previewJobId` (migrazione `quote_line_preview`, FK composita
  e CHECK), aggancio alla creazione del preventivo dal disegno, stato nel DTO, route privata con
  download per WhatsApp, pagina e stampa con avviso e bollino; corretto lo sbordo a 320 px.
- Verifiche: lint ✅, format ✅, typecheck ✅, `pnpm test` 314/314 ✅ (+4: proporzioni e immagine
  nel preventivo con isolamento A↔B), build ✅, E2E 30/30 ✅ (il test dell'anteprima esatta ora
  crea anche la cotización e scarica l'immagine); controllo visivo di pagina, stampa e 320 px.
- Spesa fal totale: ≈6,3 USD su 10 € (stima da listino).

### 2026-11-21 — Piano di piattaforma (proposta)

- Richiesta del founder: struttura professionale con staging e produzione, DB, auth, gestione
  errori, codice organizzato in componenti e moduli; Sentry e notifiche push in roadmap.
- Fatto: `docs/PLATFORM_PLAN.md` (PROPOSTO) con ambienti, hosting consigliato (Render + Neon +
  R2 + Resend), costi indicativi, flusso di rilascio, gestione errori, sicurezza, osservabilità,
  roadmap a fasi e decisioni richieste; analisi del codice con le duplicazioni e le falle di
  gestione errori da chiudere nella fase 0.
- Il founder manderà foto vere di fiori singoli su fondo liso; link pubblico del preventivo
  approvato.
