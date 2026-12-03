import { get, ref as dbRef } from 'firebase/database';
import { rtdb } from '../firebase';
import { compressImageToTargetSize, MediaImageItem } from '../utils/mediaUpload';

/**
 * الصور تُحفظ في قاعدة Realtime Database نفسها التي فيها المنشورات:
 * - المصغّرة (≤ 15 KB) داخل المنشور في الحقل image، لتُعرض في القائمة.
 * - الصور الكاملة (≤ 100 KB لكلّ صورة، 5 على الأكثر) في عقدة مستقلّة postImages/{postId}
 *   ولا تُنزَّل إلّا عند فتح الإعلان.
 * والمنشور لا يُعدَّل بعد نشره، فصوره ثابتة، فتُحفظ على الجهاز في IndexedDB ولا تُنزَّل مرّة ثانية.
 */

export const POST_IMAGES_PATH = 'postImages' as const;
export const FULL_IMAGE_MAX_BYTES = 100 * 1024;
export const THUMB_MAX_BYTES = 15 * 1024;
const THUMB_MAX_DATAURL_CHARS = 30000;
const FULL_MAX_DATAURL_CHARS = 180000;

export interface PreparedPostImages {
  thumb: string;
  full: string[];
}

async function toJpegDataUrl(source: File | string, maxBytes: number, maxChars: number): Promise<string> {
  const result = await compressImageToTargetSize(source, maxBytes);
  const dataUrl = result?.dataUrl || '';
  if (!dataUrl.startsWith('data:image/jpeg;base64,') || dataUrl.length > maxChars) {
    throw new Error('تعذر ضغط الصورة، يرجى اختيار صورة أخرى.');
  }
  return dataUrl;
}

async function makeThumb(source: File | string): Promise<string> {
  // المصغّرة تُصنع من الصورة الكاملة المضغوطة لتقليل العمل
  const img = await loadImage(source);
  const maxSide = 320;
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('تعذر تجهيز الصورة المصغّرة.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  for (const q of [0.6, 0.5, 0.42, 0.34, 0.26]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length <= THUMB_MAX_DATAURL_CHARS && estimateBytes(url) <= THUMB_MAX_BYTES) {
      return url;
    }
  }
  throw new Error('تعذر تجهيز الصورة المصغّرة.');
}

function estimateBytes(dataUrl: string): number {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return Math.floor((b64.length * 3) / 4);
}

function loadImage(source: File | string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let objectUrl = '';
    img.onload = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      reject(new Error('تعذر قراءة الصورة المحددة.'));
    };
    if (typeof source === 'string') {
      img.src = source;
    } else {
      objectUrl = URL.createObjectURL(source);
      img.src = objectUrl;
    }
  });
}

/** يضغط صورة واحدة فور اختيارها على الجهاز (بدل رفعها إلى خدمة خارجيّة). */
export async function compressSelectedImage(source: File | string): Promise<string> {
  return toJpegDataUrl(source, FULL_IMAGE_MAX_BYTES, FULL_MAX_DATAURL_CHARS);
}

/** يضغط الصور المختارة ويصنع المصغّرة، ولا يرفع شيئًا إلى أيّ خدمة خارجيّة. */
export async function preparePostImages(items: MediaImageItem[]): Promise<PreparedPostImages> {
  const sources = items
    .map((it) => it.file || it.compressedDataUrl || it.previewUrl)
    .filter((s): s is File | string => Boolean(s))
    .slice(0, 5);
  const full: string[] = [];
  for (const src of sources) {
    full.push(await toJpegDataUrl(src, FULL_IMAGE_MAX_BYTES, FULL_MAX_DATAURL_CHARS));
  }
  const thumb = full.length > 0 ? await makeThumb(full[0]) : '';
  return { thumb, full };
}

// ===== ذاكرة الجهاز للصور الكاملة (IndexedDB) =====
const IDB_NAME = 'iraqi_poultry_images';
const IDB_STORE = 'postImages';

function openIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet(postId: string): Promise<string[] | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(postId);
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as string[]) : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSet(postId: string, images: string[]): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(images, postId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function idbDelete(postId: string): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(postId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** يجلب الصور الكاملة لمنشور: من ذاكرة الجهاز أوّلًا، ثمّ من القاعدة مرّة واحدة. */
export async function fetchPostImages(postId: string): Promise<string[]> {
  const cleanId = String(postId || '').trim();
  if (!cleanId) return [];
  const cached = await idbGet(cleanId);
  if (cached && cached.length > 0) return cached;
  const snap = await get(dbRef(rtdb, `${POST_IMAGES_PATH}/${cleanId}`));
  if (!snap.exists()) return [];
  const raw = snap.val() as Record<string, unknown> | unknown[];
  const list = (Array.isArray(raw) ? raw : Object.keys(raw).sort().map((k) => (raw as Record<string, unknown>)[k]))
    .map((v) => String(v || ''))
    .filter((v) => v.startsWith('data:image/'));
  if (list.length > 0) void idbSet(cleanId, list);
  return list;
}

export function rememberPostImages(postId: string, images: string[]): void {
  if (postId && images.length > 0) void idbSet(postId, images);
}
