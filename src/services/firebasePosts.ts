import {
  ref as dbRef,
  push,
  set,
  get,
  update,
  onValue,
  runTransaction,
  query,
  orderByKey,
  limitToFirst,
  limitToLast,
  startAfter,
  endBefore,
  DataSnapshot,
  Unsubscribe,
  serverTimestamp,
} from 'firebase/database';
import { FIREBASE_POSTS_PATH, rtdb } from '../firebase';
import {
  POST_IMAGES_PATH,
  preparePostImages,
  rememberPostImages,
  idbDelete,
} from './postImages';
import {
  createOwnerToken,
  getOwnerToken,
  forgetOwnerToken,
} from '../utils/ownerToken';
import { CategoryId, Listing } from '../types';
import {
  MediaImageItem,
  MAX_IMAGES,
  parseImagesField,
  uploadImageToImgBB,
} from '../utils/mediaUpload';
import { removeMyPublishedPostId } from '../utils/phoneAuth';

export const AD_EXPIRATION_DAYS = 15;
export const AD_EXPIRATION_MS = AD_EXPIRATION_DAYS * 24 * 60 * 60 * 1000;

export const DAILY_LIMIT_PER_PHONE = 3;
export const MAX_PINNED_POSTS = 5;
const IRAQ_UTC_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** يحوّل الرقم العراقيّ إلى صيغة ثابتة من 10 أرقام تبدأ بـ7، أو سلسلة فارغة إن لم يكن صحيحًا. */
export function normalizePhoneKey(phone: string): string {
  // الأرقام العربيّة الهنديّة والفارسيّة تُحوَّل إلى أرقام غربيّة قبل الفحص
  let digits = String(phone || '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\D/g, '');
  if (digits.startsWith('00964')) digits = digits.slice(5);
  else if (digits.startsWith('964')) digits = digits.slice(3);
  if (digits.startsWith('0')) digits = digits.slice(1);
  return /^7\d{9}$/.test(digits) ? digits : '';
}

/** يوم النشر بتوقيت العراق، رقمًا صحيحًا (عدد الأيّام منذ 1970). */
export function iraqDayKey(ms: number): number {
  return Math.floor((ms + IRAQ_UTC_OFFSET_MS) / DAY_MS);
}

/** وقت الخادم التقريبيّ: ساعة الجهاز مصحّحة بفرق الخادم الذي يعطيه Firebase. */
export async function getServerNowMs(): Promise<number> {
  try {
    const snap = await get(dbRef(rtdb, '.info/serverTimeOffset'));
    const offset = Number(snap.val()) || 0;
    return Date.now() + offset;
  } catch {
    return Date.now();
  }
}

/** يجد خانة تثبيت فارغة من 5 خانات: خانة لم تُستعمل، أو منشورها حُذف، أو انتهت مدّته. */
async function findFreePinSlot(serverNow: number): Promise<number | undefined> {
  const snap = await get(dbRef(rtdb, 'pinSlots'));
  const slots = (snap.val() || {}) as Record<string, { postId?: string; createdAt?: number }>;
  for (let i = 0; i < MAX_PINNED_POSTS; i++) {
    const slot = slots[String(i)];
    if (!slot || !slot.postId) return i;
    if (Number(slot.createdAt) <= serverNow - AD_EXPIRATION_MS) return i;
    const postSnap = await get(dbRef(rtdb, `${FIREBASE_POSTS_PATH}/${slot.postId}/id`));
    if (!postSnap.exists()) return i;
  }
  return undefined;
}

/** حذف منشور مع صوره ومفتاح مالكه في كتابة واحدة. */
function buildPostRemovalUpdates(key: string, withProof = false): Record<string, null> {
  return {
    [`${FIREBASE_POSTS_PATH}/${key}`]: null,
    [`${POST_IMAGES_PATH}/${key}`]: null,
    [`postOwners/${key}`]: null,
    // عند حذف المنتهي يُحذف إثبات «تم البيع» القديم معه، وعند حذف المالك يُكتب الإثبات في الكتابة نفسها فلا يُحذف
    ...(withProof ? { [`ownerProofs/${key}`]: null } : {}),
  };
}

export function isPostExpired(
  createdAtMs: number | undefined,
  now = Date.now()
): boolean {
  if (!createdAtMs || !Number.isFinite(createdAtMs) || createdAtMs <= 0) {
    return false;
  }
  return now - createdAtMs >= AD_EXPIRATION_MS;
}

const attemptedExpiredCleanupIds = new Set<string>();

function cleanupExpiredPostsInBackground(expiredKeys: string[]): void {
  if (expiredKeys.length === 0) return;
  const keysToDelete = expiredKeys.filter((key) => {
    const cleanKey = String(key || '').trim();
    if (!cleanKey || attemptedExpiredCleanupIds.has(cleanKey)) return false;
    attemptedExpiredCleanupIds.add(cleanKey);
    return true;
  });

  if (keysToDelete.length === 0) return;

  void Promise.allSettled(
    keysToDelete.map(async (key) => {
      try {
        await update(dbRef(rtdb), buildPostRemovalUpdates(key, true));
        removeMyPublishedPostId(key);
        forgetOwnerToken(key);
        void idbDelete(key);
      } catch {
        attemptedExpiredCleanupIds.delete(key);
      }
    })
  );
}

function getPostsCollectionRef() {
  return dbRef(rtdb, FIREBASE_POSTS_PATH);
}

function getPostDocRef(postId: string) {
  const cleanId = String(postId || '').trim().replace(/^\/+|\/+$/g, '');
  return dbRef(rtdb, `${FIREBASE_POSTS_PATH}/${cleanId}`);
}

export interface FirebasePostRecord {
  id: string;
  title: string;
  category: CategoryId;
  price: number;
  governorate: string;
  district: string;
  'seller-name': string;
  phone: string;
  description: string;
  image: string;
  images?: string[];
  video: string;
  'is-pinned': boolean;
  pinSlot?: number;
  imageCount?: number;
  phoneKey?: string;
  dayKey?: number;
  date: string;
  createdAt?: number;
  reports?: number;
  status?: string;
  isSold?: boolean;
}

export interface PublishFirebasePostInput {
  title: string;
  category: CategoryId;
  price: number;
  governorate: string;
  district: string;
  sellerName: string;
  phone: string;
  description: string;
  isPinned: boolean;
  images: MediaImageItem[];
  breed?: string;
}

const CATEGORY_DEFAULT_IMAGES: Record<CategoryId, string> = {
  all: '/images/poultry_rooster_iraq_1793487643523.jpg',
  poultry: '/images/poultry_rooster_iraq_1793487643523.jpg',
  birds: '/images/pigeon_iraqi_zaajil_1793487645000.jpg',
  feed: '/images/poultry_feed_supplies_1793487722608.jpg',
  vet: '/images/veterinary_poultry_vitamins_1793487645672.jpg',
};

function normalizeCategory(rawCategory: unknown): CategoryId {
  const val = String(rawCategory || '').trim().toLowerCase();
  if (val === 'poultry' || val.includes('دواجن') || val.includes('دجاج')) {
    return 'poultry';
  }
  if (val === 'birds' || val.includes('طيور') || val.includes('حمام')) {
    return 'birds';
  }
  if (
    val === 'feed' ||
    val.includes('أعلاف') ||
    val.includes('اعلاف') ||
    val.includes('مستلزمات')
  ) {
    return 'feed';
  }
  if (val === 'vet' || val.includes('أدوية') || val.includes('ادوية') || val.includes('بيطر')) {
    return 'vet';
  }
  return 'poultry';
}

function parsePinnedFlag(rawVal: unknown): boolean {
  if (typeof rawVal === 'boolean') return rawVal;
  if (typeof rawVal === 'number') return rawVal === 1;
  const s = String(rawVal || '').trim().toLowerCase();
  return s === 'true' || s === '1' || s.includes('نعم') || s.includes('مميز');
}

function parseTimestampMs(rawDate: unknown): number {
  if (typeof rawDate === 'number' && Number.isFinite(rawDate)) {
    return rawDate > 0 && rawDate < 1e12 ? rawDate * 1000 : rawDate;
  }
  const s = String(rawDate || '').trim();
  if (!s) return 0;
  if (/^\d{10,13}$/.test(s)) {
    const num = Number(s);
    if (Number.isFinite(num)) {
      return s.length === 10 ? num * 1000 : num;
    }
  }
  const dmyMatch = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s.*)?$/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      const utcMs = Date.UTC(year, month - 1, day);
      if (!Number.isNaN(utcMs)) return utcMs;
    }
  }
  const normalizedSlash = /^\d{4}\/\d{1,2}\/\d{1,2}/.test(s)
    ? s.replace(/\//g, '-')
    : s;
  const parsed = Date.parse(normalizedSlash);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function resolvePostTimestampMs(raw: Record<string, unknown>): number {
  return (
    parseTimestampMs(raw.date) ||
    parseTimestampMs(raw.createdAt) ||
    parseTimestampMs(raw.timestamp)
  );
}

function formatFirebaseDate(rawDate: unknown, resolvedMs?: number): string {
  const tsMs =
    typeof resolvedMs === 'number' && Number.isFinite(resolvedMs) && resolvedMs > 0
      ? resolvedMs
      : parseTimestampMs(rawDate);

  if (tsMs > 0) {
    const diffMs = Math.max(0, Date.now() - tsMs);

    if (diffMs < 60_000) return 'الآن';
    if (diffMs < 3_600_000) {
      const mins = Math.max(1, Math.floor(diffMs / 60_000));
      return `منذ ${mins} د`;
    }
    if (diffMs < 86_400_000) {
      const hours = Math.floor(diffMs / 3_600_000);
      if (hours === 1) return 'منذ ساعة';
      if (hours === 2) return 'منذ ساعتين';
      if (hours >= 3 && hours <= 10) return `منذ ${hours} ساعات`;
      return `منذ ${hours} ساعة`;
    }

    const days = Math.floor(diffMs / 86_400_000);
    if (days === 1) return 'منذ يوم';
    if (days === 2) return 'منذ يومين';
    if (days >= 3 && days <= 10) return `منذ ${days} أيام`;
    return `منذ ${days} يوم`;
  }

  const s = String(rawDate || '').trim();
  return s || 'الآن';
}

function formatFirebaseErrorMessage(err: unknown): string {
  const rawMsg =
    err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';

  const combined = `${code} ${rawMsg}`.toLowerCase();
  const isBrowserOffline =
    typeof navigator !== 'undefined' && navigator.onLine === false;

  if (
    combined.includes('permission_denied') ||
    combined.includes('403')
  ) {
    return 'عذراً، لا تتوفر صلاحية لإتمام هذه العملية حالياً.';
  }
  if (combined.includes('404')) {
    return 'الخدمة غير متوفرة حالياً، يرجى المحاولة لاحقاً.';
  }
  if (
    isBrowserOffline ||
    combined.includes('network-request-failed') ||
    combined.includes('err_internet_disconnected') ||
    combined.includes('err_network_changed')
  ) {
    return 'انقطع اتصال الإنترنت، يرجى التحقق من الشبكة والمحاولة مرة أخرى.';
  }
  if (combined.includes('timeout')) {
    return 'استغرق الاتصال وقتاً أطول من المعتاد، يرجى المحاولة مرة أخرى.';
  }
  if (
    rawMsg.includes('ImgBB') ||
    rawMsg.includes('رفع الصورة') ||
    rawMsg.includes('قراءة أو ضغط الصورة')
  ) {
    return rawMsg;
  }

  return 'تعذر إكمال العملية حالياً، يرجى المحاولة مرة أخرى.';
}

async function ensureHostedImageUrl(item: MediaImageItem): Promise<string> {
  const existingRemote = String(item.remoteUrl || '').trim();
  if (/^https?:\/\//i.test(existingRemote)) {
    return existingRemote;
  }

  const source: File | string | undefined =
    item.file ||
    (item.previewUrl && item.previewUrl.startsWith('data:image/')
      ? item.previewUrl
      : undefined);

  if (source) {
    const uploadedUrl = await uploadImageToImgBB(source);
    if (/^https?:\/\//i.test(uploadedUrl)) {
      return uploadedUrl;
    }
  }

  throw new Error('فشل رفع الصورة إلى ImgBB، يرجى إعادة المحاولة مرة أخرى.');
}

/**
 * Creates a Firebase RTDB key and optimistic Listing immediately (0ms wait)
 * while compressing images (< 300 KB) and committing to Firebase RTDB in the background.
 */
export function prepareOptimisticFirebasePost(input: PublishFirebasePostInput): {
  postId: string;
  optimisticListing: Listing;
  commitToFirebase: () => Promise<Listing>;
} {
  const postsListRef = getPostsCollectionRef();
  const pushedRef = push(postsListRef);
  const postId =
    pushedRef.key || `post-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const targetPostRef = pushedRef.key ? pushedRef : getPostDocRef(postId);

  const activeImages = (input.images || []).slice(0, MAX_IMAGES);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cleanPhone = input.phone.trim();
  const cleanSeller = input.sellerName.trim() || 'بدون اسم';
  const cleanDistrict = input.district.trim() || 'المركز';
  const cleanGov =
    !input.governorate || input.governorate === 'جميع المحافظات'
      ? 'بغداد'
      : input.governorate.trim();
  const cleanDesc =
    input.description.trim() ||
    'إعلان جديد معروض في سوق الدواجن والطيور العراقي، بحالة ممتازة وجاهز للتسليم.';

  const previewImages = activeImages
    .map((imgItem) => imgItem.remoteUrl || imgItem.previewUrl)
    .filter(Boolean);

  const optimisticRecord: FirebasePostRecord = {
    id: postId,
    title: input.title.trim(),
    category: input.category,
    price: Number(input.price) || 0,
    governorate: cleanGov,
    district: cleanDistrict,
    'seller-name': cleanSeller,
    phone: cleanPhone,
    description: cleanDesc,
    image: previewImages[0] || '',
    ...(previewImages.length > 0 ? { images: previewImages } : {}),
    video: '',
    'is-pinned': Boolean(input.isPinned),
    date: nowIso,
    createdAt: nowMs,
    reports: 0,
    status: 'active',
    isSold: false,
  };

  const optimisticListing = mapFirebasePostToListing(
    postId,
    optimisticRecord as unknown as Record<string, unknown>,
    {
      breed: input.breed?.trim() || undefined,
    }
  );

  const commitToFirebase = async (): Promise<Listing> => {
    // الصور تُضغط على الجهاز وتُحفظ في القاعدة نفسها، بلا أيّ خدمة صور خارجيّة
    let prepared: { thumb: string; full: string[] };
    try {
      prepared = await preparePostImages(activeImages);
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : 'تعذر تجهيز الصور.');
    }

    const phoneKey = normalizePhoneKey(cleanPhone);
    if (!phoneKey) {
      throw new Error('رقم الهاتف مطلوب للنشر، يرجى إدخال رقم عراقي صحيح يبدأ بـ 07.');
    }

    const serverNow = await getServerNowMs();
    const dayKey = iraqDayKey(serverNow);
    const ownerToken = createOwnerToken(postId);

    // عدّاد النشر اليوميّ لهذا الرقم (تفرضه قواعد القاعدة أيضًا)
    const countRef = dbRef(rtdb, `dailyCounts/${phoneKey}/${dayKey}`);
    const countSnap = await getWithTimeout(get(countRef), 15000).catch(() => null);
    const currentCount = Number(countSnap?.val()?.n ?? 0) || 0;
    if (currentCount >= DAILY_LIMIT_PER_PHONE) {
      throw new Error(
        'لقد وصلت للحد الأقصى المسموح به للنشر اليوم (3 إعلانات يومياً)، يمكنك النشر مجدداً غداً'
      );
    }

    // خانة التثبيت: 5 خانات على الأكثر في التطبيق كلّه
    let pinSlot: number | undefined;
    if (input.isPinned) {
      pinSlot = await findFreePinSlot(serverNow);
      if (pinSlot === undefined) {
        throw new Error(
          'الإعلانات المميزة المثبتة ممتلئة حالياً (5 إعلانات)، يمكنك النشر كإعلان عادي أو المحاولة لاحقاً.'
        );
      }
    }

    const postRecord: FirebasePostRecord = {
      ...optimisticRecord,
      // الرقم يُحفظ بصيغة واحدة (07 ثمّ تسعة أرقام) مهما كُتب (مسافات، شرطات، أرقام عربيّة، 964+)
      phone: `0${phoneKey}`,
      phoneKey,
      dayKey,
      image: prepared.thumb,
      imageCount: prepared.full.length,
      'is-pinned': pinSlot !== undefined,
      ...(pinSlot !== undefined ? { pinSlot } : {}),
    };
    delete (postRecord as Partial<FirebasePostRecord>).images;
    delete (postRecord as Partial<FirebasePostRecord>).reports;
    delete (postRecord as Partial<FirebasePostRecord>).status;
    delete (postRecord as Partial<FirebasePostRecord>).isSold;

    const updates: Record<string, unknown> = {
      [`${FIREBASE_POSTS_PATH}/${postId}`]: {
        ...postRecord,
        createdAt: serverTimestamp(),
      },
      [`postOwners/${postId}`]: ownerToken,
      [`dailyCounts/${phoneKey}/${dayKey}`]: { n: currentCount + 1, last: postId },
    };
    if (prepared.full.length > 0) {
      const imagesNode: Record<string, string> = {};
      prepared.full.forEach((url, idx) => {
        imagesNode[String(idx)] = url;
      });
      updates[`${POST_IMAGES_PATH}/${postId}`] = imagesNode;
    }
    if (pinSlot !== undefined) {
      updates[`pinSlots/${pinSlot}`] = { postId, createdAt: serverTimestamp() };
    }

    try {
      await Promise.race([
        update(dbRef(rtdb), updates),
        new Promise<never>((_, reject) =>
          setTimeout(
            () =>
              reject(
                new Error(
                  'استغرق الحفظ وقتاً أطول من المعتاد، يرجى التحقق من اتصال الإنترنت والمحاولة مرة أخرى.'
                )
              ),
            25000
          )
        ),
      ]);
    } catch (err) {
      forgetOwnerToken(postId);
      throw new Error(formatFirebaseErrorMessage(err));
    }

    rememberPostImages(postId, prepared.full);
    void ownerToken;

    return mapFirebasePostToListing(
      postId,
      { ...postRecord, createdAt: serverNow, images: prepared.full } as unknown as Record<string, unknown>,
      {
        breed: input.breed?.trim() || undefined,
      }
    );
  };

  return { postId, optimisticListing, commitToFirebase };
}

/**
 * Compresses and resizes up to 5 images (< 300 KB each with crisp detail)
 * and saves the complete post directly into Firebase Realtime Database.
 */
export async function publishPostToFirebase(
  input: PublishFirebasePostInput
): Promise<{ listing: Listing; postId: string }> {
  const { postId, commitToFirebase } = prepareOptimisticFirebasePost(input);
  const listing = await commitToFirebase();
  return { listing, postId };
}

export function mapFirebasePostToListing(
  key: string,
  raw: Record<string, unknown>,
  extraDetails?: Listing['details']
): Listing {
  const category = normalizeCategory(raw.category);
  const title = String(raw.title ?? '').trim() || 'إعلان دواجن وطيور';
  const price = Math.round(Number(String(raw.price ?? 0).replace(/[^\d.]/g, '')) || 0);
  const governorate = String(raw.governorate ?? raw.city ?? 'بغداد').trim() || 'بغداد';
  const district = String(raw.district ?? 'المركز').trim() || 'المركز';
  const sellerName =
    String(raw['seller-name'] ?? raw.seller_name ?? raw.sellerName ?? 'بدون اسم').trim() ||
    'بدون اسم';

  let phone = String(raw.phone ?? '').trim();
  if (/^7\d{9}$/.test(phone)) {
    phone = '0' + phone;
  }
  const whatsapp = phone
    ? '964' + (phone.startsWith('0') ? phone.slice(1) : phone)
    : '';

  const description =
    String(raw.description ?? '').trim() ||
    'إعلان منشور في سوق الدواجن والطيور العراقي.';

  const parsedImages = parseImagesField(raw.images, raw.image ?? raw.imageUrl);
  const fallbackImg =
    CATEGORY_DEFAULT_IMAGES[category] || CATEGORY_DEFAULT_IMAGES.poultry;
  const finalImages = parsedImages.length > 0 ? parsedImages : [fallbackImg];

  const isPinned = parsePinnedFlag(
    raw['is-pinned'] ?? raw.is_pinned ?? raw.isPinned ?? raw.featured
  );

  const rawDate = raw.date ?? raw.createdAt ?? raw.timestamp;
  const createdAtMs = resolvePostTimestampMs(raw);
  const formattedDate = formatFirebaseDate(rawDate, createdAtMs);

  const id = String(raw.id || key).trim();
  const reports = Math.max(0, Number(raw.reports ?? 0) || 0);
  const rawStatus = String(raw.status ?? '').trim().toLowerCase();
  const isSold = Boolean(
    raw.isSold ?? raw['is-sold'] ?? raw.sold ?? (rawStatus === 'sold')
  );
  const status = rawStatus === 'sold' ? 'active' : rawStatus || 'active';

  return {
    id,
    title,
    category,
    price,
    city: governorate,
    governorate,
    district,
    date: formattedDate,
    createdAtMs,
    imageUrl: finalImages[0],
    image: finalImages[0],
    images: finalImages,
    imageCount: Math.max(0, Math.min(5, Number(raw.imageCount ?? 0) || 0)),
    sellerName,
    seller_name: sellerName,
    phone,
    whatsapp,
    isVerified: true,
    featured: isPinned,
    'is-pinned': isPinned,
    reports,
    status,
    isSold,
    description,
    details: extraDetails,
  };
}

export function sortFirebaseListings(items: Listing[]): Listing[] {
  return [...items].sort((a, b) => {
    const pinnedDiff = Number(Boolean(b.featured)) - Number(Boolean(a.featured));
    if (pinnedDiff !== 0) return pinnedDiff;
    return (b.createdAtMs || 0) - (a.createdAtMs || 0);
  });
}

function parseSnapshotRecordToListings(val: unknown): Listing[] {
  if (!val || typeof val !== 'object') return [];

  const entries = Array.isArray(val)
    ? val
        .map((item, idx) => [String(idx), item] as const)
        .filter(([, item]) => item && typeof item === 'object')
    : Object.entries(val as Record<string, unknown>);

  const now = Date.now();
  const expiredKeys: string[] = [];
  const activeMapped: Listing[] = [];

  entries.forEach(([key, item]) => {
    if (!item || typeof item !== 'object') return;
    const mapped = mapFirebasePostToListing(key, item as Record<string, unknown>);
    if (!mapped.title) return;

    if (isPostExpired(mapped.createdAtMs, now)) {
      expiredKeys.push(key);
      return;
    }

    activeMapped.push(mapped);
  });

  if (expiredKeys.length > 0) {
    cleanupExpiredPostsInBackground(expiredKeys);
  }

  return sortFirebaseListings(activeMapped);
}

export const INITIAL_POSTS_BATCH_SIZE = 12;
export const SUBSEQUENT_POSTS_BATCH_SIZE = 15;
export const POSTS_LOADING_TIMEOUT_MS = 15000;

export interface BatchedPostsMeta {
  isConfirmedEmpty: boolean;
  isComplete: boolean;
  hasMore: boolean;
  oldestKey: string | null;
}

function extractOrderedSnapshotEntries(
  snapshot: DataSnapshot
): Array<[string, Record<string, unknown>]> {
  const result: Array<[string, Record<string, unknown>]> = [];
  snapshot.forEach((childSnap) => {
    const key = childSnap.key;
    const val = childSnap.val();
    if (key && val && typeof val === 'object') {
      result.push([key, val as Record<string, unknown>]);
    }
  });
  return result;
}

function processEntriesIntoMap(
  entries: Array<[string, Record<string, unknown>]>,
  listingsById: Map<string, Listing>,
  idToKeyMap: Map<string, string>
): void {
  const now = Date.now();
  const expiredKeys: string[] = [];

  entries.forEach(([key, raw]) => {
    const mapped = mapFirebasePostToListing(key, raw);
    if (!mapped.title) return;

    if (isPostExpired(mapped.createdAtMs, now)) {
      expiredKeys.push(key);
      listingsById.delete(mapped.id);
      idToKeyMap.delete(mapped.id);
      return;
    }

    listingsById.set(mapped.id, mapped);
    idToKeyMap.set(mapped.id, key);
  });

  if (expiredKeys.length > 0) {
    cleanupExpiredPostsInBackground(expiredKeys);
  }
}

async function getWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), timeoutMs)
    ),
  ]);
}

const CLEANUP_SCAN_BATCH_SIZE = 40;
const MAX_CLEANUP_SCAN_BATCHES = 50;
let activeCleanupPromise: Promise<{ checkedCount: number; deletedIds: string[] }> | null =
  null;

/**
 * Automatic RTDB cleanup: reads posts from Firebase Realtime Database, inspects `date`
 * (with fallback to `createdAt`/`timestamp`), and permanently deletes any post aged >= 15 days.
 */
export async function cleanupExpiredFirebasePosts(
  timeoutMs = POSTS_LOADING_TIMEOUT_MS
): Promise<{ checkedCount: number; deletedIds: string[] }> {
  if (activeCleanupPromise) {
    return activeCleanupPromise;
  }

  activeCleanupPromise = (async () => {
    const postsListRef = getPostsCollectionRef();
    const now = Date.now();
    const deletedIds: string[] = [];
    let checkedCount = 0;
    let cursorKey: string | null = null;

    try {
      for (let batchIdx = 0; batchIdx < MAX_CLEANUP_SCAN_BATCHES; batchIdx++) {
        const scanQuery = cursorKey
          ? query(
              postsListRef,
              orderByKey(),
              startAfter(cursorKey),
              limitToFirst(CLEANUP_SCAN_BATCH_SIZE)
            )
          : query(
              postsListRef,
              orderByKey(),
              limitToFirst(CLEANUP_SCAN_BATCH_SIZE)
            );

        const snapshot = await getWithTimeout(get(scanQuery), timeoutMs);
        if (!snapshot.exists()) break;

        const batchEntries = extractOrderedSnapshotEntries(snapshot);
        if (batchEntries.length === 0) break;

        const nextCursorKey = batchEntries[batchEntries.length - 1][0];
        if (nextCursorKey === cursorKey) break;
        cursorKey = nextCursorKey;

        const expiredTargets: Array<{ key: string; id: string }> = [];
        batchEntries.forEach(([key, raw]) => {
          checkedCount += 1;
          const postDateMs = resolvePostTimestampMs(raw);
          if (isPostExpired(postDateMs, now)) {
            expiredTargets.push({
              key,
              id: String(raw.id || key).trim(),
            });
          }
        });

        if (expiredTargets.length > 0) {
          const results = await Promise.allSettled(
            expiredTargets.map(async ({ key, id }) => {
              await update(dbRef(rtdb), buildPostRemovalUpdates(key, true));
              forgetOwnerToken(key);
              void idbDelete(key);
              attemptedExpiredCleanupIds.add(key);
              removeMyPublishedPostId(key);
              if (id && id !== key) {
                removeMyPublishedPostId(id);
              }
              return { key, id };
            })
          );

          results.forEach((res) => {
            if (res.status === 'fulfilled') {
              deletedIds.push(res.value.key);
              if (res.value.id && res.value.id !== res.value.key) {
                deletedIds.push(res.value.id);
              }
            }
          });
        }

        if (batchEntries.length < CLEANUP_SCAN_BATCH_SIZE) {
          break;
        }
      }
    } catch {
      // Quietly handle network/timeout errors during background cleanup
    }

    return { checkedCount, deletedIds };
  })().finally(() => {
    activeCleanupPromise = null;
  });

  return activeCleanupPromise;
}

/**
 * Fetches one older batch of up to 15 posts before `cursorKey` (triggered on scroll or button click).
 */
export async function fetchOlderPostsBatch(
  cursorKey: string,
  timeoutMs = POSTS_LOADING_TIMEOUT_MS
): Promise<{
  listings: Listing[];
  hasMore: boolean;
  nextCursorKey: string | null;
}> {
  if (!cursorKey) {
    return { listings: [], hasMore: false, nextCursorKey: null };
  }

  const postsListRef = getPostsCollectionRef();
  const nextQuery = query(
    postsListRef,
    orderByKey(),
    endBefore(cursorKey),
    limitToLast(SUBSEQUENT_POSTS_BATCH_SIZE)
  );

  const snapshot = await getWithTimeout(get(nextQuery), timeoutMs);
  if (!snapshot.exists()) {
    return { listings: [], hasMore: false, nextCursorKey: null };
  }

  const batchEntries = extractOrderedSnapshotEntries(snapshot);
  if (batchEntries.length === 0 || batchEntries[0][0] === cursorKey) {
    return { listings: [], hasMore: false, nextCursorKey: null };
  }

  const listingsById = new Map<string, Listing>();
  const idToKeyMap = new Map<string, string>();
  processEntriesIntoMap(batchEntries, listingsById, idToKeyMap);

  const oldestKey = batchEntries[0][0];
  const hasMore = batchEntries.length >= SUBSEQUENT_POSTS_BATCH_SIZE;

  return {
    listings: sortFirebaseListings(Array.from(listingsById.values())),
    hasMore,
    nextCursorKey: hasMore ? oldestKey : null,
  };
}

/**
 * Fetches only the latest 12 posts immediately on launch/refresh via limitToLast.
 * Older posts are loaded progressively on scroll or button press via fetchOlderPostsBatch.
 */
export async function loadFirebasePostsInBatches(
  onBatch: (listings: Listing[], meta: BatchedPostsMeta) => void,
  timeoutMs = POSTS_LOADING_TIMEOUT_MS,
  isCancelled: () => boolean = () => false
): Promise<Listing[]> {
  const postsListRef = getPostsCollectionRef();
  const listingsById = new Map<string, Listing>();
  const idToKeyMap = new Map<string, string>();

  const initialQuery = query(
    postsListRef,
    orderByKey(),
    limitToLast(INITIAL_POSTS_BATCH_SIZE)
  );
  const initialSnap = await getWithTimeout(get(initialQuery), timeoutMs);
  if (isCancelled()) return [];

  if (!initialSnap.exists()) {
    onBatch([], {
      isConfirmedEmpty: true,
      isComplete: true,
      hasMore: false,
      oldestKey: null,
    });
    return [];
  }

  const initialEntries = extractOrderedSnapshotEntries(initialSnap);
  if (initialEntries.length === 0) {
    onBatch([], {
      isConfirmedEmpty: true,
      isComplete: true,
      hasMore: false,
      oldestKey: null,
    });
    return [];
  }

  processEntriesIntoMap(initialEntries, listingsById, idToKeyMap);
  const oldestKey = initialEntries[0][0];
  const hasMore = initialEntries.length >= INITIAL_POSTS_BATCH_SIZE;
  const initialSorted = sortFirebaseListings(Array.from(listingsById.values()));

  onBatch(initialSorted, {
    isConfirmedEmpty: hasMore ? false : initialSorted.length === 0,
    isComplete: true,
    hasMore,
    oldestKey: hasMore ? oldestKey : null,
  });

  return initialSorted;
}

/**
 * Subscribes to the latest 12 posts in real time via limitToLast so initial content appears immediately.
 * Older batches are fetched only on demand (scroll or "Load More" button).
 */
export function subscribeToFirebasePostsBatched(
  onBatch: (listings: Listing[], meta: BatchedPostsMeta) => void,
  onError?: () => void
): Unsubscribe {
  const postsListRef = getPostsCollectionRef();
  const latestQuery = query(
    postsListRef,
    orderByKey(),
    limitToLast(INITIAL_POSTS_BATCH_SIZE)
  );

  let cancelled = false;

  const unsubscribe = onValue(
    latestQuery,
    (snapshot) => {
      if (cancelled) return;

      if (!snapshot.exists()) {
        onBatch([], {
          isConfirmedEmpty: true,
          isComplete: true,
          hasMore: false,
          oldestKey: null,
        });
        return;
      }

      const entries = extractOrderedSnapshotEntries(snapshot);
      if (entries.length === 0) {
        onBatch([], {
          isConfirmedEmpty: true,
          isComplete: true,
          hasMore: false,
          oldestKey: null,
        });
        return;
      }

      const listingsById = new Map<string, Listing>();
      const idToKeyMap = new Map<string, string>();
      processEntriesIntoMap(entries, listingsById, idToKeyMap);

      const minLatestKey = entries[0][0];
      const hasMore = entries.length >= INITIAL_POSTS_BATCH_SIZE;
      const sorted = sortFirebaseListings(Array.from(listingsById.values()));

      onBatch(sorted, {
        isConfirmedEmpty: hasMore ? false : sorted.length === 0,
        isComplete: true,
        hasMore,
        oldestKey: hasMore ? minLatestKey : null,
      });
    },
    () => {
      if (!cancelled) {
        onError?.();
      }
    }
  );

  return () => {
    cancelled = true;
    unsubscribe();
  };
}

export async function fetchFirebasePostsOnce(
  timeoutMs = POSTS_LOADING_TIMEOUT_MS
): Promise<Listing[]> {
  const postsListRef = getPostsCollectionRef();

  const fetchPromise = get(postsListRef).then((snapshot) => {
    if (!snapshot.exists()) return [];
    return parseSnapshotRecordToListings(snapshot.val());
  });

  const timeoutPromise = new Promise<Listing[]>((_, reject) => {
    setTimeout(
      () =>
        reject(
          new Error(
            'استغرق تحميل الإعلانات وقتاً أطول من المعتاد، يرجى التحقق من اتصال الإنترنت والمحاولة مرة أخرى.'
          )
        ),
      timeoutMs
    );
  });

  try {
    return await Promise.race([fetchPromise, timeoutPromise]);
  } catch (err) {
    throw new Error(formatFirebaseErrorMessage(err));
  }
}

export function subscribeToFirebasePosts(
  onData: (listings: Listing[]) => void,
  onError?: (message: string) => void
): Unsubscribe {
  const postsListRef = getPostsCollectionRef();

  return onValue(
    postsListRef,
    (snapshot) => {
      if (!snapshot.exists()) {
        onData([]);
        return;
      }
      onData(parseSnapshotRecordToListings(snapshot.val()));
    },
    (error) => {
      onError?.(formatFirebaseErrorMessage(error));
    }
  );
}

export async function deleteFirebasePost(postId: string): Promise<void> {
  if (!postId) return;
  const token = getOwnerToken(postId);
  if (!token) {
    throw new Error('لا يمكن حذف هذا الإعلان إلا من الجهاز الذي نُشر منه.');
  }
  try {
    await update(dbRef(rtdb), {
      [`ownerProofs/${postId}`]: { at: serverTimestamp(), token },
      ...buildPostRemovalUpdates(postId),
    });
    forgetOwnerToken(postId);
    void idbDelete(postId);
  } catch (err) {
    throw new Error(formatFirebaseErrorMessage(err));
  }
}

export async function reportFirebasePost(
  postId: string
): Promise<{ reports: number; status: 'active' | 'reported' }> {
  const cleanId = String(postId || '').trim().replace(/^\/+|\/+$/g, '');
  if (!cleanId) {
    throw new Error('تعذر تحديد الإعلان المطلوب الإبلاغ عنه.');
  }

  const postRef = getPostDocRef(cleanId);
  const reportsRef = dbRef(rtdb, `${FIREBASE_POSTS_PATH}/${cleanId}/reports`);

  try {
    const txResult = await runTransaction(reportsRef, (currentVal) => {
      const currentCount = Number(currentVal);
      return (Number.isFinite(currentCount) && currentCount > 0 ? currentCount : 0) + 1;
    });

    const nextReports = Math.max(1, Number(txResult.snapshot.val() ?? 1) || 1);
    const nextStatus: 'active' | 'reported' = nextReports >= 3 ? 'reported' : 'active';

    if (nextReports >= 3) {
      await update(postRef, { status: 'reported' });
    } else {
      const statusSnap = await get(dbRef(rtdb, `${FIREBASE_POSTS_PATH}/${cleanId}/status`));
      if (!statusSnap.exists()) {
        await update(postRef, { status: 'active' });
      }
    }

    return {
      reports: nextReports,
      status: nextStatus,
    };
  } catch (err) {
    throw new Error(formatFirebaseErrorMessage(err));
  }
}

export async function toggleFirebasePostSoldStatus(
  postId: string,
  isSold: boolean
): Promise<boolean> {
  const cleanId = String(postId || '').trim().replace(/^\/+|\/+$/g, '');
  if (!cleanId) {
    throw new Error('تعذر تحديد الإعلان المطلوب تحديث حالته.');
  }

  try {
    const nextSold = Boolean(isSold);
    const token = getOwnerToken(cleanId);
    if (!token) {
      throw new Error('لا يمكن تعديل حالة هذا الإعلان إلا من الجهاز الذي نُشر منه.');
    }
    await update(dbRef(rtdb), {
      [`ownerProofs/${cleanId}`]: { at: serverTimestamp(), token },
      [`${FIREBASE_POSTS_PATH}/${cleanId}/isSold`]: nextSold,
    });
    return nextSold;
  } catch (err) {
    throw new Error(formatFirebaseErrorMessage(err));
  }
}
