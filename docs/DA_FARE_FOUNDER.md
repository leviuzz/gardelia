# Cosa serve dal founder

Aggiornato il 01/12/2026, dopo i Report P1. Il codice della V1 che non dipende da te è finito: tutto
quello che resta ha bisogno di te. Le parole tecniche sono spiegate in
[`docs/GLOSSARIO.md`](GLOSSARIO.md); i passi lunghi sono in
[`docs/DEPLOY_VERCEL.md`](DEPLOY_VERCEL.md).

- **Regola per tutto:** chiavi e password mai in chat. Vanno solo su Vercel o su GitHub, oppure nel
  modulo sicuro che ti apro io.
- **Quando hai fatto una cosa o risposto a una domanda,** scrivimelo: la segno qui con la data e
  scrivo le risposte come DECISE in `docs/DECISIONS.md`.
- I nomi di pagine e pulsanti sono quelli dell'app in italiano.

## 1. Cose da fare, in quest'ordine (circa 2 ore in tutto)

### 1.1 Verifica in due passaggi sul tuo conto (5 minuti; se è già attiva, salta)

- Su staging: tocca il tuo nome in basso a sinistra (sul telefono, le iniziali in alto a destra) →
  «Sicurezza dell'account» → «Attiva la verifica in due passaggi».
- Se entri solo con Google, prima ti crei una password con «Hai dimenticato la password?» nella
  pagina d'accesso.
- Senza la verifica non entri nel «Pannello della piattaforma» (passo 1.3).
- **Dove si apre il pannello:** il tuo nome in basso a sinistra → «Pannello della piattaforma» (fra
  «Le mie notifiche» e «Sicurezza dell'account»), oppure l'indirizzo
  `staging.gardelia.co/piattaforma`. Se nel menu non c'è, sei entrato con un'email diversa da
  quella che usi nelle «Operazioni di piattaforma» di GitHub.

### 1.2 Accendere l'Assistente delle piante su staging (15 minuti)

1. **Claude Console** → API Keys → Create Key, nome `gardelia-staging`, con un po' di credito sul
   conto.
2. **Vercel** → progetto `gardelia-staging` → Settings → Environment Variables (Production):
   - `ASSISTANT_PROVIDER` = `anthropic`;
   - `ANTHROPIC_API_KEY` = la chiave, con «Sensitive» acceso.

   Modelli e budget hanno già i valori che hai scelto (Opus 5.5, Haiku 5.5, 10 USD al mese): non
   servono altre variabili. Se avevi messo `ASSISTANT_MONTHLY_BUDGET_USD=2`, cambiala in `10` o
   cancellala. Poi Deployments → l'ultimo → ⋯ → Redeploy.

3. **I crediti della fioreria di prova: già fatto.** Il 25/11 ne hai aggiunti 20 da GitHub
   («Operazioni di piattaforma», `grant-assistant-credits`). Dopo il Redeploy li vedi in
   Impostazioni → «Floral Care» → «Assistente delle piante per i tuoi clienti» → «Comprati». Prima
   la scheda dice che l'assistente non è ancora attivo. Per aggiungerne altri: il tuo nome in basso
   a sinistra → «Pannello della piattaforma» → «Fiorerie» → la fioreria → «Aggiungi crediti».
4. **I dati di prova (5 minuti):** GitHub → Actions → «Operazioni di piattaforma» → Run workflow
   sul ramo `staging`: operazione `test-data`, la tua email, l'indirizzo della fioreria (la parte
   dopo `/app/`); «Genera le foto» non serve. Prepara Floral Care con un contratto confermato per
   «Cliente de prueba (tú)», le consegne, 4 ramos online, 6 ordini e 3 preventivi, senza cambiare
   quello che hai già impostato. Alla fine il riassunto dice cosa ha fatto ogni parte.
5. **Una consulta vera:**
   1. Floral Care → il contratto di «Cliente de prueba (tú)» → scheda «Assistente delle piante» →
      «Dai crediti»: 3.
   2. Nella stessa pagina, «Accesso del cliente» → l'email di un tuo secondo indirizzo (va bene
      `tuonome+cliente@…`) → «Invita».
   3. Da cliente, in una finestra in incognito: l'email dell'invito (se l'email non parte, la
      pagina ti dà il link da copiare) → «Crea il mio account» →
      «Accetta l'invito» → «Vai a Mi Floral Care» → il servizio → «Assistente delle piante» →
      «Nuova domanda» → la foto di una pianta vera → «Analizza la foto» → la pianta, «Cosa vuoi
      sapere?» e la domanda → «Chiedi». La pagina parte in spagnolo: dal menu «Idioma» scegli
      Italiano.
   4. Prova anche «Manda alla fioreria».
