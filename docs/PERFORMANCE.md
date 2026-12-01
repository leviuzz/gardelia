# Velocità e accessibilità

Come misuriamo la velocità e l'accessibilità delle pagine principali, e i numeri prima e dopo la
rifinitura generale (ADR-101). L'obiettivo della V1 (`docs/V1_SCOPE.md` §3, n.6): **le pagine
principali sotto i 2 secondi su 4G**.

## Come si misura

- **Lo strumento:** `apps/web/scripts/perf-check.mjs` (a mano, fuori dalla CI). Apre le pagine
  sulla build di produzione (`pnpm build`, poi `next start`) con un telefono emulato da Playwright:
  schermo da 390 px, CPU 4 volte più lenta, niente cache (la prima visita, la peggiore).
- **Le reti:**
  - **4G:** 9 Mbit/s in giù, 1,5 Mbit/s in su, 150 ms di andata e ritorno;
  - **4G lenta** (`PERF_PROFILE=slow4g`, quella di Lighthouse): 1,6 Mbit/s, 750 kbit/s, 150 ms.
- **I numeri:** i byte trasferiti (compressi) per tipo; TTFB (il primo byte); FCP (il primo
  disegno); LCP (il contenuto più grande disegnato); «pronta» (fine del caricamento: script e dati
  arrivati, la pagina risponde ai tocchi). Per i tempi la mediana di 3 aperture.
