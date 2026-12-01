import { describe, expect, it } from 'vitest';
import { designCover, designCoverSchema, toDesignCoverKind } from '../src';

/** La copertina di un disegno (ADR-098): automatica o scelta, mai un'immagine di prima. */

const PHOTO = '0190a0c0-0000-7000-8000-000000000101';
const OLD = '0190a0c0-0000-7000-8000-000000000102';
const NEW = '0190a0c0-0000-7000-8000-000000000103';
const STALE = '0190a0c0-0000-7000-8000-000000000104';

describe('la copertina', () => {
  it('automatica: la foto vera, se no l’ultima immagine, se no nessuna', () => {
    const auto = { kind: null, jobId: null } as const;
    expect(designCover(auto, { photoId: PHOTO, currentJobIds: [NEW, OLD] })).toEqual({
      kind: 'PHOTO',
      photoId: PHOTO,
      automatic: true,
    });
    expect(designCover(auto, { photoId: null, currentJobIds: [NEW, OLD] })).toEqual({
      kind: 'AI',
      jobId: NEW,
      automatic: true,
    });
    expect(designCover(auto, { photoId: null, currentJobIds: [] })).toBeNull();
  });

  it('scelta: un’immagine della composizione di oggi, anche con la foto vera', () => {
    expect(
      designCover({ kind: 'AI', jobId: OLD }, { photoId: PHOTO, currentJobIds: [NEW, OLD] }),
    ).toEqual({ kind: 'AI', jobId: OLD, automatic: false });
    expect(
      designCover({ kind: 'PHOTO', jobId: null }, { photoId: PHOTO, currentJobIds: [NEW] }),
    ).toEqual({ kind: 'PHOTO', photoId: PHOTO, automatic: false });
  });

  it('una scelta che non vale più torna automatica', () => {
    // Un'immagine di una composizione di prima (i fiori sono cambiati).
    expect(
      designCover({ kind: 'AI', jobId: STALE }, { photoId: null, currentJobIds: [NEW] }),
    ).toEqual({ kind: 'AI', jobId: NEW, automatic: true });
    // La foto vera tolta.
    expect(
      designCover({ kind: 'PHOTO', jobId: null }, { photoId: null, currentJobIds: [NEW] }),
    ).toEqual({ kind: 'AI', jobId: NEW, automatic: true });
  });

  it('il modulo: automatica, foto, immagine (con il suo id)', () => {
    expect(designCoverSchema.parse({ kind: 'AUTO', jobId: NEW })).toEqual({
      kind: null,
      jobId: null,
    });
    expect(designCoverSchema.parse({ kind: 'PHOTO', jobId: '' })).toEqual({
      kind: 'PHOTO',
      jobId: null,
    });
    expect(designCoverSchema.parse({ kind: 'AI', jobId: NEW })).toEqual({ kind: 'AI', jobId: NEW });
    const missing = designCoverSchema.safeParse({ kind: 'AI', jobId: '' });
    expect(missing.success).toBe(false);
    expect(missing.error?.issues[0]).toMatchObject({ path: ['jobId'], message: 'required' });
    expect(designCoverSchema.safeParse({ kind: 'SKETCH' }).success).toBe(false);
    expect(designCoverSchema.safeParse({ kind: 'AI', jobId: 'nope' }).success).toBe(false);
  });
});

describe('la scelta salvata', () => {
  it('vale solo PHOTO o AI; il resto è automatica', () => {
    expect(toDesignCoverKind('PHOTO')).toBe('PHOTO');
    expect(toDesignCoverKind('AI')).toBe('AI');
    expect(toDesignCoverKind(null)).toBeNull();
    expect(toDesignCoverKind('AUTO')).toBeNull();
    expect(toDesignCoverKind('ai')).toBeNull();
  });
});
