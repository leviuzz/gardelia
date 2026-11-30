# Il giro completo del marketplace: chi compra e chi vende

**Stato: studio del 25/11/2026, approvato dal founder come piano dei blocchi M0–M9 (D-30, ADR-086).**
Ogni blocco ha poi il suo piano di dettaglio da approvare.

## Perché

Il founder, provando staging (25/11/2026): «manca tutta la parte del cliente». Sulla pagina della
fioreria il cliente deve poter scegliere un ramo o un fiore, creare il suo ramo con il Diseñador,
oppure chiedere uno dei servizi della fioreria (Floral Care è uno); quando compra un ramo gli si
propone Floral Care; ordini e prenotazioni arrivano nell'app del fiorista, che approva. **Tutto
nell'app, senza WhatsApp né email avanti e indietro.** «Mettiti nei panni del cliente e del
fiorista, sii minuzioso, ogni flusso nel minimo dettaglio.»

Questo documento è lo studio fatto leggendo pagina per pagina il codice di chi compra, del
fiorista, del Diseñador, della disponibilità di Floral Care e degli ordini online. Per ogni passo:
**oggi** (cosa c'è), **manca**, **proposta** con il blocco. I nomi delle pagine sono quelli
dell'app in italiano; il cliente vede la fioreria in spagnolo (lingua del mercato, ADR-042).

## Decisioni del founder (25/11/2026)

- **Floral Care chiesto dal cliente:** il prezzo arriva **subito dalle piante dichiarate** (quante e
  di che misura); il cliente prenota fra le fasce libere; alla prima visita il fiorista corregge se
  le piante sono diverse.
- **Pagamenti:** resta il **pagamento diretto alla fioreria** (D-26); online dopo, quando ci sono la
  società che incassa e il parere fiscale (O-02).
- **Servizi predefiniti** per ogni fioreria: **Floral Care, Eventi e matrimoni, Decorazione di
  locali, Fiori ogni settimana**, più **i servizi scritti dal fiorista**.
- **«Disegna il tuo ramo»** per il cliente: **dopo** Floral Care e i servizi.
- **Assistente delle piante:** prezzo al mese deciso dal fiorista, che lo compra da Gardelia e ci
  mette il suo ricarico; domande comprese ogni mese, pacchetti chiesti dal cliente e approvati dal
  fiorista, domande comprate non rimborsate a fine contratto (ADR-085).

Già fatto prima di questo studio (blocchi C1–C5 di `docs/ORDERS_MARKETPLACE_PLAN.md`): conto del
cliente, home e ricerca delle fiorerie, vetrina con i prodotti, ordine online con accettazione del
fiorista, pagamento diretto, stato ed email, scadenza, bozze legali. L'ordine online si vede solo con
«Ordini online» acceso in Impostazioni → Negozio online.

## 1. Chi compra, passo per passo

### C1. Trovare la fioreria (`/`, `/buscar`)

- **Oggi:** ricerca per città (anche senza conto) o per indirizzo (solo con il conto: Google Places
  non accetta chiamate anonime); risultati per distanza, con km e numero di prodotti.
- **Manca:** occasioni (cumpleaños, aniversario, 10 de mayo); sulle schede costo di consegna, primo
  giorno libero e se la fioreria prende ordini online; il passo «Pide por WhatsApp» della home è
  vecchio; il raggio della ricerca e il controllo dell'ordine possono non coincidere (ADR-069);
  città con lo stesso nome in stati diversi si uniscono.
- **Proposta:** M0 il testo della home; M1 schede con «ordina online», costo e primo giorno,
  occasioni come scorciatoie; M4 un raggio solo per ricerca e ordine.

### C2. La vetrina della fioreria (`/f/[slug]`)

- **Oggi:** copertina, logo, presentazione, «Hacer un pedido», griglia di prodotti per nome (al
  massimo 120, il resto sparisce senza dirlo), poi orari, consegne e pagamenti.
- **Manca:** categorie (Ramos, Flores, Plantas, Accesorios) e occasioni; ricerca; prodotti in
  evidenza e ordinamento; sezione **Servizi**; in alto le cose utili (primo giorno di consegna,
  anticipo, costo); politiche della fioreria (cambi, cancellazioni, sostituzioni); link a «Mi
  cuenta» e ai miei ordini; Google non la indicizza (`robots: noindex` nel layout) e non c'è la
  sitemap.
- **Proposta:** M1 testata con ordine online, primo giorno e costo; schede per categoria; evidenza
  scelta dal fiorista; ricerca; pagine da 24; politiche (testo della fioreria); indicizzazione
  delle pagine pubbliche solo in produzione, sitemap e anteprime per WhatsApp; M5 sezione Servizi.

### C3. Il prodotto (`/f/[slug]/p/[id]`)

- **Oggi:** una foto grande e miniature che non si aprono; prezzo; «Incluye» per i ramos; colori e
  misura solo come testo; «Pedir en línea» e «Pedir por WhatsApp».
- **Manca:** galleria con zoom; **opzioni** (misura chica, mediana, grande con il suo prezzo; colore
  di carta e nastro); **extra** (vaso, globo, chocolates); quantità e «aggiungi» dalla pagina; primo
  giorno di consegna; per le piante cura e avviso per cani e gatti (i dati ci sono già in
  `CanonicalFlower.care`); simili e «avvisami» quando torna; foto nell'anteprima di WhatsApp
  (nessuna immagine Open Graph); un prodotto tolto dice «Esta tienda no está disponible».
- **Proposta:** M0 prodotto tolto; M1 galleria, quantità e aggiungi, anteprima WhatsApp, cura delle
  piante; M2 opzioni ed extra, «Armalo en ramo» per i fiori a stelo; upsell di Floral Care sulle
  piante (M6).

### C4. L'ordine (`/f/[slug]/pedido`)

- **Oggi:** conto obbligatorio prima del modulo (D-26); 4 passi (Prodotti, Consegna, Tarjeta,
  Conferma); fino a 20 prodotti; consegna o ritiro; giorno, fascia, indirizzo con Google, chi
  riceve, tarjeta, commenti; «Enviar pedido»; al massimo 3 ordini in attesa per fioreria.
- **Manca:** il carrello non resta fra le pagine; il prodotto di partenza non è in cima; il
  calendario non mostra giorni chiusi né pieni; oggi si possono scegliere fasce già passate;
  nessuna capienza; nel riepilogo mancano chi riceve e la tarjeta; il totale può essere «senza
  consegna»; niente codice promo, consenso alle promo, fattura; solo telefoni messicani; più
  destinatari insieme (10 de mayo) scomodo; l'errore «no se puede cotizar» è quello dei preventivi.
- **Proposta:** M0 errore giusto; M1 carrello che resta, prodotto in cima, riepilogo completo; M2
  opzioni ed extra; M4 calendario con chiusi e pieni, ora limite, capienza; M8 codice promo,
  consenso, telefoni di altri paesi.

### C5. Dopo l'ordine (`/pedido/[token]`, email, «Mis pedidos»)

- **Oggi:** pagina di stato con le tappe; email per ricevuto, accettato (con come pagare),
  rifiutato, scaduto, cancellato; «Cancelar» solo in attesa; per parlare con la fioreria solo
  WhatsApp.
- **Manca:** **messaggi con la fioreria dentro l'ordine**; avvisi per «En preparación», «En camino»,
  «Entregado» con la foto; i cambi del fiorista (prodotto, data, costo) che il cliente **accetta o
  rifiuta nell'app**; prova di pagamento e ricevuta; chiedere un cambio dopo l'accettazione;
  dettaglio in «Mis pedidos» e «ordina di nuovo»; recensione; il link scade 60 giorni dopo
  l'ordine, anche se la consegna è più avanti.
- **Proposta:** M0 durata del link; M3 tutto il resto tranne le recensioni (M8).

### C6. Il conto (`/cuenta`)

- **Oggi:** ordini online, Mi Floral Care, dati, indirizzi, sicurezza, privacy.
- **Manca:** **le mie date speciali** con promemoria; le richieste di servizio e le prenotazioni;
  preferiti; gli ordini fatti al banco non compaiono.
- **Proposta:** M3 dettaglio e riordino; M5 e M6 richieste e prenotazioni; M8 date speciali.

### C7. I servizi della fioreria (nuovo, M5)

- Sezione «Servicios» nella vetrina con i servizi pubblicati: i predefiniti **Floral Care, Eventi e
  matrimoni, Decorazione di locali, Fiori ogni settimana** (ognuno acceso o spento) e quelli del
  fiorista (nome nelle tre lingue, descrizione, foto, prezzo «da»). Ognuno ha la sua pagina e
  «Richiedi», con un modulo adatto:
  - Eventi e matrimoni: data, luogo, tipo di evento, invitati, budget, foto di ispirazione;
  - Decorazione di locali: indirizzo, tipo di locale, una volta o periodica, foto, budget;
  - Fiori ogni settimana: indirizzo, giorno e fascia, budget a consegna, per quanto;
  - servizio del fiorista: data e indirizzo facoltativi, foto, messaggio.
- Il cliente segue la richiesta in «Mi cuenta» (stato e messaggi). Il fiorista risponde con una
  **cotización** (esiste già, con link e «Aceptar») che il cliente accetta nell'app; accettata
  diventa un ordine (eventi, decorazioni) o un abbonamento (Fiori ogni settimana, M7).

### C8. Floral Care prenotato dal cliente (nuovo, M6)

1. Dalla vetrina, «Floral Care»: cosa si fa a ogni visita, frequenze, prezzo «da $X a visita».
2. «Prenota»: indirizzo, piante dichiarate (quante chicas, medianas, grandes; foto facoltative),
   frequenza; **il prezzo arriva subito** dalle tariffe del fiorista, distanza compresa, a visita e
   al mese.
3. Sceglie la fascia fra quelle con posto, o le date una per una con «Date scelte a mano», e il
   primo giorno; poi gli extra e l'**Assistente delle piante** con il prezzo al mese del fiorista e
   le domande comprese.
4. Legge i termini della fioreria e invia. La richiesta resta «In attesa» e non tiene posti.
5. Il fiorista accetta e il contratto parte da solo: cliente e indirizzo creati o collegati,
   visite in agenda, Mi Floral Care aperto. Oppure propone un'altra fascia, o rifiuta con un motivo.
6. Alla prima visita, se le piante sono diverse, il fiorista le corregge: il nuovo prezzo arriva al
   cliente, che lo accetta in Mi Floral Care e vale dal mese dopo.

Fatti dal codice: oggi nessuna richiesta esiste; una bozza non ha visite, non tiene posti e il
cliente non la vede; la disponibilità si calcola con `openSlotBook(…, { lock: false })` e verso il
pubblico va detta solo come «libero / non libero» con i posti fissati dal server (altrimenti si
indovina l'occupazione); il collegamento conto ↔ cliente oggi passa solo dall'invito
(`CarePortalAccess`); l'ordine online già trova il cliente per email o lo crea
(`marketplace-orders.ts`).

### C9. Upsell (M2, M6, M8)

- Dopo un ordine (pagina «¡Listo!», email di accettazione) e sulle piante: «¿Tienes plantas? Te las
  cuidamos: Floral Care desde $X». Nell'ordine, gli extra (M2).

### C10. Disegna il tuo ramo (M9, dopo servizi e Floral Care)

- Il cliente sceglie fiori con foto, verde, carta e nastro con i colori; vede prezzo e schizzo
  subito; l'anteprima con l'IA usa i crediti del fiorista, con un limite al giorno per persona e
  per fioreria e un budget suo, separato da quello di tutte le fiorerie (oggi 50 USD al mese in
  comune); l'ordine arriva «Da accettare» con immagine e ricetta.
- Serve aprire al pubblico anche verde, carta e vasi (oggi non si possono mettere online:
  `ONLINE_ITEM_TYPES` e un CHECK) con un consenso del fiorista per ogni articolo; il flag «usabile
  nel Diseñador» non vale come consenso. Le regole di composizione e prezzo
  (`domain/src/builder.ts`) si riusano così come sono.

## 2. Chi vende, passo per passo

### F1. Preparare il negozio (Impostazioni → Negozio online)

- **Oggi:** pubblica o ritira, presentazione, logo e copertina, forme e dati di pagamento, ordini
  online, anticipo minimo; il link si condivide solo dopo aver pubblicato.
- **Manca:** anteprima prima di pubblicare; categorie ed evidenza; politiche; social; QR; il link
  `/f/…` ben visibile (Impostazioni mostra quello del gestionale); tempo per accettare regolabile
  (oggi 3 giorni fissi); solo consegna o solo ritiro.
- **Proposta:** M1 anteprima, evidenza, politiche, QR e link; M4 consegna o ritiro, tempo per
  accettare.

### F2. I prodotti in vendita (Catalogo)

- **Oggi:** interruttore «Tienda en línea» per riga e nel modulo; fino a 12 foto, la copertina è
  sempre la prima; nessuna opzione.
- **Manca:** filtro «Online» e accensione per più prodotti insieme; scegliere la copertina e
  l'ordine delle foto; opzioni ed extra; avviso se manca la foto; «Incluye» mostra sempre tutte le
  righe della ricetta, carta compresa.
- **Proposta:** M1 filtro, accensione insieme, copertina e ordine delle foto, avviso; M2 opzioni ed
  extra, cosa mostrare in «Incluye».

### F3. Consegne e capienza (Impostazioni → Consegne)

- **Oggi:** fasce uguali tutti i giorni, giorni chiusi per giorno della settimana, costo fisso o per
  distanza, raggio mostrato ma non applicato all'ordine; un indirizzo scritto a mano salta il
  controllo della zona.
- **Manca:** capienza per fascia e giorno; ora limite per il giorno stesso; date chiuse (festivi,
  vacanze, come i blocchi di Floral Care); fasce diverse per giorno; raggio applicato; giorni di
  punta.
- **Proposta:** M4.

### F4. Arriva un ordine o una richiesta

- **Oggi:** email ai proprietari e gerenti, senza prodotti né indirizzo; avviso e filtro «Por
  aceptar» negli ordini. Nessun numero nel menu, niente nel pannello, nessun promemoria prima della
  cancellazione dopo 3 giorni, nessuna email al fiorista quando scade.
- **Proposta (M3):** «Da gestire» nel pannello (ordini da accettare, richieste, prenotazioni,
  messaggi non letti) e numeri nel menu; email completa con «Accetta»; promemoria 24 ore prima
  della scadenza e avviso quando scade; scadenza visibile; segno «Online» nelle liste e in «Escono
  oggi».

### F5. Accettare, proporre cambi, rifiutare

- **Oggi:** accetta o rifiuta con motivo; prima di accettare cambia data e consegna ma non i
  prodotti (il testo del pannello dice il contrario); dopo cambia tutto **senza avvisare il
  cliente**; accetta anche con consegna a 0 senza nessun avviso.
- **Proposta:** M0 avviso con consegna a 0 e testo coerente; M3 **«Proponi un cambio»** (prodotto,
  data, fascia, costo) che il cliente accetta o rifiuta nell'app, motivi di rifiuto pronti,
  «proponi un'altra data».

### F6. Preparare e consegnare

- **Oggi:** Confermato → In preparazione → Pronto → In consegna → Consegnato o Ritirato; foto e chi
  riceve; ruta, comanda e tarjeta. Il cliente vede tutto solo nella pagina di stato.
- **Proposta (M3):** ogni passo avvisa il cliente, e «Consegnato» manda la foto; avviso al
  fattorino assegnato; stampa insieme di comande e tarjetas del giorno.

### F7. Soldi (pagamento diretto, D-26)

- **Oggi:** «Registra pagamento» a mano (proprietario e gerente); nessuna prova dal cliente, nessuna
  ricevuta, nessun rimborso; il fattorino non registra il contante; i dati di pagamento sono
  pubblici anche prima dell'accettazione.
- **Proposta (M3):** il cliente carica la prova di pagamento nell'ordine e il fiorista la conferma
  con un tocco (diventa un pagamento); ricevuta per email; anticipo richiesto (es. per gli eventi);
  il fattorino segna il contante e il gerente lo conferma (come «Cobré en la visita» di Floral
  Care); rimborso registrato su un ordine cancellato; dati di pagamento solo dopo l'accettazione.

### F8. Messaggi (M3)

- Oggi solo in Floral Care (ADR-084). Proposta: un filo di messaggi con foto per ogni ordine,
  richiesta e prenotazione, nell'app del fiorista e in «Mi cuenta», con il riassunto giornaliero
  come Floral Care. I pulsanti WhatsApp restano come alternativa, ma non servono più.

### F9. Servizi e richieste (M5)

- Impostazioni → Servizi in vetrina: i quattro predefiniti (accesi o spenti, testi, foto e
  traduzioni) e quelli del fiorista, ognuno con le sue domande.
- Voce nuova «Richieste»: elenco con stato, dettaglio con dati e foto del cliente, messaggi,
  «Prepara preventivo» già compilato, «Rifiuta». Il preventivo accettato diventa ordine o
  abbonamento.

### F10. Prenotazioni di Floral Care (M6)

- In Floral Care, scheda «Prenotazioni»: piante dichiarate, prezzo calcolato, fascia o date, extra
  e assistente, distanza; «Accetta» (il contratto parte da solo), «Proponi un'altra fascia»,
  «Rifiuta».
- Alla prima visita «Correggi le piante»: il nuovo prezzo va al cliente.
- Assistente: prezzo al mese e domande comprese in Impostazioni → Floral Care; pacchetti chiesti
  dal cliente e approvati dal fiorista (ADR-085).
- «Date scelte a mano» anche per i contratti creati dal fiorista.

### F11. Clienti e marketing

- **Oggi:** il cliente online entra nel CRM per email, senza consenso; **errore**: se l'email esiste
  già, il telefono dell'ordine non arriva alla fioreria; **errore**: il canale «online» si cancella
  modificando il cliente; niente date speciali dal cliente; promo solo via WhatsApp.
- **Proposta:** M0 i due errori; M8 consenso nell'ordine, date speciali e destinatari salvati,
  codici promo usabili online, «ordina di nuovo», recensioni dopo la consegna con la risposta del
  fiorista.

### F12. Report (M8)

- Oggi niente separa negozio e online. Proposta: vendite per canale; ordini online accettati,
  rifiutati e scaduti; tempo medio di risposta; fee del marketplace stimata (D-24).

### F13. Squadra (M3)

- Oggi lo staff vede gli ordini ma non accetta, non segna il contante, non riceve avvisi. Proposta:
  avvisi per persona, contante segnato dal fattorino e confermato dal gerente, accettazione per lo
  staff se il proprietario la attiva.

## 3. I blocchi, in quest'ordine

| Blocco | Cosa                                                                                                                                                                          | Perché                            |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| **M0** | Correzioni subito (sotto)                                                                                                                                                     | errori che fanno perdere clienti  |
| **M1** | Vetrina che vende: categorie, ricerca, evidenza, pagine, info in alto, galleria, carrello che resta, anteprima e QR, filtro e accensione insieme, Google e anteprime WhatsApp | oggi è scarna                     |
| **M3** | Ordine tutto nell'app: messaggi, avvisi a ogni passo, cambi proposti e accettati, prova di pagamento e ricevuta, «Da gestire» e promemoria, fattorino e contante              | basta WhatsApp e email            |
| **M5** | Servizi della fioreria e richieste con preventivo                                                                                                                             | il cliente chiede tutti i servizi |
| **M6** | Floral Care prenotabile: prezzo subito, fasce libere, date a mano, assistente col prezzo del fiorista, correzione alla prima visita                                           | la richiesta principale           |
| **M2** | Opzioni ed extra, «Armalo en ramo», upsell nell'ordine                                                                                                                        | ordini più ricchi                 |
| **M9** | Disegna il tuo ramo                                                                                                                                                           | dopo servizi e Floral Care        |
| **M4** | Calendario e capienza: pieni, festivi, ora limite, raggio                                                                                                                     | prima del 14 febbraio             |
| **M8** | Clienti e marketing (consenso, date speciali, promo online, riordino, recensioni) e report online                                                                             | clienti che tornano               |
| **M7** | Fiori ogni settimana come abbonamento con ordini automatici                                                                                                                   | dopo M5                           |

Ogni blocco ha il suo piano di dettaglio da approvare, test (unit, integrazione con isolamento
A↔B, E2E a 320 px), CI verde, staging con il via libera del founder.

## 4. M0, correzioni subito (fatto il 25/11)

- **Telefono perso:** se l'email di chi ordina corrisponde a un cliente della fioreria senza
  telefono, il telefono dell'ordine si salva sul cliente; quello già salvato dal fiorista non si
  tocca mai. Nel pannello «Da accettare» dell'ordine c'è la riga «Cliente:» con nome, telefono (si
  tocca per chiamare) ed email (si tocca per scrivere).
- **Canale online:** `online_store` («Negozio online») fra i canali del cliente, così modificare la
  scheda non lo cancella più.
- **Testi:** il terzo passo della home ora è «Ordina online o su WhatsApp»; in Impostazioni →
  Negozio online, con gli ordini online accesi, il testo dice che i clienti mandano ordini da
  accettare o rifiutare lì; il pannello «Da accettare» dice cosa si cambia davvero (data, consegna e
  costo; i prodotti no).
- **Errore dell'ordine:** al posto di «no se puede cotizar», un messaggio generale («Un prodotto che
  hai scelto non è più disponibile: toglilo e invia di nuovo l'ordine») e, accanto al prodotto da
  togliere, «Non è più disponibile: metti 0 per toglierlo». Il nome si vede perché l'errore sta
  sulla riga del prodotto (i codici di validazione non portano parametri).
- **Consegna a 0:** un ordine a domicilio con il costo a 0 si accetta solo da una finestra «Consegna
  gratis?» («Accetta con consegna gratis»), che invita a mettere il costo prima se c'è; il servizio
  rifiuta l'accettazione senza la conferma e il registro la ricorda (`freeDelivery`).
- **Prodotto tolto:** il link di un prodotto tolto dalla vetrina (o mai esistito) mostra «Este
  producto ya no está disponible» con «Ver los productos de …»; «tienda no disponible» resta solo
  per una vetrina che non c'è.
- **Link di stato:** vale fino a 30 giorni dopo la consegna (mai meno dei soliti 60 giorni), anche
  per i link della conferma degli ordini del banco; se il fiorista sposta la consegna più in là, il
  link attivo si allunga (mai accorciato, mai riaperto se scaduto o disattivato).
- **Test:** dominio (scadenza del link, conferma della consegna a 0, canale), integrazione
  (telefono solo se mancava, canale conservato, consegna a 0, link che segue la consegna, errore
  accanto al prodotto), E2E dell'ordine online (riga del cliente, finestra della consegna gratis a
  320 px, ramo tolto mentre si ordina, prodotto che non c'è più).

## 5. M1, la vetrina che vende (fatto il 25/11)

Piano approvato il 25/11 (ADR-087), in due rilasci.

- **M1-1 «Vetrina e prodotto» (fatto):**
  - vetrina con testata (ordini online, primo giorno, costo, ritiro), «Destacados», schede,
    ricerca senza accenti, ordine, pagine da 24 e politiche della fioreria;
  - prodotto con galleria a schermo intero, quantità, «Agregar al pedido» e «Pedir ahora», primo
    giorno di consegna, cura e cani e gatti per le piante (solo dai nostri dati), anteprima su
    WhatsApp con la foto;
  - carrello nel cookie della fioreria con la barra «Tu pedido»; nel modulo d'ordine i prodotti del
    carrello in cima, gli altri sotto «Agregar otros productos», il calendario dal primo giorno
    aperto e il riepilogo completo (chi riceve, tarjeta, commenti, politiche);
  - per il fiorista: stella «In evidenza» nel Catalogo, copertina e ordine delle foto, schede
    «Politiche del negozio» e «In evidenza» in Impostazioni → Negozio online.
- **M1-2 «Strumenti e visibilità» (fatto):**
  - Impostazioni → Negozio online: «Completa la tua vetrina» (8 passi con il link al punto dove si
    fanno), link sempre visibile, QR da scaricare e «Anteprima» per proprietario e gerente;
  - Catalogo: filtro «Negozio online» (sì, no, senza foto), fino a 20 prodotti accesi o spenti
    insieme, segno «Senza foto» e avviso;
  - ricerca delle fiorerie: schede con ordini online o WhatsApp, primo giorno e costo (preciso per
    l'indirizzo cercato);
  - Google solo con `PUBLIC_INDEXING` acceso in produzione: robots.txt, sitemap.xml, canonici e
    dati strutturati; staging resta fuori;
  - occasioni: voce nella scheda del prodotto, chip nella vetrina, scorciatoie nella home e nella
    ricerca;
  - «Mis pedidos / Entrar» nella testata della vetrina.
  - L'E2E della pagina 2 della vetrina accende 25 prodotti insieme e poi li rispegne.

## 6. M3, l'ordine tutto nell'app (M3-1 e M3-2 su staging il 26/11, M3-3 e la revisione il 28/11)

Piano di dettaglio approvato il 26/11 (ADR-088), in tre rilasci: M3-1 «Messaggi e avvisi», M3-2
«Cambi da confermare», M3-3 «Soldi e squadra».

- **M3-1 «Messaggi e avvisi» (su staging, 26/11):**
  - chi compra: la pagina dell'ordine in «Mis pedidos» (`/cuenta/pedidos/<id>`) con i passi, la
    consegna, la tarjeta, i prodotti, come pagare dopo l'accettazione, «Cancelar pedido» finché è da
    accettare (con la scadenza) e «Pedir de nuevo» quando è chiuso; «N mensajes nuevos» sulle righe;
    il link di stato resta da inoltrare, senza messaggi, con il rimando al conto;
  - messaggi nei due sensi con una foto, «da leggere» e «nuovi», avviso per email al primo da
    leggere e di nuovo dopo 6 ore, mai con il testo; si scrive fino a 7 giorni dopo la chiusura;
  - email a «En preparación», «Listo» (solo ritiro), «En camino», «Entregado», una volta sola;
    «Cambió tu pedido» con la casella in «Cambia consegna e biglietto» o con «Avvisa il cliente dei
    cambi»;
  - il fiorista: «Da gestire» in cima alla Home, numero su «Ordini» per gli ordini da accettare,
    filtro «Con mensajes por leer», segni «En línea», scadenza visibile, «Rifiuta» con i motivi
    pronti; email del nuovo ordine completa, promemoria prima dell'annullamento automatico ed email
    alla fioreria quando succede;
  - le foto dei messaggi si cancellano 30 giorni dopo la chiusura; i messaggi sono in «Descargar mis
    datos» e nello ZIP della fioreria.
- **M3-2 «Cambi da confermare» (su staging, 26/11):**
  - il fiorista cambia un ordine online da accettare come gli serve (prodotti, quantità, sconto,
    giorno, fascia, consegna e costo) e vede «Hai cambiato» con com'era → com'è; con dei cambi, al
    posto di «Accetta l'ordine», «Chiedi conferma al cliente» con un messaggio facoltativo;
    «Proponi un'altra data» accanto a «Rifiuta» cambia giorno e fascia e chiede in un passo;
  - chi compra vede «{Florería} cambió tu pedido» nel conto (e per email, senza il messaggio) e
    risponde «Confirmar cambios» (l'ordine è accettato, con come pagare) o «No, gracias» con un
    motivo facoltativo (l'ordine torna alla fioreria, che lo vede in «Da gestire» e nel filtro «No
    ai cambi»); il link di stato rimanda al conto, senza pulsanti;
  - un cambio dopo la richiesta la ritira; una versione vecchia o un giorno passato non si
    confermano; mentre si aspetta chi compra, i 3 giorni contano dalla richiesta (o dall'ultima
    risposta) e il promemoria del giorno prima va a chi compra;
  - domande «sì / no» nel filo: il fiorista le scrive con la casella «Domanda sì / no», chi compra
    risponde con un tocco; in «Mancano fiori», «Chiedi nell'app» prepara la domanda e, con il
    «Sí», la casella «Il cliente ha accettato il cambio» è già spuntata.
- **M3-3 «Soldi e squadra» (su staging, 28/11):**
  - chi compra: i dati per pagare (CLABE, conto) solo a ordine accettato, nella pagina dell'ordine,
    nel link di stato e nell'email di accettazione; vetrina e modulo d'ordine dicono «Te damos los
    datos para pagar cuando la florería acepte tu pedido»;
  - «Ya pagué: sube tu comprobante» nella scheda «Pagos» dell'ordine (foto obbligatoria, importo
    proposto = quanto manca, nota), con lo stato «En revisión», «Confirmado» o «No lo encontramos» e
    il motivo della fioreria; al massimo 3 in attesa;
  - «Registramos tu pago de $X» per email a ogni pagamento registrato (a mano, da una prova, dai
    contanti), con totale, pagato e quanto manca: non è un comprobante fiscal;
  - su un ordine annullato, «Te reembolsamos $X» per email e nella pagina;
  - il fiorista (proprietario e gerente): la scheda «Prove di pagamento» dell'ordine con la foto,
    «Confermo» (il modulo «Registra pagamento» già compilato) e «Non lo trovo» con un motivo;
    «Registra rimborso» su un ordine annullato fino al pagato, con «Rimborsato $X»;
  - chi consegna (lo staff): «Ho incassato $X in contanti» dall'ordine o da Percorso → «Le mie
    consegne»; proprietario o gerente li confermano (un pagamento in Contanti) o li rifiutano con
    un motivo;
  - «Da gestire»: «N prove di pagamento da controllare» e «N incassi in contanti da confermare», con
    i filtri dell'elenco;
  - assegnando un ordine a un'altra persona le arriva «Te asignaron la entrega del pedido …»;
  - Ordini → Giorno: «Stampa le comande» (una per pagina) e «Stampa i biglietti» (più per foglio,
    con la linea di taglio);
  - Impostazioni → Negozio online → Ordini online: «Anche lo staff può accettare e rifiutare gli
    ordini online», spento di default.
  - Le foto delle prove si cancellano 30 giorni dopo la chiusura; prove e contanti sono nello ZIP
    della fioreria, le prove in «Descargar mis datos».

## 7. M5, servizi in vetrina e richieste con preventivo (su staging il 28/11, con la revisione)

Il piano del giro (C7, F9) in due rilasci, con la revisione di tutto il blocco alla fine (il modo
di lavorare «tutto di fila» del 28/11). Il dettaglio tecnico è in ADR-089 quando parte.

- **M5-1 «Servizi in vetrina e richieste»:**
  - Impostazioni → Negozio online → «Servizi in vetrina»: i predefiniti «Eventos y bodas»,
    «Decoración de espacios», «Flores cada semana», «Floral Care» (solo con l'offerta pronta) con
    un interruttore, testi, «da $X» e foto, più i servizi scritti dalla fioreria; ordine in
    vetrina, archivio;
  - vetrina: sezione «Servicios» e la pagina di ogni servizio con il modulo adatto al tipo
    (evento: data, luogo, tipo, invitati, budget; locale: indirizzo, tipo, una volta o periodica;
    ogni settimana: indirizzo, giorno e fascia, budget a consegna, durata; Floral Care: indirizzo,
    piante, frequenza; servizio della fioreria: data e indirizzo facoltativi), fino a 3 foto, conto
    obbligatorio come per ordinare;
  - chi compra: «Mis solicitudes» nel conto con lo stato, «Cancelar solicitud», le email;
  - il fiorista: voce «Richieste» col numero delle nuove, elenco e dettaglio con le foto e il
    cliente del CRM collegato, «Rifiuta» con un motivo pronto, «Da gestire» e l'email a
    proprietari e gerenti;
  - database: `StorefrontService` e le sue foto, `ServiceRequest` e le sue foto, con RLS e una
    guardia di chi compra per le richieste (come quella degli ordini).
- **M5-2 «Dal preventivo all'ordine»:** «Prepara preventivo» dalla richiesta (legato, già
  intitolato), il preventivo nella pagina della richiesta con «Aceptar» e «No, gracias» dal conto,
  «Crea l'ordine» (o il contratto di Floral Care) dalla richiesta accettata, i messaggi sulla
  richiesta con le foto, esportazioni, «Descargar mis datos» e cancellazioni.
- **PROPOSTO:** conto obbligatorio; nomi dei predefiniti tradotti da noi, testi della fioreria
  nella lingua del mercato; al massimo 5 richieste aperte per persona e fioreria e 3 foto;
  Floral Care fino a M6 come richiesta semplice; nessuna scadenza automatica delle richieste;
  «Fiori ogni settimana» accettato fa ordini a mano fino a M7; lo staff vede le richieste ma non
  le rifiuta né prepara preventivi.
- **DA VALIDARE:** aviso de privacidad (richieste con foto e indirizzi) e termini per chi compra
  (richiesta non vincolante, preventivo accettato come accordo con la fioreria).
- **Stato (28/11): M5-1 fatto sul ramo di lavoro** (ADR-089), con questi cambi rispetto al piano:
  - in vetrina prima i predefiniti, nel loro ordine, poi i servizi della fioreria nell'ordine delle
    frecce (le frecce solo fra i servizi della fioreria);
  - finché M5-2 non lega il preventivo alla richiesta, la pagina della richiesta porta a «Nuovo
    preventivo» per quel cliente (una funzione che c'è già, non un pulsante finto);
  - esportazioni, «Descargar mis datos», foto nella cancellazione della fioreria e cancellazione
    delle foto 30 giorni dopo la chiusura sono già in M5-1 (il piano li metteva in M5-2);
  - per pubblicare il negozio serve ancora un prodotto online: un negozio con soli servizi non si
    pubblica (da rivedere se il founder lo vuole);
  - il numero nel menu delle nuove richieste solo per proprietario e gerente, come per gli ordini da
    accettare; «Da gestire» per tutta la squadra.
- **Stato (28/11): M5-2 fatto sul ramo di lavoro** come nel piano qui sotto (ADR-089). In più il
  numero nel menu si chiama «da gestire» (nuove + accettate).
- **Piano di dettaglio di M5-2 (28/11):**
  - il fiorista: «Prepara preventivo» dalla richiesta (legato, titolo il servizio, note con il
    riassunto della richiesta), un solo preventivo aperto per richiesta; inviato, chi compra lo
    vede nel conto e riceve l'email; «Crea l'ordine» dal preventivo accettato, già compilato con
    giorno, indirizzo e telefono della richiesta; per Floral Care «Crea il contratto» con
    l'indirizzo messo in rubrica; «Chiudi la richiesta»; i messaggi con chi compra;
  - chi compra: «Tu cotización» con righe e totale, «Aceptar cotización» e «No, gracias» con un
    motivo (mai una versione vecchia), «Ver mi pedido», i messaggi con la fioreria;
  - gli stati della richiesta seguono il preventivo (inviato → con preventivo, accettato →
    accettata, ritirato o rifiutato → nuova); l'ordine creato la chiude; chiudere, rifiutare o
    annullare la richiesta annulla il preventivo aperto;
  - l'ordine nato dalla richiesta segue chi compra nel conto come un ordine online;
  - «Da gestire»: nuove, accettate da trasformare in ordine, messaggi da leggere; il numero nel
    menu = nuove + accettate;
  - database: `Quote.serviceRequestId`, il «no» di chi compra sulla richiesta, i messaggi
    (`ServiceRequestMessage`, `ServiceRequestBuyerRead`, `ServiceRequestNotice`) con RLS e la
    guardia, che vale anche su `Quote` e `QuoteLine`;
  - PROPOSTO: l'ordine nel conto di chi compra; «No, gracias» torna fra le nuove; messaggi per
    tutta la squadra; «Chiudi» senza email; Floral Care chiusa a mano dopo il contratto; le note
    del preventivo con il riassunto della richiesta.

## 8. M6, Floral Care prenotabile dal cliente (su staging il 29/11, con la revisione)

Il piano del giro (C8, F10) in tre rilasci, con la revisione di tutto il blocco alla fine. Il
dettaglio tecnico va in ADR-090 quando parte.

- **M6-1 «Prenota Floral Care»:**
  - vetrina: «Desde $X por visita» calcolato dalle tariffe; il modulo «Reserva Floral Care» a
    passi: dirección con Google, piante chicas, medianas e grandes, frequenza, fasce «Disponible»
    o «Sin lugar» (mai i posti) e primo giorno, il prezzo subito dal server (per visita, al mese,
    traslado; fuori raggio non si prenota), i termini della fioreria da accettare;
  - chi compra: la prenotazione in «Mis solicitudes» con il prezzo visto, la proposta di un'altra
    fascia con «Aceptar» e «No, gracias», «Ver en Mi Floral Care» quando è accettata;
  - il fiorista: in Richieste la scheda «Prenotazione» con «Accetta la prenotazione» (indirizzo in
    rubrica, contratto con le piante dichiarate, visite, addebito e Mi Floral Care aperto, in una
    sola transazione) o «Proponi un'altra fascia» (obbligata se la fascia è piena o il prezzo è
    cambiato), «Rifiuta»; in Floral Care il rimando alle prenotazioni da gestire;
  - database: `CareBookingRequest` e le sue fasce, con RLS e la guardia delle richieste; le
    coordinate dell'indirizzo sulla richiesta, cancellate dopo 30 giorni.
  - **fatto (28/11, su staging il 29/11, ADR-090)**, con due scostamenti dal piano: le fasce scelte
    stanno sulla prenotazione come elenco (ricontrollate all'accettazione) e, quando chi compra
    accetta la proposta, la prenotazione torna alla fioreria che la accetta con un tocco (il
    contratto lo fa partire sempre la fioreria, PROPOSTO).
- **M6-2 «Correggi le piante e date scelte a mano»:** alla prima visita il fiorista corregge le
  piante e il cliente accetta il prezzo nuovo in Mi Floral Care, dal mese dopo; la frequenza «Date
  scelte a mano» per i contratti e per le prenotazioni.
  - **M6-2a, il prezzo nuovo (fatto il 29/11, su staging):**
    - il fiorista corregge le piante nel contratto (dalla visita, «Correggi le piante») e, con il
      prezzo di adesso diverso, «Manda il prezzo nuovo al cliente» a chi vede i prezzi in Mi Floral
      Care (o «Aggiorna prezzo» se l'ha concordato a voce);
    - il cliente vede prima e dopo, le piante contate, e risponde «Aceptar precio nuevo» o «No,
      gracias» con un motivo facoltativo;
    - accettato, lo applica il lavoro di ogni giorno: il mese della risposta resta al prezzo
      vecchio, dal mese dopo vale il nuovo; il «no» va in «Da gestire», con l'elenco dei contratti
      filtrato, e il fiorista tiene il prezzo di prima o ne manda un altro;
    - un prezzo mandato si ritira da solo se cambiano piante, servizi o calendario, con «Aggiorna
      prezzo» e alla fine del contratto.
  - **M6-2b, le date scelte a mano (fatto il 29/11, su staging):**
    - nel contratto il fiorista sceglie le date una per una (fino a 24, fino a 12 mesi) su un
      calendario con le fasce del giorno, «C'è posto» o «Piena»; la bozza non tiene posti;
    - «Conferma contratto» crea una visita per data: con la fascia piena un'altra dello stesso
      giorno o «Da riprogrammare», con un giorno bloccato come per le altre visite;
    - dopo, «Aggiungi date» con i controlli stretti e «Sì, ho avvisato il cliente»; al mese contano
      le visite del mese; il lavoro di ogni giorno non crea visite per i contratti a date;
    - dalla vetrina chi compra sceglie da 1 a 12 date («Fechas que tú eliges») e vede il totale;
      la fioreria accetta solo se c'è posto in tutte, se no «Proponi altre date».
- **M6-3 «Assistente col prezzo del fiorista» (piano di dettaglio del 29/11, in due parti):**
  - **M6-3a, l'offerta, il contratto e il canone** (fatto il 29/11, su staging; il primo
    canone va nell'addebito del mese dopo, perché quello del mese della conferma nasce prima delle
    domande):
    - Impostazioni → Floral Care, nella scheda dell'assistente, «La tua offerta»: domande comprese
      ogni mese (da 1 a 100), prezzo al mese (anche 0), pacchetto facoltativo (quante domande e
      prezzo); vale per i contratti nuovi;
    - il contratto la sceglie nel modulo (la casella fra i servizi) e la copia alla conferma; su un
      contratto confermato «Attiva l'assistente» e «Togli l'assistente», con «Sì, ho avvisato il
      cliente»;
    - dalla vetrina chi compra la sceglie prenotando e vede il canone nel riepilogo; la fioreria
      accetta solo con l'offerta ancora uguale;
    - le domande del mese arrivano il primo del mese (lavoro di ogni giorno, prima degli addebiti)
      e subito all'attivazione, dal saldo della fioreria, una volta per mese (`MONTHLY`); senza
      saldo non arrivano e la fioreria lo vede; un mese conta solo dentro le date del contratto
      (un contratto che parte il mese dopo le riceve il primo del suo mese, revisione di M6);
    - il canone è una riga «Asistente de plantas» (`ASSISTANT`) nel primo addebito del mese delle
      domande o dopo: niente domande, niente canone.
  - **M6-3b, i pacchetti chiesti dal cliente** (fatto il 29/11, su staging; in più: «Togli
    l'assistente» annulla la richiesta in attesa, la risposta resta in Mi Floral Care 30 giorni):
    - in Mi Floral Care chi vede i prezzi chiede il pacchetto del contratto, dopo aver letto che le
      domande comprate non si rimborsano a fine contratto; una richiesta in attesa per contratto,
      scritta solo da `app_portal_assistant_request` (il pacchetto lo legge dal contratto);
    - la fioreria approva (crediti dal suo saldo, la riga nel prossimo addebito) o rifiuta con un
      motivo facoltativo; «Da gestire» conta le richieste; a fine contratto quelle in attesa si
      annullano;
    - email ai gestori per la richiesta, a chi l'ha chiesta per la risposta.
  - **PROPOSTO:** domande del mese e canone solo insieme; niente frazioni di mese; canone e
    pacchetti come righe, mai come ajustes; le domande non usate restano fino alla fine e tornano
    alla fioreria; avviso al cliente per attivare o togliere; l'offerta cambiata solo per i
    contratti nuovi; pacchetti solo con l'assistente e da chi vede i prezzi; «Dar créditos» resta
    per i regali.
  - **DA VALIDARE:** termini per chi compra (canone, domande comprate non rimborsabili) e IVA della
    rivendita (contador della fioreria).
- **PROPOSTO (M6-1):** la prenotazione è una richiesta di Floral Care (con un rimando in Floral
  Care); «desde $X» dalle tariffe; «Disponible» = posto in tutte le visite del primo mese; le
  piante dichiarate in tre righe da completare alla prima visita; un posto per visita; fascia piena
  o prezzo cambiato → proposta; Mi Floral Care aperto subito con i soldi visibili; distanza
  sconosciuta con il traslado da confermare; si salva il testo dei termini accettato; nessuna
  scadenza automatica.
- **DA VALIDARE (M6-1):** termini per chi compra (prenotazione non vincolante, prezzo che cambia
  dopo la prima visita) e aviso de privacidad (coordinate, foto delle piante).

## 9. M2, opzioni ed extra (su staging il 29/11, con la revisione)

- **Due rilasci:** M2-1 «Tamaños e colori», M2-2 «Complementi, armado e upsell».
- **M2-1, i tamaños e i colori:**
  - **il fiorista** aggiunge a un prodotto i suoi tamaños («Chico», «Mediano», «Grande»), ognuno un
    prodotto con prezzo, ricetta e costo suoi, collegato al principale (fino a 5); i tamaños seguono
    il negozio, il nome e l'archivio del principale; nella ricetta segna le righe in cui il cliente
    sceglie il colore (carta, nastro: al massimo 3, fra i colori dell'ingrediente) e quelle da
    mostrare in «Incluye»;
  - **chi compra** vede il prodotto una volta, con «Desde $X»; nella pagina sceglie il tamaño (prezzo,
    «Incluye» e foto cambiano) e i colori («Que elija la florería» di default); carrello, ordine,
    conto ed email dicono tamaño e colori;
  - **nell'app** la riga dice il tamaño e la ricetta i colori scelti, nella pagina dell'ordine, nella
    comanda e nei biglietti; la produzione del giorno li conta per colore;
  - **tecnica:** `sizeOfItemId` e `sizeLabel` su `CatalogItem`, due caselle sulle righe della
    ricetta; le scelte nella fotografia della riga (come il Diseñador); carrello `v2` con i colori;
    ricerca e sitemap contano solo i principali.
- **M2-1 com'è fatto (29/11, ADR-091):**
  - **il fiorista**, nella pagina del prodotto (Catalogo → un prodotto): la scheda «Misure» con
    «Aggiungi una misura» (copia con il prezzo nuovo, o un prodotto da solo dello stesso tipo),
    «Cambia nome» e «Togli dalle misure»; su una misura il riquadro che porta al principale. Nella
    ricetta le caselle «Il cliente sceglie il colore» e «Mostra in "Incluye"», salvate al tocco.
    Nell'elenco del Catalogo il segno della misura al posto dell'interruttore del negozio;
  - **una copia** porta ricetta, caselle, manodopera, tempi, fornitore, etichette, colori e specie;
    niente foto (si usano quelle del principale), costo, misure né SKU;
  - **chi compra:** la scheda con «Desde» ed «Elegir»; nella pagina le misure come link
    (`?tamano=`), i colori con i campioni, «Actualizar mi pedido» se il prodotto è già nel
    carrello; nel modulo d'ordine misura, colori e «Cambiar»; «Pedir de nuevo» rimette i colori;
  - **la fioreria** legge misura e colori nella riga, nella ricetta della pagina dell'ordine,
    nell'email del nuovo ordine, nella stampa del giorno e nelle esportazioni;
  - **cambio rispetto al piano:** il registro tiene i nomi del catalogo (prodotto, misura,
    ingrediente), come le altre modifiche del catalogo; mai testi di chi compra;
  - **E2E** `storefront-options.spec.ts`: il giro completo, a 320 px.
- **M2-2, complementi, armado e upsell:**
  - **complementi:** fino a 6 accessori o floreros per prodotto, nella pagina del prodotto e in
    «Agrega a tu pedido» del modulo d'ordine; i floreros (`CONTAINER`) possono andare online;
  - **«Ármalo en ramo»** per i fiori a stelo: prezzo e carta nelle Impostazioni del negozio, il colore
    della carta a scelta, una riga «Armado en ramo» nell'ordine;
  - **upsell di Floral Care** («¿Tienes plantas? Te las cuidamos: Floral Care desde $X») sulle piante,
    su «¡Listo!» e nell'email di accettazione, solo se la fioreria lo offre in vetrina.
- **M2-2, piano di dettaglio (29/11, dopo aver letto il codice):**
  - **complementi** solo per ramos, piante e fiori; una misura usa quelli del principale; tabella
    `CatalogItemExtra` (RLS, FK composite, unico per coppia), il limite dei 6 nel servizio con il
    prodotto bloccato; in vetrina solo quelli ordinabili;
  - **floreros online:** `CONTAINER` nel CHECK del negozio, nelle due funzioni della ricerca e della
    sitemap e nella scheda «Accesorios», che diventa di due tipi;
  - **confezione** («Ármalo en ramo»): Impostazioni → Negozio online (acceso, prezzo ≥ 0, carta
    facoltativa della fioreria); per i fiori a stelo almeno 3 tallos, i manojos sempre; nel carrello
    `~a` o `~a<colore>`; all'invio una riga `CUSTOM` al prezzo delle Impostazioni, subito dopo i
    fiori, con `snapshot.arrangement`; se non vale più l'invio si ferma (cambia il prezzo); la carta
    non si scarica dall'inventario; «Pedir de nuevo» la rimette;
  - **upsell:** servizio `CARE` pubblicato e offerta pronta, «desde» = visita + una pianta chica,
    come la scheda del servizio;
  - **E2E** `storefront-extras.spec.ts`; dettagli e PROPOSTO nel piano e in ADR-091.
- **M2-2 com'è fatto (29/11, ADR-091):**
  - **il fiorista**, nella pagina del prodotto: la scheda «Complementi» con «Aggiungi complemento»
    (un accessorio o un vaso attivo), le frecce su e giù e «Togli»; un complemento fuori dal negozio
    o archiviato ha il suo segno e la scheda dice quanti non si vedono; su una misura il riquadro che
    porta al principale. In Impostazioni → Negozio online la scheda «Confezione a mazzo»: accesa, il
    prezzo per mazzo, la carta con i suoi colori (e l'avviso se la carta salvata non è più attiva);
  - **chi compra:** «Complementos» sotto il prodotto, con «Agregar» o «Elegir»; sui fiori sciolti
    la casella «Ármalo en ramo (+ $80)» con «Desde 3 tallos» e il colore della carta (con meno
    steli i pulsanti si spengono); nel modulo d'ordine «Agrega a tu pedido» sotto i prodotti scelti,
    la confezione sulla riga dei fiori (casella e colore), il riepilogo con «Armado en ramo · papel
    rosa» e il prezzo; sulle piante «¿Te la cuidamos?», in «¡Listo!» «¿Tienes plantas? Te las
    cuidamos», tutti e due con il link al servizio;
  - **la fioreria** legge la confezione come una riga sotto i fiori (pagina dell'ordine, comanda,
    email del nuovo ordine); l'email di accettazione a chi compra ha l'invito a Floral Care;
  - **cambio rispetto al piano:** l'invito fuori dalla vetrina (link di stato, email) vale solo con
    il negozio pubblicato, perché il link porta alla pagina del servizio;
  - **E2E** `storefront-extras.spec.ts`: il giro completo, a 320 px.
- **PROPOSTO:** tamaños come prodotti collegati; colori a scelta senza cambio di prezzo; uno stesso
  prodotto una volta per ordine; «Incluye» con le righe accese; complementi fino a 6; armado per
  ramo, almeno 3 steli, la carta non scaricata dall'inventario; upsell solo con Floral Care in
  vetrina.
- **DA VALIDARE:** aviso de privacidad (il cookie del carrello con tamaño, colori e armado); termini
  per chi compra (un colore scelto che finisce segue la politica di sostituzione).

## 10. M9, «Disegna il tuo ramo» (M9-1 su staging il 30/11, con la revisione; ADR-092)

- **Due rilasci:** M9-1 «Componi e ordina» (senza IA), M9-2 «Vista realistica con l'IA» sui crediti
  della fioreria. M9-2 aspetta le risposte del founder sui costi (sotto); intanto si costruisce
  M9-1.
- **Conflitto da confermare:** `docs/V1_SCOPE.md` §4 e `docs/ORDERS_MARKETPLACE_PLAN.md` mettono
  ancora il «Diseñador pubblico» dopo la V1 (22–23/11); l'ordine dei blocchi approvato il 25/11 lo
  mette dopo M2. Si segue l'ordine dei blocchi; il founder dice se M9 serve per il lancio.
- **M9-1, il fiorista:**
  - Impostazioni → Negozio online, scheda «Disegna il tuo ramo»: accesa solo con gli ordini online;
    la manodopera è il «Costo di realizzazione» del Designer di bouquet; quanti articoli offre per
    tipo e gli avvisi (senza foto, fiori senza ritaglio);
  - Catalogo: la casella «Offri in "Disegna il tuo ramo"» (fiori, verde, carta, vasi, accessori; il
    prezzo per pezzo si vedrà ai clienti), il filtro e le azioni insieme; un archiviato esce, una
    misura non si offre. Il flag «usabile nel Designer» non vale come consenso;
  - l'ordine arriva «Da accettare» con la riga «Ramo personalizado»: boceto, ricetta, prezzo; per
    comanda, produzione, inventario e «Mancano fiori» è una riga del Designer.
- **M9-1, chi compra:**
  - la scheda «Diseña tu ramo» in vetrina; `/f/<slug>/disena` in quattro passi (Flores, Verde,
    Papel o florero, Listón y detalles) con le foto, − e +, i colori e la barra «12 flores · $560»;
  - «Ver mi ramo»: boceto (con il conto), ricetta, armado, totale; senza boceto possibile (più di 24
    steli, un fiore senza ritaglio) la ricetta;
  - modulo d'ordine con «Ramo personalizado» (quantità 1–10, «Editar», «Quitar»); l'invio si ferma
    se prezzo o disponibilità sono cambiati; «Pedir de nuevo» rimette il disegno.
- **M9-1, tecnica:** consenso `CatalogItem.isDesignerOnline` con CHECK; `OnlineStore.designerEnabled`;
  la composizione nel cookie `gardelia_design` (solo ID, quantità e colori) fino all'invio;
  all'invio un `BouquetConfiguration` con `origin = STOREFRONT` e la riga `BUILDER` di sempre, il
  boceto salvato (`OrderLine.sketchKey`); `Order.submitKey` contro il doppio invio di ogni ordine
  dalla vetrina (oggi mancava). Regole e prezzi del Designer (`domain/src/builder.ts`) così come
  sono; nessuna tabella nuova.
- **M9-2, schema:** «Vista realistica per i clienti (usa i tuoi crediti)» con i limiti per persona
  (3) e per fioreria (20) al giorno; solo foto con il numero dei fiori verificato; stessa coda,
  crediti e cache, una colonna `channel` e un budget suo.
- **Domande al founder (M9-2, costi):** il budget delle viste dei clienti (proposta: 20 USD al mese
  in più dei 50 di oggi); i tentativi che non passano il controllo pagati dalla piattaforma
  (0,22–0,26 USD l'uno); se le viste usano anche i crediti compresi nel piano o solo quelli comprati.
- **PROPOSTO:** consenso per articolo spento di default; solo articoli con foto; niente bozze nel
  database; un ramo disegnato per ordine, quantità 1–10; boceto solo con il conto e salvato con
  l'ordine; senza boceto si ordina con la ricetta; l'invio si ferma se cambia il prezzo; il disegno
  del cliente fuori dai disegni del Designer.
- **DA VALIDARE:** aviso de privacidad §7 (il cookie del disegno); termini per chi compra (il ramo
  fatto su misura, PROFECO).
- **M9-1, com'è fatto (29/11):**
  - **fioreria:** il consenso dalla scheda dell'articolo («Disegna il tuo ramo», con il perché se
    non si può: senza foto, una misura, archiviato) e dal Catalogo (filtro «offerti / non offerti»,
    il segno sulle righe, «Offri» e «Togli» nella barra, anche per verde e carta che non vanno nel
    negozio); la scheda delle Impostazioni con la manodopera e il link al «Costo di realizzazione»,
    gli articoli per passo con il limite dei 150 e gli avvisi (nessun fiore, senza foto, fiori
    senza una foto senza sfondo). Nell'ordine la riga con il boceto salvato in «Qué lleva», la
    ricetta con i colori e niente link al Designer;
  - **chi compra:** la scheda in vetrina; i quattro passi (solo quelli con articoli), una carta o un
    vaso («Sin papel ni florero»), il colore dove serve, la barra con fiori e prezzo; «Ver mi ramo»
    con il boceto solo con il conto, «Agregar al pedido» che apre il modulo; nel modulo il blocco
    «Ramo personalizado» con il boceto, da 1 a 10 rami, «Editar», «Quitar» e «Volver a agregar»;
  - **cambi rispetto al piano:** il passo «Verde» si chiama «Follaje» in es-MX; nella pagina della
    fioreria la nota del boceto sta nel riquadro dei prodotti, l'immagine in «Qué lleva»; la barra
    del Catalogo ha due azioni legate («Offri», «Togli») perché un pulsante che cambia l'azione del
    modulo non manda il suo valore;
  - **test:** dominio (`storefront-designer.test.ts`, compreso «Pedir de nuevo»), RLS (6 test),
    integrazione (`storefront-designer.test.ts` del core: consenso, scheda, pagina, disegno rifatto,
    boceto, ordine, doppio invio, prezzo cambiato, esaurito, spento, inventario, «Pedir de nuevo»,
    esportazione, filtro del Catalogo, A↔B; la cancellazione della fioreria con un boceto), E2E
    `storefront-designer.spec.ts` a 320 px.
- **M9-1, dopo la revisione (30/11):**
  - senza il Designer di bouquet nel piano il ramo disegnato si spegne per chi compra; la scheda
    delle Impostazioni resta finché l'interruttore è acceso, per spegnerlo (accendere e «Offri»
    vogliono il piano);
  - il modulo d'ordine con il solo ramo, anche senza prodotti nel negozio; se all'invio il ramo è
    cambiato la pagina si rilegge da sola con i prezzi di adesso;
  - il disegno si legge sempre dal cookie e si scrive solo quando chi compra cambia qualcosa:
    tornando indietro non si perde;
  - la chiave d'invio salvata è legata al contenuto: il modulo riaperto con un ordine diverso fa un
    ordine nuovo;
  - il boceto è un aiuto: se non si disegna o non si salva, l'ordine parte con la ricetta; la sua
    rotta ha un tetto di 30 al minuto per persona;
  - «Pedir de nuevo» anche per un ordine con il solo ramo, solo con il designer acceso (se no il
    ramo è fra gli «omitidos»), e dice quando sostituisce un ramo in corso;
  - con tutti i fiori offerti esauriti la scheda e la pagina non si vedono.

## 11. M4, calendario e capienza (M4-1, M4-2 e la revisione su staging il 30/11; ADR-093)

- **Perché:** prima del 14 febbraio la fioreria deve poter dire quando non consegna, fino a che ora
  prende gli ordini per oggi e quanti ordini regge; chi compra deve vederlo nel calendario prima di
  scegliere, non dopo l'invio (C1, C4, F1, F3).
- **Oggi, dal codice (studio del 30/11):**
  - le fasce sono uguali tutti i giorni (`DeliveryWindow`, fino a 8, senza giorno né capienza); i
    giorni chiusi sono solo giorni della settimana (`Tenant.deliveryClosedWeekdays`: bloccano gli
    ordini online, al banco sono un avviso); niente date chiuse per gli ordini (i blocchi
    `CareBlock` valgono solo per Floral Care, ADR-083);
  - nessuna capienza per gli ordini (c'è solo `CareSlot.capacity`); Ordini → Giorno conta gli
    ordini per fascia, senza un tetto;
  - con «Per lo stesso giorno» si sceglie anche una fascia di oggi già passata: nessuna regola
    guarda l'ora;
  - nel modulo d'ordine il giorno è un `<input type="date">`: un giorno chiuso si scopre dopo
    averlo scelto; le fasce non dipendono dal giorno;
  - consegna e ritiro sempre tutti e due, anche senza l'indirizzo del negozio;
  - due «hasta X km»: la vetrina e la ricerca usano `Location.deliveryRadiusKm` (10 km se vuoto),
    l'ordine solo l'ultima fascia di costo (e solo con le coordinate);
  - il tempo per accettare è 3 giorni fissi (`MARKETPLACE_ORDER_LIMITS.acceptDays`, parametro delle
    funzioni SQL), scritto anche in alcuni testi e nei termini; «Accetta» non guarda la scadenza:
    un ordine scaduto si accetta finché il lavoro di ogni giorno non lo annulla;
  - «Proponi un'altra data» non guarda giorni chiusi, anticipo né fasce;
  - il lavoro di ogni giorno gira una volta (Vercel Hobby, alle 9 del Messico).
- **Due rilasci:**
  1. **M4-1 «Giorni e orari»:** fasce per giorno della settimana, chiusure per data (ferie,
     festivi), ora limite per gli ordini di oggi, solo consegna o solo ritiro, tempo per accettare
     da 1 a 3 giorni, il calendario nel modulo d'ordine;
  2. **M4-2 «Capienza, giorni di punta e zona»:** quanti ordini per fascia e per giorno («Sin
     lugar» nel calendario e nelle fasce), i giorni di punta con la loro capienza, una sola zona di
     consegna per ricerca, vetrina e ordine.
- **M4-1, il fiorista:**
  - **Impostazioni → Consegne:**
    - ogni fascia ha i suoi giorni (tutti di default), con «Cambia giorni»;
    - la sezione nuova «Chiusure» (ferie, festivi): da–a, una nota per sé, «Togli»; fino a 30
      future, al massimo 92 giorni l'una, entro 12 mesi; aggiungendo una chiusura si vede quanti
      ordini ci sono già in quei giorni (restano come sono: li avvisa la fioreria);
  - **Impostazioni → Negozio online → «Ordini online»:**
    - «Come consegni»: consegna a domicilio, ritiro in negozio (almeno uno; il ritiro solo con
      l'indirizzo del negozio);
    - con «Per lo stesso giorno», «Fino a che ora» (obbligatoria, 14:00 di default): dopo, il
      primo giorno è domani; le fasce di oggi già iniziate non si scelgono;
    - «Tempo per accettare»: 1, 2 o 3 giorni (3 di default), sempre entro la fine del giorno di
      consegna;
  - **Ordini → Giorno:** la chiusura del giorno, con la nota e il link alle chiusure; **Ordini →
    Calendario:** i giorni chiusi segnati (la nota resta nel Giorno);
  - **al banco** («Nuovo ordine», «Cambia consegna e biglietto», «Proponi un'altra data», la bozza,
    l'ordine dal preventivo): un avviso per una data chiusa o una fascia che quel giorno della
    settimana non c'è, come oggi per i giorni della settimana;
  - **«Accetta l'ordine» dopo la scadenza:** l'ordine si annulla subito, con le email di sempre, e
    la pagina lo dice; lo stesso per le risposte di chi compra ai cambi (M3-2) arrivate tardi.
- **M4-1, chi compra:**
  - **vetrina e ricerca:** «Entrega desde …» con chiusure e ora limite; «Solo recoger en tienda» o
    niente «Recoger en tienda» secondo la fioreria; la prossima chiusura dei 60 giorni del
    calendario detta in vetrina («Cerrado del 24 al 31 de diciembre»), senza la nota della
    fioreria (il piano diceva 14 giorni: così chi ordina per una data lontana la vede prima);
  - **modulo d'ordine, passo «Entrega»:** solo i modi che la fioreria offre; **il calendario** dei
    60 giorni, un mese alla volta con le frecce, con i giorni che non si possono scegliere spenti e
    il perché per il lettore di schermo («la florería está cerrada», «todavía no», «por hoy ya no
    se reciben pedidos»), il primo giorno disponibile segnato; poi le fasce di quel giorno («A
    cualquier hora» come oggi);
  - **all'invio** il server ricontrolla tutto, con un messaggio per caso (chiuso, ora limite,
    fascia che quel giorno non c'è o già iniziata, modo non offerto);
  - **i testi del tempo per accettare** dicono i giorni della fioreria (modulo, pagina dell'ordine,
    email); nessun «3» fisso.
- **M4-1, tecnica:** migrazione `delivery_calendar`:
  - `DeliveryWindow.weekdays` (CHECK: da 1 a 7 valori fra 0 e 6);
  - `DeliveryClosure` (tenantId, da, a, nota; CHECK sulle date e sulla nota; RLS);
  - `OnlineStore.offersDelivery` e `offersPickup` (almeno uno), `sameDayCutoffMinutes` (obbligatoria
    con l'anticipo 0: la migrazione mette le 14:00 alle fiorerie che l'hanno già), `acceptDays`
    (da 1 a 3);
  - le funzioni della scadenza e del promemoria con i giorni della fioreria (la stessa regola del
    dominio, provata come oggi); la funzione della ricerca con modi, ora limite e chiusure.
  - Le regole in un solo posto del dominio (le regole del giorno, il calendario dei 60 giorni, le
    fasce di un giorno, la scadenza con i giorni della fioreria), usate da modulo, invio, vetrina,
    ricerca e pagine della fioreria. Registro: `delivery_window.updated`,
    `delivery_closure.added` e `.removed` (le date, mai la nota), `store.orders_updated` con i campi
    nuovi.
- **M4-1, fatto (30/11, su staging):** dominio, migrazione `delivery_calendar`, servizi,
  pagine ed E2E `delivery-calendar.spec.ts` a 320 px (la fioreria mette la fascia del sabato, una
  chiusura e l'ora limite; chi compra vede il giorno chiuso, la fascia solo il sabato e ordina; gli
  avvisi al banco; Ordini → Giorno e Calendario; solo ritiro). Le decisioni in ADR-093.
- **M4-2 «Capienza, giorni di punta e zona» (piano di dettaglio del 30/11, fatto sul ramo di
  lavoro):**
  - **il fiorista, Impostazioni → Consegne:** «Ordini al massimo» per fascia (da 1 a 200, vuoto =
    senza limite) e «Ordini al giorno al massimo» (da 1 a 1000, «A qualsiasi ora» compresi); la
    sezione «Giorni speciali» con i prossimi giorni di punta (14 febbraio, 10 maggio, 1–2
    novembre, 12 dicembre, gli stessi di Floral Care) e «Prepara il giorno»: i limiti di quella
    data, del giorno e di ogni fascia, già compilati con quelli di sempre; anche un altro giorno
    qualsiasi, fino a 30 in programma;
  - **contano** tutti gli ordini in programma quel giorno (da accettare, accettati, del banco, già
    consegnati), non le bozze né gli annullati; «A qualsiasi ora» conta solo nel giorno;
  - **Ordini → Giorno** con «5 su 6» per fascia e «12 su 20 ordini del giorno», «Piena»; **Ordini →
    Calendario** con i giorni pieni e quelli preparati; **al banco** solo un avviso («Quel giorno hai
    già 20 ordini su 20 al massimo. Puoi registrarlo lo stesso.»), senza contare l'ordine che si
    cambia; accettare non cambia i conti;
  - **chi compra:** il giorno pieno spento nel calendario («ya no hay lugar ese día» per il lettore
    di schermo), la fascia piena spenta con «Sin lugar», mai quanti posti restano; all'invio il
    server riconta sotto un lock per fioreria e giorno (`checkout_day_full`,
    `checkout_window_full`); «Entrega desde …» della vetrina salta i giorni pieni, le schede della
    ricerca no;
  - **una zona di consegna:** l'ultima fascia di costo, se no il raggio della sede (0 = non
    impostato); la usano uguale la ricerca (10 km se manca), la vetrina («Entregamos hasta X km») e
    l'invio (fuori zona solo ritiro, ora anche con il solo raggio);
  - **tecnica:** migrazione `delivery_capacity` con `DeliveryWindow.capacity`,
    `Tenant.deliveryDailyCapacity` (sulla fioreria, accanto ai giorni chiusi e al costo, perché vale
    anche al banco), `DeliveryDayPlan` e `DeliveryDayWindowCapacity` (FK composite, RLS); nessuna
    funzione SQL cambia: la zona si calcola nel dominio dalle fasce di costo e dal raggio che la
    ricerca legge già; i limiti di un giorno, il calendario con i pieni, l'avviso del banco e la zona
    nel dominio; `loadOrderDaysTx` con limiti e conti dei 60 giorni, l'invio con il lock per
    fioreria e giorno; registro `delivery_day_plan.saved` e `.removed`.
- **M4-2, fatto (30/11, su staging):** dominio, migrazione `delivery_capacity`, servizi
  (`delivery-capacity.test.ts`, con due invii insieme sull'ultimo posto), pagine ed E2E
  `delivery-capacity.spec.ts` a 320 px (la fioreria mette una fascia con un ordine al massimo e
  prepara un giorno; il primo cliente prende il posto, il secondo, dal telefono, vede la fascia
  «Sin lugar»; il giorno preparato con un ordine al massimo è pieno nel calendario; Ordini → Giorno
  con «1 su 1» e «Piena»; al banco «Proponi un'altra data» avvisa sul giorno pieno, senza contare
  l'ordine che si sta cambiando). Le decisioni in ADR-093.
- **Revisione di tutto M4 (30/11):** i giorni per accettare restano quelli letti all'invio
  (copiati sull'ordine); «Accetta» dopo la scadenza dice sempre che l'ordine è scaduto; i testi del
  giorno e della fascia pieni all'invio; togliere tutti i giorni a una fascia è un errore; nella
  ricerca per indirizzo chi fa solo il ritiro ha un gruppo suo («para recoger en la tienda»); fuori
  zona, a chi consegna soltanto non si propone il ritiro; gli errori accanto al modo e alle fasce di
  «Prepara il giorno»; la stessa chiusura due volte è una sola. Dettagli in ADR-093.
- **PROPOSTO (M4-1):** fasce con i loro giorni; chiusure per data con i limiti sopra, per consegna
  e ritiro, separate dai blocchi di Floral Care, senza cambiare gli ordini già presi; chi compra
  vede i giorni chiusi ma non la nota; l'ora limite obbligatoria con «Per lo stesso giorno» (14:00
  anche alle fiorerie che l'hanno già acceso); solo consegna o solo ritiro; il tempo per accettare
  da 1 a 3 giorni; «Accetta» dopo la scadenza annulla subito; il calendario senza un giorno scelto
  in partenza.
- **PROPOSTO (M4-2):** ordini al massimo per fascia e per giorno, facoltativi, contando tutti gli
  ordini in programma (non le bozze né gli annullati); online il limite blocca, al banco è un
  avviso; «A qualsiasi ora» conta solo nel giorno; un giorno preparato sostituisce i limiti di
  sempre; i giorni di punta di Floral Care, più un altro giorno qualsiasi; chi compra non vede mai
  quanti posti restano; le schede della ricerca non guardano i giorni pieni; una zona sola
  (l'ultima fascia di costo, se no il raggio, 0 = non impostato), con il solo raggio che ora blocca
  online fuori zona.
- **DA VALIDARE:** termini per chi compra (il tempo per accettare deciso dalla fioreria, da 1 a 3
  giorni; l'ora limite per gli ordini di oggi; quanti ordini la fioreria prende per giorno e per
  fascia).

## 12. M8, clienti che tornano (M8-1, M8-2 e la revisione su staging il 30/11; ADR-094)

- **Perché:** chi ha comprato una volta deve tornare (C4, C5, C6, C9, F11, F12). Oggi chi compra
  online entra nel CRM senza poter dire sì alle promozioni; le sue date speciali restano a lui; i
  codici delle promozioni valgono solo al banco; nei Report l'online non si distingue dal banco.
- **Oggi, dal codice (studio del 30/11):**
  - il consenso alle promozioni (`Customer.marketingConsent` e la sua data) lo segna solo la
    fioreria («Il cliente ha accettato di ricevere promozioni»); il cliente online si crea senza
    consenso (ADR-067), anche dalle richieste e dalle prenotazioni; il link dell'email lo toglie;
  - le date speciali stanno solo nel CRM («Ricorrenze»); in «Mi cuenta» niente date; gli indirizzi
    salvati di chi compra hanno già nome, chi riceve e telefono, ma il modulo d'ordine li salva
    senza nome;
  - i codici personali delle promo (ADR-048) si leggono su WhatsApp e si segnano a mano in
    Promozioni → «Sconti»; online lo sconto è sempre 0; quando cambiano i prodotti, lo sconto di
    un ordine resta un importo;
  - i telefoni passano solo se messicani (10 cifre), in tutti i moduli; il database di chi compra
    accetta già quelli di ogni paese;
  - «Pedir de nuevo» c'è (M3-1) solo dalla pagina dell'ordine, senza i dati di consegna; la fioreria
    non ha «Ripeti l'ordine»;
  - recensioni: niente;
  - i Report contano consegnati e ritirati per giorno di consegna, senza il canale; il primo momento
    in cui la fioreria risponde non si ricostruisce;
  - il lavoro di ogni giorno gira una volta (alle 9 del Messico, 60 secondi al massimo).
- **Due rilasci:**
  1. **M8-1 «Consenso, date speciali e codici online»:** prima e durante l'ordine;
  2. **M8-2 «Opinioni, ordina di nuovo e report online»:** dopo la consegna, e i numeri. Il suo
     piano di dettaglio prima di partire, dopo M8-1.
- **M8-1, chi compra (es-MX):**
  - **modulo d'ordine, passo «Confirmar»:**
    - «Código de descuento» con «Aplicar» e «Quitar»; nel riepilogo «Descuento (K7M-4QH) −$90»;
      gli errori dicono perché («no es válido para tu cuenta», «venció el 14 de mayo», «ya se
      usó», «está en otro pedido»);
    - la casella spenta «Quiero recibir promociones de {florería} por correo», con «Puedes darte de
      baja cuando quieras»;
    - «¿Es una fecha especial?»: «Recordármela cada año» con il tipo (Cumpleaños, Aniversario,
      Otra), «¿De quién?» (già scritto con chi riceve) e il giorno (quello della consegna, si
      cambia); con le promozioni accese, in più «Y que {florería} me mande una promoción para esa
      fecha»;
  - **passo «Entrega»:** «Guardar esta dirección» chiede anche «¿Cómo la llamamos? (ej. Casa de
    mamá)»;
  - **i telefoni di altri paesi** si scrivono con «+» e la clave del país (anche nelle richieste,
    nelle prenotazioni e nel profilo);
  - **la stessa casella delle promozioni** nelle richieste dei servizi e nella prenotazione di
    Floral Care;
  - **«Mi cuenta»:**
    - «Mis fechas especiales»: «Agregar fecha», «Editar», «Eliminar», «Recordármela» acceso o spento
      e quanti giorni prima (7 di default); fino a 30;
    - «Promociones de tus florerías»: le fiorerie a cui ha detto sì, da quando, e «Ya no quiero
      promociones»;
  - **email di Gardelia** qualche giorno prima di una data: «Se acerca el cumpleaños de Mamá (14 de
    mayo)», con «Pedir en {florería}» (la fioreria dell'ordine, se prende ancora ordini online),
    «Buscar florerías», «Ya no quiero este recordatorio» (con un clic) e «Ver mis fechas»;
  - **email della promo della fioreria:** in più «Úsalo en tu pedido en línea», solo se la fioreria
    prende ordini online.
- **M8-1, il fiorista:**
  - **Clienti → la scheda:** sotto la casella delle promozioni, «Consenso dato dal cliente nel
    negozio online il 3 dic 2026» oppure «registrato da te»;
  - **Ricorrenze** (scheda del cliente e Calendario): le date condivise da chi compra hanno il segno
    «dal cliente online»; la promo automatica le usa come le altre;
  - **Promozioni → «Sconti»:** un codice usato online dice «Nell'ordine PED-0042 · da accettare»
    oppure «Usato online · PED-0042», con il link; su questi niente «Segna come usato»;
  - **Ordini → l'ordine:** «Sconto con il codice K7M-4QH (15%)»; il campo «Sconto» non si cambia
    mentre c'è il codice; «Togli il codice» finché l'ordine si può cambiare (su un ordine da
    accettare è un cambio come gli altri: chi compra conferma, M3-2);
  - **i telefoni di altri paesi** si salvano ovunque;
  - **l'email del nuovo ordine** ha la riga dello sconto;
  - **Promozioni → «Come funziona»:** «il cliente può usarlo anche nel tuo negozio online: lo
    sconto si applica da solo».
- **M8-1, tecnica:** migrazione `buyer_marketing`:
  - `Customer.marketingConsentSource` (`SHOP` o `ONLINE`; vuoto per i consensi di prima,
    registrati dalla fioreria);
  - `CustomerOccasion.fromBuyerAt` (la data condivisa da chi compra);
  - `BuyerOccasion` e `BuyerOccasionReminder`, dati della persona con la RLS per utente
    (`app_enable_user_rls`); il promemoria si prende in carico prima dell'invio, uno per data e
    anno, come la promo (ADR-047);
  - **il codice sta sull'ordine:** `Order.promoEmailId` (FK composita verso il codice) con la
    fotografia del codice e dello sconto (codice, tipo, valore) e un indice unico parziale (un
    codice in un solo ordine non annullato). Lo stato si deduce dall'ordine: da accettare =
    «nell'ordine», accettato = «usato», annullato = il codice torna libero. Così nessun servizio di
    chi compra scrive sui codici e la guardia di chi compra non cambia (legarlo dal lato del codice
    avrebbe impedito di liberarlo quando chi compra annulla);
  - funzioni DEFINER che danno solo il necessario: le date da ricordare, per il lavoro di ogni
    giorno, e le fiorerie dove la persona ha detto sì (l'utente solo dal contesto);
  - **regole nel dominio:** il telefono con «+» (E.164 di ogni paese; con +52 o senza «+» le regole
    del Messico); lo sconto del codice (percentuale arrotondata all'unità, importo al massimo pari
    ai prodotti, mai sulla consegna); i problemi del codice; le date di chi compra (29 febbraio
    compreso); lo schema del modulo d'ordine;
  - **registro:** `customer.consent_given` (da dove e versione del testo), `customer.unsubscribed`
    anche da «Mi cuenta», `order.promo_code_removed`; in `order.placed_online` il codice usato e la
    data condivisa (sì o no). Mai email, telefoni, codici o testi.
- **M8-1, fatto (30/11, su staging con M8-2):** dominio, migrazioni `buyer_marketing` e
  `buyer_occasion_shops`, servizi (`buyer-marketing.test.ts`, `online-promo-codes.test.ts`, con due
  invii insieme sullo stesso codice) e pagine con l'E2E `marketplace-loyalty.spec.ts` a 320 px: chi
  compra, con il codice arrivato per email, prima ne prova uno sbagliato, poi applica il suo (lo
  sconto nel totale), salva la data dell'ordine, accetta le promozioni e condivide la data, con un
  telefono degli Stati Uniti; la fioreria vede il codice «En un pedido» in «Descuentos» con il link,
  lo toglie dall'ordine (il codice torna «Vigente») e nella scheda del cliente legge da dove viene il
  consenso e la data «Del cliente en línea»; chi compra trova la data in «Mis fechas especiales», ne
  aggiunge una fra due giorni, riceve il promemoria dal lavoro di ogni giorno, lo spegne dal link e
  dice «Ya no quiero promociones». Il Calendario dice anche quando un codice è in un ordine online o
  usato lì. Le decisioni in ADR-094.
- **M8-1, cosa è cambiato rispetto al piano** (PROPOSTO anche questi):
  1. nel modulo d'ordine niente «Quitar» per il codice: vale il codice scritto e applicato, e
     svuotare o cambiare il campo lo toglie;
  2. niente limite di prove su «Aplicar»: un codice che non esiste e quello di un altro conto danno
     la stessa risposta, prima di scadenza e uso, quindi provare non scopre niente;
  3. un promemoria fallito si riprova al giro dopo, fino a 3 volte, come le promo;
  4. la data dell'ordine parte già scritta con il giorno della consegna (o del ritiro) e, per la
     consegna, con chi riceve.
- **M8-2 «Opinioni, ordina di nuovo e report online» (piano di dettaglio del 30/11, dopo M8-1):**
  - **chi compra (es-MX):**
    - nell'ordine consegnato o ritirato, fino a 30 giorni dopo, «¿Cómo te fue?»: stelle da 1 a 5
      (obbligatorie), «Cuéntanos más (opcional)» fino a 500 caratteri, «Publicar opinión»; si vede
      nella tienda con il primo nome e l'iniziale dell'ultima parola del nome («Lucía P.»; «Lucía
      Pérez López» → «Lucía L.», mostrato prima di pubblicare); poi «Eliminar mi opinión» (si
      cancella davvero e, entro i 30 giorni, se ne scrive un'altra); nascosta da Gardelia lo dice;
    - l'email «¿Cómo te fue con tu pedido PED-0042?» il giorno dopo (fra 12 ore e 7 giorni dalla
      consegna), una volta e solo senza opinione, con «Dar mi opinión», «Pedir de nuevo» (alla
      pagina dell'ordine) e, se la fioreria offre Floral Care in vetrina, «¿Tienes plantas?»;
    - «Pedir de nuevo» anche sulle righe di «Mis pedidos»; il modulo d'ordine riparte con modo,
      indirizzo (quello salvato se c'è, se no già scritto da confermare), chi riceve e il suo
      telefono; giorno e biglietto di nuovo;
    - nella vetrina «★ 4,8 · 23 opiniones» dalla terza opinione, la sezione «Opiniones» (le ultime 6
      con un commento, con la risposta della fioreria) e «Ver todas» (`/f/<slug>/opiniones`); nelle
      schede della ricerca «★ 4,8 (23)»;
  - **il fiorista (it-IT):**
    - nell'ordine «Opinione del cliente» con «Rispondi» (pubblica, fino a 500, si cambia o si toglie)
      e «Segnala a Gardelia» con il motivo; segnalata resta visibile finché Gardelia non decide;
    - Ordini → «Opinioni»: la media e i filtri «Da rispondere» (con un commento, senza risposta,
      degli ultimi 30 giorni), «Segnalate», «Tutte»; «Da gestire» con lo stesso conto; un'email ai
      gestori per ogni opinione nuova, senza il testo;
    - «Ripeti l'ordine» (non per le bozze): una bozza per lo stesso cliente ai prezzi di oggi, con modo,
      indirizzo e chi riceve, senza giorno, biglietto, codice né sconto; i prodotti non più
      disponibili si saltano, detto;
    - Report → «Negozio online» (stesso mese o anno): vendite per canale (banco, negozio online, da
      richieste) e quelle dei clienti arrivati da Gardelia; esiti degli ordini online arrivati;
      tempo di risposta (mediana, quanti entro 24 ore); codici usati online; opinioni; niente
      commissione;
  - **Gardelia:** le operazioni di piattaforma `reported-reviews` (id, fioreria, giorno, motivo,
    stelle: mai testi né nomi, perché i log sono pubblici) e `moderate-review` (nascondi o tieni, con
    una nota);
  - **tecnica:** migrazione `order_reviews` con `OrderReview` (RLS e guardia di chi compra),
    `Order.firstResponseAt` (ricostruito per gli ordini di prima dagli eventi e dalle richieste di
    conferma), `REVIEW_ASK` fra gli avvisi, le funzioni `app_orders_to_ask_review`,
    `app_buyer_order_reviews` e `app_public_store_directory()` con numero e media; permesso nuovo
    `reviews:manage` (proprietario e gerente);
  - **PROPOSTO (M8-2):** opinioni solo sugli ordini online consegnati o ritirati, entro 30 giorni, una
    per ordine, cancellabile e non modificabile; stelle obbligatorie e commento facoltativo; nome
    pubblico «Lucía P.» («Cliente» se il conto non c'è più); media dalla terza; una risposta pubblica;
    la segnalazione non nasconde, decide Gardelia; «¿Cómo te fue?» una volta, senza disiscrizione;
    email ai gestori senza testo; «Pedir de nuevo» con gli stessi dati di consegna; «Ripeti
    l'ordine» ai prezzi di oggi; i Report con l'origine del cliente per «da Gardelia» e il tempo di
    risposta anche sugli ordini di prima; moderazione con le operazioni di piattaforma;
  - **DA VALIDARE (M8-2):** opinioni pubblicate con nome e iniziale, le loro regole, la risposta
    pubblica e la moderazione (PROFECO, LFPDPPP; termini per chi compra e per le fiorerie); l'email
    del giorno dopo come finalità necessaria.
  - **Fatto (30/11, su staging), con le differenze dal piano:**
    - la bozza di «Ripeti l'ordine» ricorda da quale ordine nasce (`Order.repeatedFromOrderId`,
      migrazione `order_repeat_source`): una bozza nuova nasce «ritiro» senza dati, quindi senza la
      colonna il modulo non avrebbe potuto ripartire dal ritiro; la bozza e poi l'ordine dicono
      «Ripetuto da PED-…» con il link;
    - i Report hanno due schede sullo stesso periodo, «Vendite» e «Negozio online»; Ordini ha la
      scheda «Opinioni» (le schede vanno a capo a 320 px);
    - nella vetrina il mese di un'opinione è quello del fuso della fioreria; la pagina
      `/opiniones` va su Google solo alla prima pagina e con le opinioni; i dati strutturati hanno
      `aggregateRating` quando la pagina mostra la media;
    - nell'anteprima della fioreria «Ver todas» porta a Ordini → «Opinioni».
  - **Revisione di tutto M8 (30/11, ADR-094):** le email si confrontano uguali (niente ILIKE di
    Prisma: «mar_a@…» non trova più «maria@…»); il riempimento della prima risposta degli ordini di
    prima ripetuto con la RLS aperta; «Pedir de nuevo» solo con la tienda pubblicata e qualcosa da
    rimettere nel carrello, uguale su righe, pagina e rotta; il luogo di Google torna con
    «Pedir de nuevo» (le coordinate di chi compra per quel luogo, con la loro data) e con «Ripeti
    l'ordine»; «Armado en ramo» si ripete solo con i suoi fiori; «+55 1234 5678» resta un numero
    messicano e un numero +1 ha 11 cifre; nessuna risposta a un'opinione nascosta; il dialogo di
    «Eliminar mi opinión» senza date passate.
- **PROPOSTO (M8-1):**
  1. il consenso è una casella spenta, per quella fioreria, anche nelle richieste e nelle
     prenotazioni; non toglie mai un consenso già registrato;
  2. la prova del consenso: data, da dove (ordine, richiesta, prenotazione) e versione del testo,
     nel registro;
  3. le date speciali di chi compra sono sue: le vede e le cambia solo lui; «Eliminar» le cancella
     davvero (un dato personale, come l'eliminazione del conto, ADR-068); fino a 30;
  4. il promemoria lo manda Gardelia, 7 giorni prima se non cambiato, una volta per data e per anno,
     anche quando la fioreria manda la sua promo per la stessa data;
  5. con le promozioni accese si condivide con la fioreria solo la data di quell'ordine (tipo, di
     chi, giorno), mai il telefono o l'indirizzo di chi riceve; la copia diventa della fioreria e
     non si aggiorna da sola; condividere le altre date viene dopo;
  6. solo i codici personali delle date; uno per ordine; sconto solo sui prodotti; vale per il conto
     con l'email del cliente a cui è arrivato, fino al giorno della data (conta l'invio
     dell'ordine);
  7. il codice è «nell'ordine» finché l'ordine è da accettare, «usato» quando la fioreria lo accetta
     (o chi compra conferma i cambi), di nuovo libero se l'ordine si annulla;
  8. con un codice lo sconto lo decide il codice; «Togli il codice» lo libera;
  9. telefoni: con «+» o «00» un numero di qualunque paese; senza, messicano (revisione di M8: 10
     cifre dopo il «+», da 2 a 9, restano messicane; un numero +1 ha 11 cifre);
  10. «Promociones de tus florerías» mostra le fiorerie dove l'email del conto ha detto sì; «Ya no
      quiero promociones» vale come il link dell'email.
- **DA VALIDARE:**
  - privacy (LFPDPPP): il consenso raccolto da Gardelia per conto della fioreria (termini per le
    fiorerie §7), il testo della casella e la revoca; l'aviso de privacidad (date, promemoria,
    consensi, la copia della data alla fioreria, anche dopo l'eliminazione del conto); il promemoria
    di Gardelia è una finalità necessaria o in più?
  - promozioni (PROFECO): le condizioni del codice dette prima di ordinare;
  - contador: sconto e IVA.
- **Domande al founder** (il resto va avanti intanto):
  1. le opinioni (M8-2) prima del lancio o dopo? V1_SCOPE §4 e la ROADMAP le mettono dopo la V1,
     l'ordine dei blocchi del 25/11 in M8 (come per M9): intanto seguo l'ordine dei blocchi;
  2. la commissione stimata nei Report (D-24): la mostriamo ora, con quale percentuale e su quale
     base? Intanto i Report dicono quanti ordini e quanto valore ha portato Gardelia, senza la
     commissione;
  3. l'attribuzione (O-10): online «portato da Gardelia» vale 30 giorni dalla ricerca, al banco per
     sempre l'origine del cliente: le allineiamo? Intanto resta com'è;
  4. i codici generali per tutti («MAYO10», a pagamento per O-11): li vuoi, e quando? Non sono in
     M8.

## 13. M7, fiori ogni settimana (piano di dettaglio del 30/11)

- **Perché:** «Flores cada semana» c'è in vetrina da M5, ma il preventivo accettato diventa un ordine
  solo e gli altri si fanno a mano. M7 lo trasforma in un abbonamento con un ordine che nasce da solo
  ogni settimana (C7, F9; SUB-01 P0 della spec; il blocco 7 di FLORAL_CARE_PLAN).
- **Due rilasci:** M7-1 «L'abbonamento e gli ordini automatici»; M7-2 «Cambi, pausa e numeri» (il
  cambio accettato da chi compra come il prezzo nuovo di M6-2a, la pausa, «Mi cuenta → Flores cada
  semana», il report «Abbonamenti»), con il suo piano dopo M7-1.
- **Stato (30/11):** M7-1 e M7-2 fatti e su staging con la revisione (ADR-095), come scritti qui
  sotto; in più le chiusure in Impostazioni → Consegne dicono quante consegne di abbonamenti
  saltano, il filtro «Solo abbonamenti» negli ordini e il link «Dall'abbonamento SUS-…» nella pagina
  dell'ordine. In M7-2, rispetto al piano: chi compra riprende solo una pausa sua (quella messa
  dalla fioreria la toglie la fioreria); gestire un abbonamento già nato (salti, pausa, cambio,
  fine) non chiede il piano, solo crearne uno nuovo; nel Report anche i cambi applicati al banco. La
  revisione di tutto M7 ha corretto quattro punti (ADR-095).
- **M7-1, chi compra (es-MX):**
  - nel modulo l'indirizzo con Google e solo le fasce del giorno scelto (oggi le offre tutte: lo
    correggo);
  - «Tu cotización» con il piano: «Cada jueves, de 10:00 a 14:00 · desde el 7 de enero · por 3 meses
    (13 entregas)», «Por entrega: flores $650 + envío $80 = $730», «Pagas cada entrega directo a
    {florería}. No se cobra nada por adelantado.»;
  - creato l'abbonamento: «Tu suscripción · Activa» con le prossime 8 consegne, «Saltar esta
    entrega» fino a 3 giorni prima, «Cancelar suscripción» quando vuole, senza costi;
  - ogni settimana l'email «Tu pedido de esta semana: PED-0123» con il totale e come pagare; l'ordine
    in «Mis pedidos» con il segno «Flores cada semana»; fra le email dei passi solo «Entregado»;
    l'opinione una volta sola, dopo la prima consegna;
  - le email della settimana chiusa, della consegna saltata dalla fioreria e della fine.
- **M7-1, il fiorista (it-IT):**
  - nel preventivo nato da «Fiori ogni settimana» la scheda «Ogni settimana» già compilata (giorno,
    fascia, dal, per quanto, consegna o ritiro, costo di consegna); negli altri l'interruttore «Si
    ripete ogni settimana» per i clienti del banco;
  - con il preventivo accettato, «Crea l'abbonamento»: le prime 8 consegne con gli avvisi del banco,
    poi «Conferma l'abbonamento»;
  - Ordini → «Abbonamenti» e la pagina «Abbonamento SUS-0012» (prossime consegne, «Salta questa
    consegna», gli ordini nati, «Termina l'abbonamento»);
  - ogni ordine nasce da solo 2 giorni prima, già confermato e con la merce da parte; un giorno chiuso
    fa saltare la settimana e lo diciamo al cliente; le consegne in programma contano nella capienza
    (Giorno, Calendario, «Chiusure»).
- **PROPOSTO (M7-1):** gli abbonamenti come contratti di tipo «consegne» (numero SUS-); il piano nel
  preventivo; il prezzo vale per una consegna; l'ordine 2 giorni prima, il salto fino a 3 giorni
  prima; ogni consegna si paga come un ordine; il giorno chiuso salta; le consegne in programma nella
  capienza; annullamento libero e senza rinnovo tacito; la richiesta si chiude quando parte; solo
  «Entregado» fra le email dei passi e un'opinione sola; anche per il banco (senza email, con «Sì, ho
  avvisato il cliente»); il canale «Abbonamenti» nei Report; l'entitlement Floral Care per crearli.
- **DA VALIDARE:** PROFECO (cosa dire prima di accettare, annullamento, niente rinnovo tacito,
  consegne saltate, prezzi cambiati solo se accettati); il contador (CFDI per consegna o al mese, IVA,
  fee D-24 per consegna); l'aviso (indirizzo e chi riceve tenuti per la durata).
- **Domande al founder** (intanto vado avanti con il primo):
  1. chi compra paga per consegna, come un ordine, o con un conto al mese come Floral Care? (per
     consegna);
  2. prezzo dal preventivo, o subito da una lista di misure («Chico $450 · Mediano $650 por entrega»)?
     (preventivo, la lista dopo);
  3. solo ogni settimana, o anche ogni 15 giorni? (ogni settimana; il resto è un passo piccolo dopo);
  4. con quale piano? (con Floral Care; oggi è tutto acceso).
- **M7-2 «Cambi, pausa e numeri» (piano di dettaglio del 30/11):**
  - **la pausa:** il fiorista, dalla pagina dell'abbonamento, «Metti in pausa» dalla consegna del …
    fino al … (o «finché non la riprendo») e poi «Riprendi»; chi compra fa lo stesso da «Tu
    suscripción» («Pausar mis entregas», «Reanudar») fino a 3 giorni prima di una consegna. In
    pausa non nascono ordini; l'abbonamento resta attivo e la fine non si sposta;
  - **il cambio:** «Cambia l'abbonamento» (voci, quantità, prezzi, sconto, costo di consegna, fascia
    dello stesso giorno, consegna o ritiro e indirizzo, un messaggio). Con chi ha il conto parte la
    proposta: «{Florería} te propone un cambio» con prima e dopo, «Aceptar cambio» o «No, gracias»;
    vale dalla prima consegna che non ha ancora l'ordine. Con il cliente del banco vale subito, con
    «Sì, ho avvisato il cliente». Il giorno della settimana non si cambia (si termina e se ne crea uno
    nuovo). Un «no» va in «Da gestire»;
  - **i numeri:** Report → «Abbonamenti»: attivi e in pausa, nuovi e finiti per motivo, le consegne
    del periodo (consegnate, annullate, saltate, in pausa), le vendite, i cambi e la stima dei
    prossimi 30 giorni;
  - **chi compra:** «Mi cuenta → Flores cada semana» con la prossima consegna, la pausa e il cambio
    da guardare;
  - **la cronologia del cliente** con inizio, pause, cambi e fine;
  - **PROPOSTO:** la pausa come periodo; il preavviso di 3 giorni per chi compra; una pausa e un
    cambio in attesa alla volta; il giorno fisso; il cambio dalla prima consegna senza ordine; le
    email (a chi compra la pausa e la ripresa della fioreria e la proposta; ai gestori la pausa, la
    ripresa e la risposta di chi compra); la stima dei 30 giorni al prezzo di oggi;
  - **DA VALIDARE:** PROFECO (cambi di prezzo solo accettati, pausa e ripresa); l'aviso (il motivo
    del «no» al cambio).

## PROPOSTO (da confermare)

- In Floral Care i «Servizi» (irrigazione, pulizia delle foglie…) si chiamano «Lavori della visita»,
  per non confonderli con i servizi della vetrina.
- L'ordine dei blocchi qui sopra.
- Richieste e prenotazioni non tengono posti finché il fiorista non accetta.
- Pagine pubbliche indicizzate da Google solo in produzione (staging resta nascosto).

## DA VALIDARE con professionisti

- Termini per i consumatori (PROFECO): cambi, cancellazioni, rimborsi, prova di pagamento, prezzo di
  Floral Care corretto dopo la prima visita.
- Aviso de privacidad: foto della prova di pagamento e delle piante.
- Fatture (CFDI) della fioreria al cliente: fuori da Gardelia per ora.
