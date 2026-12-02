import { useMemo } from 'react';

const FALLBACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#f3f7f4"/><stop offset="100%" stop-color="#e4efe8"/></linearGradient></defs><rect width="800" height="500" fill="url(#bg)"/><circle cx="400" cy="250" r="88" fill="#ffffff" stroke="#cfe3d5" stroke-width="4"/><g fill="none" stroke="#27ae60" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" opacity="0.82"><path d="M362 278c0-28 18-50 42-50 10 0 18-8 20-18 2 10 10 16 18 16 6 0 10 4 10 8-4 20-16 44-44 44h-46z"/><path d="M352 254l-14-12M368 294h48"/><circle cx="422" cy="222" r="2.5" fill="#27ae60"/></g></svg>`;

export const FALLBACK_LISTING_IMAGE = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(FALLBACK_SVG)}`;

const MAX_BLOB_CACHE_ENTRIES = 120;
const base64ToBlobUrlCache = new Map<string, string>();

function dataUrlToBlob(dataUrl: string): Blob | null {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;

  const header = dataUrl.slice(0, commaIdx);
  const base64Data = dataUrl.slice(commaIdx + 1);
  if (!base64Data) return null;

  const mimeMatch = header.match(/data:([^;]+);base64/i);
  const mimeType = mimeMatch?.[1] || 'image/jpeg';

  try {
    const binaryStr = atob(base64Data);
    const len = binaryStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
  } catch {
    return null;
  }
}

/**
 * Converts heavy Base64 data URLs once into lightweight cached Blob Object URLs
 * so sliders, thumbnails, and lightboxes share a single binary reference in RAM
 * instead of duplicating large Base64 strings in DOM attributes.
 */
export function getOptimizedImageSrc(rawSrc: string): string {
  const src = (rawSrc || '').trim();
  if (!src) return '';

  if (
    !src.startsWith('data:image/') ||
    !src.includes(';base64,') ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof atob !== 'function'
  ) {
    return src;
  }

  const cached = base64ToBlobUrlCache.get(src);
  if (cached) {
    // Refresh LRU order
    base64ToBlobUrlCache.delete(src);
    base64ToBlobUrlCache.set(src, cached);
    return cached;
  }

  const blob = dataUrlToBlob(src);
  if (!blob) return src;

  const objectUrl = URL.createObjectURL(blob);
  base64ToBlobUrlCache.set(src, objectUrl);

  // Evict oldest cached Blob URL when exceeding bounded cache limit
  if (base64ToBlobUrlCache.size > MAX_BLOB_CACHE_ENTRIES) {
    const oldestKey = base64ToBlobUrlCache.keys().next().value;
    if (oldestKey) {
      const oldestUrl = base64ToBlobUrlCache.get(oldestKey);
      base64ToBlobUrlCache.delete(oldestKey);
      if (oldestUrl) {
        try {
          URL.revokeObjectURL(oldestUrl);
        } catch {
          // ignore revoke error
        }
      }
    }
  }

  return objectUrl;
}

export function useOptimizedImages(rawImages: string[]): string[] {
  const cacheSignature = rawImages
    .map((src) => `${src.length}:${src.slice(0, 32)}:${src.slice(-16)}`)
    .join('|');

  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => rawImages.map((src) => getOptimizedImageSrc(src)), [cacheSignature]);
}
