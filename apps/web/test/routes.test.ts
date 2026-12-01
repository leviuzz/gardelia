import { describe, expect, it } from 'vitest';
import {
  accountRoutes,
  buyerRoutes,
  dailySummaryOffRoutes,
  isAccountPath,
  legalRoutes,
  notFoundHomeHref,
  platformRoutes,
  previewStoreLinks,
  publicStoreLinks,
  publicStoreRoutes,
  tenantRoutes,
  withQuery,
} from '@/lib/routes';

describe('percorsi della fioreria (routes.ts)', () => {
  const routes = tenantRoutes('las-camelias');

  it('costruisce le pagine principali dallo slug', () => {
    expect(routes.home).toBe('/app/las-camelias');
    expect(routes.catalog.list()).toBe('/app/las-camelias/catalog');
    expect(routes.catalog.new).toBe('/app/las-camelias/catalog/new');
    expect(routes.customers.detail('c1')).toBe('/app/las-camelias/customers/c1');
    expect(routes.quotes.detail('q1')).toBe('/app/las-camelias/quotes/q1');
    expect(routes.builder.design('d1')).toBe('/app/las-camelias/builder/d1');
    expect(routes.builder.references).toBe('/app/las-camelias/builder/references');
    expect(routes.settings.general).toBe('/app/las-camelias/settings');
    expect(routes.settings.team).toBe('/app/las-camelias/settings/team');
    expect(routes.settings.plan).toBe('/app/las-camelias/settings/plan');
  });

  it('inventario: existencias, prodotti da controllare, scheda e movimenti (ADR-060)', () => {
    expect(routes.inventory.list()).toBe('/app/las-camelias/inventory');
    expect(routes.inventory.list({ status: 'LOW', archived: false })).toBe(
      '/app/las-camelias/inventory?status=LOW',
    );
    expect(routes.inventory.start({ q: 'Rosa roja' })).toBe(
      '/app/las-camelias/inventory/start?q=Rosa+roja',
    );
    expect(routes.inventory.item('i/1')).toBe('/app/las-camelias/inventory/i%2F1');
    expect(routes.inventory.movements({ kind: 'WASTE', page: 2 })).toBe(
      '/app/las-camelias/inventory/movements?kind=WASTE&page=2',
    );
    expect(routes.inventory.purchases({ q: 'jamaica' })).toBe(
      '/app/las-camelias/inventory/purchases?q=jamaica',
    );
    expect(routes.inventory.newPurchase()).toBe('/app/las-camelias/inventory/purchases/new');
    // "Por pedir" (ADR-081): la compra nasce con proveedor e prodotti già scelti.
    expect(routes.inventory.newPurchase({ proveedor: 'p1', productos: 'a,b' })).toBe(
      '/app/las-camelias/inventory/purchases/new?proveedor=p1&productos=a%2Cb',
    );
    expect(routes.inventory.restock()).toBe('/app/las-camelias/inventory/restock');
    expect(routes.inventory.purchase('e1', { created: true })).toBe(
      '/app/las-camelias/inventory/purchases/e1?created=1',
    );
    expect(routes.inventory.suppliers({ archived: true })).toBe(
      '/app/las-camelias/inventory/suppliers?archived=1',
    );
    expect(routes.inventory.reservations({ view: 'expired', q: 'boda' })).toBe(
      '/app/las-camelias/inventory/reservations?view=expired&q=boda',
    );
    expect(routes.inventory.newReservation({ item: 'i1' })).toBe(
      '/app/las-camelias/inventory/reservations/new?item=i1',
    );
    expect(routes.inventory.reservation('r/1', { created: true })).toBe(
      '/app/las-camelias/inventory/reservations/r%2F1?created=1',
    );
  });

  it('Floral Care: cobros, cargo del contratto ed estado de cuenta (ADR-082)', () => {
    expect(routes.subscriptions.charges()).toBe('/app/las-camelias/subscriptions/charges');
    expect(routes.subscriptions.charges({ view: 'overdue', month: '2026-11' })).toBe(
      '/app/las-camelias/subscriptions/charges?view=overdue&month=2026-11',
    );
    expect(routes.subscriptions.charge('s1', 'c/1')).toBe(
      '/app/las-camelias/subscriptions/s1/charges/c%2F1',
    );
    expect(routes.customers.statement('c1')).toBe('/app/las-camelias/customers/c1/statement');
  });

  it('Floral Care: i messaggi della fioreria e del cliente (ADR-084)', () => {
    expect(routes.subscriptions.plants('s1')).toBe('/app/las-camelias/subscriptions/s1#piante');
    expect(routes.subscriptions.messages()).toBe('/app/las-camelias/subscriptions/messages');
    expect(routes.subscriptions.messages({ page: 2 })).toBe(
      '/app/las-camelias/subscriptions/messages?page=2',
    );
    expect(routes.subscriptions.thread('s1')).toBe('/app/las-camelias/subscriptions/s1#mensajes');
    expect(routes.subscriptions.thread('s1', { mensajes: 2 })).toBe(
      '/app/las-camelias/subscriptions/s1?mensajes=2#mensajes',
    );
    expect(routes.subscriptions.messagePhoto('s1', 'p/1', { thumb: true })).toBe(
      '/app/las-camelias/subscriptions/s1/messages/photos/p%2F1?size=thumb',
    );
    expect(routes.subscriptions.new()).toBe('/app/las-camelias/subscriptions/new');
    expect(routes.subscriptions.new('c1')).toBe('/app/las-camelias/subscriptions/new?customer=c1');
    expect(accountRoutes.care.thread('s1')).toBe('/cuenta/floral-care/s1#mensajes');
    // Gli ordini online della persona (M3).
    expect(accountRoutes.orders.list).toBe('/cuenta#pedidos');
    expect(accountRoutes.orders.detail('o/1')).toBe('/cuenta/pedidos/o%2F1');
    expect(accountRoutes.orders.thread('o1', { mensajes: 2 })).toBe(
      '/cuenta/pedidos/o1?mensajes=2#mensajes',
    );
    expect(accountRoutes.orders.messagePhoto('o1', 'm1', { thumb: true })).toBe(
      '/cuenta/pedidos/o1/mensajes/foto/m1?size=thumb',
    );
    expect(accountRoutes.orders.lineImage('o1', 'l1')).toBe('/cuenta/pedidos/o1/imagen/l1');
    expect(accountRoutes.orders.photo('o1', { thumb: true, v: 'p1' })).toBe(
      '/cuenta/pedidos/o1/foto?size=thumb&v=p1',
    );
    expect(accountRoutes.orders.logo('o1', 'g1')).toBe('/cuenta/pedidos/o1/logo?v=g1');
    // M3-3: la scheda «Pagos» e la foto di una propria prova di pagamento.
    expect(accountRoutes.orders.payments('o1')).toBe('/cuenta/pedidos/o1#pagos');
    expect(accountRoutes.orders.proofPhoto('o1', 'p/1', { thumb: true })).toBe(
      '/cuenta/pedidos/o1/comprobantes/p%2F1?size=thumb',
    );
    expect(isAccountPath(accountRoutes.orders.detail('o1'))).toBe(true);
    expect(publicStoreRoutes('las-camelias').reorder).toBe('/f/las-camelias/pedido/repetir');
    // Asistente de plantas del cliente (ADR-085, blocco 6b).
    expect(accountRoutes.care.assistant('s1')).toBe('/cuenta/floral-care/s1/asistente');
    expect(accountRoutes.care.assistant('s1', { caso: 'c/1' })).toBe(
      '/cuenta/floral-care/s1/asistente?caso=c%2F1',
    );
    expect(accountRoutes.care.assistantPhoto('s1', 'c/1', { thumb: true })).toBe(
      '/cuenta/floral-care/s1/asistente/foto/c%2F1?size=thumb',
    );
    // M5: le richieste dei servizi della vetrina.
    expect(accountRoutes.requests.list).toBe('/cuenta#solicitudes');
    expect(accountRoutes.requests.detail('r/1', { enviada: true })).toBe(
      '/cuenta/solicitudes/r%2F1?enviada=1',
    );
    expect(accountRoutes.requests.photo('r1', 'p1', { thumb: true })).toBe(
      '/cuenta/solicitudes/r1/foto/p1?size=thumb',
    );
    expect(isAccountPath(accountRoutes.requests.detail('r1'))).toBe(true);
    const store = publicStoreRoutes('las-camelias');
    expect(store.service('s/1')).toBe('/f/las-camelias/servicios/s%2F1');
    expect(store.servicePhoto('s1', 'p1', { thumb: true })).toBe(
      '/f/las-camelias/servicios/s1/foto/p1?size=thumb',
    );
  });

  it('«Diseña tu ramo» nella vetrina (M9-1)', () => {
    const store = publicStoreRoutes('las-camelias');
    expect(store.designer).toBe('/f/las-camelias/disena');
    expect(store.designerReview).toBe('/f/las-camelias/disena/ramo');
    expect(store.designerSketch('a1b2')).toBe('/f/las-camelias/disena/boceto?v=a1b2');
    expect(store.designerPhoto('i/1', 'p1', { thumb: true })).toBe(
      '/f/las-camelias/disena/foto/i%2F1/p1?size=thumb',
    );
    expect(store.designerPhoto('i1', 'p1')).toBe('/f/las-camelias/disena/foto/i1/p1');
    expect(publicStoreLinks('las-camelias').designer).toBe('/f/las-camelias/disena');
    expect(previewStoreLinks('las-camelias').designer).toBeNull();
  });

  it('servizi in vetrina e richieste nell’app della fioreria (M5)', () => {
    const routes = tenantRoutes('las-camelias');
    expect(routes.settings.storeServices).toBe('/app/las-camelias/settings/store/services');
    expect(routes.settings.storeService('event')).toBe(
      '/app/las-camelias/settings/store/services/event',
    );
    expect(routes.settings.storeServicePhoto('p/1', 'thumb')).toBe(
      '/app/las-camelias/settings/store/services/photos/p%2F1?size=thumb',
    );
    expect(routes.requests.list({ filter: 'new' })).toBe('/app/las-camelias/requests?filter=new');
    expect(routes.requests.detail('r/1')).toBe('/app/las-camelias/requests/r%2F1');
    expect(routes.requests.photo('r1', 'p1', { thumb: true })).toBe(
      '/app/las-camelias/requests/r1/photos/p1?size=thumb',
    );
  });

  it('la query contiene solo i valori presenti, nell’ordine dato', () => {
    expect(
      routes.catalog.list({ q: 'rosa roja', type: undefined, status: 'ARCHIVED', page: 2 }),
    ).toBe('/app/las-camelias/catalog?q=rosa+roja&status=ARCHIVED&page=2');
    expect(routes.builder.list({ archived: false, page: undefined })).toBe(
      '/app/las-camelias/builder',
    );
    expect(routes.builder.list({ archived: true })).toBe('/app/las-camelias/builder?archived=1');
    expect(routes.catalog.item('i1', { created: true })).toBe(
      '/app/las-camelias/catalog/i1?created=1',
    );
    // Passi dopo la creazione guidata di un prodotto: foto, poi "listo".
    expect(routes.catalog.added('i1')).toBe('/app/las-camelias/catalog/new/i1');
    expect(routes.catalog.added('i1', { step: 'done' })).toBe(
      '/app/las-camelias/catalog/new/i1?step=done',
    );
  });

  it('codifica i valori: un nome con & o # non rompe il link', () => {
    expect(routes.quotes.list({ q: 'Ana & Luis #2' })).toBe(
      '/app/las-camelias/quotes?q=Ana+%26+Luis+%232',
    );
    expect(routes.quotes.new({ customerId: 'c1', configurationId: null })).toBe(
      '/app/las-camelias/quotes/new?customerId=c1',
    );
    expect(routes.quotes.new()).toBe('/app/las-camelias/quotes/new');
  });

  it('un ID manomesso resta un solo segmento del percorso', () => {
    expect(routes.quotes.detail('../settings')).toBe('/app/las-camelias/quotes/..%2Fsettings');
    expect(routes.catalog.item('a/b?c')).toBe('/app/las-camelias/catalog/a%2Fb%3Fc');
  });

  it('immagini: la versione grande non porta ?size, le altre sì', () => {
    expect(routes.catalog.photo('p1')).toBe('/app/las-camelias/catalog/photos/p1');
    expect(routes.catalog.photo('p1', 'cutout-thumb')).toBe(
      '/app/las-camelias/catalog/photos/p1?size=cutout-thumb',
    );
    expect(routes.builder.referencePhoto('r1', 'thumb')).toBe(
      '/app/las-camelias/builder/references/r1?size=thumb',
    );
    expect(routes.builder.sketch('d1', 3)).toBe('/app/las-camelias/builder/d1/sketch?v=3');
    expect(routes.builder.preview('j1')).toBe('/app/las-camelias/builder/previews/j1');
    expect(routes.builder.preview('j1', 'thumb')).toBe(
      '/app/las-camelias/builder/previews/j1?size=thumb',
    );
    expect(routes.builder.preview('j1', 'download')).toBe(
      '/app/las-camelias/builder/previews/j1?download=1',
    );
    expect(routes.builder.versions('d1')).toBe('/app/las-camelias/builder/d1/versions');
    expect(routes.quotes.lineImage('q1', 'l1')).toBe('/app/las-camelias/quotes/q1/lines/l1/image');
    expect(routes.quotes.lineImage('q1', 'l1', { download: true })).toBe(
      '/app/las-camelias/quotes/q1/lines/l1/image?download=1',
    );
    expect(routes.orders.lineImage('o1', 'l1', { download: true })).toBe(
      '/app/las-camelias/orders/o1/lines/l1/image?download=1',
    );
    expect(routes.orders.new()).toBe('/app/las-camelias/orders/new');
    expect(routes.orders.new({ customerId: 'c1', configurationId: null })).toBe(
      '/app/las-camelias/orders/new?customerId=c1',
    );
    // I messaggi di un ordine online (M3).
    expect(routes.orders.thread('o1')).toBe('/app/las-camelias/orders/o1#mensajes');
    // M8-2: l'opinione nella pagina dell'ordine, Ordini → «Opinioni», Report → «Negozio online».
    expect(routes.orders.review('o1')).toBe('/app/las-camelias/orders/o1#opinion');
    expect(routes.orders.reviews()).toBe('/app/las-camelias/orders/reviews');
    expect(routes.orders.reviews({ filtro: 'to_answer', pagina: '2' })).toBe(
      '/app/las-camelias/orders/reviews?filtro=to_answer&pagina=2',
    );
    expect(routes.reportsOnline({ mes: '2026-11' })).toBe(
      '/app/las-camelias/reports/online?mes=2026-11',
    );
    expect(routes.reportsSubscriptions({ ano: '2026' })).toBe(
      '/app/las-camelias/reports/subscriptions?ano=2026',
    );
    // ADR-103: Margini, Preventivi, Clienti e i CSV dei Report.
    expect(routes.reportsMargins({ mes: '2026-05' })).toBe(
      '/app/las-camelias/reports/margins?mes=2026-05',
    );
    expect(routes.reportsQuotes()).toBe('/app/las-camelias/reports/quotes');
    expect(routes.reportsCustomers({ ano: '2026' })).toBe(
      '/app/las-camelias/reports/customers?ano=2026',
    );
    expect(routes.reportsExport('products', { mes: '2026-05' })).toBe(
      '/app/las-camelias/reports/export/products?mes=2026-05',
    );
    // M7-1: Ordini → «Abbonamenti», la pagina dell'abbonamento, «Trasforma in abbonamento».
    expect(routes.orders.subscriptions()).toBe('/app/las-camelias/orders/subscriptions');
    expect(routes.orders.subscriptions({ filter: 'ended', q: 'SUS-12', page: 2 })).toBe(
      '/app/las-camelias/orders/subscriptions?filter=ended&q=SUS-12&page=2',
    );
    expect(routes.orders.subscription('s/1')).toBe('/app/las-camelias/orders/subscriptions/s%2F1');
    expect(routes.orders.subscriptionChange('s/1')).toBe(
      '/app/las-camelias/orders/subscriptions/s%2F1/change',
    );
    expect(routes.orders.subscriptions({ change: 'declined' })).toBe(
      '/app/las-camelias/orders/subscriptions?change=declined',
    );
    expect(routes.orders.newSubscription('q1')).toBe(
      '/app/las-camelias/orders/subscriptions/new?quote=q1',
    );
    expect(routes.orders.thread('o1', { mensajes: 2 })).toBe(
      '/app/las-camelias/orders/o1?mensajes=2#mensajes',
    );
    expect(routes.orders.messagePhoto('o1', 'm/1', { thumb: true })).toBe(
      '/app/las-camelias/orders/o1/messages/photos/m%2F1?size=thumb',
    );
    // M3-3: pagamenti, foto delle prove e stampe del giorno.
    expect(routes.orders.payments('o1')).toBe('/app/las-camelias/orders/o1#pagos');
    expect(routes.orders.proofPhoto('o1', 'p1')).toBe('/app/las-camelias/orders/o1/proofs/p1');
    expect(routes.orders.dayTickets({ date: '2026-12-01' })).toBe(
      '/app/las-camelias/orders/day/tickets?date=2026-12-01',
    );
    expect(routes.orders.dayCards()).toBe('/app/las-camelias/orders/day/cards');
  });

  it('withQuery senza valori lascia il percorso com’è', () => {
    expect(withQuery('/x')).toBe('/x');
    expect(withQuery('/x', { a: '', b: null, c: undefined, d: false })).toBe('/x');
    expect(withQuery('/x', { n: 0 })).toBe('/x?n=0');
  });
});

