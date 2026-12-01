import {
  ArrowLeft,
  KeyRound,
  MailCheck,
  RotateCcw,
  ShieldUser,
  Store,
  UserPlus,
  UserX,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getPlatformPerson } from '@floral/core/admin';
import { PLATFORM_MEMBER_ROLES, PLATFORM_NOTE_MAX_LENGTH } from '@floral/domain';
import { PageHeader } from '@/components/page-header';
import { PlatformActiveBadge } from '@/components/platform/platform-badges';
import {
  StepUpCheckbox,
  StepUpDialog,
  StepUpSelect,
  StepUpTextField,
  StepUpTextarea,
} from '@/components/platform/step-up-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { orNotFound } from '@/lib/care-portal';
import { getPlatformContext, platformMetadata } from '@/lib/platform';
import { platformRoutes } from '@/lib/routes';
import {
  addPersonToShopAction,
  confirmPersonEmailAction,
  reactivatePersonAction,
  resetPersonTwoFactorAction,
  suspendPersonAction,
} from './actions';

export function generateMetadata(): Promise<Metadata> {
  return platformMetadata('platform.person.title');
}

/**
 * Pannello della piattaforma (ADR-099): la scheda di una persona. Aprirla va nel registro (una
 * volta ogni 10 minuti). Le azioni che non valgono non si mostrano: su sé stessi e su un altro
 * amministratore niente sospensione né azzeramento della verifica, con la frase del perché.
 */
