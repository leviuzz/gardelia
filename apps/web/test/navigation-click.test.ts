import { describe, expect, it } from 'vitest';
import { isPageNavigationClick, type NavigationClick } from '../src/lib/navigation-click';

const HERE = 'https://staging.gardelia.co/app/las-camelias/orders?status=open';
const click: NavigationClick = {
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
};
const link = (href: string, extra: { target?: string; download?: boolean } = {}) => ({
  href,
  target: extra.target ?? '',
  download: extra.download ?? false,
});

describe('clic che porta a un’altra pagina (barra di avanzamento, ADR-101)', () => {
  it('un link a un’altra pagina o con altri filtri conta', () => {
    expect(isPageNavigationClick(click, link('/app/las-camelias/catalog'), HERE)).toBe(true);
    expect(isPageNavigationClick(click, link('/app/las-camelias/orders?status=done'), HERE)).toBe(
      true,
    );
    expect(isPageNavigationClick(click, link('/app/las-camelias/orders'), HERE)).toBe(true);
    expect(isPageNavigationClick(click, link('../catalog', { target: '_self' }), HERE)).toBe(true);
  });

  it('la stessa pagina (anche con un’ancora) non conta', () => {
    expect(isPageNavigationClick(click, link(HERE), HERE)).toBe(false);
    expect(isPageNavigationClick(click, link(`${HERE}#main`), HERE)).toBe(false);
    expect(isPageNavigationClick(click, link('#main'), HERE)).toBe(false);
  });

  it('nuova scheda, file da scaricare, altri siti, mailto e tel non contano', () => {
    const other = '/app/las-camelias/catalog';
    for (const key of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const) {
      expect(isPageNavigationClick({ ...click, [key]: true }, link(other), HERE)).toBe(false);
    }
    expect(isPageNavigationClick({ ...click, button: 1 }, link(other), HERE)).toBe(false);
    expect(isPageNavigationClick({ ...click, defaultPrevented: true }, link(other), HERE)).toBe(
      false,
    );
    expect(isPageNavigationClick(click, link(other, { target: '_blank' }), HERE)).toBe(false);
    expect(isPageNavigationClick(click, link(other, { download: true }), HERE)).toBe(false);
    expect(isPageNavigationClick(click, link('https://wa.me/5215512345678'), HERE)).toBe(false);
    expect(isPageNavigationClick(click, link('mailto:hola@example.com'), HERE)).toBe(false);
    expect(isPageNavigationClick(click, link('tel:+525512345678'), HERE)).toBe(false);
    expect(isPageNavigationClick(click, link('javascript:void(0)'), HERE)).toBe(false);
  });

  it('un indirizzo che non si legge non conta', () => {
    expect(isPageNavigationClick(click, link('/x'), 'non un indirizzo')).toBe(false);
  });
});
