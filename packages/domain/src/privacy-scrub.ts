/**
 * Pulizia dei dati personali prima di mandare errori a un fornitore esterno (ADR-100): il
 * repository è pubblico e Sentry è un servizio di terzi. Qui solo funzioni pure, usate dal logger del
 * server (core) e dalle pagine nel browser: `scrubText` per una stringa, `scrubEvent` per un evento
 * intero. Si tolgono email, telefoni, IP, token, i valori dei parametri negli indirizzi e i valori
 * delle righe negli errori del database; si tengono gli ID e il «Referencia» (digest).
 */

/**
 * Chiavi dei nostri campi che non escono mai (nemmeno ripulite): segreti, contatti, indirizzi e
 * testi liberi. Si confronta il nome della chiave senza maiuscole; `Id` alla fine la rende un
 * identificativo (che resta).
 */
const DENIED_KEY =
  /pass|secret|token|cookie|authori|session|otp|backup.?code|email|mail|phone|tel[eé]fono|whatsapp|address|direcci|street|calle|colonia|postal|zip|note|nota|comment|message|mensaje|text|html|body|reason|motivo|description|descripci|name|nombre|recipient|destinat|card|tarjeta|clabe|iban|account.?number|^ip$|ip.?address|user.?agent|query|search|headers?$/i;

/**
 * Chiavi vietate anche nelle parti di un evento scritte dall'SDK (sistema, runtime, browser): solo
 * segreti e contatti, così nomi tecnici come `name` o `version` restano.
 */
const SECRET_KEY = /pass|secret|token|cookie|authori|session|otp|email|phone|tel[eé]fono/i;

/** Valori sempre tenuti com'erano: identificativi e riferimenti per il supporto. */
const KEPT_KEY = /(^id$|Id$|^requestId$|^digest$|^route$|^routeType$|^routerKind$|^code$|^status$)/;

export function isIdentifierKey(key: string): boolean {
  return KEPT_KEY.test(key);
}

