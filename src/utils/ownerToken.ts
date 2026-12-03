/**
 * مفتاح المالك: رمز عشوائيّ يُصنع عند نشر الإعلان ويُحفظ على جهاز الناشر وحده،
 * ونسخته في القاعدة في postOwners/{postId} لا يقرؤها أحد.
 * الحذف وتغيير حالة «تم البيع» لا تقبلهما قواعد القاعدة إلا مع هذا الرمز،
 * فلا يستطيع غير صاحب الإعلان تعديله أو حذفه.
 */

const OWNER_TOKENS_KEY = 'iraqi_poultry_owner_tokens';

function readAll(): Record<string, string> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(OWNER_TOKENS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeAll(map: Record<string, string>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(OWNER_TOKENS_KEY, JSON.stringify(map));
  } catch {
    // تجاهل امتلاء التخزين
  }
}

function randomToken(): string {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function createOwnerToken(postId: string): string {
  const token = randomToken();
  const map = readAll();
  map[postId] = token;
  writeAll(map);
  return token;
}

export function getOwnerToken(postId: string): string {
  return readAll()[postId] || '';
}

export function forgetOwnerToken(postId: string): void {
  const map = readAll();
  if (postId in map) {
    delete map[postId];
    writeAll(map);
  }
}
