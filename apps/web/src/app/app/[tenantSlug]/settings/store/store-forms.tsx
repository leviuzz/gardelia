'use client';

import { Copy, Download, Eye, ExternalLink, ImageIcon, MessageCircle, Trash } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useActionState, useState } from 'react';
import { toast } from 'sonner';
import {
  DEFAULT_SAME_DAY_CUTOFF_MINUTES,
  MARKETPLACE_ORDER_LIMITS,
  PHOTO_LIMITS,
  STORE_FULFILLMENT_OPTIONS,
  STORE_LIMITS,
  STORE_PAYMENT_METHODS,
  formatTimeOfDay,
  type StoreFulfillment,
  type StoreImageKind,
  type StorePaymentMethod,
} from '@floral/domain';
import { ActionButton } from '@/components/form/action-button';
import { PhotoFilesField, PhotoUploadFooter } from '@/components/photos/photo-upload-parts';
import { usePhotoUpload } from '@/components/photos/use-photo-upload';
import { QrCode, qrPngBlob } from '@/components/security/qr-code';
import { Field, controlProps } from '@/components/form/field';
import { SubmitButton } from '@/components/form/submit-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, NativeSelect, Textarea } from '@/components/ui/input';
import { fieldError, idleState, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useActionToast } from '@/lib/use-action-toast';
import { cn } from '@/lib/utils';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/** Cosa vede il cliente oltre ai prodotti: presentazione e come pagare (pagamento diretto). */
export function StoreInfoForm({
  action,
  defaults,
}: {
  readonly action: Action;
  readonly defaults: {
    readonly description: string;
    readonly paymentMethods: readonly StorePaymentMethod[];
    readonly paymentInstructions: string;
  };
}) {
  const t = useTranslations('store');
  const tc = useTranslations('common');
  const [state, formAction] = useActionState(action, idleState);
  useActionToast(state);
  const err = (field: string) => fieldError(state, field);
  return (
    <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-5">
      <Field
        id="store-description"
        label={t('description')}
        hint={t('descriptionHint')}
        error={err('description')}
      >
        <Textarea
          {...controlProps('store-description', err('description'), true)}
          name="description"
          defaultValue={defaults.description}
          maxLength={STORE_LIMITS.description}
          rows={3}
        />
      </Field>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t('paymentMethods')}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {STORE_PAYMENT_METHODS.map((method) => (
            <label
              key={method}
              className="flex cursor-pointer items-center gap-3 rounded-xl border p-3"
            >
              <Checkbox
                name="paymentMethods"
                value={method}
                defaultChecked={defaults.paymentMethods.includes(method)}
              />
              <span className="text-sm">{t(`payment.${method}`)}</span>
            </label>
          ))}
        </div>
        {err('paymentMethods') ? (
          <p className="text-sm text-destructive">{err('paymentMethods')}</p>
        ) : (
          <p className="text-xs text-muted-foreground">{t('paymentMethodsHint')}</p>
        )}
      </fieldset>
      <Field
        id="store-payment-instructions"
        label={t('paymentInstructions')}
        hint={t('paymentInstructionsHint')}
        error={err('paymentInstructions')}
      >
        <Textarea
          {...controlProps('store-payment-instructions', err('paymentInstructions'), true)}
          name="paymentInstructions"
          defaultValue={defaults.paymentInstructions}
          maxLength={STORE_LIMITS.paymentInstructions}
          rows={2}
        />
      </Field>
      <SubmitButton className="w-fit">{tc('save')}</SubmitButton>
    </form>
  );
}

/**
 * Politiche della fioreria (M1): cambi, cancellazioni e sostituzioni, scritte da lei. Chi compra le
 * legge nella vetrina e nel riepilogo prima di inviare l'ordine. Gardelia non propone testi legali.
 */
