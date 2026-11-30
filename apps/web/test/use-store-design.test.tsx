// @vitest-environment happy-dom
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_DESIGN,
  STOREFRONT_DESIGN_COOKIE,
  parseDesign,
  serializeDesign,
  type StoreDesign,
} from '@floral/domain';
import { useStoreDesign } from '@/lib/use-store-design';

/**
 * Il disegno di «Diseña tu ramo» nel browser (M9-1, revisione): il cookie vince sulle props della
 * pagina, che tornando indietro possono essere vecchie, e aprire la pagina non lo riscrive.
 */

const SLUG = 'florerias-diseno';
const ROSE = '11111111-1111-4111-8111-111111111111';
const TULIP = '22222222-2222-4222-8222-222222222222';

const design = (itemId: string, quantity: number, bouquets = 1): StoreDesign => ({
  bouquets,
  lines: [{ itemId, quantity, color: null }],
});

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condizione mai raggiunta');
    await wait(5);
  }
}

function cookieDesign(): StoreDesign {
  const prefix = `${STOREFRONT_DESIGN_COOKIE}=`;
  const entry = document.cookie.split('; ').find((part) => part.startsWith(prefix));
  return parseDesign(entry ? decodeURIComponent(entry.slice(prefix.length)) : undefined);
}

/** La pagina di prova: il disegno di adesso e due pulsanti che lo cambiano. */
function Probe({ server, next }: { readonly server: StoreDesign; readonly next: StoreDesign }) {
  const [current, save] = useStoreDesign(SLUG, server);
  return (
    <div>
      <p data-testid="design">{serializeDesign(current)}</p>
      <button type="button" data-testid="save" onClick={() => save(next)} />
      <button type="button" data-testid="clear" onClick={() => save(EMPTY_DESIGN)} />
    </div>
  );
}

let container: HTMLDivElement;
let root: Root;

const shown = () => container.querySelector('[data-testid="design"]')?.textContent ?? null;
const press = (id: string) =>
  container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click();

beforeEach(() => {
  // Il cookie del disegno vale solo sotto `/f/<slug>`.
  window.history.pushState({}, '', `/f/${SLUG}/disena`);
  document.cookie = `${STOREFRONT_DESIGN_COOKIE}=; Path=/f/${SLUG}; Max-Age=0`;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  root.unmount();
  container.remove();
});

describe('il disegno del cookie, non quello delle props', () => {
  it('tornando indietro con le props di prima si vede il disegno di adesso, e il cookie resta', async () => {
    const now = design(TULIP, 3, 2);
    document.cookie = `${STOREFRONT_DESIGN_COOKIE}=${serializeDesign(now)}; Path=/f/${SLUG}`;
    root.render(<Probe server={design(ROSE, 12)} next={EMPTY_DESIGN} />);
    await until(() => shown() !== null);
    expect(shown()).toBe(serializeDesign(now));
    await wait(20);
    // Aprire la pagina non riscrive il cookie con le props vecchie.
    expect(cookieDesign()).toEqual(now);
  });

  it('cambiare il disegno scrive il cookie e aggiorna la pagina', async () => {
    const next = design(ROSE, 6);
    root.render(<Probe server={EMPTY_DESIGN} next={next} />);
    await until(() => shown() !== null);
    expect(shown()).toBe('');
    press('save');
    await until(() => shown() === serializeDesign(next));
    expect(cookieDesign()).toEqual(next);
    // Vuoto: il cookie si cancella.
    press('clear');
    await until(() => shown() === '');
    expect(cookieDesign()).toEqual(EMPTY_DESIGN);
  });
});
