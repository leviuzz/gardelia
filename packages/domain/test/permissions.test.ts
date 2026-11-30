import { describe, expect, it } from 'vitest';
import { PERMISSIONS, can, invitableRoles, isMembershipRole } from '../src/permissions';

describe('matrice dei permessi', () => {
  it('il proprietario può tutto', () => {
    for (const permission of Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[]) {
      expect(can('OWNER', permission)).toBe(true);
    }
  });

  it('il manager gestisce l’operatività ma non dati legali, billing e ruoli', () => {
    expect(can('MANAGER', 'catalog:write')).toBe(true);
    expect(can('MANAGER', 'catalog:costs:read')).toBe(true);
    expect(can('MANAGER', 'tenant:settings:update')).toBe(true);
    expect(can('MANAGER', 'members:invite')).toBe(true);
    expect(can('MANAGER', 'tenant:legal:update')).toBe(false);
    expect(can('MANAGER', 'billing:manage')).toBe(false);
    expect(can('MANAGER', 'members:manage')).toBe(false);
  });

  it('lo staff legge il catalogo ma non modifica, non vede costi né team', () => {
    expect(can('STAFF', 'catalog:read')).toBe(true);
    expect(can('STAFF', 'catalog:write')).toBe(false);
    expect(can('STAFF', 'catalog:costs:read')).toBe(false);
    expect(can('STAFF', 'members:read')).toBe(false);
    expect(can('STAFF', 'audit:read')).toBe(false);
  });

  it('lo staff compone e archivia disegni, ma eliminarli per sempre è di proprietario e manager', () => {
    expect(can('STAFF', 'builder:use')).toBe(true);
    expect(can('STAFF', 'builder:delete')).toBe(false);
    expect(can('MANAGER', 'builder:delete')).toBe(true);
  });

  it('inventario: tutti vedono le giacenze, registrano solo proprietario e manager', () => {
    for (const role of ['OWNER', 'MANAGER', 'STAFF'] as const) {
      expect(can(role, 'inventory:read')).toBe(true);
    }
    expect(can('OWNER', 'inventory:write')).toBe(true);
    expect(can('MANAGER', 'inventory:write')).toBe(true);
    expect(can('STAFF', 'inventory:write')).toBe(false);
  });

  it('messaggi degli ordini online: li legge e risponde tutta la squadra (ADR-088)', () => {
    for (const role of ['OWNER', 'MANAGER', 'STAFF'] as const) {
      expect(can(role, 'orders:messages')).toBe(true);
    }
    // Togliere la foto di un messaggio resta di chi gestisce gli ordini.
    expect(can('STAFF', 'orders:write')).toBe(false);
  });

  it('messaggi di Floral Care: li legge e risponde tutta la squadra (ADR-084)', () => {
    for (const role of ['OWNER', 'MANAGER', 'STAFF'] as const) {
      expect(can(role, 'care:messages')).toBe(true);
    }
    // Togliere la foto di un messaggio resta di chi gestisce i contratti.
    expect(can('STAFF', 'subscriptions:write')).toBe(false);
  });

  it('opinioni: le legge tutta la squadra, rispondono e segnalano proprietario e gerente (M8-2)', () => {
    for (const role of ['OWNER', 'MANAGER', 'STAFF'] as const) {
      expect(can(role, 'orders:read')).toBe(true);
    }
    expect(can('OWNER', 'reviews:manage')).toBe(true);
    expect(can('MANAGER', 'reviews:manage')).toBe(true);
    expect(can('STAFF', 'reviews:manage')).toBe(false);
  });

  it('Asistente de plantas: i crediti ai clienti li danno proprietario e gerente (ADR-085)', () => {
    expect(can('OWNER', 'care:assistant')).toBe(true);
    expect(can('MANAGER', 'care:assistant')).toBe(true);
    expect(can('STAFF', 'care:assistant')).toBe(false);
  });

  it('limita i ruoli assegnabili via invito', () => {
    expect(invitableRoles('OWNER')).toEqual(['OWNER', 'MANAGER', 'STAFF']);
    expect(invitableRoles('MANAGER')).toEqual(['STAFF']);
    expect(invitableRoles('STAFF')).toEqual([]);
  });

  it('riconosce solo ruoli validi', () => {
    expect(isMembershipRole('OWNER')).toBe(true);
    expect(isMembershipRole('owner')).toBe(false);
    expect(isMembershipRole('SUPER_ADMIN')).toBe(false);
  });
});