export function StorePoliciesForm({
  action,
  defaults,
}: {
  readonly action: Action;
  readonly defaults: {
    readonly policyChanges: string;
    readonly policyCancellations: string;
    readonly policySubstitutions: string;
  };
}) {
  const t = useTranslations('store.policies');
  const [state, formAction] = useActionState(action, idleState);
  useActionToast(state);
  const err = (field: string) => fieldError(state, field);
  const fields = [
    { name: 'policyChanges', id: 'store-policy-changes' },
    { name: 'policyCancellations', id: 'store-policy-cancellations' },
    { name: 'policySubstitutions', id: 'store-policy-substitutions' },
  ] as const;
  return (
    <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-5">
      {fields.map((field) => (
        <Field
          key={field.name}
          id={field.id}
          label={t(`${field.name}.label`)}
          hint={t(`${field.name}.hint`)}
          error={err(field.name)}
        >
          <Textarea
            {...controlProps(field.id, err(field.name), true)}
            name={field.name}
            defaultValue={defaults[field.name]}
            maxLength={STORE_LIMITS.policy}
            rows={3}
          />
        </Field>
      ))}
      <SubmitButton className="w-fit">{t('save')}</SubmitButton>
    </form>
  );
}

/**
 * «Confezione a mazzo» (es-MX «Ármalo en ramo», M2-2): chi compra dei fiori a stelo li chiede
 * confezionati, al prezzo per mazzo deciso qui (anche 0) e con la carta scelta qui (facoltativa:
 * se ha almeno due colori, il colore lo sceglie il cliente). Il prezzo lo rifà sempre il server.
 */
export function StoreArrangeForm({
  action,
  defaults,
  papers,
  paperGone,
}: {
  readonly action: Action;
  readonly defaults: {
    readonly enabled: boolean;
    /** Il prezzo per mazzo già scritto come nel campo (es. «80.00»), o vuoto. */
    readonly fee: string;
    readonly paperItemId: string;
  };
  /** Le carte attive della fioreria, con i colori (già nella lingua della pagina) se sono almeno due. */
  readonly papers: readonly {
    readonly id: string;
    readonly name: string;
    readonly colors: readonly string[];
  }[];
  /** La carta salvata non è più una carta attiva: la confezione si fa senza scegliere il colore. */
  readonly paperGone: boolean;
}) {
  const t = useTranslations('store.arrange');
  const [state, formAction] = useActionState(action, idleState);
  useActionToast(state);
  const err = (field: string) => fieldError(state, field);
  const [paperId, setPaperId] = useState(paperGone ? '' : defaults.paperItemId);
  const paper = papers.find((entry) => entry.id === paperId);
  return (
    <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-5">
      <label className="flex cursor-pointer items-start gap-3 rounded-xl border p-4">
        <Checkbox name="enabled" defaultChecked={defaults.enabled} className="mt-0.5" />
        <span className="grid gap-1">
          <span className="text-sm font-medium">{t('enabled')}</span>
          <span className="text-sm text-muted-foreground">{t('enabledHint')}</span>
        </span>
      </label>
      <Field
        id="store-arrange-fee"
        label={t('fee')}
        hint={t('feeHint')}
        error={err('fee')}
        className="sm:max-w-xs"
      >
        <Input
          {...controlProps('store-arrange-fee', err('fee'), true)}
          name="fee"
          inputMode="decimal"
          defaultValue={defaults.fee}
          placeholder="80"
        />
      </Field>
      <Field
        id="store-arrange-paper"
        label={t('paper')}
        hint={t('paperHint')}
        error={err('paperItemId')}
        className="sm:max-w-md"
      >
        <NativeSelect
          {...controlProps('store-arrange-paper', err('paperItemId'), true)}
          name="paperItemId"
          value={paperId}
          onChange={(event) => setPaperId(event.target.value)}
        >
          <option value="">{t('paperNone')}</option>
          {papers.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {paper ? (
        <p className="text-sm text-muted-foreground" data-testid="store-arrange-colors">
          {paper.colors.length > 0
            ? t('paperColors', { colors: paper.colors.join(', ') })
            : t('paperOneColor')}
        </p>
      ) : null}
      {paperGone ? (
        <Alert variant="warning">
          <AlertDescription>{t('paperGone')}</AlertDescription>
        </Alert>
      ) : null}
      {papers.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('noPapers')}</p>
      ) : null}
      <SubmitButton className="w-fit">{t('save')}</SubmitButton>
    </form>
  );
}

