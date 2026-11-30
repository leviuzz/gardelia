import { describe, expect, it } from 'vitest';
import { quoteSentEmail } from '../src/email-templates';

/**
 * Il testo dell'email del preventivo (ADR-096), senza database: i conti devono tornare come nella
 * pagina del link. Con uno sconto o la consegna di ogni settimana prima il subtotale, poi lo sconto
 * e la consegna, poi il totale (o il prezzo a consegna); senza, solo il totale.
 */

const base = {
  to: 'ana@example.test',
  name: 'Ana',
  shopName: 'Florería <Luz>',
  numberLabel: 'COT-0007',
  lines: [{ description: 'Ramo de temporada', quantity: 1, totalLabel: '$500.00' }],
  moreLines: 0,
  validUntilLabel: null,
  notes: null,
  url: 'https://app.example/cotizacion/tok',
  replyTo: null,
};

describe('l’email del preventivo al cliente del banco', () => {
  it('ogni settimana: subtotale, sconto, consegna e prezzo a consegna tornano', () => {
    const message = quoteSentEmail({
      ...base,
      subtotalLabel: '$500.00',
      discountLabel: '$50.00',
      totalLabel: '$450.00',
      weekly: {
        planSentence: 'cada jueves, de 10:00 a 14:00',
        deliveryFeeLabel: '$80.00',
        perDeliveryLabel: '$530.00',
      },
    });
    expect(message.text).toContain(
      'Subtotal: $500.00\nDescuento: −$50.00\nEnvío: $80.00\nPor entrega: $530.00',
    );
    expect(message.html).toContain(
      'Subtotal: $500.00<br>Descuento: −$50.00<br>Envío: $80.00<br>Por entrega: $530.00',
    );
    expect(message.html).toContain('Florería &lt;Luz&gt;');
  });

  it('ogni settimana con il ritiro: niente riga della consegna', () => {
    const message = quoteSentEmail({
      ...base,
      subtotalLabel: '$500.00',
      discountLabel: null,
      totalLabel: '$500.00',
      weekly: { planSentence: 'cada jueves', deliveryFeeLabel: null, perDeliveryLabel: '$500.00' },
    });
    expect(message.text).toContain('Por entrega: $500.00');
    expect(message.text).not.toContain('Subtotal');
    expect(message.text).not.toContain('Envío');
  });

  it('una volta sola con lo sconto: subtotale, sconto e totale; senza sconto solo il totale', () => {
    const discounted = quoteSentEmail({
      ...base,
      subtotalLabel: '$500.00',
      discountLabel: '$50.00',
      totalLabel: '$450.00',
      weekly: null,
    });
    expect(discounted.text).toContain('Subtotal: $500.00\nDescuento: −$50.00\nTotal: $450.00');

    const plain = quoteSentEmail({
      ...base,
      subtotalLabel: '$500.00',
      discountLabel: null,
      totalLabel: '$500.00',
      weekly: null,
    });
    expect(plain.text).toContain('Total: $500.00');
    expect(plain.text).not.toContain('Subtotal');
  });
});
