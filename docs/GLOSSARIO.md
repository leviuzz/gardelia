# Glossario

Le parole che usiamo nei documenti e nei messaggi al founder, spiegate in modo semplice. Quando nei
messaggi al founder compare una parola tecnica nuova, si aggiunge qui (CLAUDE.md §2).

## Le parole del prodotto

Dal «Glossario rapido» della specifica (`docs/FLORAL_OS_MASTER_SPEC.md` §21), con i nomi di oggi.

- **Merchant / fiorista:** chi vende: paga Gardelia e realizza i servizi.
- **Tenant:** lo spazio dei dati di una fioreria (o di un'azienda che vende), isolato da quello delle
  altre.
- **Buyer (chi compra):** un privato o un'azienda che compra da una fioreria, o tramite Gardelia
  Network.
- **BOM (Bill of Materials), cioè la ricetta:** gli ingredienti e le quantità che servono per fare
  un bouquet.
- **MRR:** quanto incassa la piattaforma ogni mese dagli abbonamenti delle fiorerie.
- **GMV:** il valore di tutto quello che le fiorerie vendono tramite il marketplace. Non è un ricavo
  della piattaforma.
- **Take rate:** la percentuale del GMV che va alla piattaforma.
- **Livelli del piano:** Esencial, Profesional e Premium (D-23, nel codice con ADR-102). Ogni
  livello ha le sue funzioni e i suoi utenti: per esempio l'inventario e Floral Care sono dal
  Profesional, «Disegna il tuo ramo» nel Premium. Prima c'erano Basic e Plus: «Floral OS Plus» era
  il piano con il Bouquet Builder; le righe vecchie del registro dicono ancora «Plus».
- **Stato del piano:** «Pilota» (tutte le funzioni, per i tester e chi deve avere tutto), «Prova» e
  «Attivo» (valgono le funzioni e gli utenti del livello, anche nella fase di prova), «Annullato».
  Senza un piano, nella fase di prova una fioreria ha tutto; dopo vale l'Esencial.
- **Utenti del livello e utenti extra:** quante persone può avere la squadra di una fioreria
  (titolare compreso; gli inviti in attesa contano). Gli utenti extra si aggiungono dal pannello
  della piattaforma, oltre a quelli del livello.
- **Gardelia Network:** il canale per trovare clienti aziendali, con l'abbinamento alle fiorerie e i
  contratti.
- **Gardelia Studio:** l'editor con l'IA per gli allestimenti degli ambienti.
- **Subscription merchant (abbonamento della fioreria):** quello che la fioreria paga per usare
  Gardelia.
- **Customer subscription (abbonamento del cliente):** il contratto che si ripete, venduto dalla
  fioreria a un suo cliente; per esempio un contratto di Floral Care.
- **Direct merchant order (ordine diretto):** una vendita che nasce dalla fioreria stessa. Usare il
  gestionale non fa pagare la commissione del marketplace.

**Nomi di prima:** Floral OS oggi si chiama Gardelia (22/11/2026, O-03); Floral Network e Flora
Studio sono diventati Gardelia Network e Gardelia Studio. La specifica li tiene come erano.

## Le legende

**Stato dei lavori** (in `IMPLEMENTATION_PLAN.md`): ✅ fatto e testato · 🟡 parziale · ⬜ da fare ·
⛔ bloccato da una decisione aperta.

**Stato delle decisioni** (in `docs/DECISIONS.md`):

- **DECISO:** confermato dai founder.
- **ADOTTATO:** una scelta tecnica; si cambia solo con un nuovo ADR.
- **PROPOSTO:** un suggerimento da confermare, di solito provandolo su staging. Non è definitivo.
- **APERTO:** aspetta una risposta dei founder o di un professionista.
- **DA VALIDARE:** lo deve controllare un professionista (avvocato, contador) prima dei clienti veri.

## Le parole dei recap

- **Ramo di lavoro:** la copia del codice dove si costruisce. Non va mai online.
- **Commit e push:** il commit salva un passo del lavoro; il push lo manda su GitHub.
- **CI verde:** su GitHub sono passati tutti i controlli automatici: stile del codice, tipi, test e
  prove nel browser.
- **Staging:** l'app di prova online (`staging.gardelia.co`), dove si provano le novità prima dei
  clienti veri.
- **Merge su staging:** il lavoro finito e controllato passa su staging, a nome del founder; Vercel
  lo pubblica da solo.
- **Deploy:** la pubblicazione di una versione su Vercel. È pronta quando Vercel dice «Ready».
- **Prod (produzione):** l'app dei clienti veri. Si aggiorna da staging solo con il via libera del
  founder.
- **Migrazione:** un cambio alla struttura del database. Su staging la applica il deploy.
- **I tre tipi di test:**
  - **unit:** controlla una regola da sola;
  - **integrazione:** controlla un servizio con il database vero;
  - **E2E:** fa il percorso intero nel browser, come una persona, anche a 320 px (il telefono più
    stretto).
- **Isolamento A↔B:** la prova che una fioreria non vede mai i dati di un'altra. **RLS** è la regola
  del database che lo garantisce.
- **Marketplace:** la parte per chi compra: ricerca delle fiorerie, vetrine, ordini e servizi.
- **Vetrina:** la pagina pubblica di una fioreria (l'indirizzo che comincia con `/f/`).
- **Blocchi M0…M9:** i pezzi del marketplace, nell'ordine approvato il 25/11; per esempio M7 è
  «Fiori ogni settimana». Ogni blocco si divide in rilasci (M7-1, M7-2) e ogni rilascio in passi
  (S1…S5).
- **ADR:** una decisione scritta in `docs/DECISIONS.md`, con il perché.
- **Entitlement:** una funzione compresa nel piano della fioreria, per esempio Floral Care. Nella
  fase di prova sono tutte accese (D-29).
- **Lavoro di ogni giorno:** il giro automatico che Gardelia fa ogni mattina da sola: per esempio
  crea gli ordini degli abbonamenti «Fiori ogni settimana», annulla gli ordini online scaduti e
  manda i promemoria.
- **Capienza:** quanti ordini al massimo la fioreria prende in una fascia o in un giorno (M4); le
  consegne degli abbonamenti già in programma contano come ordini.
- **Revisione e recap:** a fine blocco si ricontrolla tutto, si corregge quello che si trova e si
  scrive il riassunto per il founder.
- **Elenco fisso:** i controlli che ripasso a mano a ogni revisione, oltre a quella automatica:
  isolamento A↔B, permessi, doppi invii, testi nelle tre lingue, 320 px, email, registro senza dati
  personali, documenti allineati.
- **Prova di mutazione:** per essere sicuri che un test controlli davvero un errore corretto, si
  toglie apposta la correzione e si guarda il test fallire; poi la correzione torna al suo posto.
- **Stripe:** il servizio che fa pagare con la carta; lo useremo per l'abbonamento delle fiorerie a
  Gardelia. Ha una **modalità di prova**, con carte finte e nessun soldo vero: serve un conto Stripe
  del founder per le sue chiavi di prova.
- **Pannello della piattaforma:** le pagine di Gardelia per il founder (`/piattaforma`): tutte le
  fiorerie, le persone, le opinioni segnalate, il registro e gli interruttori. Entra solo
  l'amministratore della piattaforma con la verifica in due passaggi; per gli altri la pagina non
  esiste. Si apre dal proprio nome in basso a sinistra (sul telefono, le iniziali in alto a destra)
  o dall'indirizzo `/piattaforma`.
- **Codice dell'app a ogni modifica:** prima di cambiare qualcosa dal pannello si scrivono le 6
  cifre che mostra l'app di autenticazione del telefono (come per l'accesso). Le sole letture non lo
  chiedono.
- **Blocco dei 15 minuti:** dopo 5 codici sbagliati in 15 minuti, dal pannello non si cambia più
  niente per 15 minuti, nemmeno con il codice giusto. Serve contro chi prova codici a caso.
- **Interruttore:** un comando che accende o mette in pausa una funzione per tutte le fiorerie
  insieme, da subito: per esempio le immagini con l'IA o l'Assistente delle piante.
- **Sospensione:** il blocco di una fioreria (la squadra non entra e i clienti non la vedono) o di
  una persona (non entra più). Si toglie con «Riattiva» e torna tutto com'era.
- **Registro:** l'elenco di chi ha fatto cosa e quando: gli eventi di sicurezza e le operazioni
  della piattaforma, dal pannello o da GitHub. Nei dettagli e nelle note mai dati personali come
  email o telefoni; chi ha fatto l'azione si vede, con la sua email, solo nel pannello.
- **Sentry:** il servizio che raccoglie gli errori del sito e del telefono e manda un'email quando
  ne arriva uno nuovo. Prima di mandarglieli togliamo email, telefoni, password e indirizzi IP.
- **Monitor:** un controllo automatico di Sentry: quello del sito apre `/api/health` ogni pochi
  minuti; quelli dei lavori di ogni giorno (la manutenzione del mattino, il backup della notte)
  aspettano un segnale a un'ora precisa e mandano un'email se non arriva o se dice «errore».
- **Backup:** una copia di sicurezza di tutto il database, fatta ogni notte, cifrata e tenuta 30
  giorni in un archivio a parte.
- **Prova di ripristino:** a ogni backup la copia si rimette in un database vuoto e si controlla che
  torni tutto uguale (tabelle, righe, regole di accesso). Un backup mai provato potrebbe non
  servire proprio quando serve.
- **Passphrase:** la frase segreta che chiude e apre i backup cifrati. La sai solo tu: senza, i
  backup non si aprono.
- **Test di fumo:** dopo ogni pubblicazione GitHub apre il sito e controlla le cose essenziali (che
  risponda, le protezioni, che Google non lo veda). Come quando si accende una macchina nuova e si
  guarda che non esca fumo.
- **Rollback:** tornare con un clic alla versione di prima del sito (Vercel → Deployments → Instant
  Rollback), quando una pubblicazione rompe qualcosa.
- **Runbook:** il foglio con cosa fare quando qualcosa non va (`docs/RUNBOOK.md`).
- **Dependabot e scansione dei segreti:** due controlli di GitHub. Il primo avvisa quando una
  libreria che usiamo ha un problema di sicurezza noto; il secondo blocca un push che contiene per
  sbaglio una chiave o una password. Nelle impostazioni di GitHub si chiamano «Dependabot alerts» e
  «Secret Protection» con «Push protection».
- **DSN:** l'indirizzo che dice all'app a quale progetto di Sentry mandare gli errori. Non è un
  segreto (lo vede anche il browser), ma è diverso per ogni ambiente.
- **Redeploy:** su Vercel, ripubblicare l'ultima versione del sito senza cambiare il codice; serve
  dopo aver cambiato una variabile, perché le variabili valgono dal deploy successivo.
- **Lint:** il controllo automatico del codice che trova errori comuni e regole del progetto non
  rispettate, prima ancora dei test.
- **Accessibilità:** che l'app si usi anche da tastiera, con un lettore di schermo (il programma che
  legge la pagina ad alta voce a chi non vede) o con la vista debole: titoli in ordine, pulsanti con
  un nome, il punto in cui si è sempre visibile, colori con abbastanza contrasto.