export function isDeniedKey(key: string): boolean {
  if (isIdentifierKey(key)) return false;
  return DENIED_KEY.test(key);
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
/** Le pagine con un token nel percorso (link pubblici, inviti, disiscrizioni): il token va via. */
const TOKEN_PATH =
  /\/(avisos|cotizacion|invitacion|invite|pedido|recordatorios|unsubscribe|visita)\/(?!\[)[^/?#\s]+/gi;
const SENSITIVE_QUERY =
  /([?&;](?:token|code|secret|key|signature|sig|password|pass|email|phone|telefono|session|state|otp|q|query|search|input|address|direccion|name|nombre|location|latlng|lat|lng)=)[^&#\s]*/gi;
const IPV4 = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g;
const IPV6 = /\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b/gi;
/** Una sequenza che sembra un telefono: + facoltativo, cifre e separatori, 10–15 cifre in tutto. */
const PHONE_CANDIDATE = /(?<![\w.-])\+?\d[\d ().-]{8,22}\d(?![\w.-])/g;
const ISO_DATE_START = /^\d{4}-\d{2}-\d{2}/;
/**
 * Gli errori di Prisma e di Postgres possono riportare i valori delle righe (nomi compresi): si
 * tengono il tipo d'errore e le colonne, mai i valori.
 */
const PRISMA_INVOCATION = /(Invalid `[^`\n]{1,120}` invocation)[\s\S]*/g;
const PG_FAILING_ROW = /Failing row contains \([\s\S]*?\)(?=\.?\s*$|\.\s)/g;
const PG_KEY_VALUES = /(Key \([^)]{1,300}\))=\([^)]{0,300}\)/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Pezzi opachi lunghi (token firmati, chiavi): lettere e cifre senza spazi. */
const OPAQUE = /[A-Za-z0-9_-]{20,}/g;

function looksLikeToken(value: string): boolean {
  if (UUID.test(value)) return false;
  const hasDigit = /\d/.test(value);
  const hasUpper = /[A-Z]/.test(value);
  const hasLower = /[a-z]/.test(value);
  // Base64url e simili: maiuscole, minuscole e cifre insieme (gli slug e gli UUID sono minuscoli).
  if (hasDigit && hasUpper && hasLower) return true;
  // Esadecimale lungo (chiavi, firme): almeno 32 caratteri, non un UUID.
  return value.length >= 32 && /^[0-9a-f]+$/i.test(value) && hasDigit;
}

/**
 * Toglie da una stringa i dati personali e i segreti: email, telefoni, IP, i token nei percorsi dei
 * link pubblici, i valori dei parametri sensibili negli indirizzi (token, code, email…) e i pezzi
 * opachi lunghi che sembrano token. Gli UUID restano. Idempotente: ripulire due volte dà lo stesso
 * risultato.
 */
export function scrubText(value: string): string {
  return value
    .replace(PRISMA_INVOCATION, '$1 [dettagli tolti]')
    .replace(PG_FAILING_ROW, 'Failing row contains ([…])')
    .replace(PG_KEY_VALUES, '$1=([…])')
    .replace(EMAIL, '[email]')
    .replace(TOKEN_PATH, '/$1/[token]')
    .replace(SENSITIVE_QUERY, '$1[redacted]')
    .replace(IPV4, '[ip]')
    .replace(IPV6, '[ip]')
    .replace(PHONE_CANDIDATE, (match) => {
      // Una data con l'ora («2026-12-01 10:00») non è un telefono.
      if (ISO_DATE_START.test(match)) return match;
      const digits = match.replace(/\D/g, '').length;
      return digits >= 10 && digits <= 15 ? '[phone]' : match;
    })
    .replace(OPAQUE, (match) => (looksLikeToken(match) ? '[token]' : match));
}

/** Chiavi di un evento di Sentry tenute come sono: riferimenti, codice e posizioni nel codice. */
const EVENT_KEPT_KEYS = new Set([
  'event_id',
  'trace_id',
  'span_id',
  'parent_span_id',
  'release',
  'environment',
  'platform',
  'level',
  'logger',
  'type',
  'mechanism',
  'handled',
  'synthetic',
  'module',
  'function',
  'lineno',
  'colno',
  'in_app',
  'timestamp',
  'start_timestamp',
  'sdk',
  'version',
  'integrations',
  'packages',
  'fingerprint',
  'category',
  'requestId',
  'digest',
  'route',
  'routeType',
  'routerKind',
]);

/** Pezzi di una richiesta che non si mandano mai: cookie, intestazioni, corpo, query, ambiente. */
const REQUEST_DROPPED_KEYS = new Set(['cookies', 'headers', 'data', 'query_string', 'env']);

/** Le parti di un evento scritte da noi o dalla richiesta: qui valgono tutte le chiavi vietate. */
const STRICT_SECTIONS = new Set(['extra', 'tags', 'data', 'request']);

const MAX_DEPTH = 12;

/** Chiavi che contengono un indirizzo o un percorso: senza query, poi ripulite. */
const URL_KEYS = new Set(['url', 'from', 'to', 'filename', 'abs_path']);

/** Un indirizzo senza query né frammento: `?…` al posto dei parametri, se c'erano. */
function withoutQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : `${url.slice(0, cut)}?…`;
}

function scrubValue(
  value: unknown,
  key: string | null,
  strict: boolean,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (typeof value === 'string') {
    if (key !== null && (EVENT_KEPT_KEYS.has(key) || isIdentifierKey(key))) return value;
    // Negli indirizzi (richiesta, chiamate in uscita, navigazione, file dello stack: nel browser
    // uno script della pagina ha come file l'indirizzo della pagina) la query non esce mai.
    if (URL_KEYS.has(key ?? '')) return scrubText(withoutQuery(value));
    return scrubText(value);
  }
  if (typeof value !== 'object' || value === null) return value;
  if (depth >= MAX_DEPTH || seen.has(value)) return '[…]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => scrubValue(item, key, strict, depth + 1, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'request' && REQUEST_DROPPED_KEYS.has(childKey)) continue;
    if (key === 'user') {
      // Della persona si tiene solo l'ID: mai email, nome, IP.
      if (childKey === 'id' && (typeof child === 'string' || typeof child === 'number')) {
        out.id = child;
      }
      continue;
    }
    const childStrict = strict || STRICT_SECTIONS.has(childKey);
    const denied =
      !EVENT_KEPT_KEYS.has(childKey) &&
      !isIdentifierKey(childKey) &&
      !STRICT_SECTIONS.has(childKey) &&
      (strict ? DENIED_KEY.test(childKey) : SECRET_KEY.test(childKey));
    // `message` dell'evento e `value` delle eccezioni si ripuliscono, non si tolgono.
    if (denied && childKey !== 'message') {
      out[childKey] = '[redacted]';
      continue;
    }
    out[childKey] = scrubValue(child, childKey, childStrict, depth + 1, seen);
  }
  return out;
}

/**
 * Ripulisce un evento intero (o una traccia di navigazione) prima dell'invio: tutte le stringhe
 * passano da `scrubText`, le chiavi vietate diventano `[redacted]`, della richiesta restano metodo
 * e indirizzo ripulito, della persona solo l'ID. I riferimenti (ID dell'evento, `digest`, ID della
 * richiesta) e le posizioni nel codice restano com'erano.
 */
export function scrubEvent<T>(event: T): T {
  return scrubValue(event, null, false, 0, new WeakSet()) as T;
}