describe('email alla squadra (ADR-096)', () => {
  it('«Le mie notifiche» e lo «spegni» del riassunto del giorno', () => {
    expect(tenantRoutes('las-camelias').notifications).toBe('/app/las-camelias/notifications');
    expect(dailySummaryOffRoutes.page('ab_c-1')).toBe('/avisos/ab_c-1');
    expect(dailySummaryOffRoutes.oneClick('ab_c-1')).toBe('/api/avisos/ab_c-1');
    // Il percorso dell'email (core) e quello della pagina coincidono.
    expect(dailySummaryOffRoutes.page('x/y')).toBe('/avisos/x%2Fy');
  });
});

describe('«Ir al inicio» della pagina che non c’è (ADR-101)', () => {
  it('dentro l’area delle fiorerie porta alle proprie fiorerie, altrove alla home di chi compra', () => {
    expect(notFoundHomeHref('/app')).toBe('/app');
    expect(notFoundHomeHref('/app/fioreria-che-non-esiste')).toBe('/app');
    expect(notFoundHomeHref('/app/las-camelias/orders/x')).toBe('/app');
    expect(notFoundHomeHref('/applicazione')).toBe('/');
    expect(notFoundHomeHref('/pagina-che-non-esiste')).toBe('/');
    expect(notFoundHomeHref('/f/las-camelias/p/x')).toBe('/');
    expect(notFoundHomeHref('/piattaforma/fiorerie')).toBe('/');
  });
});