6. **Poi dimmi com'è andata la risposta.** Il costo di ogni consulta lo vedi nella Claude Console
   (Usage).

### 1.3 Sentry, gli errori (20 minuti, `docs/DEPLOY_VERCEL.md` §13.1)

1. Account gratuito su sentry.io con la verifica in due passaggi; Create Project → Next.js →
   `gardelia`; in Security & Privacy accendi «Prevent Storing of IP Addresses».
2. Il DSN (Settings → Projects → gardelia → Client Keys):
   - su Vercel: `SENTRY_DSN` = il DSN e `SENTRY_ENVIRONMENT` = `staging`, poi Redeploy;
   - su GitHub → Settings → Secrets and variables → Actions → **Variables**: le stesse due.
3. In Sentry, la sezione Uptime: un monitor su `https://staging.gardelia.co/api/health`.
4. **La prova:** «Pannello della piattaforma» → «Panoramica» → «Manda un errore di prova». Fra un
   minuto, su Sentry in Issues, l'errore arriva con `[email]` e `[phone]` al posto dei dati.

### 1.4 Backup di ogni notte (30 minuti, §13.2)

1. Una passphrase lunga (almeno 20 caratteri), salvata nel gestore delle password: senza, nessun
   backup si apre.
2. **Neon** → SQL Editor: incolla `packages/db/scripts/setup-backup-role.sql` con una password nuova
   al posto di `SOSTITUISCI-CON-LA-PASSWORD-GENERATA` → Run. Poi Connect → ruolo
   `gardelia_backup`, Connection pooling spento: copia l'indirizzo, che non deve avere `-pooler`.
3. **Cloudflare** → R2 → Create bucket `gardelia-backups`; Manage API tokens → un token «Object
   Read & Write» solo per quel contenitore.
4. **GitHub** → Settings → Secrets and variables → Actions → **Secrets**, sei voci:
   - `BACKUP_DATABASE_URL` (l'indirizzo del punto 2);
   - `BACKUP_PASSPHRASE`;
   - `BACKUP_R2_ACCOUNT_ID`, `BACKUP_R2_ACCESS_KEY_ID`, `BACKUP_R2_SECRET_ACCESS_KEY`;
   - `BACKUP_R2_BUCKET` = `gardelia-backups`.
5. GitHub → Actions → «Backup del database» → Run workflow sul ramo `staging`: deve finire verde.

### 1.5 Test di fumo (2 minuti, §13.3)

GitHub → Settings → Secrets and variables → Actions → Variables: `SMOKE_URL` =
`https://staging.gardelia.co`.

### 1.6 Sicurezza di GitHub (5 minuti, §13.4)

Settings → Advanced Security: accendi «Dependabot alerts» e «Secret Protection» con «Push
protection». Lascia spenti «Dependabot security updates» e «version updates».

### 1.7 Accesso con Google su staging (10 minuti, solo se lo usi)

Il 24/11 avevi visto «redirect_uri_mismatch». Google Cloud → Google Auth Platform → Clients → il
client web:

- Authorized redirect URIs: `https://staging.gardelia.co/api/auth/callback/google`;
- Authorized JavaScript origins: `https://staging.gardelia.co`;
- Branding → Authorized domains: `gardelia.co`;
- Audience → Test users: le email di chi prova.

### 1.8 Cloudflare (5 minuti, `docs/DEPLOY_VERCEL.md` §12; se l'hai già fatto, dimmelo)

- My Profile → Authentication: la verifica in due passaggi;
- Domain Registration → `gardelia.co`: Auto-renew acceso;
- Email → Email Routing: `soporte@` e `privacidad@` girate alla tua casella.

### 1.9 Da mandarmi

- `~/gardelia-prova/manifest.json` dal tuo computer: le fonti delle foto della prova pagata
  dell'assistente, per `docs/AI_BENCHMARK.md`;
- se vuoi, la velocità vera di staging dal telefono in 4G.

### 1.10 Stripe

Il conto aprilo solo dopo le domande 3–5: il paese del conto dipende da chi incassa. Resta in
modalità di prova; le chiavi te le chiedo io con il modulo sicuro.

## 2. Domande (rispondi con il numero; fra parentesi la mia proposta)

### A. Bloccano il lavoro che resta

1. **Il Premium si vede già al lancio?** (Sì: Profesional + «Disegna il tuo ramo» + 30 immagini + 5
   utenti. In alternativa «Disegna il tuo ramo» va nel Profesional e il Premium viene dopo.)
2. **Floral Care e «Fiori ogni settimana» nel Profesional,** come in D-23? (Sì.)
3. **I prezzi di D-23, li confermi?** (Sì, da rivedere dopo la prova da ~100 immagini.)
   - livelli: 699 / 1.199 / 1.899 MXN + IVA al mese;
   - immagini incluse: 0 / 15 / 30;
   - utenti: 2 / 3 / 5; utente extra a 99 MXN;
   - crediti: 169 / 299 / 549 MXN per 25 / 50 / 100 immagini.
4. **Chi incassa l'abbonamento (O-02):** una partita IVA italiana in forfettario con Stripe Italia,
   o un'impresa messicana? (I documenti propongono l'Italia per partire, `docs/BUSINESS_MODEL.md`
   §6.) Decide anche il paese del conto Stripe. Da verificare con Stripe: OXXO dovrebbe valere solo
   per i conti con sede in Messico.
