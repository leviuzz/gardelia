'use client';

import { Plus, Trash } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { Field, controlProps } from '@/components/form/field';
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
import { NativeSelect } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * «Agregar complemento» (M2-2): un accessorio o un florero attivo della fioreria, in fondo
 * all'elenco. Si vede in vetrina solo se è nel negozio.
 */
export function AddExtraDialog({
  action,
  candidates,
}: {
  readonly action: Action;
  readonly candidates: readonly {
    readonly id: string;
    readonly name: string;
    /** Il tipo, già nella lingua della pagina (es. «Florero o maceta»). */
    readonly type: string;
  }[];
}) {
  const t = useTranslations('catalog.extras');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const err = fieldError(state, 'extraItemId');
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" data-testid="extra-add">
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
          <Field id="extra-item" label={t('extra')} error={err} required>
            <NativeSelect
              {...controlProps('extra-item', err)}
              name="extraItemId"
              required
              defaultValue=""
            >
              <option value="" disabled>
                {t('extraPlaceholder')}
              </option>
              {candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {`${candidate.name} · ${candidate.type}`}
                </option>
              ))}
            </NativeSelect>
          </Field>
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

/** «Togli»: il complemento esce dall'elenco di questo prodotto (il prodotto resta nel catalogo). */
export function RemoveExtraButton({
  action,
  name,
}: {
  readonly action: Action;
  readonly name: string;
}) {
  const t = useTranslations('catalog.extras');
  return (
    <ConfirmActionDialog
      action={action}
      trigger={
        <Button variant="ghost" size="icon-sm" aria-label={t('removeAria', { name })}>
          <Trash />
        </Button>
      }
      title={t('removeTitle')}
      description={t('removeBody', { name })}
      confirmLabel={t('remove')}
    />
  );
}
