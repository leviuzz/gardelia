import { describe, expect, it } from 'vitest';
import { ENABLED_MARKETS, isValidMexicanRfc, normalizePhone } from '../src/markets';
import { onboardingSchema } from '../src/tenant';
import { toFieldErrors } from '../src/validation';

describe('mercati', () => {
  it('al lancio è abilitato solo il Messico', () => {
    expect(ENABLED_MARKETS).toEqual(['MX']);
  });

  it.each([
    ['449 123 4567', '+524491234567'],
    ['(449) 123-4567', '+524491234567'],
    ['+52 449 123 4567', '+524491234567'],
    ['52 1 449 123 4567', '+524491234567'],
  ])('normalizza il telefono messicano %s', (input, expected) => {
    expect(normalizePhone(input, 'MX')).toBe(expected);
  });

  it('rifiuta telefoni non riconoscibili', () => {
    expect(normalizePhone('12345', 'MX')).toBeNull();
    expect(normalizePhone('', 'MX')).toBeNull();
  });

  it.each([
    ['+1 (512) 555-0134', '+15125550134'],
    ['+34 612 34 56 78', '+34612345678'],
    ['0034 612 345 678', '+34612345678'],
    ['00 52 449 123 4567', '+524491234567'],
  ])('con «+» o «00» vale anche il telefono di un altro paese: %s (M8-1)', (input, expected) => {
    expect(normalizePhone(input, 'MX')).toBe(expected);
  });

  it.each([
    ['+55 1234 5678', '+525512345678'],
    ['+81 8123 4567', '+528181234567'],
    ['0033 1234 5678', '+523312345678'],
  ])(
    '10 cifre messicane scritte con il «+» restano messicane: %s (revisione di M8)',
    (input, expected) => {
      expect(normalizePhone(input, 'MX')).toBe(expected);
    },
  );

  it('un numero degli Stati Uniti o del Canada ha 11 cifre; gli altri paesi come prima', () => {
    expect(normalizePhone('+1 512 555 013', 'MX')).toBeNull();
    expect(normalizePhone('+1 512 555 01345', 'MX')).toBeNull();
    expect(normalizePhone('+44 20 7946 0958', 'MX')).toBe('+442079460958');
    expect(normalizePhone('+39 333 123 4567', 'MX')).toBe('+393331234567');
  });

  it('con il prefisso del Messico valgono sempre le regole del Messico', () => {
    expect(normalizePhone('+52 449 123 456', 'MX')).toBeNull();
    expect(normalizePhone('+52 1 449 123 4567', 'MX')).toBe('+524491234567');
  });

  it('rifiuta i numeri con «+» troppo corti, troppo lunghi o che iniziano con 0', () => {
    expect(normalizePhone('+1 555 01', 'MX')).toBeNull();
    expect(normalizePhone('+1 5125 5501 3412 3456', 'MX')).toBeNull();
    expect(normalizePhone('+0 512 555 0134', 'MX')).toBeNull();
    expect(normalizePhone('00', 'MX')).toBeNull();
    // Senza «+» o «00» un numero di 11 cifre non è messicano: si rifiuta come oggi.
    expect(normalizePhone('1 512 555 0134', 'MX')).toBeNull();
  });

  it('valida la sintassi dell’RFC', () => {
    expect(isValidMexicanRfc('FLC190312AB1')).toBe(true); // persona moral
    expect(isValidMexicanRfc('LOPM850101XY2')).toBe(true); // persona física
    expect(isValidMexicanRfc('ABC')).toBe(false);
  });
});

describe('schema di onboarding (MX)', () => {
  const schema = onboardingSchema('MX');
  const valid = {
    displayName: '  Florería Las Camelias ',
    legalName: '',
    taxId: 'flc190312ab1',
    contactEmail: 'Hola@LasCamelias.test',
    contactPhone: '449 123 4567',
    timezone: 'America/Mexico_City',
    location: {
      addressLine1: 'Av. Madero 120',
      addressLine2: '',
      neighborhood: 'Zona Centro',
      city: 'Aguascalientes',
      region: 'AGU',
      postalCode: '20000',
      phone: '',
      deliveryRadiusKm: '8',
    },
  };

  it('normalizza un input valido', () => {
    const result = schema.parse(valid);
    expect(result.displayName).toBe('Florería Las Camelias');
    expect(result.legalName).toBeNull();
    expect(result.taxId).toBe('FLC190312AB1');
    expect(result.contactEmail).toBe('hola@lascamelias.test');
    expect(result.contactPhone).toBe('+524491234567');
    expect(result.location.deliveryRadiusKm).toBe(8);
    expect(result.location.phone).toBeNull();
  });

  it('restituisce codici di errore per campo', () => {
    const result = schema.safeParse({
      ...valid,
      displayName: '',
      timezone: 'Europe/Rome',
      location: { ...valid.location, region: 'XXX', postalCode: '2000', deliveryRadiusKm: '-1' },
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(toFieldErrors(result.error)).toMatchObject({
      displayName: 'required',
      timezone: 'invalid_option',
      'location.region': 'invalid_option',
      'location.postalCode': 'invalid_postal_code',
      'location.deliveryRadiusKm': 'out_of_range',
    });
  });
});