5. **Prova gratuita (O-12):** sì o no? Quanto dura e con quante immagini? (Proposta: 10.) E il
   «precio de fundador»: −30% per 12 mesi ai primi 20 fioristi?
6. **M9-2, la vista realistica con l'IA per i clienti:**
   - a) un budget in più di 20 USD al mese, oltre i 50 di oggi?
   - b) i tentativi scartati dal controllo (0,22–0,26 USD l'uno) li paga la piattaforma, con i
     limiti di 3 al giorno per persona e 20 per fioreria?
   - c) le viste dei clienti usano anche le immagini incluse nel livello, o solo i crediti comprati?
7. **Distanza su strada** (ogni calcolo costa le API di Google) o linea retta per il lancio? (Linea
   retta.)
8. **La prova da ~100 immagini** con foto vere, per i prezzi definitivi dei pacchetti: la facciamo?
   Costa circa 10–30 USD.
9. **Tester:** quando e quante fiorerie? Con i tester servono Vercel Pro (20 USD al mese) e un
   elenco delle email che possono registrarsi: va bene?

### B. Se non rispondi resta la proposta

10. «Fiori ogni settimana»: si paga a ogni consegna, il prezzo viene dal preventivo, solo ogni
    settimana, serve Floral Care nel livello. (Sì a tutto; è già nel codice.)
