import { describe, expect, it } from 'vitest';
import { scrubEvent, scrubText } from '../src/index';

/**
 * Pulizia dei dati personali prima di mandare errori a Sentry (ADR-100): email, telefoni, token,
 * cookie, IP, testi e valori delle righe non escono mai; gli ID e il «Referencia» (digest) restano.
 */

const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('scrubText', () => {
  it('toglie email, telefoni e IP', () => {
    expect(scrubText('scrivi a lucia.lopez+flores@example.com.mx subito')).toBe(
      'scrivi a [email] subito',
    );
    expect(scrubText('tel +52 55 1234 5678, casa 5512345678')).toBe('tel [phone], casa [phone]');
    expect(scrubText('US +1 (415) 555-0100')).toBe('US [phone]');
    expect(scrubText('da 192.168.1.20 alle 10')).toBe('da [ip] alle 10');
  });

  it('lascia numeri corti, importi, UUID e slug', () => {
    expect(scrubText('ordine PED-0012 da 125000 centesimi, 3 righe')).toBe(
      'ordine PED-0012 da 125000 centesimi, 3 righe',
    );
    expect(scrubText(`tenant ${uuid}`)).toBe(`tenant ${uuid}`);
    expect(scrubText('/f/floreria-las-camelias-de-coyoacan')).toBe(
      '/f/floreria-las-camelias-de-coyoacan',
    );
  });

  it('toglie i token dei link pubblici, dei parametri e quelli opachi', () => {
    expect(scrubText('https://app.example/pedido/AbC123xyzTOKEN456def')).toBe(
      'https://app.example/pedido/[token]',
    );
    expect(scrubText('GET /invite/q1w2e3r4?next=/app')).toBe('GET /invite/[token]?next=/app');
    // Il percorso della route (con le parentesi) resta: è quello che logghiamo apposta.
    expect(scrubText('route /cotizacion/[token]')).toBe('route /cotizacion/[token]');
    expect(scrubText(`/cuenta/pedidos/${uuid}`)).toBe(`/cuenta/pedidos/${uuid}`);
    expect(scrubText('/reset-password?token=abc&next=/app')).toBe(
      '/reset-password?token=[redacted]&next=/app',
    );
    expect(scrubText('Bearer sk_live_51HxAbCdEf0123456789xyz')).toBe('Bearer [token]');
    expect(
      scrubText('firma 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'),
    ).toBe('firma [token]');
  });

  it('degli errori del database tiene il tipo e le colonne, mai i valori', () => {
    expect(
      scrubText(
        'new row for relation "Customer" violates check constraint "Customer_name_check". Failing row contains (c-1, t-1, Lucía López, null).',
      ),
    ).toBe(
      'new row for relation "Customer" violates check constraint "Customer_name_check". Failing row contains ([…]).',
    );
    expect(scrubText('Key ("tenantId", "displayName")=(t-1, Lucía López) already exists.')).toBe(
      'Key ("tenantId", "displayName")=([…]) already exists.',
    );
    expect(
      scrubText(
        "Invalid `prisma.customer.findMany()` invocation:\n\n{ where: { displayName: { contains: 'Lucía' } } }",
      ),
    ).toBe('Invalid `prisma.customer.findMany()` invocation [dettagli tolti]');
  });

  it("una data con l'ora non è un telefono", () => {
    expect(scrubText('consegna 2026-12-01 10:00')).toBe('consegna 2026-12-01 10:00');
  });

  it('nei parametri degli indirizzi non escono ricerche, indirizzi né nomi', () => {
    expect(scrubText('/api/places?input=Calle%201%20Coyoac%C3%A1n&lang=es')).toBe(
      '/api/places?input=[redacted]&lang=es',
    );
    expect(scrubText('/app/x/customers?q=Luc%C3%ADa&page=2')).toBe(
      '/app/x/customers?q=[redacted]&page=2',
    );
  });

  it('ripulire due volte dà lo stesso risultato', () => {
    const once = scrubText('a@b.co /pedido/AbC123xyzTOKEN456 +52 55 1234 5678 ?code=1');
    expect(scrubText(once)).toBe(once);
  });
});

