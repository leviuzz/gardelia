/**
 * La stessa email senza badare alle maiuscole, e solo quella (revisione di M8, ADR-094).
 *
 * Prisma con `equals` e `mode: 'insensitive'` scrive un ILIKE: «_» e «%» valgono qualunque
 * carattere, quindi chi compra con «mar_a@…» troverebbe il cliente «maria@…» (l'ordine finirebbe
 * sulla sua scheda, con il consenso alle promozioni acceso o spento al posto suo). Qui il confronto
 * è `lower(email) = lower($1)`, lo stesso delle funzioni SQL (`app_buyer_shop_consents()`).
 * Da chiamare nel contesto della fioreria, con il suo `tenantId` esplicito.
 */
import { Prisma, type TransactionClient } from '@floral/db';

/** I clienti attivi della fioreria con quell'email, dal più vecchio. */
export async function activeCustomerIdsWithEmailTx(
  tx: TransactionClient,
  tenantId: string,
  email: string,
  options: { readonly withMarketingConsent?: boolean } = {},
): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Customer"
    WHERE "tenantId" = ${tenantId}::uuid
      AND status = 'ACTIVE'
      AND email IS NOT NULL
      AND lower(email) = lower(${email})
      ${options.withMarketingConsent ? Prisma.sql`AND "marketingConsent"` : Prisma.empty}
    ORDER BY "createdAt" ASC, id ASC`;
  return rows.map((row) => row.id);
}

/** Il conto con quell'email (le operazioni di piattaforma, ADR-021), senza badare alle maiuscole. */
export async function userIdWithEmailTx(
  tx: TransactionClient,
  email: string,
): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "User" WHERE lower(email) = lower(${email}) ORDER BY "createdAt" ASC LIMIT 1`;
  return rows[0]?.id ?? null;
}
