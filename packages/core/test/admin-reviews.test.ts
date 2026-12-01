import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb } from '@floral/db';
import { createTestUser, type TestUser } from '@floral/db/testing';
import { AUDIT_ACTIONS } from '@floral/domain';
import { listPlatformReviews, moderatePlatformReview, type PlatformContext } from '../src/admin';
import {
  NotFoundError,
  ValidationError,
  acceptOnlineOrder,
  changeOrderStatus,
  getOrderReview,
  placeMarketplaceOrder,
  publishBuyerOrderReview,
  reportOrderReview,
  type BuyerContext,
} from '../src/index';
import { createTestShop, type TestShop } from '../src/testing';
import { openOnlineShop, orderMailDeps, pickupOrderForm } from './support/online-shop';
import { auditRows, createPanelAdmin, panelContext } from './support/platform';

/**
 * Pannello della piattaforma (ADR-099), le opinioni segnalate (M8-2, ADR-094): il testo, le stelle,
 * il motivo, la fioreria e il giorno, con l’autore come in vetrina («Lucía L.»): mai il nome intero
 * né l'email. «Nascondi» o «Tieni» con una nota che resta sull'opinione, mai nel registro.
 */

const db = getDb();
const deps = orderMailDeps();
let admin: TestUser;
let ctx: PlatformContext;
let shop: TestShop;
let itemId: string;

async function reportedReview(
  buyerName: string,
  comment: string,
): Promise<{ readonly buyer: BuyerContext & { email: string }; readonly orderId: string }> {
  const user = await createTestUser(db, { name: buyerName });
  const buyer = { userId: user.id, country: 'MX' as const, email: user.email };
  const placed = await placeMarketplaceOrder(
    buyer,
    shop.tenant.slug,
    pickupOrderForm(itemId),
    { fromSearch: false },
    deps,
  );
  await acceptOnlineOrder(shop.owner, placed.orderId, deps);
  await changeOrderStatus(shop.staff, placed.orderId, 'IN_PREPARATION', { mail: deps });
  await changeOrderStatus(shop.staff, placed.orderId, 'READY', {
    mail: deps,
    confirmShortage: true,
  });
  await changeOrderStatus(shop.staff, placed.orderId, 'PICKED_UP', { mail: deps });
  await publishBuyerOrderReview(buyer, placed.orderId, { rating: '1', comment }, null);
  await reportOrderReview(shop.manager, placed.orderId, {
    reason: 'OFFENSIVE',
    note: 'Nos insulta',
  });
  return { buyer, orderId: placed.orderId };
}

beforeAll(async () => {
  admin = await createPanelAdmin('Admin Opiniones');
  ctx = await panelContext(admin);
  shop = await createTestShop('Florería Opiniones Panel');
  itemId = await openOnlineShop(shop, 'Florería Opiniones Panel');
});

afterAll(async () => {
  await disconnectDb();
});

describe('le opinioni segnalate nel pannello', () => {
  it('con il testo e l’autore come in vetrina; «Nascondi» e «Tieni» nel registro senza la nota', async () => {
    const { buyer, orderId } = await reportedReview(
      'Lucía Fernández López',
      'Pésimo servicio, son unos tontos.',
    );
    const review = await getOrderReview(shop.owner, orderId);

    const pending = await listPlatformReviews(ctx);
    const row = pending.find((item) => item.reviewId === review!.id);
    expect(row).toMatchObject({
      tenantId: shop.tenant.tenantId,
      tenantSlug: shop.tenant.slug,
      tenantName: 'Florería Opiniones Panel',
      rating: 1,
      reason: 'OFFENSIVE',
      reportNote: 'Nos insulta',
      comment: 'Pésimo servicio, son unos tontos.',
      authorLabel: 'Lucía L.',
      status: 'VISIBLE',
      reportedAt: expect.any(Date),
      createdAt: expect.any(Date),
    });
    // Mai il nome intero né l'email di chi l'ha scritta.
    expect(JSON.stringify(row)).not.toContain('Fernández');
    expect(JSON.stringify(row)).not.toContain(buyer.email);

    await expect(
      moderatePlatformReview(ctx, review!.id, { decision: 'MAYBE' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      moderatePlatformReview(ctx, crypto.randomUUID(), { decision: 'HIDE' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(
      await moderatePlatformReview(ctx, review!.id, {
        decision: 'HIDE',
        note: 'Insulto confirmado',
      }),
    ).toEqual({ tenantSlug: shop.tenant.slug, status: 'HIDDEN' });
    expect((await listPlatformReviews(ctx)).map((item) => item.reviewId)).not.toContain(review!.id);
    expect((await getOrderReview(shop.owner, orderId))?.status).toBe('HIDDEN');

    const moderated = await auditRows({
      tenantId: shop.tenant.tenantId,
      entityId: orderId,
      action: AUDIT_ACTIONS.orderReviewModerated,
    });
    expect(moderated).toHaveLength(1);
    expect(moderated[0]).toMatchObject({
      actorUserId: admin.id,
      metadata: { decision: 'HIDE', via: 'platform-panel' },
    });
    expect(JSON.stringify(moderated[0]?.metadata)).not.toContain('Insulto');

    // «Tieni» dopo un errore: torna visibile.
    expect(await moderatePlatformReview(ctx, review!.id, { decision: 'KEEP' })).toMatchObject({
      status: 'VISIBLE',
    });
  });
});