export default async function PlatformPersonPage({
  params,
}: PageProps<'/piattaforma/persone/[userId]'>) {
  const { userId } = await params;
  const pctx = await getPlatformContext();
  const person = await orNotFound(getPlatformPerson(pctx, userId));
  const [t, tAll, format] = await Promise.all([
    getTranslations('platform'),
    getTranslations(),
    getFormatter(),
  ]);
  const date = (value: Date) => format.dateTime(value, { dateStyle: 'medium' });
  const yesNo = (value: boolean) => (value ? tAll('common.yes') : tAll('common.no'));
  const active = person.status === 'ACTIVE';
  const canChange = person.blocker === null;
  const note = (required: boolean, hint: string) => (
    <StepUpTextarea
      name="note"
      label={required ? t('shop.reasonLabel') : t('shop.noteLabel')}
      hint={hint}
      required={required}
      maxLength={PLATFORM_NOTE_MAX_LENGTH}
    />
  );

  return (
    <div className="space-y-6">
      <Link
        href={platformRoutes.people}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t('people.title')}
      </Link>
      <PageHeader
        title={<span className="break-words">{person.name}</span>}
        description={
          <span className="grid gap-2">
            <span className="break-all">{person.email}</span>
            <span className="flex flex-wrap gap-1.5">
              <PlatformActiveBadge status={person.status} testId="platform-person-status" />
              {person.platformRole === 'SUPER_ADMIN' ? (
                <Badge variant="info">
                  <ShieldUser aria-hidden="true" />
                  {t('person.admin')}
                </Badge>
              ) : null}
            </span>
          </span>
        }
      />

      {person.blocker ? (
        <Alert variant="info">
          <AlertDescription>{t(`person.blockers.${person.blocker}`)}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap gap-2" data-testid="platform-person-actions">
        {active && !person.emailVerified ? (
          <StepUpDialog
            action={confirmPersonEmailAction.bind(null, person.id)}
            trigger={
              <Button variant="outline">
                <MailCheck aria-hidden="true" />
                {t('person.confirmEmail.action')}
              </Button>
            }
            title={t('person.confirmEmail.title')}
            summary={<p>{t('person.confirmEmail.summary', { email: person.email })}</p>}
            confirmLabel={t('person.confirmEmail.action')}
          />
        ) : null}
        {active ? (
          <StepUpDialog
            action={addPersonToShopAction.bind(null, person.id)}
            trigger={
              <Button variant="outline">
                <UserPlus aria-hidden="true" />
                {t('person.addToShop.action')}
              </Button>
            }
            title={t('person.addToShop.title')}
            summary={<p>{t('person.addToShop.summary')}</p>}
            confirmLabel={t('person.addToShop.confirm')}
          >
            <StepUpTextField
              name="tenantSlug"
              label={t('person.addToShop.slugLabel')}
              hint={t('person.addToShop.slugHint')}
              autoComplete="off"
              maxLength={80}
              required
            />
            <StepUpSelect
              name="role"
              label={t('person.addToShop.roleLabel')}
              options={PLATFORM_MEMBER_ROLES.map((role) => ({
                value: role,
                label: tAll(`roles.${role}`),
              }))}
              defaultValue="STAFF"
              required
            />
          </StepUpDialog>
        ) : null}
        {canChange && person.twoFactorEnabled ? (
          <StepUpDialog
            action={resetPersonTwoFactorAction.bind(null, person.id)}
            trigger={
              <Button variant="outline">
                <KeyRound aria-hidden="true" />
                {t('person.resetTwoFactor.action')}
              </Button>
            }
            title={t('person.resetTwoFactor.title')}
            summary={<p>{t('person.resetTwoFactor.summary')}</p>}
            confirmLabel={t('person.resetTwoFactor.confirm')}
            confirmVariant="destructive"
          >
            <StepUpCheckbox
              name="identityChecked"
              label={t('person.resetTwoFactor.identityLabel')}
              hint={t('person.resetTwoFactor.identityHint')}
              required
            />
          </StepUpDialog>
        ) : null}
        {canChange && active ? (
          <StepUpDialog
            action={suspendPersonAction.bind(null, person.id)}
            trigger={
              <Button variant="outline" className="text-destructive">
                <UserX aria-hidden="true" />
                {t('person.suspend.action')}
              </Button>
            }
            title={t('person.suspend.title')}
            summary={<p>{t('person.suspend.summary')}</p>}
            confirmLabel={t('person.suspend.confirm')}
            confirmVariant="destructive"
          >
            {note(true, t('person.suspend.reasonHint'))}
          </StepUpDialog>
        ) : null}
        {canChange && !active ? (
          <StepUpDialog
            action={reactivatePersonAction.bind(null, person.id)}
            trigger={
              <Button variant="outline">
                <RotateCcw aria-hidden="true" />
                {t('person.reactivate.action')}
              </Button>
            }
            title={t('person.reactivate.title')}
            summary={<p>{t('person.reactivate.summary')}</p>}
            confirmLabel={t('person.reactivate.confirm')}
          >
            {note(false, t('shop.noteHint'))}
          </StepUpDialog>
        ) : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('person.data.title')}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 text-sm sm:grid-cols-3" data-testid="platform-person-data">
            <Item label={t('person.data.emailVerified')} value={yesNo(person.emailVerified)} />
            <Item
              label={t('person.data.twoFactor')}
              value={person.twoFactorEnabled ? t('twoFactorOn') : t('twoFactorOff')}
            />
            <Item
              label={t('person.data.password')}
              value={
                person.hasPassword ? t('person.data.passwordYes') : t('person.data.googleOnly')
              }
            />
            <Item label={t('person.data.created')} value={date(person.createdAt)} />
            <Item
              label={t('person.data.lastActive')}
              value={person.lastActiveAt ? date(person.lastActiveAt) : t('person.data.noSessions')}
            />
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Store className="size-4 text-primary" aria-hidden="true" />
            {t('person.shops.title')}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {person.memberships.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('person.shops.empty')}</p>
          ) : (
            <ul className="divide-y rounded-xl border text-sm" data-testid="platform-person-shops">
              {person.memberships.map((membership) => (
                <li
                  key={membership.membershipId}
                  className="flex flex-wrap items-center justify-between gap-2 p-3 sm:p-4"
                >
                  <span className="min-w-0">
                    <Link
                      href={platformRoutes.shop(membership.tenantId)}
                      prefetch={false}
                      className="font-medium break-words hover:underline"
                    >
                      {membership.tenantName}
                    </Link>
                    <span className="block font-mono text-xs break-all text-muted-foreground">
                      {membership.tenantSlug}
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-1.5">
                    <Badge variant="secondary">{tAll(`roles.${membership.role}`)}</Badge>
                    {membership.status === 'SUSPENDED' ? (
                      <Badge variant="muted">{t('shop.team.deactivated')}</Badge>
                    ) : null}
                    {membership.tenantStatus === 'ACTIVE' ? null : (
                      <Badge variant={membership.tenantStatus === 'SUSPENDED' ? 'danger' : 'muted'}>
                        {t(`statuses.${membership.tenantStatus}`)}
                      </Badge>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** Un dato della scheda: etichetta piccola e valore. */
function Item({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words">{value}</dd>
    </div>
  );
}
