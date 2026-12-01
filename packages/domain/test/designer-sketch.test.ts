import { describe, expect, it } from 'vitest';
import {
  BOUQUET_SIZE_HEIGHT_CM,
  BUILDER_SIZES,
  CONTAINER_SHAPES,
  SIZE_TEXT,
  SKETCH_LAYOUT_VERSION,
  SKETCH_SIZE,
  buildPreviewSpec,
  canonicalPreviewInput,
  canonicalSketchInput,
  catalogItemFormSchema,
  catalogItemInputSchema,
  containerAspectOf,
  containerShapeFromName,
  containerShapeOf,
  layoutBouquetSketch,
  toContainerShape,
  type BouquetPreviewSpec,
  type PreviewComponentInput,
} from '../src';

/**
 * Diseñador (ADR-098): la forma dei contenitori (dal catalogo o dal nome), il boceto con il
 * contenitore disegnato per forma e il ramo grande secondo la misura, e le due chiavi: il `?v=`
 * del boceto cambia, quella delle foto dell'IA no.
 */

const ROSE_PHOTO = '0190a0c0-0000-7000-8000-0000000000a1';
const rose: PreviewComponentInput = {
  catalogItemId: '0190a0c0-0000-7000-8000-00000000000b',
  role: 'FLOWER',
  quantity: 6,
  name: 'Rosa roja',
  variety: null,
  saleUnit: 'STEM',
  colors: ['red'],
  commonName: 'Rose',
  itemType: 'CUT_FLOWER',
  cutoutPhotoId: ROSE_PHOTO,
};
const vase: PreviewComponentInput = {
  catalogItemId: '0190a0c0-0000-7000-8000-000000000002',
  role: 'PACKAGING',
  quantity: 1,
  name: 'Florero de vidrio',
  variety: null,
  saleUnit: 'PIECE',
  colors: ['transparent'],
  itemType: 'CONTAINER',
};
const ribbon: PreviewComponentInput = {
  catalogItemId: '0190a0c0-0000-7000-8000-000000000003',
  role: 'ACCESSORY',
  quantity: 1,
  name: 'Listón de satín',
  variety: null,
  saleUnit: 'PIECE',
  colors: ['white'],
  itemType: 'ACCESSORY',
};
const aspects = { [ROSE_PHOTO]: 0.8 };

function spec(
  components: readonly PreviewComponentInput[],
  size: BouquetPreviewSpec['size'] = null,
): BouquetPreviewSpec {
  return { ...buildPreviewSpec({ components, style: 'CLASSIC', size }), mode: 'EXACT' };
}

function layout(
  components: readonly PreviewComponentInput[],
  size: BouquetPreviewSpec['size'] = null,
) {
  return layoutBouquetSketch({ spec: spec(components, size), cutoutAspects: aspects });
}

/** Il riquadro di tutte le corolle. */
function bloomBox(result: ReturnType<typeof layoutBouquetSketch>) {
  const blooms = result.images.filter((image) => image.kind === 'bloom');
  return {
    top: Math.min(...blooms.map((image) => image.y - image.height / 2)),
    bottom: Math.max(...blooms.map((image) => image.y + image.height / 2)),
    left: Math.min(...blooms.map((image) => image.x - image.width / 2)),
    right: Math.max(...blooms.map((image) => image.x + image.width / 2)),
  };
}