/**
 * «Disegna il tuo ramo» (M9-1, ADR-092): accesa o spenta. Si accende solo con gli ordini online
 * accesi (il servizio e il database lo ricontrollano); spenta, la casella resta per spegnerla.
 */
export function StoreDesignerForm({
  action,
  enabled,
  canEnable,
  ordersEnabled,
}: {
  readonly action: Action;
  readonly enabled: boolean;
  /** Si può accendere: ordini online accesi e Designer di bouquet nel piano (spegnere vale sempre). */
  readonly canEnable: boolean;
  readonly ordersEnabled: boolean;
}) {
  const t = useTranslations('store.designer');
  const [state, formAction] = useActionState(action, idleState);
  useActionToast(state);
  return (
    <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-5">
      <label className="flex cursor-pointer items-start gap-3 rounded-xl border p-4">
        <Checkbox
          name="enabled"
          defaultChecked={enabled}
          disabled={!canEnable && !enabled}
          className="mt-0.5"
        />
        <span className="grid gap-1">
          <span className="text-sm font-medium">{t('enabled')}</span>
          <span className="text-sm text-muted-foreground">
            {ordersEnabled ? t('enabledHint') : t('needsOrders')}
          </span>
        </span>
      </label>
      <SubmitButton className="w-fit" disabled={!canEnable && !enabled}>
        {t('save')}
      </SubmitButton>
    </form>
  );
}

/**
 * "Pedidos en línea" (ADR-067): se chi compra può ordinare dalla pagina e con quanto anticipo.
 * Accenderli richiede un modo di pagare e il telefono (il servizio lo ricontrolla). M3-3: anche se lo
 * staff può accettare e rifiutare gli ordini online (spento di default).
 */
/** L'ora limite proposta per gli ordini di oggi (14:00), "HH:MM". */
const DEFAULT_CUTOFF = formatTimeOfDay(DEFAULT_SAME_DAY_CUTOFF_MINUTES);

