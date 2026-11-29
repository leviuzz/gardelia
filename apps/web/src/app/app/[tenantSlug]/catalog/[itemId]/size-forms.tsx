'use client';

import { PencilLine, Plus, Unlink } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { CATALOG_SIZE_LIMITS } from '@floral/domain';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { Field, controlProps } from '@/components/form/field';
import { RadioCard } from '@/components/form/radio-card';
import { SubmitButton } from '@/components/form/submit-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input, NativeSelect } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * «Aggiungi una misura» (M2-1): il nome della misura, quello del principale se non l'ha ancora, e
 * come nasce: una copia di questo prodotto con il prezzo nuovo, o un prodotto che la fioreria ha già.
 */
export function AddSizeDialog({
  action,
  needsMainLabel,
  candidates,
}: {
  readonly action: Action;
  readonly needsMainLabel: boolean;
  readonly candidates: readonly { readonly id: string; readonly name: string }[];
}) {
  const t = useTranslations('catalog.sizes');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'copy' | 'link'>('copy');
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const err = (field: string) => fieldError(state, field);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" data-testid="size-add">
          <Plus />
          {t('add')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('addTitle')}</DialogTitle>
          <DialogDescription>{t('addBody')}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          {needsMainLabel ? (
            <Field
              id="size-main-label"
              label={t('mainLabel')}
              hint={t('mainLabelHint')}
              error={err('mainLabel')}
              required
            >
              <Input
                {...controlProps('size-main-label', err('mainLabel'), true)}
                name="mainLabel"
                maxLength={CATALOG_SIZE_LIMITS.label}
                placeholder={t('mainLabelPlaceholder')}
                required
              />
            </Field>
          ) : null}
          <Field id="size-label" label={t('label')} error={err('label')} required>
            <Input
              {...controlProps('size-label', err('label'))}
              name="label"
              maxLength={CATALOG_SIZE_LIMITS.label}
              placeholder={t('labelPlaceholder')}
              required
            />
          </Field>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">{t('mode')}</legend>
            <RadioCard
              name="mode"
              value="copy"
              checked={mode === 'copy'}
              onChange={() => setMode('copy')}
            >
              <span className="block">{t('modeCopy')}</span>
              <span className="block text-xs font-normal text-muted-foreground">
                {t('modeCopyHint')}
              </span>
            </RadioCard>
            {candidates.length > 0 ? (
              <RadioCard
                name="mode"
                value="link"
                checked={mode === 'link'}
                onChange={() => setMode('link')}
              >
                <span className="block">{t('modeLink')}</span>
                <span className="block text-xs font-normal text-muted-foreground">
                  {t('modeLinkHint')}
                </span>
              </RadioCard>
            ) : null}
          </fieldset>
          {mode === 'copy' ? (
            <Field id="size-price" label={t('price')} error={err('price')} required>
              <Input
                {...controlProps('size-price', err('price'))}
                name="price"
                inputMode="decimal"
                required
              />
            </Field>
          ) : (
            <Field id="size-existing" label={t('existing')} error={err('existingItemId')} required>
              <NativeSelect
                {...controlProps('size-existing', err('existingItemId'))}
                name="existingItemId"
                required
                defaultValue=""
              >
                <option value="" disabled>
                  {t('existingPlaceholder')}
                </option>
                {candidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton className="w-full sm:w-auto">{t('addSubmit')}</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** «Cambia nome» di una misura (o del principale del gruppo). */
export function RenameSizeDialog({
  action,
  current,
}: {
  readonly action: Action;
  readonly current: string;
}) {
  const t = useTranslations('catalog.sizes');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const err = fieldError(state, 'label');
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={t('renameAria', { name: current })}>
          <PencilLine />
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('renameTitle')}</DialogTitle>
          <DialogDescription>{t('renameBody')}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          <Field id="size-rename" label={t('label')} error={err} required>
            <Input
              {...controlProps('size-rename', err)}
              name="label"
              defaultValue={current}
              maxLength={CATALOG_SIZE_LIMITS.label}
              required
            />
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton className="w-full sm:w-auto">{tc('save')}</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** «Togli dalle misure»: il prodotto torna da solo, fuori dal negozio. */
export function RemoveSizeButton({
  action,
  name,
}: {
  readonly action: Action;
  readonly name: string;
}) {
  const t = useTranslations('catalog.sizes');
  return (
    <ConfirmActionDialog
      action={action}
      trigger={
        <Button variant="ghost" size="icon-sm" aria-label={t('removeAria', { name })}>
          <Unlink />
        </Button>
      }
      title={t('removeTitle')}
      description={t('removeBody', { name })}
      confirmLabel={t('remove')}
    />
  );
}
