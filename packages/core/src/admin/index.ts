/**
 * Il pannello della piattaforma (`@floral/core/admin`, ADR-099): solo per l'amministratore della
 * piattaforma, dalle pagine `/piattaforma` del web (ESLint vieta di importarlo altrove). Ogni servizio
 * vuole un `PlatformContext`, che nasce solo da `resolvePlatformAccess`.
 */
export {
  assertPlatformContext,
  resolvePlatformAccess,
  type PlatformAccess,
  type PlatformContext,
  type ResolvePlatformAccessInput,
} from './context';
export {
  checkPlatformStepUp,
  platformStepUpLockedUntil,
  type PlatformStepUpResult,
} from './step-up';
export { PLATFORM_TEST_ERROR_MESSAGE, sendPlatformTestError } from './monitoring';
export { getPlatformOverview, type PlatformOverviewDto, type PlatformSpendDto } from './overview';
export {
  changePlatformShopPlan,
  getPlatformShop,
  grantPlatformShopCredits,
  listPlatformShops,
  reactivatePlatformShop,
  suspendPlatformShop,
  type PlatformShopDto,
  type PlatformShopListItemDto,
  type PlatformShopMailDeps,
  type PlatformShopMemberDto,
  type PlatformShopQuery,
} from './shops';
export {
  addPlatformPersonToShop,
  confirmPlatformPersonEmail,
  findPlatformPersonByEmail,
  getPlatformPerson,
  reactivatePlatformPerson,
  resetPlatformPersonTwoFactor,
  suspendPlatformPerson,
  type PlatformPersonDto,
  type PlatformPersonMembershipDto,
} from './people';
export { listPlatformReviews, moderatePlatformReview } from './reviews';
export { listPlatformLog, type PlatformLogQuery } from './log';
export { getPlatformSwitchesForPanel, setPlatformSwitch } from './switches';
export type { PlatformLogRowDto, PlatformPage } from './internals';
// I risultati delle modifiche (il web non importa `@floral/core/platform`).
export type { GrantAiCreditsResult } from '../platform/ai-credits';
export type { AssignPlanResult } from '../platform/plans';
export type { ModerateReviewResult, ReportedReviewDetailRow } from '../platform/reviews';
export type { PlatformSwitchResult } from '../platform/switches';
export type { TenantStatusResult } from '../platform/tenant-status';
export type {
  PlatformMembershipResult,
  ResetTwoFactorResult,
  UserStatusResult,
} from '../platform/users';
export type { PlatformSwitchesDto } from '../platform-switches';
