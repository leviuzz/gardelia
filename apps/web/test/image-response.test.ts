import { describe, expect, it } from 'vitest';
import {
  PUBLIC_STORE_IMAGE_CDN_SECONDS,
  privateImageResponse,
  publicStoreImageResponse,
} from '../src/lib/image-response';

const image = { bytes: new Uint8Array([1, 2, 3]), contentType: 'image/jpeg' };

describe('risposte delle immagini (R3, ADR-101)', () => {
  it('le foto private restano solo nel browser di chi le guarda', () => {
    const response = privateImageResponse(image);
    expect(response.headers.get('Cache-Control')).toBe('private, max-age=86400, immutable');
    expect(response.headers.get('Vercel-CDN-Cache-Control')).toBeNull();
  });

  it('le foto pubbliche della vetrina: un giorno nel browser, un’ora nella rete di Vercel', () => {
    const response = publicStoreImageResponse(image);
    expect(PUBLIC_STORE_IMAGE_CDN_SECONDS).toBe(3600);
    // `private` tiene fuori ogni altra cache condivisa; solo Vercel legge il suo header.
    expect(response.headers.get('Cache-Control')).toBe('private, max-age=86400, immutable');
    expect(response.headers.get('Vercel-CDN-Cache-Control')).toBe('max-age=3600');
    expect(response.headers.get('Content-Type')).toBe('image/jpeg');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
  });
});
