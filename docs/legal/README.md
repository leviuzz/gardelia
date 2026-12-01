# Documenti legali — bozze da revisionare

**Stato: BOZZE (22/11/2026, compradores 23/11/2026), scritte su richiesta del founder (O-07). Non
pubblicare in produzione senza la revisione di un avvocato messicano.** Dal blocco C5 (ADR-068)
l'app le mostra alle pagine `/privacidad`, `/terminos` e `/terminos/compradores` **così come sono,
con il riquadro "BORRADOR"**, perché il founder e l'avvocato le vedano nel loro contesto su staging.
La registrazione e l'invio di un ordine online rimandano a queste pagine.

| File                                                       | Cosa contiene                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [`aviso-de-privacidad.md`](./aviso-de-privacidad.md)       | Aviso de privacidad integral per gli utenti di Gardelia                        |
| [`terminos-y-condiciones.md`](./terminos-y-condiciones.md) | Termini del servizio, con la clausola sul trattamento per conto delle fiorerie |
| [`terminos-compradores.md`](./terminos-compradores.md)     | Termini per chi compra dalle tiendas en línea (marketplace, D-26)              |

**Come si aggiorna un testo:** si modifica il file `.md` qui, poi
`pnpm --filter @floral/web legal:sync` lo porta nell'app (`apps/web/src/content/legal.generated.ts`);
il test `apps/web/test/legal-content.test.ts` fallisce se ci si dimentica. Quando un testo diventa
definitivo si toglie il riquadro "BORRADOR" e si aggiorna `LEGAL_VERSION` (`packages/domain/src/legal.ts`),
che si registra con ogni ordine online.

## Come sono state scritte

- Struttura secondo la nuova **Ley Federal de Protección de Datos Personales en Posesión de los
  Particulares** (DOF 20/03/2025, in vigore dal 21/03/2025), che ha sostituito la legge del 2010;
  l'autorità competente è ora la **Secretaría Anticorrupción y Buen Gobierno** (al posto
  dell'INAI). Fonti secondarie consultate: analisi di EY, Hogan Lovells, Garrigues, IDC Online.
- Descrivono **solo ciò che l'app fa davvero oggi** (dati, fornitori, cookie, IA). Ogni nuova
  funzione che tocca dati personali va riportata qui.
- Nessuna scadenza o regola legale è stata inventata: dove serve un dato di legge c'è un
  segnaposto `[... — validar]`.

## Domande per l'avvocato

1. **Intestatario** (O-02, rinviato): ragione sociale, domicilio e RFC del responsabile.
2. **Ruoli:** confermare Gardelia responsabile per gli utenti e incaricato (_encargado_) per i
   clienti delle fiorerie, e se serve un contratto di incarico separato oltre alla sezione 7 dei
   termini.
3. **Trasferimenti e rimessioni internazionali** (dati negli Stati Uniti; fornitori in tabella):
   cosa deve dire l'aviso con la legge 2025.
4. **Finalità aggiuntive** (marketing, sondaggi): meccanismo di rifiuto sufficiente o serve una
   casella in registrazione.
5. **Termini per i diritti ARCO** e per la notifica di violazioni alla fioreria.
6. **Conservazione** dopo la chiusura dell'account e obblighi fiscali e contabili.
7. **IA:** fotografie caricate dalle fiorerie e inviate a fal.ai e ai modelli che usa (Google,
   Anthropic); verificare i loro termini su addestramento e conservazione.
8. **Responsabilità** e limiti nei servizi fra imprese; legge applicabile e foro.
9. **Cookie:** oggi solo tecnici; confermare che non serva un banner.
10. **Prezzi, prova, rimborsi, fatture (CFDI):** sezione 3 dei termini, con il contador.
11. **Email promozionali delle fiorerie ai loro clienti** (ADR-047: sconto per le date speciali,
    solo con consenso, link di disiscrizione): cosa deve contenere il messaggio, se serve
    consultare registri di esclusione e se il consenso registrato dal fiorista nell'app basta.
