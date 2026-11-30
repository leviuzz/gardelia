'use server';

/**
 * "Enviar pedido" dalla tienda en línea (ADR-067). Chi compra arriva SOLO dalla sessione
 * (`runBuyerAction`); lo slug legato con `.bind()` viene dal browser, ma diventa una fioreria solo
 * se la sua tienda è pubblicata e riceve ordini (lo verifica il servizio). Prezzi, costo di
 * consegna e totali li decide il server.
 */
import { cookies } from 'next/headers';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  placeMarketplaceOrder,
  previewCheckoutPromoCode,
} from '@floral/core';
import { STOREFRONT_CART_COOKIE, STOREFRONT_DESIGN_COOKIE, type Discount } from '@floral/domain';
import type { ActionState } from '@/lib/action-state';
import { FOUND_COOKIE, foundSlugs } from '@/lib/attribution';
import { getBuyerContext, runBuyerAction } from '@/lib/buyer';
import { formDataToObject } from '@/lib/form-data';
import { orderMailDeps } from '@/lib/order-mail';
import { accountRoutes, publicStoreRoutes, withQuery } from '@/lib/routes';
import { getRequestMeta } from '@/lib/request-meta';

export async function placeOrderAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      // Arrivato dalla ricerca di Gardelia (cookie dell'attribuzione): fee D-24.
      const fromSearch = foundSlugs((await cookies()).get(FOUND_COOKIE)?.value).includes(slug);
      const placed = await placeMarketplaceOrder(
        ctx,
        slug,
        formDataToObject(formData),
        { fromSearch, request: await getRequestMeta() },
        orderMailDeps(),
      );
      // Ordine inviato: il carrello di questa fioreria si svuota (M1), e il ramo disegnato se era
      // nel pedido (M9-1).
      const jar = await cookies();
      jar.delete({ name: STOREFRONT_CART_COOKIE, path: publicStoreRoutes(slug).home });
      const designed = formData.get('design');
      if (typeof designed === 'string' && designed !== '') {
        jar.delete({ name: STOREFRONT_DESIGN_COOKIE, path: publicStoreRoutes(slug).home });
      }
      return {
        revalidate: accountRoutes.home,
        redirectTo: withQuery(placed.trackingPath, { enviado: '1' }),
      };
    },
    { next: publicStoreRoutes(slug).checkout() },
  );
}

/** I motivi di un codice che non vale (testi in `checkout.validation.*`, lingua della pagina). */
const PROMO_PROBLEMS = ['promo_invalid', 'promo_expired', 'promo_used', 'promo_in_order'] as const;
export type PromoProblem = (typeof PROMO_PROBLEMS)[number] | 'closed';

export type PromoPreviewResult =
  | { readonly ok: true; readonly code: string; readonly discount: Discount }
  | { readonly ok: false; readonly problem: PromoProblem };

/**
 * «Aplicar» (M8-1): il codice vale per chi compra in questa fioreria? Non scrive e non blocca
 * niente: lo sconto vero lo ricalcola l'invio. Chi compra arriva dalla sessione; lo slug legato con
 * `.bind()` diventa una fioreria solo se la sua tienda prende ordini (lo verifica il servizio).
 */
export async function previewPromoCodeAction(
  slug: string,
  rawCode: string,
): Promise<PromoPreviewResult> {
  const ctx = await getBuyerContext(publicStoreRoutes(slug).checkout());
  try {
    const result = await previewCheckoutPromoCode(ctx, slug, rawCode);
    return { ok: true, code: result.code, discount: result.discount };
  } catch (error) {
    if (error instanceof ValidationError) {
      const problem = error.fieldErrors.promoCode?.replace(/^checkout_/, '');
      return {
        ok: false,
        problem: PROMO_PROBLEMS.find((entry) => entry === problem) ?? 'promo_invalid',
      };
    }
    if (error instanceof ConflictError || error instanceof NotFoundError) {
      return { ok: false, problem: 'closed' };
    }
    throw error;
  }
}
