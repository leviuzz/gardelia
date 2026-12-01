# Runbook — cosa fare quando qualcosa non va

Questo foglio è per il founder (e per chi lavora con lui): per ogni problema, come te ne accorgi,
cosa fare subito e cosa fare dopo. Decisione e dettagli tecnici: ADR-100 in `docs/DECISIONS.md`.
Le parole nuove sono spiegate in `docs/GLOSSARIO.md`.

**Regola d'oro:** non incollare mai chiavi, password o indirizzi del database in chat, nelle
segnalazioni o negli screenshot. Per farmi capire un errore basta il «Referencia» (o il link del
problema su Sentry).

## Dove guardare

| Dove                                   | Cosa trovi                                                                                         |
| -------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Sentry** (email e sito)              | gli errori del sito e del telefono, il monitor del sito, i monitor della manutenzione e del backup |
| **Pannello della piattaforma**         | «Panoramica»: spesa dell'IA del mese, interruttori, «Controlli» (coda delle immagini)              |
| **GitHub → Actions**                   | CI, «Backup del database», «Test di fumo dopo il deploy», «Controllo delle dipendenze»             |
| **Vercel → il progetto → Deployments** | i deploy, i loro log e il rollback                                                                 |
| **Neon**                               | il database, il ripristino nel tempo                                                               |
| **Cloudflare → R2**                    | le foto (un archivio) e i backup cifrati (un altro archivio)                                       |

## 1. Il sito non risponde

**Come te ne accorgi:** l'email del monitor del sito di Sentry, o lo vedi dal telefono.

