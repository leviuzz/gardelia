/**
 * Una fioreria con la tienda en línea pubblicata e gli ordini online accesi (ritiro in negozio, in
 * contanti), come in `buyer-privacy.test.ts`: per provare vetrina, ricerca e ordini di chi compra.
 */
import { addDays, dayOfWeek, toIsoDate, todayInTimeZone } from '@floral/domain';
import {
  MemoryMailer,
  createCatalogItem,
  createCustomer,
  setOnlineStorePublished,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updateTenantProfile,
  type OrderMailDeps,
  type TenantContext,
} from '../../src/index';
import { itemInput, type TestShop } from '../../src/testing';

export const TEST_TZ = 'America/Mexico_City';

export function orderMailDeps(mailer = new MemoryMailer()): OrderMailDeps {
  return {
    mailer,
    appUrl: 'http://localhost:3000',
    secret: 'segreto-di-prova-per-i-link-pubblici-0123456789',
    links: {
      order: (slug, id) => `http://localhost:3000/app/${slug}/orders/${id}`,
      account: 'http://localhost:3000/cuenta',
      search: 'http://localhost:3000/',
    },
  };
}

/** Pubblica la tienda con un ramo online; restituisce l'id del ramo. */
export async function openOnlineShop(shop: TestShop, name: string): Promise<string> {
  await updateTenantProfile(shop.owner, {
    displayName: name,
    contactEmail: '',
    contactPhone: '449 555 0100',
    timezone: TEST_TZ,
  });
  const item = await createCatalogItem(
    shop.owner,
    itemInput({
      type: 'BOUQUET',
      name: 'Ramo',
      saleUnit: 'PIECE',
      canonicalFlowerId: null,
      variety: null,
      priceMinor: 50000,
      isOnline: true,
    }),
  );
  await updateOnlineStore(shop.owner, {
    description: '',
    paymentMethods: ['CASH'],
    paymentInstructions: '',
  });
  await setOnlineStorePublished(shop.owner, true);
  await updateOnlineOrderSettings(shop.owner, { ordersEnabled: 'on', minLeadDays: '1' });
  return item.id;
}

/** Il modulo di un ordine da ritirare il primo giorno aperto (non domenica). */
export function pickupOrderForm(itemId: string) {
  let day = addDays(todayInTimeZone(TEST_TZ), 1);
  while (dayOfWeek(day) === 0) day = addDays(day, 1);
  return {
    [`qty.${itemId}`]: '1',
    fulfillmentMode: 'PICKUP',
    scheduledDate: toIsoDate(day),
    window: '',
    contactPhone: '449 555 0101',
  };
}

/** Un cliente della fioreria (persona, senza consenso alle promozioni). */
export async function addCustomer(ctx: TenantContext, name: string) {
  return createCustomer(ctx, {
    type: 'PERSON',
    displayName: name,
    legalName: null,
    taxId: null,
    email: null,
    phone: null,
    notes: null,
    preferences: null,
    restrictions: null,
    tags: [],
    acquisitionChannel: null,
    marketingConsent: false,
  });
}
