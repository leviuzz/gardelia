import { randomUUID } from 'node:crypto';
import { ArrowLeft, Hourglass, Info, RotateCcw } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import {
  ConflictError,
  NotFoundError,
  getBuyerReorderDelivery,
  getCheckoutForm,
  getPlacesProvider,
  type BuyerContext,
} from '@floral/core';
import { MARKETPLACE_ORDER_LIMITS, MX_REGIONS, isUuid, setCartLine } from '@floral/domain';
import { PlacesConfigProvider } from '@/components/form/address-search';
import { StoreShell } from '@/components/public/store-shell';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { getBuyerContext } from '@/lib/buyer';
import { phoneForInput } from '@/lib/format';
import {
  loadPublicStore,
  readCartCookie,
  readDesignCookie,
  storeShellProps,
} from '@/lib/public-store';
import { accountRoutes, publicStoreRoutes } from '@/lib/routes';
import { designVersion } from '@/lib/storefront-design';
import { checkoutView, storePolicies } from '@/lib/storefront-ui';
import { placeOrderAction, previewPromoCodeAction } from './actions';
import { CheckoutForm, type CheckoutPrefill } from './checkout-form';
import { pickClientMessages } from '@/i18n/client-messages';

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const REGIONS = MX_REGIONS.map(({ code, name }) => ({ code, name }));

/**
 * «Pedir de nuevo» (M8-2): i dati di consegna dell'ordine `?desde=` di questa persona e di questa
 * fioreria (il servizio lo cerca solo fra i suoi ordini chiusi); null altrimenti, e il modulo parte
 * vuoto come sempre.
 */
async function reorderPrefill(
  buyer: BuyerContext,
  slug: string,
  desde: string | string[] | undefined,
): Promise<CheckoutPrefill | null> {
  if (typeof desde !== 'string' || !isUuid(desde)) return null;
  try {
    const delivery = await getBuyerReorderDelivery(buyer, desde);
    if (delivery.shopSlug !== slug) return null;
    return {
      mode: delivery.fulfillmentMode,
      buyerAddressId: delivery.buyerAddressId,
      address: delivery.address,
      recipientName: delivery.recipientName,
      recipientPhone: delivery.recipientPhone ? phoneForInput(delivery.recipientPhone) : null,
    };
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ConflictError) return null;
    throw error;
  }
}

/** Un conteggio dall'indirizzo (`?omitidos=2`): solo interi piccoli, altrimenti 0. */
function smallCount(value: string | string[] | undefined): number {
  const text = typeof value === 'string' ? value : '';
  return /^\d{1,2}$/.test(text) ? Number(text) : 0;
}

/**
 * "Hacer pedido" nella tienda en línea (marketplace, blocco C4, ADR-067). Serve l'accesso: chi non
 * l'ha fatto va al login e torna qui. Si sceglie cosa, come e quando; i prezzi mostrati sono
 * quelli del catalogo, ma il totale lo ricalcola il server. Testi nella lingua del mercato della
 * fioreria, come la sua pagina.
 */
