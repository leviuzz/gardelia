'use client';

import { ShoppingBag } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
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
import type { ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/** Una chiave nuova per il modulo (UUID v4), anche nei browser senza `crypto.randomUUID`. */
function newSubmitKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * M6-3b «Pedir consultas» in Mi Floral Care (solo chi vede i prezzi): il pacchetto del contratto,
 * con l'avviso che le domande comprate non si rimborsano a fine contratto, letto prima di chiedere.
 * La chiave d'invio fa sì che un doppio clic dia la stessa richiesta; il server legge domande e
 * prezzo dal contratto.
 */
export function MyAssistantPackDialog({
  action,
  summary,
}: {
  readonly action: Action;
  /** «100 consultas por $299.00», già scritto dal server. */
  readonly summary: string;
}) {
  const t = useTranslations('assistant.pack');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [submitKey, setSubmitKey] = useState(newSubmitKey);
  const [, formAction] = useToastActionState(action, () => {
    setOpen(false);
    setSubmitKey(newSubmitKey());
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="w-full sm:w-auto" data-testid="my-assistant-pack-open">
          <ShoppingBag aria-hidden="true" />
          {t('open')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('body', { summary })}</DialogDescription>
        </DialogHeader>
        <p className="rounded-xl bg-muted/60 p-3 text-sm" data-testid="my-assistant-pack-notice">
          {t('notRefunded')}
        </p>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          <input type="hidden" name="submitKey" value={submitKey} />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton className="w-full sm:w-auto">{t('submit')}</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
