import 'server-only';
import { MessageSquare } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { BuyerRequestThreadDto } from '@floral/core';
import { ORDER_MESSAGE_LIMITS, PHOTO_LIMITS } from '@floral/domain';
import {
  markServiceRequestReadAction,
  postServiceRequestMessageAction,
} from '@/app/cuenta/solicitudes/actions';
import { MarkThreadRead } from '@/components/messages/mark-thread-read';
import { MessageComposer } from '@/components/messages/message-composer';
import { MessageThread, type MessageThreadItem } from '@/components/messages/message-thread';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { accountRoutes } from '@/lib/routes';

/**
 * «Mensajes con …» nella pagina di una richiesta del conto (M5-2, ADR-089): il filo con la fioreria
 * e il modulo finché la richiesta è aperta e fino a 7 giorni dopo la chiusura; poi si legge e basta.
 * Aprirla toglie il «nuevo» ai messaggi della fioreria (dopo il caricamento).
 */
export async function BuyerRequestMessagesCard({
  requestId,
  thread,
  shopName,
  pages,
  timeZone,
}: {
  readonly requestId: string;
  readonly thread: BuyerRequestThreadDto;
  readonly shopName: string;
  readonly pages: number;
  readonly timeZone: string;
}) {
  const t = await getTranslations('account.requests.messages');
  const items: MessageThreadItem[] = thread.messages.map((message) => ({
    id: message.id,
    side: message.authorKind === 'BUYER' ? 'own' : 'other',
    author: message.authorKind === 'BUYER' ? t('you') : (message.authorName ?? shopName),
    body: message.body,
    photo: message.hasPhoto
      ? {
          thumbUrl: accountRoutes.requests.messagePhoto(requestId, message.id, { thumb: true }),
          fullUrl: accountRoutes.requests.messagePhoto(requestId, message.id),
        }
      : null,
    photoGone: message.photoGone,
    at: message.createdAt,
    highlight: message.unread,
    removePhoto: null,
    question: null,
    answer: null,
  }));
  return (
    <Card id="mensajes" className="scroll-mt-20" data-testid="buyer-request-messages">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <MessageSquare className="size-4 text-muted-foreground" aria-hidden="true" />
          {t('title', { shop: shopName })}
        </CardTitle>
        {thread.open ? <CardDescription>{t('subtitle')}</CardDescription> : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {thread.hasOlder && pages < ORDER_MESSAGE_LIMITS.maxPages ? (
          <Link
            href={accountRoutes.requests.thread(requestId, { mensajes: pages + 1 })}
            scroll={false}
            className="block text-center text-sm font-medium text-primary hover:underline"
          >
            {t('older')}
          </Link>
        ) : null}
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <MessageThread items={items} timeZone={timeZone} dividerLabel={t('newDivider')} />
        )}
        {thread.open ? (
          <MessageComposer
            id="buyer-request-message"
            action={postServiceRequestMessageAction.bind(null, requestId)}
            maxSide={PHOTO_LIMITS.clientMaxSide}
            maxLength={ORDER_MESSAGE_LIMITS.body}
          />
        ) : (
          <p className="text-sm text-muted-foreground">{t('closed')}</p>
        )}
        {thread.unreadCount > 0 ? (
          <MarkThreadRead action={markServiceRequestReadAction.bind(null, requestId)} />
        ) : null}
      </CardContent>
    </Card>
  );
}
