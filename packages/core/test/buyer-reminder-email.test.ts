import { describe, expect, it } from 'vitest';
import { buyerOccasionReminderEmail, type BuyerReminderEmailInput } from '../src/index';

/** L'email del promemoria di una data speciale di chi compra (M8-1, ADR-094). */
const base: BuyerReminderEmailInput = {
  to: 'persona@example.test',
  name: 'Lucía',
  occasion: { type: 'BIRTHDAY', label: null, personName: 'Mamá' },
  date: { year: 2027, month: 5, day: 14 },
  daysUntil: 7,
  shop: { name: 'Florería Las Camelias', url: 'https://app.example.test/f/las-camelias' },
  searchUrl: 'https://app.example.test/',
  datesUrl: 'https://app.example.test/cuenta/fechas',
  offUrl: 'https://app.example.test/recordatorios/abc',
  oneClickOffUrl: 'https://app.example.test/api/recordatorios/abc',
};

describe('promemoria di una data speciale', () => {
  it('oggetto e testo dicono la data, quanti giorni mancano e la fioreria', () => {
    const email = buyerOccasionReminderEmail(base);
    expect(email.subject).toBe('Se acerca el cumpleaños de Mamá: faltan 7 días');
    expect(email.text).toContain('es el viernes, 14 de mayo (faltan 7 días)');
    expect(email.text).toContain(
      'Pedir en Florería Las Camelias: https://app.example.test/f/las-camelias',
    );
    expect(email.text).toContain(
      'Ya no quiero este recordatorio: https://app.example.test/recordatorios/abc',
    );
    expect(email.headers).toEqual({
      'List-Unsubscribe': '<https://app.example.test/api/recordatorios/abc>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
    expect(email.category).toBe('buyer_occasion_reminder');
  });

  it('oggi, domani; senza fioreria porta a cercarne una; nomi e date personalizzate', () => {
    expect(buyerOccasionReminderEmail({ ...base, daysUntil: 0 }).subject).toBe(
      'Hoy es el cumpleaños de Mamá',
    );
    expect(buyerOccasionReminderEmail({ ...base, daysUntil: 1 }).subject).toBe(
      'Mañana es el cumpleaños de Mamá',
    );
    const custom = buyerOccasionReminderEmail({
      ...base,
      occasion: { type: 'CUSTOM', label: 'Graduación', personName: 'Leo' },
      shop: null,
    });
    expect(custom.subject).toBe('Se acerca «Graduación» de Leo: faltan 7 días');
    expect(custom.text).toContain('Buscar florerías: https://app.example.test/');
    expect(
      buyerOccasionReminderEmail({
        ...base,
        occasion: { type: 'ANNIVERSARY', label: null, personName: null },
      }).subject,
    ).toBe('Se acerca tu aniversario: faltan 7 días');
  });

  it('i valori scritti dalla persona passano dall’escape nell’HTML', () => {
    const email = buyerOccasionReminderEmail({
      ...base,
      name: '<b>Ana</b>',
      occasion: { type: 'BIRTHDAY', label: null, personName: '<script>alert(1)</script>' },
    });
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;');
    expect(email.html).not.toContain('<b>Ana</b>');
  });
});