1. Apri `https://staging.gardelia.co/api/health`:
   - `{"status":"ok"}`: sito e database rispondono. Il problema è in una pagina: cerca l'errore su
     Sentry (o il «Referencia» della pagina d'errore) e mandamelo;
   - `{"status":"unavailable"}`: il sito c'è ma il database no. Guarda Neon (il progetto, e
     `neonstatus.com`): se Neon ha un problema, aspetta che lo risolva;
   - niente, o una pagina di Vercel: guarda Vercel → **Deployments** (l'ultimo è «Error»?) e
     `vercel-status.com`.
2. Se il problema è cominciato con l'ultimo deploy, vai alla sezione 2.

## 2. Un deploy ha rotto qualcosa

**Come te ne accorgi:** il «Test di fumo dopo il deploy» è rosso (email di Sentry), tanti errori
nuovi su Sentry subito dopo un deploy, o una pagina che prima andava.

1. **Torna alla versione di prima (rollback):** Vercel → il progetto → **Deployments** → il deploy
   precedente con «Ready» → **⋯ → Instant Rollback** (o **Promote**). In pochi secondi il sito è di
   nuovo quello di prima. Il database non torna indietro, ma non serve: le migrazioni sono «espandi e
   contrai» (`docs/PLATFORM_PLAN.md` §4) e la versione di prima funziona con il database nuovo.
2. Mandami il link del problema su Sentry o il nome del controllo rosso del test di fumo: correggo
   sul ramo di lavoro, con i controlli, e la correzione arriva su staging con il merge di sempre.

## 3. Una migrazione non è riuscita

**Come te ne accorgi:** su Vercel l'ultimo deploy è «Error» e nel log della build c'è la fase delle
migrazioni (`migrate`).

- **Niente panico:** il deploy si ferma prima di pubblicare, quindi il sito resta alla versione di
  prima e nessuno se ne accorge.
- Mandami le righe d'errore del log della build (Vercel → il deploy → **Building**), senza chiavi.
  Si corregge con una migrazione nuova: una migrazione già applicata non si cambia mai.
- Se una migrazione resta a metà, il backup della notte lo scrive fra gli avvisi; la sistemiamo
  insieme (`prisma migrate resolve`).

## 4. Bisogna tornare indietro con i dati

Per esempio un errore che ha rovinato dei dati o una cancellazione sbagliata. **Lo facciamo insieme**;
ecco le due strade.

### Prima strada: il ripristino nel tempo di Neon (minuti)

Funziona entro la finestra di ripristino del tuo piano Neon (la vedi in Neon, nelle impostazioni del
progetto). Neon → il progetto → **Backup & Restore** (o **Restore**) → scegli data e ora di prima del
problema → ripristina. Neon tiene lo stato di adesso come copia a parte, quindi si può tornare
indietro.

### Seconda strada: il backup della notte (fino a 30 giorni)

Ogni copia ha i dati delle 01:23 di Città del Messico (07:23 UTC) di quella notte: quello che è
successo dopo non c'è.

1. Cloudflare → **R2** → l'archivio dei backup → la cartella `staging` → scarica il file del giorno
   giusto (`gardelia-staging-AAAAMMGGThhmmssZ.dump.gpg`).
2. Sul computer, decifralo con la passphrase dei backup (la tua, nel gestore delle password):
   `gpg --decrypt --output gardelia.dump gardelia-staging-….dump.gpg`
   (su Mac `gpg` arriva con GPG Suite o con `brew install gnupg`).
3. Neon → **SQL Editor**, collegato come `neondb_owner`: crea un database nuovo, per esempio
   `CREATE DATABASE ripristino_20261215;`.
4. Ripristina la copia nel database nuovo, con l'indirizzo diretto (senza `-pooler`) del
   proprietario e il `pg_restore` della **stessa versione** del database: è scritta nel riepilogo
   del backup su GitHub («Postgres 17: la copia si rimette con pg_restore 17») e in Neon, nella
   pagina del progetto. Un `pg_restore` più nuovo manda comandi che un Postgres più vecchio
   rifiuta. Su Mac, con il numero giusto al posto di 17: `brew install postgresql@17`, poi
   `"$(brew --prefix postgresql@17)/bin/pg_restore" --exit-on-error --dbname "<indirizzo del database nuovo>" gardelia.dump`
   I ruoli (`gardelia_app`, `gardelia_backup`) ci sono già nel progetto, quindi permessi e regole di
   accesso tornano come erano.
5. Controlliamo insieme che i dati siano quelli giusti; poi Vercel → **Settings → Environment
   Variables** → `DATABASE_URL` e `DATABASE_MIGRATION_URL` con il nome del database nuovo →
   **Redeploy**. Su GitHub cambiano anche `PLATFORM_DATABASE_URL` e `BACKUP_DATABASE_URL`.
6. Cancella `gardelia.dump` dal computer: contiene tutti i dati in chiaro.

## 5. Il backup è rosso

**Come te ne accorgi:** l'email del monitor «nightly-backup» di Sentry, o GitHub → **Actions** →
«Backup del database» con la croce rossa.

Apri l'esecuzione rossa → il passo rosso → leggi il messaggio:

| Messaggio                                                                                         | Cosa fare                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| «Mancano i segreti …»                                                                             | GitHub → **Settings → Secrets and variables → Actions**: aggiungi quelli che mancano (`docs/DEPLOY_VERCEL.md` §13)                                                                                                   |
| «usa il pooler di Neon»                                                                           | `BACKUP_DATABASE_URL` deve essere l'indirizzo diretto: senza `-pooler` nel nome dell'host                                                                                                                            |
| «Connessione al database non riuscita»                                                            | la password di `gardelia_backup` è cambiata o l'indirizzo è sbagliato: ricomponilo                                                                                                                                   |
| «Errore del database (42501): permission denied for table …»                                      | una tabella che il ruolo del backup non può leggere. Neon → **SQL Editor**: `GRANT SELECT ON ALL TABLES IN SCHEMA public TO gardelia_backup;` e `GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO gardelia_backup;` |
| «Righe diverse fra il database e la copia …» o «Le regole di accesso (RLS) non lasciano vedere …» | il ruolo del backup non vede tutte le righe: quella copia non è buona. Dimmelo subito                                                                                                                                |
| «Il ripristino della copia non torna» con altri problemi                                          | dimmelo: la copia di quella notte non è buona                                                                                                                                                                        |
| «La copia cifrata …» o errori del caricamento                                                     | controlla `BACKUP_PASSPHRASE` (almeno 20 caratteri), le chiavi di R2 e il nome dell'archivio                                                                                                                         |

Dopo la correzione: **Run workflow** per rifarlo subito, e controlla che diventi verde.

**Da sapere:** GitHub spegne i lavori programmati di un repository fermo da 60 giorni. Se succede,
Sentry segnala il backup saltato: GitHub → Actions → «Backup del database» → **Enable workflow**.

## 6. È uscito un segreto

Una chiave incollata in chat, finita in uno screenshot o in un log, un computer perso. **Cambiala
subito**, poi guardiamo insieme su Sentry e nel registro del pannello se qualcuno l'ha usata.

| Segreto                                                  | Dove si cambia                                                                                                                                     | Cosa succede                                     |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `BETTER_AUTH_SECRET`                                     | un valore nuovo (`docs/DEPLOY_VERCEL.md` §6) su Vercel → **Redeploy**                                                                              | tutti devono rientrare                           |
| password del database (`gardelia_app`)                   | Neon → **SQL Editor** → `ALTER ROLE gardelia_app WITH PASSWORD '…';` → `DATABASE_URL` su Vercel e `PLATFORM_DATABASE_URL` su GitHub → **Redeploy** | niente, dopo il Redeploy                         |
| password del proprietario (`neondb_owner`)               | Neon → **Roles** → reset → `DATABASE_MIGRATION_URL` su Vercel                                                                                      | niente                                           |
| password del backup (`gardelia_backup`)                  | Neon → **SQL Editor** → `ALTER ROLE gardelia_backup WITH PASSWORD '…';` → `BACKUP_DATABASE_URL` su GitHub                                          | niente                                           |
| `CRON_SECRET`                                            | un valore nuovo su Vercel → **Redeploy**                                                                                                           | niente                                           |
| chiavi di R2 (foto o backup)                             | Cloudflare → **R2 → Manage API tokens**: revoca e crea → Vercel (foto) o GitHub (backup)                                                           | niente, dopo il Redeploy                         |
| `FAL_KEY`, `ANTHROPIC_API_KEY`, chiave di Resend, Google | sul sito del fornitore: revoca e crea → Vercel → **Redeploy**                                                                                      | niente                                           |
| `BACKUP_PASSPHRASE`                                      | una nuova su GitHub; **tieni anche la vecchia** nel gestore delle password per 30 giorni                                                           | le copie già fatte si aprono solo con la vecchia |

Le tre password del database (dell'app, del proprietario e del backup) aprono tutti i dati, anche
quella del backup: se una è uscita, oltre a cambiarla dimmelo subito, perché può essere una fuga di
dati da valutare con l'avvocato. Il DSN di Sentry invece non è un segreto: lo vede anche il browser.

## 7. La spesa dell'IA sale

**Come te ne accorgi:** l'email di Sentry «spesa delle immagini con l'IA oltre una soglia» (o
dell'Assistente delle piante), all'80% e al 100% del tetto del mese.

- Pannello della piattaforma → **Panoramica**: quanto si è speso nel mese. Se serve, **Metti in
  pausa** «Immagini con l'IA» o «Asistente de plantas»: le richieste nuove si fermano subito, i
  lavori in coda aspettano la ripresa e nessun credito si consuma.
- Al 100% le richieste nuove si fermano già da sole fino al primo del mese dopo (UTC). Per alzare il
  tetto: Vercel → `AI_MONTHLY_BUDGET_USD` o `ASSISTANT_MONTHLY_BUDGET_USD` → **Redeploy**.

## 8. Le immagini non partono

**Come te ne accorgi:** l'email di Sentry «coda delle immagini ferma», o nella «Panoramica» la
scheda «Controlli» dice «Ferma».

1. Le immagini sono in pausa? «Controlli» direbbe «In pausa»: **Riprendi** nella «Panoramica».
2. fal.ai: c'è credito? Il sito di fal funziona? `FAL_KEY` è giusta su Vercel?
3. Su Sentry, gli errori della coda delle immagini dicono il motivo: mandameli.

## 9. Un conto sospetto

Abusi, frodi, spam. Pannello della piattaforma → **Persone** → «Cerca per email» → **Sospendi** (il
motivo va nel registro, mai dati personali); per una fioreria: **Fiorerie** → la scheda →
**Sospendi la fioreria**. Si torna indietro con **Riattiva**. Se il pannello non va: GitHub →
**Actions → Operazioni di piattaforma** (`suspend-person`, `suspend-shop`).

## 10. Controllare che Sentry funzioni

Dopo averlo configurato, o se ti sembra muto: pannello della piattaforma → **Panoramica** →
**Manda un errore di prova**. Fra un minuto su Sentry c'è il problema «Errore di prova dal pannello
della piattaforma: [email], [phone]»: l'email e il telefono finti non devono esserci. Se il
pannello dice «Sentry non è configurato», manca `SENTRY_DSN` su Vercel (o manca il **Redeploy**).

## 11. Una dipendenza ha una vulnerabilità

**Come te ne accorgi:** l'email di Sentry «Il controllo settimanale delle dipendenze ha trovato
vulnerabilità alte o critiche» (il lunedì), o quella di Dependabot da GitHub.

Dimmelo: aggiorno la dipendenza in un blocco di lavoro, con tutti i controlli. Non accettare
pull request automatiche: andrebbero su `staging` senza i controlli. Su Sentry chiudi il problema
quando il controllo del lunedì dopo è verde: se la vulnerabilità torna, Sentry te lo riscrive.

## 12. Una foto o un negozio devono sparire subito dalla vetrina

**Quando serve:** hai tolto una foto che non doveva essere pubblica, o hai sospeso una fioreria per
un abuso. Le foto pubbliche della vetrina (logo, copertina, prodotti, servizi, «Diseña tu ramo»)
restano nella rete di Vercel fino a un'ora (ADR-101): senza fare niente spariscono da sole entro
un'ora. Le foto private (ordini, Floral Care, Mis ramos) non passano mai da lì.

Per toglierle subito, svuota la cache della rete di Vercel (non cancella niente: le prossime
richieste tornano a chiedere al sito, che risponde «non c'è»):

1. Vercel → il progetto → **CDN** → **Caches** (prima stava in **Settings → Caches**) →
   **Purge CDN Cache**, e scegli di svuotare **tutto** il contenuto (non solo una «tag»).
2. Oppure, da un computer con la CLI di Vercel collegata al progetto:
   `vercel cache purge --type cdn --yes`.

La vetrina va un po' più lenta per qualche minuto, mentre la rete si riempie di nuovo. Chi aveva già
visto la foto può averla ancora nel suo browser (fino a un giorno): da lì non si toglie.