export default async function CheckoutPage({
  params,
  searchParams,
}: PageProps<'/f/[slug]/pedido'>) {
  const { slug } = await params;
  const query = await searchParams;
  const preselected =
    typeof query.producto === 'string' && isUuid(query.producto) ? query.producto : null;
  const routes = publicStoreRoutes(slug);
  const buyer = await getBuyerContext(
    routes.checkout(preselected ? { producto: preselected } : undefined),
  );
  // Il carrello della vetrina (cookie, M1); un link con `?producto=` (es. condiviso su WhatsApp)
  // aggiunge quel prodotto se non c'è già.
  let cart = await readCartCookie();
  if (preselected && !cart.some((line) => line.itemId === preselected)) {
    cart = setCartLine(cart, preselected, 1).lines;
  }
  // Il ramo disegnato in «Diseña tu ramo» (cookie, M9-1), se è nel pedido.
  const form = await getCheckoutForm(buyer, slug, { cart, design: await readDesignCookie() });
  if (!form) {
    // Tienda pubblicata ma senza ordini online: la sua pagina (dove si scrive su WhatsApp).
    if (await loadPublicStore(slug)) redirect(routes.home);
    notFound();
  }
  const { store } = form;
  const prefill = await reorderPrefill(buyer, slug, query.desde);
  const locale = store.locale;
  const t = await getTranslations({ locale, namespace: 'checkout' });
  const tStore = await getTranslations({ locale, namespace: 'publicStore' });
  const tCatalog = await getTranslations({ locale, namespace: 'catalog' });
  const tDesigner = await getTranslations({ locale, namespace: 'storeDesigner' });
  const shell = await storeShellProps(store, tStore('whatsappHello'));
  const storeRoutes = publicStoreRoutes(store.slug);
  const view = checkoutView(form);

  return (
    <StoreShell {...shell}>
      <Link
        href={storeRoutes.home}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        {tStore('backToStore')}
      </Link>
      <div className="mt-4 max-w-2xl">
        <h1 className="font-display text-3xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mt-2 text-muted-foreground">{t('subtitle', { shop: store.name })}</p>
      </div>

      {view === 'pending_limit' ? (
        <Alert variant="warning" className="mt-6 max-w-2xl">
          <Hourglass aria-hidden="true" />
          <AlertDescription className="space-y-2">
            <p>{t('pendingLimit', { count: MARKETPLACE_ORDER_LIMITS.pendingPerStore })}</p>
            <Link
              href={accountRoutes.home}
              className="font-medium underline-offset-4 hover:underline"
            >
              {t('myOrders')}
            </Link>
          </AlertDescription>
        </Alert>
      ) : view === 'no_items' ? (
        <p className="mt-6 text-muted-foreground">{t('noItems')}</p>
      ) : view === 'no_dates' ? (
        <p className="mt-6 text-muted-foreground">{t('noDates')}</p>
      ) : (
        // I componenti del modulo parlano la lingua della fioreria, come la pagina.
        <NextIntlClientProvider
          locale={locale}
          messages={pickClientMessages(await getMessages({ locale }), 'storefront')}
        >
          {/* «Pedir de nuevo» dal conto (M3): i prodotti dell'ordine sono nel carrello. */}
          {query.repetido === '1' ? (
            <Alert variant="success" className="mt-6 max-w-3xl" data-testid="cart-reordered">
              <RotateCcw aria-hidden="true" />
              <AlertDescription className="space-y-1">
                <p>{t('reorder.added')}</p>
                {smallCount(query.omitidos) > 0 ? (
                  <p>{t('reorder.skipped', { count: smallCount(query.omitidos) })}</p>
                ) : null}
                {smallCount(query.llenos) > 0 ? (
                  <p>{t('reorder.full', { count: smallCount(query.llenos) })}</p>
                ) : null}
                {query.ramo === 'cambiado' ? <p>{t('reorder.designReplaced')}</p> : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {form.cart.dropped > 0 ? (
            <Alert variant="info" className="mt-6 max-w-3xl" data-testid="cart-dropped">
              <Info aria-hidden="true" />
              <AlertDescription>{t('cartDropped', { count: form.cart.dropped })}</AlertDescription>
            </Alert>
          ) : null}
          <PlacesConfigProvider enabled={getPlacesProvider() !== null} near={null}>
            <CheckoutForm
              action={placeOrderAction.bind(null, store.slug)}
              slug={store.slug}
              locale={locale}
              store={{
                name: store.name,
                currency: store.currency,
                pickupAddress: store.pickupAddress,
                paymentMethods: store.paymentMethods,
                policies: storePolicies(store, tStore),
              }}
              items={form.items.map((item) => ({
                id: item.id,
                name: item.name,
                priceMinor: item.priceMinor,
                saleUnit: item.saleUnit,
                availability: item.availability,
                photoSrc: item.photoId
                  ? storeRoutes.photo(item.photoItemId, item.photoId, { thumb: true })
                  : null,
                // Tamaños e colori (M2-1): «Cambiar» riapre il prodotto con il tamaño.
                href: storeRoutes.item(
                  item.productId,
                  item.inSizeGroup ? { tamano: item.id } : undefined,
                ),
                changeable: item.inSizeGroup || item.colorChoices.length > 0,
                colorChoices: item.colorChoices.map((line) => ({
                  tag: line.tag,
                  name: line.name,
                  colors: line.colors.map((color) => ({
                    color,
                    label: tCatalog(`colors.${color}`),
                  })),
                })),
                arrangeable: item.arrangeable,
              }))}
              // «Ármalo en ramo» e «Agrega a tu pedido» (M2-2): prezzo e regole dal server.
              arrange={
                form.arrange
                  ? {
                      feeMinor: form.arrange.feeMinor,
                      minStems: form.arrange.minStems,
                      paperColors: form.arrange.paperColors.map((color) => ({
                        color,
                        label: tCatalog(`colors.${color}`),
                      })),
                    }
                  : null
              }
              suggestedIds={form.suggestedIds}
              delivery={form.delivery}
              buyer={{
                phone: phoneForInput(form.buyer.phone),
                email: form.buyer.email,
                addresses: form.buyer.addresses.map((address) => ({
                  id: address.id,
                  label: [address.label, address.addressLine1, address.neighborhood]
                    .filter(Boolean)
                    .join(' · '),
                  coordinates: address.coordinates,
                })),
              }}
              regions={REGIONS}
              initialQuantities={form.cart.lines}
              design={
                form.design
                  ? {
                      bouquets: form.design.bouquets,
                      lines: form.design.lines,
                      components: form.design.components.map((component) => ({
                        itemId: component.itemId,
                        label: `${component.quantity} × ${component.name}${
                          component.color
                            ? ` (${tCatalog(`colors.${component.color}`).toLocaleLowerCase(locale)})`
                            : ''
                        }`,
                        lineTotalMinor: component.lineTotalMinor,
                      })),
                      unitTotalMinor: form.design.unitTotalMinor,
                      laborMinor: form.design.laborMinor,
                      problem: form.design.problem
                        ? tDesigner(`problems.${form.design.problem}`)
                        : null,
                      dropped: form.design.dropped,
                      sketchSrc: form.design.sketchPossible
                        ? storeRoutes.designerSketch(designVersion(form.design))
                        : null,
                      editHref: storeRoutes.designer,
                    }
                  : null
              }
              // Una chiave per questa visita del modulo: lo stesso invio due volte fa un ordine solo.
              submitKey={randomUUID()}
              // «Aplicar» (M8-1): il codice di una promo di questa fioreria.
              previewPromo={previewPromoCodeAction.bind(null, store.slug)}
              prefill={prefill}
            />
          </PlacesConfigProvider>
        </NextIntlClientProvider>
      )}
    </StoreShell>
  );
}
