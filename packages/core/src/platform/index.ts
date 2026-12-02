/**
 * API di piattaforma (bypass RLS): per la CLI amministrativa, il pannello della piattaforma
 * (`@floral/core/admin`, che ne usa i nuclei `…Tx`) e i test. Importarle dal web è vietato da ESLint
 * (ADR-021).
 */
export * from './admins';
export * from './ai-credits';
export * from './operator';
export * from './plans';
export * from './test-data';
export * from './test-shop-flows';
export * from './reviews';
export * from './switches';
export * from './tenant-status';
export * from './users';
