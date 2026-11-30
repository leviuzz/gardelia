import 'server-only';
import { Eye, EyeOff, Flag, MessageSquareQuote, Trash2 } from 'lucide-react';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getOrderReview, hasPermission, type TenantContext } from '@floral/core';
import {
  replyOrderReviewAction,
  reportOrderReviewAction,
} from '@/app/app/[tenantSlug]/orders/[orderId]/review-actions';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import {
  OrderReviewReplyDialog,
  OrderReviewReportDialog,
} from '@/components/orders/order-review-forms';
import { Stars } from '@/components/reviews/stars';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

/**
 * «Opinione del cliente» nella pagina di un ordine online (M8-2, ADR-094): le stelle, il commento,
 * il nome pubblico e il giorno per tutta la squadra; «Rispondi» (pubblica, si cambia o si toglie)
 * e «Segnala a Gardelia» (una volta, resta visibile finché Gardelia non decide) per proprietario e
 * gerente. Niente se l'ordine non ha un'opinione. L'email ai gestori porta a `#opinion`.
 */
export async function OrderReviewCard({
  ctx,
  orderId,
}: {
  readonly ctx: TenantContext;
  readonly orderId: string;
}) {
  const review = await getOrderReview(ctx, orderId);
  if (!review) return null;
  const t = await getTranslations('orders.review');
  const format = await getFormatter();
  const day = (value: Date) =>
    format.dateTime(value, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: ctx.timezone,
    });
  const canManage = hasPermission(ctx, 'reviews:manage');
  const slug = ctx.tenantSlug;
  const reply = replyOrderReviewAction.bind(null, slug, orderId);

  return (
    <Card id="opinion" className="scroll-mt-20 print:hidden" data-testid="order-review">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MessageSquareQuote className="size-4 text-primary" aria-hidden="true" />
          {t('title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Stars rating={review.rating} label={t('starsLabel', { rating: review.rating })} />
            <span className="text-sm font-medium">{review.authorLabel ?? t('anonymous')}</span>
            <span className="text-sm text-muted-foreground">{day(review.createdAt)}</span>
          </div>
          {review.comment ? (
            <p
              className="text-sm break-words whitespace-pre-line"
              data-testid="order-review-comment"
            >
              {review.comment}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">{t('noComment')}</p>
          )}
        </div>

        {review.status === 'HIDDEN' ? (
          <Alert variant="warning" data-testid="order-review-hidden">
            <EyeOff aria-hidden="true" />
            <AlertDescription>{t('hiddenByGardelia')}</AlertDescription>
          </Alert>
        ) : review.moderatedAt ? (
          <Alert variant="info">
            <Eye aria-hidden="true" />
            <AlertDescription>{t('keptByGardelia')}</AlertDescription>
          </Alert>
        ) : null}

        {review.report ? (
          <p
            className="flex items-start gap-2 text-sm text-muted-foreground"
            data-testid="order-review-reported"
          >
            <Flag className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {t(review.moderatedAt ? 'reportedOnDecided' : 'reportedOn', {
              date: day(review.report.reportedAt),
              reason: t(`reasons.${review.report.reason}`),
            })}
          </p>
        ) : null}

        {review.reply ? (
          <div
            className="space-y-1 border-l-2 border-primary/40 pl-3"
            data-testid="order-review-reply"
          >
            <p className="text-sm font-medium">{t('replyTitle')}</p>
            <p className="text-sm break-words whitespace-pre-line">{review.reply}</p>
            {review.repliedAt ? (
              <p className="text-xs text-muted-foreground">
                {t('repliedOn', { date: day(review.repliedAt) })}
              </p>
            ) : null}
          </div>
        ) : null}

        {canManage ? (
          <div className="flex flex-wrap gap-2">
            {review.status === 'VISIBLE' ? (
              <OrderReviewReplyDialog
                action={reply}
                defaultReply={review.reply ?? ''}
                label={review.reply ? t('replyChange') : t('reply')}
              />
            ) : null}
            {review.reply ? (
              <ConfirmActionDialog
                action={reply}
                fields={{ reply: '' }}
                trigger={
                  <Button variant="ghost" size="sm">
                    <Trash2 />
                    {t('replyRemove')}
                  </Button>
                }
                title={t('replyRemoveTitle')}
                description={t('replyRemoveBody')}
                confirmLabel={t('replyRemove')}
              />
            ) : null}
            {!review.report ? (
              <OrderReviewReportDialog action={reportOrderReviewAction.bind(null, slug, orderId)} />
            ) : null}
          </div>
        ) : review.status === 'VISIBLE' && !review.reply ? (
          <Badge variant="secondary">{t('waitingReply')}</Badge>
        ) : null}
      </CardContent>
    </Card>
  );
}