export function OnlineOrdersForm({
  action,
  defaults,
  canEnable,
}: {
  readonly action: Action;
  readonly defaults: {
    readonly ordersEnabled: boolean;
    readonly minLeadDays: number;
    readonly staffCanAccept: boolean;
    /** M4-1: come consegna, l'ora limite di oggi ("HH:MM" o vuota), i giorni per accettare. */
    readonly fulfillment: StoreFulfillment;
    readonly sameDayCutoff: string | null;
    readonly acceptDays: number;
  };
  /** Falso se manca qualcosa per accenderli (l'elenco lo mostra la pagina). */
  readonly canEnable: boolean;
}) {
  const t = useTranslations('store.orders');
  const [state, formAction] = useActionState(action, idleState);
  useActionToast(state);
  const err = (field: string) => fieldError(state, field);
  // L'ora limite conta solo con «Anche in giornata»: il campo si vede solo lì.
  const [leadDays, setLeadDays] = useState(String(defaults.minLeadDays));
  return (
    <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-5">
      <label className="flex cursor-pointer items-start gap-3 rounded-xl border p-4">
        <Checkbox
          name="ordersEnabled"
          defaultChecked={defaults.ordersEnabled}
          disabled={!canEnable && !defaults.ordersEnabled}
          className="mt-0.5"
        />
        <span className="grid gap-1">
          <span className="text-sm font-medium">{t('enabled')}</span>
          <span className="text-sm text-muted-foreground">{t('enabledHint')}</span>
        </span>
      </label>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t('fulfillment')}</legend>
        {STORE_FULFILLMENT_OPTIONS.map((option) => (
          <label
            key={option}
            className="flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5"
          >
            <input
              type="radio"
              name="fulfillment"
              value={option}
              defaultChecked={defaults.fulfillment === option}
              className="size-4 accent-primary"
            />
            {t(`fulfillmentOptions.${option}`)}
          </label>
        ))}
        {err('fulfillment') ? (
          <p className="text-sm text-destructive">{err('fulfillment')}</p>
        ) : null}
      </fieldset>
      <Field
        id="store-lead-days"
        label={t('leadDays')}
        hint={t('leadDaysHint')}
        error={err('minLeadDays')}
        className="sm:max-w-xs"
      >
        <NativeSelect
          {...controlProps('store-lead-days', err('minLeadDays'), true)}
          name="minLeadDays"
          value={leadDays}
          onChange={(event) => setLeadDays(event.target.value)}
        >
          {Array.from({ length: MARKETPLACE_ORDER_LIMITS.leadDaysMax + 1 }, (_, days) => (
            <option key={days} value={days}>
              {t('leadDaysOption', { count: days })}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {leadDays === '0' ? (
        <Field
          id="store-same-day-cutoff"
          label={t('sameDayCutoff')}
          hint={t('sameDayCutoffHint')}
          error={err('sameDayCutoff')}
          className="sm:max-w-xs"
          required
        >
          <Input
            {...controlProps('store-same-day-cutoff', err('sameDayCutoff'), true)}
            name="sameDayCutoff"
            type="time"
            step={900}
            defaultValue={defaults.sameDayCutoff ?? DEFAULT_CUTOFF}
            required
          />
        </Field>
      ) : null}
      <Field
        id="store-accept-days"
        label={t('acceptDays')}
        hint={t('acceptDaysHint')}
        error={err('acceptDays')}
        className="sm:max-w-xs"
      >
        <NativeSelect
          {...controlProps('store-accept-days', err('acceptDays'), true)}
          name="acceptDays"
          defaultValue={String(defaults.acceptDays)}
        >
          {Array.from(
            {
              length:
                MARKETPLACE_ORDER_LIMITS.acceptDaysMax - MARKETPLACE_ORDER_LIMITS.acceptDaysMin + 1,
            },
            (_, index) => MARKETPLACE_ORDER_LIMITS.acceptDaysMin + index,
          ).map((days) => (
            <option key={days} value={days}>
              {t('acceptDaysOption', { count: days })}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <label className="flex cursor-pointer items-start gap-3 rounded-xl border p-4">
        <Checkbox
          name="staffCanAccept"
          defaultChecked={defaults.staffCanAccept}
          className="mt-0.5"
          data-testid="store-staff-can-accept"
        />
        <span className="grid gap-1">
          <span className="text-sm font-medium">{t('staffCanAccept')}</span>
          <span className="text-sm text-muted-foreground">{t('staffCanAcceptHint')}</span>
        </span>
      </label>
      {/* Nome proprio: nella pagina c'è anche il "Guardar" della presentazione. */}
      <SubmitButton className="w-fit">{t('save')}</SubmitButton>
    </form>
  );
}

/** Indirizzo della tienda pubblicata: copiarlo, aprirlo, mandarlo su WhatsApp. */
export function StoreLinkCard({
  url,
  whatsappHref,
  published,
  previewHref,
  qrFileName,
}: {
  readonly url: string;
  readonly whatsappHref: string;
  /** Prima di pubblicare il link si prepara (copia, QR) ma non si apre né si condivide. */
  readonly published: boolean;
  readonly previewHref: string;
  readonly qrFileName: string;
}) {
  const t = useTranslations('store');

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t('copied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  }

  async function downloadQr() {
    try {
      const href = URL.createObjectURL(await qrPngBlob(url));
      const link = document.createElement('a');
      link.href = href;
      link.download = qrFileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch {
      toast.error(t('qrFailed'));
    }
  }

  return (
    <div className="grid gap-4" data-testid="store-link">
      <div className="grid gap-2">
        <div className="flex gap-2">
          <Input
            readOnly
            value={url}
            aria-label={t('linkLabel')}
            onFocus={(event) => event.currentTarget.select()}
            className="min-w-0 flex-1 font-mono text-xs"
          />
          <Button type="button" variant="outline" onClick={() => void copy()}>
            <Copy />
            {t('copy')}
          </Button>
        </div>
        {published ? null : <p className="text-sm text-muted-foreground">{t('linkPending')}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {published ? (
          <>
            <Button asChild variant="secondary">
              <a href={url} target="_blank" rel="noopener noreferrer">
                <ExternalLink />
                {t('open')}
              </a>
            </Button>
            <Button asChild variant="secondary">
              <a href={whatsappHref} target="_blank" rel="noopener noreferrer">
                <MessageCircle />
                {t('shareWhatsapp')}
              </a>
            </Button>
          </>
        ) : null}
        <Button asChild variant="secondary">
          <Link href={previewHref}>
            <Eye />
            {t('preview.open')}
          </Link>
        </Button>
      </div>
      {/* QR del negozio (M1-2): il link non cambia mai, quindi un QR stampato resta valido. */}
      <div className="flex flex-col gap-3 rounded-xl border p-3 sm:flex-row sm:items-center">
        <QrCode value={url} label={t('qrAlt', { url })} size={128} />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-sm font-medium">{t('qrTitle')}</p>
          <p className="text-sm text-muted-foreground">{t('qrHint')}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void downloadQr()}>
            <Download />
            {t('qrDownload')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Logo (quadrato, piccolo accanto al nome) o foto di copertina (larga, in alto nella pagina):
 * anteprima, caricamento di una foto (ridotta nel browser come quelle del catalogo) e "Quitar".
 */
export function StoreImageField({
  kind,
  imageSrc,
  upload,
  removeAction,
}: {
  readonly kind: StoreImageKind;
  /** Anteprima dell'immagine attuale, o null. */
  readonly imageSrc: string | null;
  readonly upload: (formData: FormData) => Promise<ActionState>;
  readonly removeAction: Action;
}) {
  const t = useTranslations('store');
  const state = usePhotoUpload(upload, { maxFiles: 1, maxSide: PHOTO_LIMITS.clientMaxSide });
  const isLogo = kind === 'LOGO';
  const preview = isLogo ? 'size-24 rounded-2xl' : 'aspect-[3/1] w-full rounded-xl';
  return (
    <div className="grid gap-3">
      <div>
        <p className="text-sm font-medium">{isLogo ? t('logo') : t('cover')}</p>
        <p className="text-xs text-muted-foreground">{isLogo ? t('logoHint') : t('coverHint')}</p>
      </div>
      <div
        className={cn('flex items-center justify-center overflow-hidden border bg-muted', preview)}
      >
        {imageSrc ? (
          // eslint-disable-next-line @next/next/no-img-element -- immagine privata servita dall'app.
          <img
            src={imageSrc}
            alt={isLogo ? t('logo') : t('cover')}
            className={isLogo ? 'size-full bg-white object-contain' : 'size-full object-cover'}
          />
        ) : (
          <ImageIcon className="size-6 text-muted-foreground" aria-hidden="true" />
        )}
      </div>
      <form method="post" onSubmit={state.onSubmit} className="space-y-3">
        <PhotoFilesField
          id={`store-image-${kind.toLowerCase()}`}
          label={isLogo ? t('logoFile') : t('coverFile')}
          hint={t('imageFileHint')}
          error={state.fieldErrors['files'] ?? state.fieldErrors['file']}
          multiple={false}
        />
        <PhotoUploadFooter
          state={state}
          submitLabel={
            imageSrc
              ? isLogo
                ? t('changeLogo')
                : t('changeCover')
              : isLogo
                ? t('uploadLogo')
                : t('uploadCover')
          }
        />
      </form>
      {imageSrc ? (
        <ActionButton action={removeAction} variant="ghost" icon={<Trash />} className="w-fit">
          {isLogo ? t('removeLogo') : t('removeCover')}
        </ActionButton>
      ) : null}
    </div>
  );
}
