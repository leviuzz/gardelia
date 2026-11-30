/**
 * «Pedir de nuevo» con gli stessi dati di consegna (M8-2, ADR-094): quale indirizzo salvato di chi
 * compra è quello dell'ordine di prima. Se nessuno lo è, il modulo d'ordine ripropone l'indirizzo
 * dell'ordine già scritto, da confermare.
 */

export interface DeliveryAddressLike {
  readonly addressLine1: string | null;
  readonly addressLine2?: string | null;
  readonly postalCode: string | null;
}

/** Minuscole, senza accenti, spazi semplici: «Av. Madero 120» e «av.  madero 120» sono uguali. */
function normalizeAddressPart(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Lo stesso indirizzo: calle e numero, interno e codice postale uguali (senza badare a maiuscole). */
export function sameDeliveryAddress(a: DeliveryAddressLike, b: DeliveryAddressLike): boolean {
  const line1 = normalizeAddressPart(a.addressLine1);
  if (line1 === '' || line1 !== normalizeAddressPart(b.addressLine1)) return false;
  return (
    normalizeAddressPart(a.addressLine2) === normalizeAddressPart(b.addressLine2) &&
    normalizeAddressPart(a.postalCode) === normalizeAddressPart(b.postalCode)
  );
}

/** L'indirizzo salvato uguale a quello dell'ordine, il primo (i salvati arrivano con il predefinito prima). */
export function matchingSavedAddressId<T extends DeliveryAddressLike & { readonly id: string }>(
  order: DeliveryAddressLike,
  saved: readonly T[],
): string | null {
  return saved.find((address) => sameDeliveryAddress(order, address))?.id ?? null;
}