describe('conto del cliente (routes.ts)', () => {
  it('riconosce le destinazioni di "Mi cuenta" e nient\'altro', () => {
    expect(accountRoutes.home).toBe('/cuenta');
    expect(isAccountPath('/cuenta')).toBe(true);
    expect(isAccountPath('/cuenta/direcciones')).toBe(true);
    expect(isAccountPath('/cuentas')).toBe(false);
    expect(isAccountPath('/app')).toBe(false);
    expect(isAccountPath('/onboarding')).toBe(false);
  });

  it('"Hacer pedido" in una tienda è una destinazione di chi compra (ADR-067)', () => {
    const store = publicStoreRoutes('las-camelias');
    expect(store.checkout()).toBe('/f/las-camelias/pedido');
    expect(store.checkout({ producto: 'p1' })).toBe('/f/las-camelias/pedido?producto=p1');
    expect(isAccountPath(store.checkout())).toBe(true);
    expect(isAccountPath(store.checkout({ producto: 'p1' }))).toBe(true);
    // Chi accede da una vetrina sta comprando («Entrar», M1-2).
    expect(isAccountPath(store.home)).toBe(true);
    expect(isAccountPath(store.item('i1'))).toBe(true);
    expect(isAccountPath('/fx/las-camelias')).toBe(false);
    expect(isAccountPath('/app/las-camelias')).toBe(false);
    expect(buyerRoutes.fromSearch('las-camelias')).toBe('/buscar/ir/las-camelias');
  });

  it('la vetrina (M1): i valori predefiniti non vanno nell’indirizzo', () => {
    const store = publicStoreRoutes('las-camelias');
    expect(store.storefront()).toBe('/f/las-camelias');
    expect(store.storefront({ orden: 'recomendados', pagina: 1 })).toBe('/f/las-camelias');
    expect(
      store.storefront({ categoria: 'plantas', q: 'orquídea', orden: 'precio-asc', pagina: 2 }),
    ).toBe('/f/las-camelias?categoria=plantas&q=orqu%C3%ADdea&orden=precio-asc&pagina=2');
  });

  it('anteprima della vetrina (M1-2): stessa vista, link dell’app e foto private', () => {
    const settings = tenantRoutes('las-camelias').settings;
    expect(settings.storePreview()).toBe('/app/las-camelias/settings/store/preview');
    expect(settings.storePreview({ q: 'rosa', orden: 'recomendados', pagina: 2 })).toBe(
      '/app/las-camelias/settings/store/preview?q=rosa&pagina=2',
    );
    expect(settings.storePreviewItem('i 1')).toBe(
      '/app/las-camelias/settings/store/preview/p/i%201',
    );
    const preview = previewStoreLinks('las-camelias');
    expect(preview.home).toBe(settings.storePreview());
    expect(preview.item('i1')).toBe(settings.storePreviewItem('i1'));
    expect(preview.photo('i1', 'p1', { thumb: true })).toBe(
      '/app/las-camelias/catalog/photos/p1?size=thumb',
    );
    expect(preview.image('COVER', 'c1')).toBe('/app/las-camelias/settings/store/image/cover?v=c1');
    // I link pubblici restano quelli di sempre.
    const store = publicStoreLinks('las-camelias');
    expect(store.photo('i1', 'p1')).toBe('/f/las-camelias/p/i1/foto/p1');
    expect(store.storefront({ categoria: 'ramos' })).toBe('/f/las-camelias?categoria=ramos');
  });

  it('il tamaño scelto (M2-1) va nell’indirizzo del prodotto, codificato', () => {
    const store = publicStoreLinks('las-camelias');
    expect(store.item('i1')).toBe('/f/las-camelias/p/i1');
    expect(store.item('i1', {})).toBe('/f/las-camelias/p/i1');
    expect(store.item('i1', { tamano: 's 2' })).toBe('/f/las-camelias/p/i1?tamano=s+2');
    // Nell'anteprima della fioreria la stessa scelta, con i link dell'app.
    const preview = previewStoreLinks('las-camelias');
    expect(preview.item('i1', { tamano: 's2' })).toBe(
      '/app/las-camelias/settings/store/preview/p/i1?tamano=s2',
    );
    expect(isAccountPath(store.item('i1', { tamano: 's2' }))).toBe(true);
  });

  it('privacy di chi compra e documenti legali (ADR-068)', () => {
    expect(accountRoutes.deleteConfirm('abc123')).toBe('/cuenta/eliminar?token=abc123');
    expect(isAccountPath(accountRoutes.deleteConfirm('abc123'))).toBe(true);
    expect(isAccountPath(accountRoutes.data)).toBe(true);
    // Dopo la cancellazione non c'è più sessione: pagina pubblica, fuori da "Mi cuenta".
    expect(isAccountPath(accountRoutes.deleted)).toBe(false);
    expect(Object.values(legalRoutes)).toEqual([
      '/privacidad',
      '/terminos',
      '/terminos/compradores',
    ]);
  });
});

