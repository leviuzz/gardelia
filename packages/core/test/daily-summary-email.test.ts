import { describe, expect, it } from 'vitest';
import { buildDailySummary, type DailySummaryShopData } from '@floral/domain';
import { dailySummaryEmail } from '../src/daily-summary-email';

/**
 * Il testo del riassunto del giorno (ADR-096) nelle tre lingue: le parti per ruolo, il giorno
 * vuoto di una parte, i plurali, l'escape dei nomi nell'HTML e lo «spegni» con un clic.
 */

const ME = '01900000-0000-7000-8000-000000000001';
const TODAY = { year: 2026, month: 12, day: 3 };

const data: DailySummaryShopData = {
  ordersToday: [
    {
      numberLabel: 'PED-0012',
      windowStartMinutes: 600,
      windowEndMinutes: 780,
      mode: 'DELIVERY',
      zone: 'Del Valle',
      pendingAcceptance: false,
      assignedMembershipId: ME,
    },
    {
      numberLabel: 'PED-0013',
      windowStartMinutes: null,
      windowEndMinutes: null,
      mode: 'PICKUP',
      zone: null,
      pendingAcceptance: true,
      assignedMembershipId: null,
    },
  ],
  visitsToday: [],
  ordersTomorrow: { deliveries: 2, pickups: 0 },
  visitsTomorrow: 1,
  occasions: [
    {
      daysUntil: 0,
      month: 12,
      day: 3,
      type: 'CUSTOM',
      label: 'Día del <script>',
      personName: null,
      customerName: 'Ana & Co',
    },
  ],
};

function render(locale: 'es-MX' | 'it-IT' | 'en-US') {
  const summary = buildDailySummary(data, { role: 'MANAGER', membershipId: ME, floralCare: true });
  if (!summary) throw new Error('riassunto vuoto');
  return dailySummaryEmail({
    locale,
    to: 'equipo@example.test',
    name: 'Lucía',
    shopName: 'Florería <Luz>',
    today: TODAY,
    summary,
    links: {
      day: 'https://app.example/app/luz/orders/day',
      agenda: 'https://app.example/app/luz/subscriptions/agenda',
      notifications: 'https://app.example/app/luz/notifications',
      offPage: 'https://app.example/avisos/tok',
      offOneClick: 'https://app.example/api/avisos/tok',
    },
  });
}

describe('l’email del riassunto del giorno', () => {
  it('in spagnolo: ordini con «(tú)», visite vuote, domani, date speciali e lo «spegni»', () => {
    const message = render('es-MX');
    expect(message.subject).toBe('Resumen del jueves, 3 de diciembre · Florería <Luz>');
    expect(message.text).toContain('Hola, Lucía:');
    expect(message.text).toContain(
      '2 pedidos · 1 a domicilio · 1 para recoger · 1 por aceptar · 1 asignado a ti',
    );
    expect(message.text).toContain('- PED-0012 · 10:00–13:00 · A domicilio · Del Valle (tú)');
    expect(message.text).toContain(
      '- PED-0013 · A cualquier hora · Recoger en tienda · por aceptar',
    );
    expect(message.text).toContain('Hoy no hay visitas.');
    expect(message.text).toContain('Mañana: 2 a domicilio · 1 visita.');
    expect(message.text).toContain('Hoy · Día del <script> · Ana & Co');
    expect(message.text).toContain('Ya no quiero este resumen: https://app.example/avisos/tok');
    expect(message.headers).toEqual({
      'List-Unsubscribe': '<https://app.example/api/avisos/tok>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
    // Nell'HTML ogni nome passa dall'escape.
    expect(message.html).toContain('Florería &lt;Luz&gt;');
    expect(message.html).toContain('Día del &lt;script&gt;');
    expect(message.html).toContain('Ana &amp; Co');
    expect(message.html).not.toContain('<script>');
  });

  it('in italiano e in inglese, con i plurali giusti', () => {
    const it = render('it-IT');
    expect(it.subject).toBe('Riassunto di giovedì 3 dicembre · Florería <Luz>');
    expect(it.text).toContain('Ciao Lucía,');
    expect(it.text).toContain('2 ordini · 1 a domicilio · 1 da ritirare · 1 da accettare');
    expect(it.text).toContain('Domani: 2 a domicilio · 1 visita.');
    expect(it.text).toContain('Oggi non ci sono visite.');

    const en = render('en-US');
    expect(en.subject).toBe('Summary for Thursday, December 3 · Florería <Luz>');
    expect(en.text).toContain('2 orders · 1 delivery · 1 pickup · 1 to accept');
    expect(en.text).toContain('Tomorrow: 2 deliveries · 1 visit.');
    expect(en.text).toContain('Stop this summary: https://app.example/avisos/tok');
  });

  it('senza Floral Care nel piano la parte delle visite non c’è', () => {
    const summary = buildDailySummary(data, {
      role: 'OWNER',
      membershipId: ME,
      floralCare: false,
    });
    if (!summary) throw new Error('riassunto vuoto');
    const message = dailySummaryEmail({
      locale: 'es-MX',
      to: 'equipo@example.test',
      name: '',
      shopName: 'Florería Luz',
      today: TODAY,
      summary,
      links: {
        day: 'd',
        agenda: 'a',
        notifications: 'n',
        offPage: 'o',
        offOneClick: 'c',
      },
    });
    expect(message.text).toContain('Hola:');
    expect(message.text).not.toContain('Visitas');
    expect(message.text).toContain('Mañana: 2 a domicilio.');
  });
});
