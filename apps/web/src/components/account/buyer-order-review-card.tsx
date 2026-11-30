import 'server-only';
import { EyeOff, MessageSquareQuote, Trash2 } from 'lucide-react';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { BuyerOrderDetailDto } from '@floral/core';
import { deleteBuyerReviewAction, publishBuyerReviewAction } from '@/app/cuenta/pedidos/actions';
import { BuyerReviewForm } from '@/components/account/buyer-review-form';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { Stars } from '@/components/reviews/stars';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

/**
 * «¿Cómo te fue?» nella pagina di un ordine online del conto (M8-2, ADR-094): dopo la consegna o il
 * ritiro, fino a 30 giorni dopo, le stelle e un commento facoltativo; poi la sua opinione con la
 * risposta della fioreria e «Eliminar mi opinión» (entro i 30 giorni se ne scrive un'altra). Una
 * nascosta da Gardelia lo dice e non si cancella. Niente se non c'è niente da mostrare né da fare.
 * Le email portano a `#opinion`.
 */
export async function BuyerOrderReviewCard({
  detail,
  authorLabel,
}: {
  readonly detail: BuyerOrderDetailDto;
  /** Il nome pubblico della persona («Lucía P.»); null senza un nome nel conto. */
  readonly authorLabel: string | null;
}) {
  const { review, shop, orderId } = detail;
  if (!review.mine && !review.canWrite) return null;
  const t = await getTranslations('account.orderPage.review');
  const format = await getFormatter();
  const day = (value: Date) =>
    format.dateTime(value, { day: 'numeric', month: 'long', timeZone: shop.timezone });
  const until = review.until ? day(review.until) : null;
  const mine = review.mine;

  return (
    <Card id="opinion" className="scroll-mt-20" data-testid="buyer-review">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MessageSquareQuote className="size-4 text-primary" aria-hidden="true" />
          {mine ? t('yours') : t('title')}
        </CardTitle>
        {!mine && until ? (
          <CardDescription>{t('body', { shop: shop.name, date: until })}</CardDescription>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {mine ? (
          <>
            <div className="space-y-2" data-testid="buyer-review-mine">
              <Stars rating={mine.rating} label={t('starsLabel', { rating: mine.rating })} />
              {mine.comment ? (
                <p className="text-sm break-words whitespace-pre-line">{mine.comment}</p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                {t('writtenOn', { date: day(mine.createdAt) })}
              </p>
            </div>
            {mine.reply ? (
              <div
                className="space-y-1 border-l-2 border-primary/40 pl-3"
                data-testid="buyer-review-reply"
              >
                <p className="text-sm font-medium">{t('replyFrom', { shop: shop.name })}</p>
                <p className="text-sm break-words whitespace-pre-line">{mine.reply}</p>
              </div>
            ) : null}
            {mine.hidden ? (
              <Alert variant="warning" data-testid="buyer-review-hidden">
                <EyeOff aria-hidden="true" />
                <AlertDescription>{t('hidden')}</AlertDescription>
              </Alert>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t('publicAs', { shop: shop.name, name: authorLabel ?? t('anonymous') })}
              </p>
            )}
            {review.canDelete ? (
              <ConfirmActionDialog
                action={deleteBuyerReviewAction.bind(null, orderId)}
                trigger={
                  <Button variant="outline" size="sm">
                    <Trash2 />
                    {t('delete')}
                  </Button>
                }
                title={t('deleteTitle')}
                description={until ? t('deleteBody', { date: until }) : t('deleteBodyLate')}
                confirmLabel={t('deleteConfirm')}
              />
            ) : null}
          </>
        ) : (
          <BuyerReviewForm
            action={publishBuyerReviewAction.bind(null, orderId)}
            publicAs={t('publicAs', { shop: shop.name, name: authorLabel ?? t('anonymous') })}
          />
        )}
      </CardContent>
    </Card>
  );
}