describe('pannello della piattaforma (ADR-099)', () => {
  it('panoramica, persone e opinioni hanno un indirizzo fisso', () => {
    expect(platformRoutes.home).toBe('/piattaforma');
    expect(platformRoutes.people).toBe('/piattaforma/persone');
    expect(platformRoutes.reviews).toBe('/piattaforma/opinioni');
  });

  it('le schede si aprono per ID, codificato', () => {
    expect(platformRoutes.shop('t/1')).toBe('/piattaforma/fiorerie/t%2F1');
    expect(platformRoutes.person('u1')).toBe('/piattaforma/persone/u1');
  });

  it('i filtri delle fiorerie e del registro vanno nella query, solo se ci sono', () => {
    expect(platformRoutes.shops()).toBe('/piattaforma/fiorerie');
    expect(platformRoutes.shops({ q: 'Las Camelias', stato: 'SUSPENDED', modo: 'LIVE' })).toBe(
      '/piattaforma/fiorerie?q=Las+Camelias&stato=SUSPENDED&modo=LIVE',
    );
    expect(platformRoutes.shops({ q: '', pagina: 2 })).toBe('/piattaforma/fiorerie?pagina=2');
    expect(platformRoutes.log()).toBe('/piattaforma/registro');
    expect(platformRoutes.log({ tipo: 'security', pagina: 3 })).toBe(
      '/piattaforma/registro?tipo=security&pagina=3',
    );
  });
});