describe('la forma dei contenitori', () => {
  it('si legge dal nome in spagnolo, inglese e italiano, senza accenti', () => {
    expect(containerShapeFromName('Florero de vidrio')).toBe('VASE');
    expect(containerShapeFromName('Jarrón alto')).toBe('VASE');
    expect(containerShapeFromName('Vaso cilíndrico')).toBe('VASE');
    expect(containerShapeFromName('Caja redonda')).toBe('BOX');
    expect(containerShapeFromName('Sombrerera negra')).toBe('BOX');
    expect(containerShapeFromName('Hat box')).toBe('BOX');
    expect(containerShapeFromName('Canasta de mimbre')).toBe('BASKET');
    expect(containerShapeFromName('Huacal rústico')).toBe('BASKET');
    expect(containerShapeFromName('Cestino')).toBe('BASKET');
    expect(containerShapeFromName('Maceta de barro')).toBe('POT');
    expect(containerShapeFromName('Planter')).toBe('POT');
    // Una caja con il florero dentro è una caja; un nome senza parole non dice niente.
    expect(containerShapeFromName('Caja con florero')).toBe('BOX');
    // Revisione del blocco: anche cajón, hatbox e la cappelliera al singolare.
    expect(containerShapeFromName('Cajón de madera')).toBe('BOX');
    expect(containerShapeFromName('Hatbox negra')).toBe('BOX');
    expect(containerShapeFromName('Hat box')).toBe('BOX');
    expect(containerShapeFromName('Cappelliera rosa')).toBe('BOX');
    expect(containerShapeFromName('Cappelliere')).toBe('BOX');
    expect(containerShapeFromName('Contenedor 3')).toBeNull();
    // «Potos» (una pianta) non è una maceta.
    expect(containerShapeFromName('Potos dorado')).toBeNull();
  });

  it('quella scelta vale sul nome; senza scelta né parole, florero', () => {
    expect(containerShapeOf({ containerShape: 'BASKET', name: 'Florero' })).toBe('BASKET');
    expect(containerShapeOf({ containerShape: null, name: 'Caja' })).toBe('BOX');
    expect(containerShapeOf({ name: 'Contenedor', variety: 'canasta' })).toBe('BASKET');
    expect(containerShapeOf({ name: 'Contenedor 3' })).toBe('VASE');
    expect([...CONTAINER_SHAPES]).toEqual(['VASE', 'BOX', 'BASKET', 'POT']);
  });

  it('dal database si accetta solo una delle quattro forme', () => {
    expect(toContainerShape('BOX')).toBe('BOX');
    expect(toContainerShape(null)).toBeNull();
    expect(toContainerShape('box')).toBeNull();
    expect(toContainerShape('CUP')).toBeNull();
    expect(toContainerShape(undefined)).toBeNull();
  });

  it('nel catalogo la forma vale solo per i contenitori', () => {
    const base = {
      name: 'Florero',
      description: null,
      sku: null,
      canonicalFlowerId: null,
      variety: null,
      colors: [],
      saleUnit: 'PIECE',
      priceMinor: 10000,
      costMinor: null,
      availability: 'AVAILABLE',
      prepMinutes: null,
      heightCm: 30,
      widthCm: 12,
      tags: [],
    } as const;
    const container = catalogItemInputSchema.parse({
      ...base,
      type: 'CONTAINER',
      containerShape: 'BOX',
    });
    expect(container.containerShape).toBe('BOX');
    // Senza il campo non cambia (undefined).
    expect(
      catalogItemInputSchema.parse({ ...base, type: 'CONTAINER' }).containerShape,
    ).toBeUndefined();
    // Un altro tipo la perde.
    expect(
      catalogItemInputSchema.parse({ ...base, type: 'ACCESSORY', containerShape: 'BOX' })
        .containerShape,
    ).toBeNull();
    expect(
      catalogItemInputSchema.safeParse({ ...base, type: 'CONTAINER', containerShape: 'BOWL' })
        .success,
    ).toBe(false);
  });

  it('il modulo: assente = non cambiarla, vuota = dal nome, una forma', () => {
    const form = catalogItemFormSchema('MXN');
    const raw = {
      type: 'CONTAINER',
      name: 'Florero',
      saleUnit: 'PIECE',
      price: '100',
      availability: 'AVAILABLE',
    };
    expect(form.parse(raw).containerShape).toBeUndefined();
    expect(form.parse({ ...raw, containerShape: '' }).containerShape).toBeNull();
    expect(form.parse({ ...raw, containerShape: 'POT' }).containerShape).toBe('POT');
    expect(form.safeParse({ ...raw, containerShape: 'BOWL' }).success).toBe(false);
  });
});

describe('forma e proporzioni nella descrizione del ramo', () => {
  it('solo i contenitori le hanno; le proporzioni con tutte e due le misure', () => {
    expect(containerAspectOf(12, 30)).toBe(0.4);
    expect(containerAspectOf(null, 30)).toBeNull();
    expect(containerAspectOf(12, 0)).toBeNull();
    const built = spec([
      rose,
      { ...vase, containerShape: 'VASE', widthCm: 12, heightCm: 30 },
      { ...ribbon, containerShape: 'BOX', widthCm: 5, heightCm: 5 },
    ]);
    const byId = new Map(built.components.map((component) => [component.catalogItemId, component]));
    expect(byId.get(vase.catalogItemId)).toMatchObject({
      containerShape: 'VASE',
      containerAspect: 0.4,
    });
    expect(byId.get(ribbon.catalogItemId)).not.toHaveProperty('containerShape');
    expect(byId.get(ribbon.catalogItemId)).not.toHaveProperty('containerAspect');
  });

  it('la chiave delle foto dell’IA non cambia; il `?v=` del boceto sì', () => {
    const generator = { provider: 'fal', model: 'm' };
    const plain = spec([rose, vase], 'LARGE');
    const shaped = spec(
      [rose, { ...vase, containerShape: 'BOX', widthCm: 20, heightCm: 10 }],
      'LARGE',
    );
    expect(canonicalPreviewInput(shaped, generator)).toBe(canonicalPreviewInput(plain, generator));
    expect(canonicalSketchInput(shaped)).not.toBe(canonicalSketchInput(plain));
    // La misura e la versione del disegno entrano nel `?v=`.
    expect(canonicalSketchInput(spec([rose, vase], 'SMALL'))).not.toBe(canonicalSketchInput(plain));
    expect(canonicalSketchInput(plain)).toContain(SKETCH_LAYOUT_VERSION);
    expect(SKETCH_LAYOUT_VERSION).toBe('sketch-v5');
    // La specie scelta cambia la grandezza delle corolle: anche il `?v=` (revisione del blocco).
    expect(
      canonicalSketchInput(spec([{ ...rose, commonName: 'Sunflower' }, vase], 'LARGE')),
    ).not.toBe(canonicalSketchInput(plain));
  });
});