12. **Chi compra (marketplace, `terminos-compradores.md`):** come descrivere Gardelia come
    piattaforma che mette in contatto (la vendita è fra cliente e fioreria, pagamento diretto) e
    quali obblighi della Ley Federal de Protección al Consumidor ricadono su Gardelia e quali sulla
    fioreria: informazioni prima dell'acquisto, prezzi con o senza IVA, cancellazioni, rimborsi,
    sostituzione dei fiori, reclami e PROFECO. Dal 26/11 (M3-2, ADR-088): prima di accettare la
    fioreria può proporre cambi (prodotti, quantità, costo, giorno, fascia) che chi compra conferma
    o rifiuta nel conto; senza risposta l'ordine si annulla dopo 3 giorni dalla proposta; le
    sostituzioni si concordano con una domanda «Sí / No» nei messaggi. Basta come consenso alla
    modifica del contratto, e cosa deve dire l'email della proposta? Dal 28/11 (M3-3): chi compra
    carica una foto del comprobante del pagamento (può mostrare dati bancari), che vedono solo
    proprietario e gerente e si cancella 30 giorni dopo la chiusura dell'ordine; la fioreria lo
    conferma (diventa un pagamento registrato, con un'email che dice di non essere un comprobante
    fiscal) o lo rifiuta con un motivo; un ordine annullato si rimborsa fino al pagato, con
    un'email. I dati per pagare della fioreria si mostrano solo dopo l'accettazione. Va bene come
    finalità e conservazione della foto, e cosa deve dire l'email del rimborso (tempi, PROFECO)?
    Dal 30/11 (M4-1, ADR-093): il tempo per accettare lo sceglie la fioreria (da 1 a 3 giorni, prima
    3 fissi), sempre entro il giorno scelto, e chi compra lo legge nel modulo, nella pagina
    dell'ordine e nelle email; giorni chiusi, chiusure per data (ferie, festivi), fasce per giorno,
    ora limite per gli ordini del giorno stesso e «solo consegna» o «solo ritiro» li decide la
    fioreria, e chi compra li vede nel calendario prima di scegliere. Basta dire nei termini che il
    tempo lo sceglie la fioreria, senza un numero fisso? Dal 30/11 (M4-2, ADR-093): la fioreria
    decide anche quanti ordini prende per giorno e per fascia (un giorno o una fascia pieni non si
    scelgono online; chi compra non vede quanti posti restano) e consegna solo dentro la sua zona
    (l'ultima fascia di costo o il raggio): fuori zona chi compra può ritirare in negozio. Basta la
    frase in §3, senza un tema nuovo per PROFECO?
13. **Accettazione:** oggi un avviso con i link ("Al crear tu cuenta aceptas…", "Al enviar el
    pedido aceptas…") e la versione dei testi registrata con ogni ordine online. Basta, o servono
    caselle da spuntare o una prova diversa?
14. **Ruoli sui dati di un ordine online:** Gardelia responsabile del conto cliente, la fioreria dei
    dati dell'ordine e della scheda nel suo CRM. Confermare e dire cosa va scritto nel contratto
    con la fioreria.
15. **Dati di chi riceve i fiori** (terza persona: nome, telefono, indirizzo): basta l'avviso a chi
    compra di condividerli solo col suo permesso?
16. **Cookie dell'attribuzione** (`gardelia_found`, 30 giorni, solo gli slug delle tiendas aperte
    dalla ricerca): tecnica o serve il consenso?
17. **Cancellazione del conto cliente:** oggi immediata (conto, telefono, indirizzi; gli ordini
    restano alle fiorerie senza il collegamento; nel registro di sicurezza resta solo l'ID).
    Serve conservare qualcosa (prova dell'accettazione, reclami aperti) e per quanto?
18. **Eliminazione di una fioreria (ADR-074):** il titolare la elimina dalle impostazioni; sparisce
    subito e dopo 30 giorni si cancellano tutti i suoi dati (clienti, ordini, pagamenti registrati,
    foto). Gardelia deve conservare qualcosa per obblighi fiscali o reclami? E la fioreria va avvisata
    di scaricare prima i suoi dati (esportazione ancora da fare)?
19. **"Mi Floral Care" (ADR-084, bozza nell'aviso del 25/11/2026):** la fioreria invita per email
    una persona a vedere il servizio di cura delle piante di un suo cliente (visite, resoconti con
    foto, piante e, se la fioreria lo sceglie, prezzi e cargos); la persona può cambiare la data di
    una visita. Confermare i ruoli: la fioreria responsabile dei dati del servizio, Gardelia del
    conto e dell'accesso. La persona invitata può essere diversa dal cliente (per esempio una
    recepcionista): basta che sia la fioreria a decidere chi invitare, o serve il consenso del
    cliente? L'accesso si chiude 30 giorni dopo la fine del contratto, come le foto. Dal 25/11 (5b)
    la persona scrive messaggi con una foto alla fioreria: restano alla fioreria anche se la persona
    elimina il conto (senza il suo nome), le foto si cancellano con quelle del servizio; l'avviso
    per email non contiene il testo. Va bene che i messaggi restino alla fioreria come parte del
    servizio, o la persona deve poterli far cancellare?
20. **Asistente de plantas per i clienti (ADR-085, blocco 6b, bozze del 25/11/2026):** la fioreria
    compra crediti da Gardelia e li dà ai suoi clienti, che li usano in "Mi Floral Care" (foto e
    domande ad Anthropic, Stati Uniti, come fornitore; mai nomi né contatti). La fioreria vede
    quante consultas, non le domande, salvo quelle che il cliente le manda. Domande: chi è
    responsabile delle foto e delle domande del cliente (la fioreria, come per i messaggi, o
    Gardelia)? La vendita dei crediti alla fioreria (prezzo, IVA, CFDI, rimborsi) con il contador;
    la rivendita al cliente è della fioreria: basta dirlo nei termini? Le domande restano alla
    fioreria anche se la persona elimina il conto (senza il suo nome), come i messaggi.

- **Assistente con il prezzo al mese della fioreria (M6-3a, ADR-085, bozze del 29/11/2026):** la
  fioreria offre l'Asistente de plantas con un numero di domande al mese e un canone deciso da lei,
  che va come riga a parte nell'addebito del servizio (pagato alla fioreria, D-26); le domande del
  mese escono dai crediti della fioreria e, se non bastano, quel mese non arrivano e non si
  pagano; le domande non usate tornano alla fioreria a fine contratto, senza rimborso. Domande:
  basta dirlo nei termini per chi compra (§7 bis) e in quelli per la fioreria (PROFECO)? Il canone
  deciso dalla fioreria e la sua ricevuta (CFDI) restano della fioreria: va scritto così? IVA della
  rivendita delle domande con il contador della fioreria. Con M6-3b il cliente chiede anche un
  pacchetto di domande (prezzo della fioreria) dopo aver letto che non si rimborsa a fine
  contratto: basta l'avviso nell'app prima di chiedere, e l'approvazione della fioreria?

- **Tamaños, colori e confezione nel carrello (M2, ADR-091, bozze del 29/11/2026):** il cookie
  del carrello di una fioreria tiene anche il tamaño, i colori scelti e la confezione «Ármalo en
  ramo» con il colore della carta (solo chiavi, mai prezzi né dati personali): basta l'aviso §7, come
  cookie tecnica? Il prezzo della confezione lo decide la fioreria e chi compra lo vede prima di
  inviare; se la fioreria lo cambia prima dell'invio, l'ordine non parte (termini §5.4): basta così
  per PROFECO? Un colore scelto che finisce segue la domanda «Sí / No» (termini §5.3).

- **«Diseña tu ramo» (M9-1, ADR-092, bozze del 29/11/2026):** chi compra compone il suo ramo con gli
  articoli che la fioreria offre; il disegno resta in un cookie della fioreria per 30 giorni (solo
  chiavi, mai prezzi né dati personali) e il boceto si salva con l'ordine. Domande: basta l'aviso §7,
  come cookie tecnica? Il ramo fatto su misura (termini §5.5): prezzo deciso dalla fioreria e visto
  prima di inviare, il boceto come guida e non come foto del ramo, l'invio che si ferma se cambia
  un prezzo; i cambi e gli annullamenti di un ramo su misura (PROFECO) hanno bisogno di regole
  diverse dagli altri prodotti?

- **Prezzo nuovo in Mi Floral Care (M6-2a, ADR-090, bozze del 29/11/2026):** dopo la prima visita
  la fioreria propone il prezzo nuovo e la persona che vede i prezzi lo accetta o dice no nell'app,
  con un motivo facoltativo; accettato vale dal mese dopo. Basta l'accettazione nell'app per il
  cambio di prezzo di un servizio continuativo (PROFECO)? Il motivo del «no» si conserva con la
  risposta e va in «Descargar mis datos».

- **Clienti che tornano (M8-1, ADR-094, bozze del 30/11/2026):** chi compra accetta le promozioni
  di una fioreria con una casella spenta (nell'ordine, nelle richieste, nella prenotazione); Gardelia
  raccoglie il consenso per conto della fioreria e lo conserva con la data, da dove e la versione del
  testo; si revoca dall'email o da «Mi cuenta». Domande: il consenso raccolto da Gardelia per conto
  della fioreria (termini per le fiorerie §7) e il testo della casella bastano per la LFPDPPP? Il
  promemoria delle date speciali lo manda Gardelia a chi compra: è una finalità necessaria o in più
  (aviso §4)? La data condivisa con la fioreria (tipo, di chi, giorno) diventa della fioreria e resta
  anche se chi compra la cancella o cancella il conto: va bene così, detto nell'aviso §5? I codici
  delle promo usati online (termini §4.6): condizioni dette prima di ordinare, uno per ordine, solo
  sui prodotti, valido fino al giorno della data; basta per PROFECO? Sconto e IVA con il contador.
- **Opinioni (M8-2, ADR-094, bozze del 30/11/2026):** chi ha ricevuto o ritirato un ordine online
  scrive un'opinione entro 30 giorni (stelle e un commento facoltativo); si vede nella tienda con il
  nome e l'iniziale del cognome, con la risposta pubblica della fioreria; la fioreria la segnala e
  Gardelia decide se nasconderla; il giorno dopo la consegna un'email la chiede (termini per chi
  compra §6 quater, termini per le fiorerie §5 bis, aviso §3, §4.8, §5, §8). Domande: pubblicare
  nome e iniziale basta per la LFPDPPP, o serve un consenso esplicito? Le regole delle opinioni, la
  moderazione di Gardelia e il divieto per la fioreria di scriversi opinioni o pagarle sono a posto
  per PROFECO (publicidad engañosa)? L'email «¿Cómo te fue?» è una finalità necessaria o in più?
  Le opinioni restano con «Cliente» dopo l'eliminazione del conto: va bene? Un'opinione nascosta da
  Gardelia non si cancella da sé (così non si ripubblica uguale): basta la richiesta ARCO, o chi
  l'ha scritta deve poterla cancellare comunque? Il nome pubblico è il primo nome e l'iniziale
  dell'ultima parola del nome (sempre un cognome, a volte il materno: «Lucía Pérez López» → «Lucía
  L.»), mostrato prima di pubblicare: va bene così?

- **Fiori ogni settimana (M7-1, ADR-095, bozze del 30/11/2026):** il preventivo con il piano della
  settimana vale per una consegna e si ripete; accettato nasce l'abbonamento, l'ordine di ogni
  settimana nasce da solo 2 giorni prima e si paga come un ordine, senza anticipi né rinnovo tacito;
  chi compra salta o rimette una consegna fino a 3 giorni prima e annulla quando vuole, senza costi;
  un giorno chiuso fa saltare la settimana con l'avviso (termini per chi compra §6 bis, aviso §3).
  Domande: cosa va detto prima di «Aceptar cotización» (prezzo a consegna, durata, come si annulla)
  per PROFECO? L'annullamento dal conto basta («cancelación tan fácil como la contratación»)? L'ordine
  già nato che resta dopo l'annullamento va bene? Indirizzo e chi riceve tenuti per la durata
  dell'abbonamento: detto bene nell'aviso? Con il contador: CFDI per consegna o al mese, IVA dei fiori
  e della consegna, la fee D-24 su ogni consegna.

- **Pausa e cambi dell'abbonamento (M7-2, ADR-095, bozze del 30/11/2026):** chi compra mette in
  pausa e riprende dal conto (fino a 3 giorni prima); la fioreria propone un cambio (voci, prezzo,
  orario dello stesso giorno, consegna o ritiro, indirizzo) che vale solo con il sì di chi compra,
  dalla prima consegna senza ordine; il «no» può avere un motivo che legge solo la fioreria; con un
  cliente del banco il cambio vale subito, con «Sì, ho avvisato il cliente» (termini per chi compra
  §6 bis, aviso §3). Domande: cosa va detto nella proposta di un prezzo nuovo per PROFECO (basta
  prima e dopo, da quando vale, e che senza risposta resta tutto com'è)? La pausa senza limite di
  durata e la fine che non si sposta vanno bene? Il motivo del «no» scritto da chi compra e tenuto
  dalla fioreria: detto bene nell'aviso? Per un cliente del banco basta che la fioreria dica di
  averlo avvisato?

- **Pannello della piattaforma (ADR-099, 01/12/2026):** Gardelia legge i dati delle fiorerie dal
  pannello (scheda della fioreria con la squadra e le email, persone, opinioni segnalate) e ogni
  apertura di una scheda va nel registro; può sospendere una fioreria (per abusi gravi: squadra
  fuori, vetrina e pagine degli ordini di chi compra nascoste, email ai titolari senza il motivo) o
  una persona (non entra più, nessuna email); il registro tiene chi, quando, l'IP e una nota della
  piattaforma senza dati personali. Domande: l'accesso del supporto ai dati delle fiorerie è detto
  bene nei termini per le fiorerie (§7) e nell'aviso? Per la sospensione servono un preavviso e il
  motivo scritto al titolare (termini §4 e §11.3), o basta l'email senza il motivo? Chi ha un ordine
  aperto con una fioreria sospesa non vede più la pagina dell'ordine: cosa va detto o garantito per
  PROFECO (rimborsi, contatto)? Per quanto si possono tenere l'IP e le note del registro?

- **Affidabilità: errori su Sentry e backup (ADR-100, 01/12/2026):** gli errori dell'app vanno a
  Sentry (Functional Software, Inc., Stati Uniti) per la diagnosi, dopo aver tolto email, telefoni,
  token, testi scritti dalle persone e indirizzi IP; ogni notte una copia cifrata del database va in
  un archivio R2 separato e si cancella dopo 30 giorni, quindi un dato cancellato nell'app può
  restare in quelle copie fino a 30 giorni. Domande: Sentry va fra i destinatari dell'aviso come
  encargado, e come si informa il trasferimento negli Stati Uniti? I 30 giorni dei backup dopo una
  cancellazione o l'eliminazione del conto vanno bene per la LFPDPPP (diritto di cancellazione), e
  come si dice nell'aviso e nei termini per le fiorerie?

## Prima del lancio (V1, `docs/V1_SCOPE.md` §2.15)

- Revisione dell'avvocato e testi definitivi (senza riquadro "BORRADOR") sulle pagine già pronte.
- Caselle di consenso in registrazione o nel pedido, se l'avvocato le richiede.
- Esportazione e cancellazione dei dati per le fiorerie: fatte ("Datos de tu florería" ed "Eliminar
  florería" in Ajustes, ADR-079 e ADR-074); per chi compra ci sono "Descargar mis datos" ed "Eliminar
  mi cuenta" in "Mi cuenta" (ADR-068).