- **Cache:** una copia già pronta di una pagina o di una foto, tenuta più vicino a chi la apre (nel
  telefono o nella rete di Vercel), così la seconda volta arriva subito.
- **Rete di Vercel (CDN):** i computer di Vercel sparsi nel mondo che tengono una copia delle foto
  pubbliche della vetrina vicino a chi la apre. **Svuotare la cache** butta via quelle copie: le
  richieste dopo tornano a chiedere al sito (`docs/RUNBOOK.md` §12).
- **Barra di avanzamento:** la riga sottile che scorre in cima allo schermo dopo un clic, finché non
  arriva la pagina nuova: dice «sto caricando».
- **axe:** il controllo automatico dell'accessibilità che gira nelle prove: segnala titoli fuori
  ordine, pulsanti senza nome, colori con poco contrasto.
- **LCP e «pronta»:** due misure della velocità di una pagina sul telefono. L'LCP è il momento in cui
  compare la cosa più grande (di solito la foto o il titolo); «pronta» è quando si può già toccare
  tutto. Si misurano su una rete simulata, anche **4G lento** (il caso peggiore dei clienti).
- **Funnel (dal preventivo all'ordine):** quanti preventivi fai, quanti arrivano al cliente, quanti
  accetta e quanti diventano ordini (o abbonamenti, o visite di Floral Care), come un imbuto che si
  stringe a ogni passo. Il **tasso di accettazione** è quanti sì su quanti preventivi inviati.
- **Convertito:** un preventivo da cui è nato qualcosa: un ordine, un abbonamento o una visita.
- **Coorte:** i clienti che hanno comprato la prima volta nello stesso mese. Seguendoli nel tempo si
  vede quanti tornano a comprare (entro 90, 180 o 365 giorni).
- **Margine per commessa:** quanto resta di un ordine (per esempio un evento) tolto il costo dei
  prodotti; si mostra solo se tutti i prodotti dell'ordine hanno il costo.
- **CSV:** un file di tabella semplice che si apre con Excel o Google Fogli.

## Le parole delle impostazioni

Le parole della lista delle cose da fare del founder (`docs/DA_FARE_FOUNDER.md`) e della guida
`docs/DEPLOY_VERCEL.md`.

- **I servizi su cui gira Gardelia:** **Vercel** pubblica il sito; **Neon** tiene il database;
  **Cloudflare** tiene il dominio `gardelia.co`, le email in arrivo e l'archivio **R2** delle foto e
  dei backup; **Resend** manda le email dell'app; **Google Cloud** serve per l'accesso con Google e
  la ricerca degli indirizzi; la **Claude Console** di Anthropic dà le chiavi dell'Assistente delle
  piante e mostra quanto costano le risposte (**Usage**). Sono tutti a nome tuo.
- **Verifica in due passaggi (2FA):** oltre alla password, il codice di 6 cifre dell'app di
  autenticazione del telefono. In Gardelia la chiedono il pannello della piattaforma e l'accesso di
  chi è titolare di una fioreria; nei servizi qui sopra la accendi tu. Così chi ruba una password da
  sola non entra.
- **Variabile:** un valore che il sito legge quando parte, scritto su Vercel (Settings →
  Environment Variables) e non nel codice: per esempio il budget dell'assistente o una chiave. Vale
  dal deploy dopo (**Redeploy**). **Sensitive** vuol dire che, una volta salvata, Vercel non la
  mostra più a nessuno.
- **Chiave API e token:** password per i programmi: fanno usare a Gardelia un servizio (Claude, R2…)
  a nome tuo, a volte per una cosa sola (per esempio un token che scrive solo nel contenitore dei
  backup). Si vedono una volta sola quando si creano e vanno solo nelle impostazioni (Vercel, GitHub
  o il modulo sicuro che ti apro io), mai in chat né nel codice.
- **Segreti e variabili di GitHub:** le impostazioni dei lavori automatici di GitHub (Settings →
  Secrets and variables → Actions). Un **segreto** (una chiave, la passphrase) dopo il salvataggio
  non si legge più; una **variabile** (il DSN, l'indirizzo del test di fumo) resta leggibile.
- **Workflow:** un lavoro automatico di GitHub, nella scheda **Actions**: per esempio «Backup del
  database» o «Operazioni di piattaforma». Parte da solo (a un'ora fissa o dopo un deploy) o a mano
  con **Run workflow**; verde vuol dire riuscito, rosso fallito.
- **Contenitore (bucket):** in R2, uno spazio a sé con i suoi file e le sue chiavi. I backup stanno
  in un contenitore loro, `gardelia-backups`, separato da quello delle foto.
- **Connection pooling:** su Neon, un indirizzo del database fatto per tante connessioni brevi
  (quello del sito, con `-pooler` nel nome). Il backup vuole l'indirizzo diretto, senza `-pooler`.
- **Monitor Uptime:** il monitor del sito in Sentry (la sezione **Uptime**): apre `/api/health` ogni
  pochi minuti e ti scrive se il sito non risponde.
- **Indirizzo di ritorno (redirect URI):** dove Google rimanda chi ha appena fatto l'accesso con
  Google. Va scritto identico nelle impostazioni di Google, se no compare l'errore
  «redirect_uri_mismatch».
- **Inoltro delle email (Email Routing):** Cloudflare riceve le email scritte a `soporte@` e
  `privacidad@gardelia.co` e le gira alla tua casella.

## Le parole delle domande aperte

- **OXXO:** i negozi di quartiere messicani dove si paga in contanti un acquisto fatto online,
  mostrando un codice. In Messico molti pagano così. Con Stripe dovrebbe valere solo per i conti con
  sede in Messico: è da verificare.
- **Contador:** il commercialista messicano. Ci dice come si applicano IVA e fatture.
- **IVA, CFDI e SAT:** l'IVA è l'imposta sui consumi, come in Italia; il **CFDI** è la fattura
  elettronica messicana; il **SAT** è l'agenzia delle entrate del Messico. Le regole per
  abbonamenti, crediti e commissioni le dice il contador: nel codice non le inventiamo.
- **PROFECO:** l'ente messicano che protegge i consumatori. Le regole per chi compra (prezzi, cambi,
  annullamenti, rimborsi) l'avvocato le controlla pensando a lei.
- **Aviso de privacidad e LFPDPPP:** l'informativa sulla privacy obbligatoria in Messico e la legge
  che la chiede. Le bozze sono su staging (`/privacidad`): le controlla l'avvocato.
- **IMPI, EUIPO e classi:** gli uffici dei marchi del Messico (IMPI) e dell'Unione europea (EUIPO).
  Un marchio si registra per «classi» di prodotti e servizi: per Gardelia la 9 (le app), la 35
  (commercio e pubblicità, il marketplace) e la 42 (il software usato online).
