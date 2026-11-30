import { describe, expect, it } from 'vitest';
import { matchingSavedAddressId, sameDeliveryAddress } from '../src/reorder';

describe('lo stesso indirizzo dell’ordine di prima', () => {
  const order = { addressLine1: 'Av. Madero 120', addressLine2: null, postalCode: '20000' };

  it('uguale senza badare a maiuscole, accenti e spazi', () => {
    expect(
      sameDeliveryAddress(order, {
        addressLine1: '  av.  MADERO 120 ',
        addressLine2: '',
        postalCode: '20000',
      }),
    ).toBe(true);
    expect(
      sameDeliveryAddress(
        { addressLine1: 'Calle Juárez 5', postalCode: '20010' },
        { addressLine1: 'calle juarez 5', postalCode: '20010' },
      ),
    ).toBe(true);
  });

  it('diverso se cambia il numero, l’interno o il codice postale; vuoto non è uguale a vuoto', () => {
    expect(sameDeliveryAddress(order, { ...order, addressLine1: 'Av. Madero 121' })).toBe(false);
    expect(sameDeliveryAddress(order, { ...order, addressLine2: 'Depto 3' })).toBe(false);
    expect(sameDeliveryAddress(order, { ...order, postalCode: '20001' })).toBe(false);
    expect(
      sameDeliveryAddress(
        { addressLine1: null, postalCode: null },
        { addressLine1: '', postalCode: '' },
      ),
    ).toBe(false);
  });

  it('il primo indirizzo salvato uguale, o nessuno', () => {
    const saved = [
      { id: 'a', addressLine1: 'Otra 1', addressLine2: null, postalCode: '20000' },
      { id: 'b', addressLine1: 'AV. MADERO 120', addressLine2: null, postalCode: '20000' },
      { id: 'c', addressLine1: 'Av. Madero 120', addressLine2: null, postalCode: '20000' },
    ];
    expect(matchingSavedAddressId(order, saved)).toBe('b');
    expect(matchingSavedAddressId(order, saved.slice(0, 1))).toBeNull();
  });
});