describe('scrubEvent', () => {
  it('ripulisce un evento di Sentry e tiene quello che serve al supporto', () => {
    const event = {
      event_id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
      level: 'error',
      message: 'falló para lucia@example.com',
      exception: {
        values: [
          {
            type: 'Error',
            value: 'Key (email)=(lucia@example.com) already exists',
            mechanism: { type: 'onRequestError', handled: false },
            stacktrace: {
              frames: [
                { filename: '/var/task/.next/server/app/page.js', function: 'handler', lineno: 10 },
              ],
            },
          },
        ],
      },
      request: {
        method: 'POST',
        url: 'https://staging.example/invite/AbCdEf1234567890XyZ',
        headers: { cookie: 'session=1' },
        cookies: { session: '1' },
        data: 'email=lucia@example.com',
        query_string: 'token=1',
      },
      user: { id: 'u-1', email: 'lucia@example.com', ip_address: '1.2.3.4', username: 'lucia' },
      tags: { requestId: 'req-1', digest: '1503426011', customerName: 'Lucía' },
      extra: { tenantId: uuid, note: 'llamar a Lucía', phone: '+52 55 1234 5678' },
      contexts: { runtime: { name: 'node', version: 'v22.11.0' }, os: { name: 'Linux' } },
      breadcrumbs: [
        { category: 'fetch', data: { url: 'https://api.example/x?email=a@b.co', method: 'GET' } },
      ],
      sdk: { name: 'sentry.javascript.nextjs', version: '11.21.0' },
    };
    expect(scrubEvent(event)).toEqual({
      event_id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
      level: 'error',
      message: 'falló para [email]',
      exception: {
        values: [
          {
            type: 'Error',
            value: 'Key (email)=([…]) already exists',
            mechanism: { type: 'onRequestError', handled: false },
            stacktrace: {
              frames: [
                { filename: '/var/task/.next/server/app/page.js', function: 'handler', lineno: 10 },
              ],
            },
          },
        ],
      },
      request: { method: 'POST', url: 'https://staging.example/invite/[token]' },
      user: { id: 'u-1' },
      tags: { requestId: 'req-1', digest: '1503426011', customerName: '[redacted]' },
      extra: { tenantId: uuid, note: '[redacted]', phone: '[redacted]' },
      contexts: { runtime: { name: 'node', version: 'v22.11.0' }, os: { name: 'Linux' } },
      breadcrumbs: [
        {
          category: 'fetch',
          data: { url: 'https://api.example/x?…', method: 'GET' },
        },
      ],
      sdk: { name: 'sentry.javascript.nextjs', version: '11.21.0' },
    });
  });

  it('le righe di codice dello stack e i nomi dei file si ripuliscono come il resto', () => {
    expect(
      scrubEvent({
        exception: {
          values: [
            {
              value: 'boom',
              stacktrace: {
                frames: [
                  {
                    filename: 'https://staging.example/pedido/AbC123xyzTOKEN456def?x=1',
                    abs_path: 'https://staging.example/pedido/AbC123xyzTOKEN456def',
                    function: 'render',
                    lineno: 3,
                    pre_context: ["const to = 'lucia@example.com';"],
                    context_line: "  throw new Error('tel +52 55 1234 5678');",
                    post_context: ['}'],
                  },
                ],
              },
            },
          ],
        },
      }),
    ).toEqual({
      exception: {
        values: [
          {
            value: 'boom',
            stacktrace: {
              frames: [
                {
                  filename: 'https://staging.example/pedido/[token]?…',
                  abs_path: 'https://staging.example/pedido/[token]',
                  function: 'render',
                  lineno: 3,
                  pre_context: ["const to = '[email]';"],
                  context_line: "  throw new Error('tel [phone]');",
                  post_context: ['}'],
                },
              ],
            },
          },
        ],
      },
    });
  });

  it('negli indirizzi dell’evento la query non esce mai', () => {
    expect(
      scrubEvent({
        request: { url: 'https://staging.example/app/x/customers?q=Luc%C3%ADa#top' },
        breadcrumbs: [
          { category: 'navigation', data: { from: '/buscar?ciudad=Puebla', to: '/f/flores-luna' } },
        ],
      }),
    ).toEqual({
      request: { url: 'https://staging.example/app/x/customers?…' },
      breadcrumbs: [{ category: 'navigation', data: { from: '/buscar?…', to: '/f/flores-luna' } }],
    });
  });

  it('non cambia l’evento originale e regge i cicli', () => {
    const extra: Record<string, unknown> = { tenantId: uuid };
    extra.self = extra;
    const event = { message: 'a@b.co', extra };
    const scrubbed = scrubEvent(event);
    expect(event.message).toBe('a@b.co');
    expect(scrubbed.message).toBe('[email]');
    expect((scrubbed.extra as Record<string, unknown>).self).toBe('[…]');
  });
});