11. La commissione stimata di Gardelia nei Report? (No, finché non c'è la fee.)
12. Un cliente portato da Gardelia conta 30 giorni dalla ricerca online e per sempre al banco: li
    allineiamo? (No, per ora.)
13. Codici sconto uguali per tutti, tipo «MAYO10»? (Dopo il lancio.)
14. Il negozio online prima della produzione (sì a tutto; è già nel codice): da 1 a 3 giorni per
    accettare, 3 di default; al massimo 3 ordini in attesa per persona; negozio online in tutti i
    livelli; ricerca nel raggio di 10 km.
15. Ruoli (O-08), sì a tutto: lo staff non vede i costi; il gerente invita solo staff e non tocca i
    dati fiscali; lo staff disegna ma non crea preventivi né clienti.
16. Un negozio con soli servizi, senza prodotti, si può pubblicare? (Oggi no.)
17. In Floral Care i «Servizi» diventano «Lavori della visita», per non confonderli con i servizi
    della vetrina? (Sì; non è ancora nel codice: lo cambio col tuo sì.)
18. Dopo la V1 (basta un sì o un no, niente codice ora):
    - fee del 10–15% sugli ordini portati da Gardelia e dell'1–2% sui pagamenti online (D-24);
    - 10% sulle aziende (D-25; tu avevi detto 7%);
    - la partner sul territorio al 30% della fee del primo anno (O-13).

## 3. Le prove su staging (1–2 ore)

Circa 280 proposte in 24 decisioni (la sezione PROPOSTO di ogni ADR in `docs/DECISIONS.md`). Alla
fine scrivi «confermo tutto» oppure «confermo tutto tranne…».

1. **Report:** «Margini», «Preventivi», «Clienti» e i pulsanti «Scarica … (CSV)» (ADR-103).
2. **Impostazioni → «Piano e funzioni»:** «Confronta i livelli»; poi «Team» nel menu (ADR-102).
3. **Negozio online** (ADR-087, 088, 089, 091, 092, 094):
   - Impostazioni → «Negozio online»: «Completa la tua vetrina», «Scarica il QR», «Anteprima»,
     «Servizi in vetrina», «Disegna il tuo ramo», «Confezione a mazzo»;
   - la vetrina da cliente, con il secondo indirizzo email: un ordine, i messaggi, la prova di
     pagamento, l'opinione.
4. **Ordini e consegne** (ADR-088, 093, 095):
   - «Ordini»: «Elenco», «Giorno», «Calendario», «Percorso», «Opinioni», «Abbonamenti»; e
     «Richieste» nel menu;
   - Impostazioni → «Consegne»: le fasce, «Chiusure», gli ordini al massimo, «Giorni speciali».
5. **Floral Care** (ADR-075, 078, 082–084, 090, 097): nuovo contratto, visita dal telefono, blocchi,
   incassi, pausa, prezzo nuovo, date scelte a mano; la prenotazione dalla vetrina e Mi Floral Care.
6. **Designer** (ADR-098): la forma del contenitore, «Usa come copertina», «Tutte le versioni».
7. **Email** (ADR-096): «Segna come inviato» con «Mandalo anche per email»; «Le mie notifiche» e il
   riassunto del mattino.
8. **«Pannello della piattaforma»** (ADR-099, 100): «Panoramica», «Fiorerie», «Persone»,
   «Opinioni», «Registro».
9. **Dal telefono, ovunque** (ADR-101): caricamento, errori, stampa.

## 4. I professionisti (le domande sono già scritte)

- **Avvocato messicano** (O-07): le domande in `docs/legal/README.md` e le bozze su staging
  (`/privacidad`, `/terminos`, `/terminos/compradores`).
- **Contador e commercialista** (O-02, O-06): `docs/BUSINESS_MODEL.md` §6 e ADR-076 (IVA nei
  preventivi); in più l'IVA dei crediti, i CFDI degli abbonamenti e le fee.
- **Un fiorista** (ADR-081): la revisione di `docs/LISTA_FLORES_REVISION.md` (nomi, colori, cura e
  tossicità per cani e gatti). Tre piante sono senza fonte: Cactus, Suculenta, Zamioculca.
- **Marchio** (O-03): la ricerca di «Gardelia» all'IMPI (classi 9, 35 e 42) e all'EUIPO.

## 5. Cosa faccio io

- **Fatto il 01/12, senza aspettare le risposte:** il budget dell'assistente è 10 USD al mese anche
  di default (prima 20); le parole di questa lista nel glossario; questa lista nel progetto.
- **Dopo le prove su staging (deciso il 03/12):** «Manda al cliente» per i contratti di Floral Care
  fatti dal banco. Accanto a «Conferma contratto», il cliente riceve un'email con piante, frequenza,
  prezzo e termini; accetta con un tocco, crea il suo conto e Mi Floral Care si apre da solo, senza
  un invito a parte. «Conferma» senza app resta per chi non la usa. Così anche il contratto dal
  banco finisce, come la prenotazione dalla vetrina, con il sì del cliente nell'app. I dettagli
  (cosa vede il cliente, scadenza della proposta, cosa succede se dice no) li scrivo nel piano del
  blocco, insieme alle correzioni che usciranno dalle prove.
- **Dopo le prove (idea del founder del 03/12, da pianificare):** consegne e visite di Floral Care
  insieme, in due passi.
  1. **Un calendario unico** con i filtri: consegne, ritiri, visite di Floral Care, blocchi e date
     speciali dei clienti, per giorno, settimana e mese. Solo da guardare: le regole non cambiano.
  2. **«Consegne e visite usano la stessa squadra»**, un'impostazione spenta di default. Accesa,
     consegne e visite si tolgono posto a vicenda: ogni consegna conta per esempio 20 minuti e ogni
     visita la sua durata (tutte e due cambiabili), contro le persone che escono quel giorno.
     Chi compra vede meno giorni e fasce liberi, mai i numeri. Da decidere nel piano: la durata
     delle visite (fissa o secondo le piante), le persone per giorno, se conta anche il tempo per
     preparare i ramos, e se va fatto prima del lancio o dopo le prime fiorerie vere.
- **Adesso (deciso il 03/12, ADR-104):** tolgo dall'app web l'assistente delle piante e tutti i suoi
  crediti. Intanto le prove vanno avanti sul resto; Floral Care si riprova dopo, senza
  l'assistente.
- **Dopo il lancio (ADR-104): Gardelia Care**, un'app mobile sua (Expo) con lo stesso database e lo
  stesso conto: si parla liberamente con l'assistente, con le foto; chi la usa compra un consumo e
  vede la barra crescere secondo i token usati; riconosce quasi tutte le piante dicendo quanto è
  sicuro. Poi «chiedi a uno dei tuoi fioristi», e più avanti le domande aperte ai fioristi della
  zona. Prima: le domande a contador e avvocato sui pagamenti nell'app.
- **Se vuoi:** un documento da inoltrare a ogni professionista.
- **Alle risposte:** le scrivo come DECISE in `docs/DECISIONS.md`, `docs/V1_SCOPE.md` e
  `docs/BUSINESS_MODEL.md`, e cambio il codice dove serve (per esempio il Premium nascosto o
  «Lavori della visita»), con il giro di sempre: test, revisione, CI, staging e recap.
- **Con il conto Stripe di prova e le risposte 3–5:** il piano di dettaglio dell'abbonamento a
  pagamento in modalità di prova, poi il blocco.
- **Con la risposta 6:** M9-2. **Con un sì alla 7:** la distanza su strada.