- **L'accessibilità:** con `--axe`, axe-core sulle stesse pagine: le regole WCAG 2.1 A e AA e le
  buone pratiche (come l'ordine dei titoli), per gravità.
- **Il limite:** in locale il database è sulla stessa macchina, quindi il TTFB è solo la latenza
  emulata (150 ms): su staging si aggiunge il tempo del server (Vercel e Neon). La velocità vera si
  misura su staging, dal telefono (DA VALIDARE).
- **Le pagine:** home, ricerca, accesso, vetrina e un prodotto (chi compra); Home, ordini, un
  ordine, catalogo, clienti e Agenda della fioreria (con la sessione del proprietario della demo).
  La vetrina della demo si pubblica solo per la misura e poi si rimette com'era.

Uso:

```bash
PERF_BASE_URL=http://localhost:3200 PERF_SHOP=las-camelias PERF_STORAGE_STATE=apps/web/e2e/.auth/owner.json node apps/web/scripts/perf-check.mjs --axe
```

## Prima della rifinitura (01/12/2026, commit `ecd96b6`)

### 4G

| Pagina            | Stato | KB totali | HTML | JS  | Dati | Immagini | TTFB s | FCP s | LCP s | Pronta s |
| ----------------- | ----- | --------- | ---- | --- | ---- | -------- | ------ | ----- | ----- | -------- |
| Home (chi compra) | 200   | 397       | 119  | 218 | 3    | 0        | 0.15   | 0.52  | 0.52  | 0.83     |
| Ricerca           | 200   | 364       | 117  | 180 | 9    | 0        | 0.15   | 0.48  | 0.48  | 0.78     |
| Accesso           | 200   | 384       | 117  | 203 | 6    | 0        | 0.15   | 0.50  | 0.50  | 0.78     |
| Vetrina           | 200   | 439       | 124  | 242 | 11   | 4        | 0.15   | 0.52  | 0.52  | 0.91     |
| Prodotto          | 200   | 426       | 120  | 242 | 2    | 4        | 0.15   | 0.47  | 0.47  | 0.88     |
| Fioreria: Home    | 200   | 479       | 128  | 273 | 21   | 0        | 0.15   | 0.55  | 0.55  | 0.94     |
| Ordini            | 200   | 491       | 129  | 273 | 31   | 0        | 0.15   | 0.60  | 0.60  | 0.99     |
| Un ordine         | 200   | 513       | 128  | 307 | 16   | 5        | 0.15   | 0.55  | 0.55  | 1.08     |
| Catalogo          | 200   | 483       | 134  | 277 | 15   | 0        | 0.15   | 0.55  | 0.55  | 0.94     |
| Clienti           | 200   | 479       | 129  | 280 | 13   | 0        | 0.15   | 0.55  | 0.55  | 0.95     |
| Agenda            | 200   | 498       | 137  | 276 | 27   | 0        | 0.15   | 0.60  | 0.60  | 0.96     |

### 4G lenta

| Pagina            | Stato | KB totali | HTML | JS  | Dati | Immagini | TTFB s | FCP s | LCP s | Pronta s |
| ----------------- | ----- | --------- | ---- | --- | ---- | -------- | ------ | ----- | ----- | -------- |
| Home (chi compra) | 200   | 397       | 119  | 218 | 3    | 0        | 0.15   | 0.89  | 0.89  | 2.20     |
| Ricerca           | 200   | 364       | 117  | 180 | 9    | 0        | 0.15   | 0.90  | 0.90  | 2.13     |
| Accesso           | 200   | 384       | 117  | 203 | 6    | 0        | 0.15   | 0.90  | 0.90  | 2.25     |
| Vetrina           | 200   | 439       | 124  | 242 | 11   | 4        | 0.15   | 0.90  | 0.90  | 2.43     |
| Prodotto          | 200   | 426       | 120  | 242 | 2    | 4        | 0.15   | 0.88  | 0.88  | 2.40     |
| Fioreria: Home    | 200   | 479       | 128  | 273 | 21   | 0        | 0.15   | 0.97  | 0.97  | 2.55     |
| Ordini            | 200   | 491       | 129  | 273 | 31   | 0        | 0.15   | 0.97  | 0.97  | 2.57     |
| Un ordine         | 200   | 497       | 128  | 307 | 0    | 5        | 0.15   | 0.95  | 0.95  | 2.71     |
| Catalogo          | 200   | 483       | 134  | 277 | 15   | 0        | 0.15   | 0.94  | 0.94  | 2.71     |
| Clienti           | 200   | 479       | 129  | 280 | 13   | 0        | 0.15   | 0.92  | 0.92  | 2.58     |
| Agenda            | 200   | 498       | 137  | 276 | 27   | 0        | 0.15   | 1.03  | 1.03  | 2.74     |

### Accessibilità (axe)

| Pagina            | Critiche | Serie | Moderate | Minori | Regole (gravità, elementi)                                                                  |
| ----------------- | -------- | ----- | -------- | ------ | ------------------------------------------------------------------------------------------- |
| Home (chi compra) | 0        | 0     | 0        | 0      | —                                                                                           |
| Ricerca           | 0        | 0     | 0        | 0      | —                                                                                           |
| Accesso           | 0        | 0     | 0        | 0      | —                                                                                           |
| Vetrina           | 0        | 0     | 1        | 0      | region (moderate, 1)                                                                        |
| Prodotto          | 0        | 0     | 1        | 0      | region (moderate, 1)                                                                        |
| Fioreria: Home    | 0        | 2     | 2        | 0      | heading-order (moderate, 1), label-content-name-mismatch (serious, 2), region (moderate, 1) |
| Ordini            | 0        | 2     | 1        | 0      | label-content-name-mismatch (serious, 2), region (moderate, 1)                              |
| Un ordine         | 0        | 2     | 2        | 0      | heading-order (moderate, 1), label-content-name-mismatch (serious, 2), region (moderate, 1) |
| Catalogo          | 0        | 2     | 1        | 0      | label-content-name-mismatch (serious, 2), region (moderate, 1)                              |
| Clienti           | 0        | 2     | 1        | 0      | label-content-name-mismatch (serious, 2), region (moderate, 1)                              |
| Agenda            | 0        | 2     | 1        | 0      | label-content-name-mismatch (serious, 2), region (moderate, 1)                              |

### Cosa dicono

- **Su 4G le pagine si disegnano in circa mezzo secondo e sono pronte entro 1,1 s; sulla 4G lenta
  si disegnano in circa 0,9 s ma sono pronte solo dopo 2,1–2,7 s.** Sopra i 2 secondi c'è solo
  «pronta» sulla rete lenta: si gioca sui byte.
- **L'HTML pesa circa 120 KB compressi su ogni pagina, anche la più semplice:** quasi tutto è il
  catalogo dei testi (es-MX 437 KB, 116 KB compressi), che next-intl manda al browser intero perché
  il `NextIntlClientProvider` della radice non sceglie i `messages`.
- **Il JavaScript va da 180 KB (ricerca) a 307 KB (un ordine) compressi.**
- **Accessibilità:** nessuna violazione critica; due serie su tutte le pagine della fioreria
  (`label-content-name-mismatch`: il menu del conto e il cambio di fioreria hanno un nome per i
  lettori di schermo diverso dal testo che si vede); l'ordine dei titoli (h1 poi h3); un pezzo
  della barra in alto fuori dalle zone della pagina (`region`).

## Dopo la rifinitura (01/12/2026, parte «velocità», R3)

Stesso strumento, stesse pagine, stessa macchina.

### 4G

| Pagina            | Stato | KB totali | HTML | JS  | Dati | Immagini | TTFB s | FCP s | LCP s | Pronta s |
| ----------------- | ----- | --------- | ---- | --- | ---- | -------- | ------ | ----- | ----- | -------- |
| Home (chi compra) | 200   | 303       | 18   | 225 | 3    | 0        | 0.15   | 0.51  | 0.51  | 0.83     |
| Ricerca           | 200   | 269       | 15   | 187 | 9    | 0        | 0.15   | 0.48  | 0.48  | 0.77     |
| Accesso           | 200   | 296       | 15   | 216 | 6    | 0        | 0.15   | 0.48  | 0.48  | 0.85     |
| Vetrina           | 200   | 358       | 32   | 251 | 14   | 4        | 0.15   | 0.52  | 0.52  | 0.92     |
| Prodotto          | 200   | 347       | 29   | 251 | 7    | 4        | 0.15   | 0.48  | 0.48  | 0.90     |
| Fioreria: Home    | 200   | 443       | 84   | 281 | 21   | 0        | 0.15   | 0.54  | 0.54  | 1.00     |
| Ordini            | 200   | 454       | 85   | 281 | 31   | 0        | 0.15   | 0.59  | 0.59  | 0.99     |
| Un ordine         | 200   | 475       | 84   | 314 | 16   | 4        | 0.15   | 0.55  | 0.55  | 1.08     |
| Catalogo          | 200   | 447       | 90   | 285 | 15   | 0        | 0.15   | 0.61  | 0.61  | 1.00     |
| Clienti           | 200   | 443       | 85   | 287 | 13   | 0        | 0.15   | 0.55  | 0.55  | 1.00     |
| Agenda            | 200   | 465       | 97   | 283 | 27   | 0        | 0.15   | 0.59  | 0.59  | 1.01     |

### 4G lenta

| Pagina            | Stato | KB totali | HTML | JS  | Dati | Immagini | TTFB s | FCP s | LCP s | Pronta s |
| ----------------- | ----- | --------- | ---- | --- | ---- | -------- | ------ | ----- | ----- | -------- |
| Home (chi compra) | 200   | 303       | 18   | 225 | 3    | 0        | 0.15   | 0.88  | 0.88  | 1.87     |
| Ricerca           | 200   | 269       | 15   | 187 | 9    | 0        | 0.15   | 0.91  | 0.91  | 1.72     |
| Accesso           | 200   | 296       | 15   | 216 | 6    | 0        | 0.15   | 0.91  | 0.91  | 1.89     |
| Vetrina           | 200   | 358       | 32   | 251 | 14   | 4        | 0.15   | 0.80  | 0.80  | 1.99     |
| Prodotto          | 200   | 347       | 29   | 251 | 7    | 4        | 0.15   | 0.84  | 0.84  | 1.97     |
| Fioreria: Home    | 200   | 443       | 84   | 281 | 21   | 0        | 0.15   | 0.97  | 0.97  | 2.31     |
| Ordini            | 200   | 454       | 85   | 281 | 31   | 0        | 0.15   | 0.98  | 0.98  | 2.32     |
| Un ordine         | 200   | 476       | 84   | 314 | 16   | 5        | 0.15   | 0.93  | 0.93  | 2.50     |
| Catalogo          | 200   | 447       | 90   | 285 | 15   | 0        | 0.15   | 0.99  | 0.99  | 2.38     |
| Clienti           | 200   | 443       | 85   | 287 | 13   | 0        | 0.15   | 0.96  | 0.96  | 2.37     |
| Agenda            | 200   | 465       | 97   | 283 | 27   | 0        | 0.15   | 1.04  | 1.04  | 2.41     |

### Accessibilità (axe)

| Pagina            | Critiche | Serie | Moderate | Minori | Regole (gravità, elementi) |
| ----------------- | -------- | ----- | -------- | ------ | -------------------------- |
| Home (chi compra) | 0        | 0     | 0        | 0      | —                          |
| Ricerca           | 0        | 0     | 0        | 0      | —                          |
| Accesso           | 0        | 0     | 0        | 0      | —                          |
| Vetrina           | 0        | 0     | 0        | 0      | —                          |
| Prodotto          | 0        | 0     | 0        | 0      | —                          |
| Fioreria: Home    | 0        | 0     | 0        | 0      | —                          |
| Ordini            | 0        | 0     | 0        | 0      | —                          |
| Un ordine         | 0        | 0     | 0        | 0      | —                          |
| Catalogo          | 0        | 0     | 0        | 0      | —                          |
| Clienti           | 0        | 0     | 0        | 0      | —                          |
| Agenda            | 0        | 0     | 0        | 0      | —                          |

### Cosa è cambiato

- **L'HTML delle pagine di chi compra passa da circa 120 KB a 15–32 KB compressi:** ogni zona
  manda al browser solo i testi dei suoi componenti (`apps/web/src/i18n/client-messages.json`,
  scritto dal codice con `pnpm --filter @floral/web i18n:client`). Le pagine della fioreria
  passano da circa 130 a 84–97 KB: i suoi testi pesano ancora 61 KB compressi.
- **Il totale:** home 397 → 303 KB; vetrina 439 → 358 KB; ordini 491 → 454 KB.
- **Sulla 4G lenta, «pronta»:** chi compra passa da 2,1–2,4 s a 1,7–2,0 s, sotto i 2 secondi; la
  fioreria da 2,6–2,7 s a 2,3–2,5 s.
- **Sulla 4G** quasi niente cambia (era già sotto 1,1 s). Il JavaScript cresce di circa 7 KB: la
  barra di avanzamento e il link «Salta al contenuto».
- **Accessibilità:** nessuna violazione sulle pagine misurate. Prima: due serie su ogni pagina della
  fioreria, l'ordine dei titoli, un pezzo fuori dalle zone della pagina.
- **Foto della vetrina:** la copertina e la foto principale del prodotto si chiedono per prime
  (`fetchpriority="high"`). Niente `srcset`: con due misure (480 e 1600 px) i telefoni con lo
  schermo denso sceglierebbero quasi sempre la grande, mentre oggi la griglia usa la miniatura e il
  prodotto la grande, cioè già le misure giuste.
- **Non si vede in locale:** le letture in parallelo (qui il database risponde in meno di un
  millisecondo) e la rete di Vercel che tiene le foto pubbliche della vetrina per un'ora. Si vedono
  su staging.

### Prossimi passi possibili (fuori da questo blocco)

- **I testi della fioreria per sezione:** oggi ogni pagina riceve interi namespace come `orders`
  (12 KB), `inventory` (6), `catalog` (5). Un elenco per ordini, inventario, catalogo e gli altri
  toglierebbe circa 30–40 KB compressi a ogni pagina.
- **Una misura intermedia delle foto** (circa 960 px) per la griglia e la pagina del prodotto, sui
  telefoni con lo schermo denso.
- **La velocità vera** si misura su staging, dal telefono (DA VALIDARE).
