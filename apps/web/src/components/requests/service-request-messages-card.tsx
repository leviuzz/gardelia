import 'server-only';
import { MessageSquare } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getServiceRequestThread, type TenantContext } from '@floral/core';
import { ORDER_MESSAGE_LIMITS, PHOTO_LIMITS } from '@floral/domain';
import {
  markServiceRequestThreadReadAction,
  postServiceRequestMessageAction,
  removeServiceRequestMessagePhotoAction,
} from '@/app/app/[tenantSlug]/requests/actions';
import { MarkThreadRead } from '@/components/messages/mark-thread-read';
import { MessageComposer } from '@/components/messages/message-composer';
import { MessageThread, type MessageThreadItem } from '@/components/messages/message-thread';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { tenantRoutes } from '@/lib/routes';

/**
 * «Messaggi» nella pagina di una richiesta (M5-2, ADR-089): il filo con chi l'ha fatta per tutta la
 * squadra, il modulo finché è aperta e fino a 7 giorni dopo la chiusura, «Togli la foto» per
 * proprietario e gerente. Aprirla segna come letti i messaggi di chi compra (dopo il caricamento).
 */
export async function ServiceRequestMessagesCard({
  ctx,
  requestId,
  buyerName,
  pages,
}: {
  readonly ctx: TenantContext;
  readonly requestId: string;
  /** Il nome di chi l'ha fatta (il cliente del CRM), o null se ha eliminato il conto. */
  readonly buyerName: string | null;
  readonly pages: number;
}) {
  const thread = await getServiceRequestThread(ctx, requestId, pages);
  const t = await getTranslations('requests.messages');
  const slug = ctx.tenantSlug;
  const routes = tenantRoutes(slug);
  const items: MessageThreadItem[] = thread.messages.map((message) => ({
    id: message.id,
    side: message.authorKind === 'SHOP' ? 'own' : 'other',
    author:
      message.authorName ?? (message.authorKind === 'SHOP' ? ctx.tenantName : t('deletedAccount')),
    body: message.body,
    photo: message.hasPhoto
      ? {
          thumbUrl: routes.requests.messagePhoto(requestId, message.id, { thumb: true }),
          fullUrl: routes.requests.messagePhoto(requestId, message.id),
        }
      : null,
    photoGone: message.photoGone,
    at: message.createdAt,
    highlight: message.unread,
    removePhoto:
      thread.canRemovePhotos && message.hasPhoto
        ? removeServiceRequestMessagePhotoAction.bind(null, slug, requestId, message.id)
        : null,
    question: null,
    answer: null,
  }));
  return (
    <Card id="mensajes" className="scroll-mt-20" data-testid="request-messages-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MessageSquare className="size-4 text-muted-foreground" aria-hidden="true" />
          {buyerName ? t('title', { name: buyerName }) : t('titleNoName')}
        </CardTitle>
        <CardDescription>{t('subtitle')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {thread.hasOlder && pages < ORDER_MESSAGE_LIMITS.maxPages ? (
          <Link
            href={routes.requests.thread(requestId, { mensajes: pages + 1 })}
            scroll={false}
            className="block text-center text-sm font-medium text-primary hover:underline"
          >
            {t('older')}
          </Link>
        ) : null}
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <MessageThread items={items} timeZone={ctx.timezone} dividerLabel={t('unreadDivider')} />
        )}
        {thread.open && thread.canWrite ? (
          <MessageComposer
            id="request-message"
            action={postServiceRequestMessageAction.bind(null, slug, requestId)}
            maxSide={PHOTO_LIMITS.clientMaxSide}
            maxLength={ORDER_MESSAGE_LIMITS.body}
          />
        ) : !thread.open ? (
          <p className="text-sm text-muted-foreground">
            {buyerName ? t('closed') : t('closedNoAccount')}
          </p>
        ) : null}
        {thread.unreadCount > 0 ? (
          <MarkThreadRead action={markServiceRequestThreadReadAction.bind(null, slug, requestId)} />
        ) : null}
      </CardContent>
    </Card>
  );
}
