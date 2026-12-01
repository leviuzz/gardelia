import { Flower2, MessageCircle } from 'lucide-react';
import { BRAND, whatsappLink } from '@floral/domain';
import { Button } from '@/components/ui/button';
import { Main } from '@/components/common/main';

/**
 * Cornice delle pagine aperte dal cliente senza account (link pubblici, disiscrizione): nome
 * della fioreria in alto, contenuto, contatto WhatsApp con la fioreria e firma del prodotto.
 */
export function PublicShell({
  shopName,
  logoSrc = null,
  contact,
  footer,
  legal,
  children,
}: {
  readonly shopName: string;
  /** Logo della fioreria accanto al nome (al posto del fiore), o null. */
  readonly logoSrc?: string | null;
  /** Pulsante "Escribir a la florería" (null se la fioreria non ha telefono). */
  readonly contact: {
    readonly phone: string;
    readonly text: string;
    readonly label: string;
  } | null;
  readonly footer: string;
  /** Link ai documenti legali (es. per gli ordini fatti online). */
  readonly legal?: React.ReactNode;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="min-h-dvh bg-[radial-gradient(ellipse_at_top,oklch(0.95_0.025_150),transparent_60%)]">
      <Main className="mx-auto w-full max-w-2xl px-4 pt-10 pb-16">
        <p className="mb-6 flex items-center gap-2 text-sm font-medium tracking-wide text-primary uppercase">
          {logoSrc ? (
            // eslint-disable-next-line @next/next/no-img-element -- logo servito dall'app; il nome accanto basta.
            <img
              src={logoSrc}
              alt=""
              className="size-10 shrink-0 rounded-xl border bg-white object-contain"
            />
          ) : (
            <Flower2 className="size-4" aria-hidden="true" />
          )}
          {shopName}
        </p>
        <div className="space-y-6 rounded-2xl border bg-card p-5 shadow-sm sm:p-8">{children}</div>
        {contact ? (
          <div className="mt-6 flex justify-center">
            <Button asChild variant="outline">
              <a
                href={whatsappLink(contact.phone, contact.text)}
                target="_blank"
                rel="noopener noreferrer"
              >
                <MessageCircle />
                {contact.label}
              </a>
            </Button>
          </div>
        ) : null}
        <p className="mt-6 text-center text-xs text-muted-foreground">{footer}</p>
        {legal ? <div className="mt-2">{legal}</div> : null}
      </Main>
    </div>
  );
}

/** Messaggio di link non valido, scaduto o disattivato. */
export function PublicInvalidLink({
  title,
  body,
  footer,
}: {
  readonly title: string;
  readonly body: string;
  readonly footer: string;
}) {
  return (
    <PublicShell shopName={BRAND.productName} contact={null} footer={footer}>
      <h1 className="font-display text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="text-sm text-muted-foreground">{body}</p>
    </PublicShell>
  );
}
