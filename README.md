# Floral OS

Piattaforma SaaS multi-tenant per fioristi: gestionale (catalogo, ricette dei bouquet, team,
clienti, preventivi…), AI Bouquet Builder dal livello Profesional e, in seguito, il marketplace B2B
**Floral Network** e il configuratore di ambienti **Flora Studio**.

> I nomi sono di lavoro (spec §19.1). Mercato pilota: Aguascalientes, Messico. UI in spagnolo messicano.

- Requisiti di prodotto: [`docs/FLORAL_OS_MASTER_SPEC.md`](docs/FLORAL_OS_MASTER_SPEC.md)
- Decisioni e ADR: [`docs/DECISIONS.md`](docs/DECISIONS.md)
- Architettura: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Stato e backlog: [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md)
- Glossario (le parole dei documenti e dei recap): [`docs/GLOSSARIO.md`](docs/GLOSSARIO.md)
- Cosa serve dal founder (cose da fare e domande aperte):
  [`docs/DA_FARE_FOUNDER.md`](docs/DA_FARE_FOUNDER.md)
- Istruzioni per Claude Code: [`CLAUDE.md`](CLAUDE.md)

## Cosa funziona oggi (Sprint 1)

- Registrazione con verifica email obbligatoria, login, recupero password (rate limiting incluso);
  login con Google facoltativo (ADR-036: chiavi in `.env`, guida nell'ADR).
- Creazione della fioreria (onboarding con indirizzo strutturato per il Messico), più fiorerie per utente.
- Ruoli **Propietario / Gerente / Equipo** con permessi applicati lato server; inviti via email,
  cambio ruolo, disattivazione; lo staff non vede costi e margini.
- **Catalogo** con prezzi, costi, disponibilità, colori, etichette, archiviazione e **ricette dei
  ramos** (distinta base) con costi e margini deterministici.
- **Clienti (CRM):** schede persona/azienda, indirizzi di consegna, fechas especiales con le
  prossime ricorrenze in dashboard, contatto diretto (telefono, WhatsApp, email).
- **Cotizaciones:** righe dal catalogo con snapshot di prezzo e distinta, righe libere, sconto,
  validità, stati (borrador → enviada → aceptada/rechazada, vencida, cancelada), stampa/PDF e invio
  via WhatsApp. Prezzi finali senza scorporo IVA finché il trattamento fiscale non è validato (O-06).
- **Plan y funciones:** livelli Esencial, Profesional e Premium (ADR-102), assegnati dalla piattaforma
  (nessun pagamento online, nessun pagamento finto).
- **Diseñador de ramos (Profesional):** composizione con fiori, follaje, empaque e complementi del
  catalogo, prezzo calcolato all'istante (stessa formula sul server), avvisi di disponibilità,
  disegni salvati e creazione della cotización con la receta esatta.
- **Foto del catalogo:** più foto per articolo (de frente, de lado, desde arriba, detalle) e, per
  carte, vasi e nastri, una foto per colore; ricodificate senza metadati (niente GPS). Il fondo si
  toglie automaticamente (BiRefNet via fal, ~0,002 USD a foto a carico della piattaforma; in
  locale un algoritmo per fondi lisi), con stato visibile e "Reintentar".
- **Colore di carta e nastro:** nel Diseñador si sceglie il colore (con la sua foto); arriva nella
  cotización e nell'anteprima con IA.
- **Mis ramos (Profesional):** foto dei ramos della fioreria, caricate solo con consenso esplicito: il
  loro stile, descritto a parole, accompagna le anteprime con IA (la foto non si copia); mai
  usate per addestrare modelli.
- **Vista previa con IA (Profesional):** 15 al mese (30 nel Premium) + pacchetti extra, cache per fioreria, tetto di
  spesa. Immagini reali con **fal.ai / Nano Banana 2** (~10 s, ~0,08 USD l'una; ADR-026); in
  locale, senza chiave, si usa un **provider simulato** dichiarato in UI.
- **Anteprima esatta (Profesional):** con la foto di ogni fiore, il Diseñador mostra subito un boceto
  con il numero esatto di fiori (gratis, senza IA); la foto realistica parte dal boceto e si
  mostra solo se un modello di visione ritrova gli stessi numeri ("Número de flores
  verificado"); se mancano foto, dice quali fiori fotografare (ADR-034).
- **Immagine del ramo nella cotización:** la foto del ramo (verificata o no) accompagna la riga
  del Builder nella pagina e nella stampa/PDF, con l'avviso; si scarica per allegarla su WhatsApp
  (ADR-035).
- Dashboard con dati reali (cotizaciones abiertas, fechas especiales, attività), banner demo.
- Isolamento fra fiorerie garantito anche dal database (Row-Level Security PostgreSQL).

Ordini e pagamenti online **non sono ancora disponibili** e non compaiono
nell'interfaccia come funzioni attive (vedi `IMPLEMENTATION_PLAN.md`).

## Requisiti

- Node.js **22** (`.nvmrc`) e pnpm **10** (`corepack enable`)
- Docker (per Postgres e Mailpit) — oppure PostgreSQL 16 installato localmente

## Avvio in locale

```bash
corepack enable
pnpm install                 # genera anche il client Prisma
cp .env.example .env         # poi imposta BETTER_AUTH_SECRET:
openssl rand -base64 32      # → incolla il valore in BETTER_AUTH_SECRET
docker compose up -d         # Postgres (ruoli e database inclusi) + Mailpit
pnpm db:deploy               # migrazioni (ruolo proprietario) + dati di riferimento (tassonomia)
pnpm db:seed                 # dati demo (idempotente)
pnpm dev                     # http://localhost:3000
```

All'avvio l'app controlla tutta la configurazione: se manca qualcosa non parte ed elenca i
problemi. Tutte le variabili, le regole e i valori per ambiente sono in
[`docs/CONFIGURATION.md`](docs/CONFIGURATION.md).

Anteprime AI reali in locale (a pagamento, ~0,08 USD l'una): in `.env` imposta `AI_PROVIDER=fal`
e `FAL_KEY` con la chiave del tuo account fal.ai (mai nel repo). Senza chiave lascia
`AI_PROVIDER=simulated`.

Le email inviate in sviluppo (verifica, reset, inviti) si leggono in **Mailpit:
http://localhost:8025**. Senza `SMTP_URL`, in sviluppo vengono scritte nel log del server.

### PostgreSQL senza Docker

Esegui una volta, come superuser: `psql -U postgres -f packages/db/scripts/setup-local-roles.sql`
(crea i ruoli `floral_owner`, `floral_app` e `floral_backup` e i database `floral_dev`/`floral_test`;
è idempotente: rilancialo quando cambiano i ruoli, come per quello del backup di ADR-100).

### Account demo (dopo `pnpm db:seed`)

Password: il valore di `SEED_DEMO_PASSWORD` nel tuo `.env`.

| Email                       | Ruolo       | Fioreria                                    |
| --------------------------- | ----------- | ------------------------------------------- |
| `duena@lascamelias.test`    | Propietario | Florería Las Camelias (demo)                |
| `gerente@lascamelias.test`  | Gerente     | Florería Las Camelias (demo)                |
| `staff@lascamelias.test`    | Equipo      | Florería Las Camelias (demo)                |
| `dueno@floresdelvalle.test` | Propietario | Flores del Valle (per provare l'isolamento) |

Prova dell'isolamento: entra come `dueno@floresdelvalle.test` e apri
`/app/las-camelias` → risposta 404.

La fioreria demo ha il livello **Profesional in «Pilota»** (tutte le funzioni, 15 immagini al
mese); Flores del Valle è senza abbonamento: nella fase di prova ha tutte le funzioni, dopo
l'**Esencial** (ADR-102).

### Assegnare un piano (pilota, senza pagamenti)

Durante il pilota i piani si assegnano a mano dalla CLI di piattaforma (ADR-021). L'operatore deve
essere un utente con `platformRole = SUPER_ADMIN` (impostato direttamente nel database da chi
gestisce la piattaforma); ogni assegnazione è registrata nell'audit della fioreria.

```bash
pnpm platform:assign-plan --operator tu@empresa.mx --tenant flores-del-valle --plan PROFESSIONAL --status PILOT --until 2027-03-31
# Un livello «Attivo» vale già nella fase di prova; gli utenti extra si sommano a quelli del livello
pnpm platform:assign-plan --operator tu@empresa.mx --tenant flores-del-valle --plan ESSENTIAL --status ACTIVE --extra-users 1
```

Dopo il pagamento di un pacchetto di anteprime (fuori dall'app nel pilota), si sbloccano così
(gli extra non scadono e si usano dopo quelle incluse nel livello del mese):

```bash
pnpm platform:grant-ai-credits --operator tu@empresa.mx --tenant las-camelias --units 50 --note "Paquete 50"
```

## Comandi

| Comando                               | Descrizione                                                    |
| ------------------------------------- | -------------------------------------------------------------- |
| `pnpm dev`                            | App in sviluppo                                                |
| `pnpm build` / `pnpm start`           | Build e avvio in modalità produzione                           |
| `pnpm lint` / `pnpm lint:fix`         | ESLint (0 warning ammessi)                                     |
| `pnpm format` / `pnpm format:check`   | Prettier                                                       |
| `pnpm typecheck`                      | TypeScript su tutti i package                                  |
| `pnpm test`                           | Unit + integrazione                                            |
| `pnpm test:unit`                      | Solo regole di dominio (nessun database)                       |
| `pnpm test:integration`               | Servizi e RLS su `TEST_DATABASE_URL` (migrato automaticamente) |
| `pnpm test:e2e`                       | Playwright sull'app di produzione (richiede `pnpm build`)      |
| `pnpm db:migrate`                     | Crea e applica una nuova migrazione (sviluppo)                 |
| `pnpm db:deploy`                      | Migrazioni e dati di riferimento (CI/produzione)               |
| `pnpm db:seed`                        | Dati demo (rifiutato con `NODE_ENV=production`)                |
| `pnpm platform:assign-plan`           | Assegna il piano a una fioreria (solo operatori SUPER_ADMIN)   |
| `pnpm platform:grant-ai-credits`      | Sblocca anteprime AI extra pagate (solo operatori SUPER_ADMIN) |
| `pnpm --filter @floral/web mail-sink` | Pozzo SMTP su file, alternativa a Mailpit senza Docker         |

### Test end-to-end

```bash
pnpm build
pnpm test:e2e
```

Playwright avvia l'app di produzione sulla porta 3100 e un pozzo SMTP sulla porta 1125. I test
leggono le email reali (verifica e inviti) e ne seguono i link. Usano il database di `DATABASE_URL`
(il seed è non distruttivo; i test creano dati con nomi univoci). Il login con Google è provato
sul flusso reale con l'endpoint dei token di Google simulato nel server di test: Google non viene
mai contattato.

## Struttura

```text
apps/web          Next.js 16 (UI, server action, auth, i18n, design system, E2E)
packages/core     casi d'uso multi-tenant (servizi, audit, mailer, logger)
packages/db       Prisma 7, migrazioni con Row-Level Security, contesti di tenancy, seed
packages/domain   regole pure: denaro, permessi, schemi di validazione, costi delle ricette
docs/             specifica, decisioni, architettura
```

## Sicurezza in breve

- L'app usa un ruolo database **senza** privilegi di bypass della RLS; in produzione si rifiuta di
  partire altrimenti.
- Nessun segreto nel repository; le variabili sono validate all'avvio.
- CSP con nonce, header di sicurezza, rate limiting dell'autenticazione, audit log append-only.
- Dettagli in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
