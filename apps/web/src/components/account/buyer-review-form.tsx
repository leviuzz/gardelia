'use client';

import { Send } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { ORDER_REVIEW_LIMITS } from '@floral/domain';
import { Field, controlProps } from '@/components/form/field';
import { SubmitButton } from '@/components/form/submit-button';
import { StarRatingInput } from '@/components/reviews/star-rating-input';
import { Textarea } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

/**
 * «Publicar opinión» (M8-2): le stelle (obbligatorie) e «Cuéntanos más» (facoltativo, fino a 500
 * caratteri). Prima di pubblicare la persona legge come si vedrà nella tienda (`publicAs`).
 */
export function BuyerReviewForm({
  action,
  publicAs,
}: {
  readonly action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  readonly publicAs: string;
}) {
  const t = useTranslations('account.orderPage.review');
  const [state, formAction] = useToastActionState(action);
  const ratingErr = fieldError(state, 'rating');
  const commentErr = fieldError(state, 'comment');
  return (
    <form
      action={formAction}
      onSubmit={preserveOnSubmit(formAction)}
      className="grid gap-4"
      data-testid="buyer-review-form"
      noValidate
    >
      <StarRatingInput
        name="rating"
        legend={t('stars')}
        labels={[1, 2, 3, 4, 5].map((count) => t('starOption', { count }))}
        error={ratingErr}
        errorId="review-rating-error"
      />
      <Field id="review-comment" label={t('comment')} hint={t('commentHint')} error={commentErr}>
        <Textarea
          {...controlProps('review-comment', commentErr, true)}
          name="comment"
          maxLength={ORDER_REVIEW_LIMITS.comment}
          rows={4}
        />
      </Field>
      <p className="text-sm text-muted-foreground">{publicAs}</p>
      <div>
        <SubmitButton icon={<Send aria-hidden="true" />} className="w-full sm:w-auto">
          {t('publish')}
        </SubmitButton>
      </div>
    </form>
  );
}