describe('il contenitore nel boceto', () => {
  it('ogni forma ha la sua base: il florero si stringe, la caja no, la canasta si allarga', () => {
    const shapes = Object.fromEntries(
      CONTAINER_SHAPES.map((shape) => [
        shape,
        layout([rose, { ...vase, colors: ['white'], containerShape: shape }]).container!,
      ]),
    );
    for (const shape of CONTAINER_SHAPES) {
      expect(shapes[shape]!.shape).toBe(shape);
      expect(shapes[shape]!.bottom).toBeGreaterThan(shapes[shape]!.top);
      expect(shapes[shape]!.bottom).toBeLessThanOrEqual(SKETCH_SIZE);
      expect(shapes[shape]!.translucent).toBe(false);
    }
    expect(shapes.BOX!.bottomWidth).toBeCloseTo(shapes.BOX!.topWidth);
    expect(shapes.VASE!.bottomWidth).toBeLessThan(shapes.VASE!.topWidth);
    expect(shapes.BASKET!.bottomWidth).toBeLessThan(shapes.BASKET!.topWidth);
    expect(shapes.POT!.bottomWidth).toBeLessThan(shapes.POT!.topWidth);
    // La forma dal nome, senza scelta: «Florero de vidrio» è un florero.
    expect(layout([rose, vase]).container!.shape).toBe('VASE');
  });

  it('un florero di vetro lascia vedere i gambi fino al fondo; uno opaco no', () => {
    const glass = layout([rose, vase]);
    const container = glass.container!;
    expect(container.translucent).toBe(true);
    expect(glass.stems.length).toBe(6);
    for (const stem of glass.stems) {
      expect(stem.to.y).toBeLessThan(container.bottom);
      expect(stem.to.y).toBeGreaterThan(container.top);
      expect(Math.abs(stem.to.x - container.cx)).toBeLessThanOrEqual(container.bottomWidth / 2);
    }
    const opaque = layout([rose, { ...vase, colors: ['white'] }]);
    expect(opaque.container!.translucent).toBe(false);
    expect(opaque.stems).toEqual([]);
    // Una caja trasparente non esiste: resta coperta.
    expect(layout([rose, { ...vase, containerShape: 'BOX' }]).container!.translucent).toBe(false);
  });

  it('con le misure del catalogo il contenitore ha le sue proporzioni', () => {
    const tall = layout([rose, { ...vase, colors: ['white'], widthCm: 10, heightCm: 40 }]);
    const wide = layout([rose, { ...vase, colors: ['white'], widthCm: 40, heightCm: 20 }]);
    const ratio = (c: NonNullable<typeof tall.container>) => c.topWidth / (c.bottom - c.top);
    expect(ratio(wide.container!)).toBeGreaterThan(ratio(tall.container!));
  });

  it('il nastro sta sul contenitore', () => {
    const result = layout([rose, vase, ribbon]);
    const container = result.container!;
    expect(result.ribbon!.x).toBeCloseTo(container.cx);
    expect(result.ribbon!.y).toBeGreaterThan(container.top);
    expect(result.ribbon!.y).toBeLessThan(container.bottom);
  });
});

describe('la misura del ramo nel boceto', () => {
  it('l’altezza indicativa è quella del prompt', () => {
    for (const size of BUILDER_SIZES) {
      expect(SIZE_TEXT[size]).toContain(`${BOUQUET_SIZE_HEIGHT_CM[size]} cm`);
    }
  });

  it('più piccola la misura, più piccolo il disegno, sulla stessa base', () => {
    const sizes = (['SMALL', 'MEDIUM', 'LARGE', 'EXTRA_LARGE'] as const).map((size) =>
      layout([rose, vase], size),
    );
    const widths = sizes.map((result) => {
      const box = bloomBox(result);
      return box.right - box.left;
    });
    for (let index = 1; index < widths.length; index++) {
      expect(widths[index]!).toBeGreaterThan(widths[index - 1]!);
    }
    // Senza misura il disegno è quello di prima (come l'extra grande).
    expect(bloomBox(layout([rose, vase], null))).toEqual(bloomBox(sizes[3]!));
    // La base resta dove sta: il ramo piccolo lascia spazio sopra.
    const small = sizes[0]!.container!;
    const large = sizes[3]!.container!;
    expect(Math.abs(small.bottom - large.bottom)).toBeLessThan(0.02 * SKETCH_SIZE);
    expect(bloomBox(sizes[0]!).top).toBeGreaterThan(bloomBox(sizes[3]!).top);
    // Tutto resta nel quadro.
    for (const result of sizes) {
      const box = bloomBox(result);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(SKETCH_SIZE);
    }
  });

  it('lo stesso ramo dà sempre lo stesso boceto', () => {
    expect(layout([rose, vase, ribbon], 'MEDIUM')).toEqual(layout([rose, vase, ribbon], 'MEDIUM'));
  });
});