describe('i casi trovati nella revisione del blocco (ADR-100)', () => {
  it('telefoni a fine frase, vicino ad altri numeri o a una data', () => {
    expect(scrubText('Llamar al 5512345678.')).toBe('Llamar al [phone].');
    expect(scrubText('Tel: +52 55 1234 5678. Gracias')).toBe('Tel: [phone]. Gracias');
    expect(scrubText('pedido 1234567 5512345678')).toBe('pedido 1234567 [phone]');
    expect(scrubText('2026-12-01 5512345678')).toBe('2026-12-01 [phone]');
    expect(scrubText('+1 (415) 555-0100')).toBe('[phone]');
    // Date, orari, numeri dei documenti e numeri corti restano.
    expect(scrubText('2026-12-01 10:00:00 e 2026-12-01T10:00:00.000Z')).toBe(
      '2026-12-01 10:00:00 e 2026-12-01T10:00:00.000Z',
    );
    expect(scrubText('COT-0012 PED-0042 orden 12345 a $1,234.56')).toBe(
      'COT-0012 PED-0042 orden 12345 a $1,234.56',
    );
  });

  it('i valori delle righe di Postgres, anche con parentesi e colonne con funzioni', () => {
    expect(scrubText('Failing row contains (a, Lucía López, x) and more')).toBe(
      'Failing row contains ([…])',
    );
    expect(scrubText('Key (name)=(Lucía (Lu) López) already exists.')).toBe(
      'Key (name)=([…]) already exists.',
    );
    expect(scrubText('Key (lower(email))=(lucia@example.com) already exists.')).toBe(
      'Key (lower(email))=([…]) already exists.',
    );
    expect(scrubText('Key ("tenantId", id)=(abc, def) is not present in table "Customer".')).toBe(
      'Key ("tenantId", id)=([…]) is not present in table "Customer".',
    );
  });

  it('email con lettere accentate e IPv6 compressi; orari, cast e righe del codice restano', () => {
    expect(scrubText('josé@example.com y ñandú@correo.mx')).toBe('[email] y [email]');
    expect(scrubText('desde 2001:db8::1 y fe80::1ff:fe23:4567:890a')).toBe('desde [ip] y [ip]');
    expect(scrubText('hora 07:23:11, app.js:10:20, foo::bar, 1::integer')).toBe(
      'hora 07:23:11, app.js:10:20, foo::bar, 1::integer',
    );
  });

  it('i dati interni dell’SDK passano com’erano (la chiave pubblica della busta)', () => {
    const metadata = {
      dynamicSamplingContext: { public_key: 'abcdef0123456789abcdef0123456789' },
    };
    const scrubbed = scrubEvent({ sdkProcessingMetadata: metadata, message: 'x@y.co' });
    expect(scrubbed.sdkProcessingMetadata).toBe(metadata);
    expect(scrubbed.message).toBe('[email]');
  });

  it('ripulire due volte dà lo stesso risultato', () => {
    for (const text of [
      'Tel: +52 55 1234 5678. Gracias',
      'Key (name)=(Lucía (Lu) López) already exists.',
      'Failing row contains (a, b)',
      'desde 2001:db8::1',
    ]) {
      expect(scrubText(scrubText(text))).toBe(scrubText(text));
    }
  });
});
