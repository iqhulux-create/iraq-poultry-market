import { useEffect, useRef } from 'react';

/**
 * الجسر بين صفحة الويب وتطبيق أندرويد (JavaScript Bridge).
 * التطبيق يضيف كائن window.AndroidBridge، والصفحة تعمل في المتصفّح كما هي إن لم يوجد.
 */

export interface AndroidBridge {
  /** يعرض إعلان المكافأة من AdMob، والنتيجة تعود إلى window.__androidRewardResult(requestId, earned) */
  showRewardedAd(requestId: string): void;
  /** يفتح نافذة المشاركة في أندرويد */
  share?(title: string, text: string, url: string): void;
}

declare global {
  interface Window {
    AndroidBridge?: AndroidBridge;
    __androidRewardResult?: (requestId: string, earned: boolean, error?: string) => void;
    __androidHandleBack?: () => boolean;
  }
}

export function getAndroidBridge(): AndroidBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.AndroidBridge;
  return bridge && typeof bridge.showRewardedAd === 'function' ? bridge : null;
}

export function isRunningInAndroidApp(): boolean {
  return getAndroidBridge() !== null;
}

// WebView في أندرويد لا يدعم navigator.share، فتُوصل بنافذة المشاركة في التطبيق
if (typeof window !== 'undefined' && typeof navigator !== 'undefined') {
  const b = window.AndroidBridge;
  if (b && typeof b.share === 'function' && typeof navigator.share !== 'function') {
    try {
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: (data?: ShareData) => {
          b.share!(String(data?.title || ''), String(data?.text || ''), String(data?.url || ''));
          return Promise.resolve();
        },
      });
    } catch {
      // إن تعذّر، تبقى المشاركة بالنسخ كما في الموقع
    }
  }
}

const pending = new Map<string, { resolve: (earned: boolean) => void; reject: (err: Error) => void }>();

if (typeof window !== 'undefined') {
  window.__androidRewardResult = (requestId: string, earned: boolean, error?: string) => {
    const entry = pending.get(requestId);
    if (!entry) return;
    pending.delete(requestId);
    if (error) entry.reject(new Error(error));
    else entry.resolve(Boolean(earned));
  };
}

/** يطلب إعلان المكافأة ويعيد true إن أكمل المستخدم المشاهدة واستحقّ المكافأة. */
export function requestRewardedAd(bridge: AndroidBridge, timeoutMs = 120000): Promise<boolean> {
  const requestId = `rw-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise<boolean>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pending.has(requestId)) {
        pending.delete(requestId);
        reject(new Error('timeout'));
      }
    }, timeoutMs);
    pending.set(requestId, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    try {
      bridge.showRewardedAd(requestId);
    } catch (err) {
      pending.delete(requestId);
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error('bridge'));
    }
  });
}

/**
 * زرّ الرجوع في أندرويد: التطبيق يستدعي window.__androidHandleBack().
 * كلّ نافذة مفتوحة تسجّل دالّة إغلاقها، وتُغلق الأحدث أوّلًا.
 * تعيد true إن أُغلقت نافذة، وfalse إن لم يبقَ ما يُغلق (فيخرج التطبيق).
 */
const backHandlers: Array<{ id: number; close: () => void }> = [];
let nextHandlerId = 1;

export function registerBackHandler(close: () => void): () => void {
  const id = nextHandlerId++;
  backHandlers.push({ id, close });
  return () => {
    const idx = backHandlers.findIndex((h) => h.id === id);
    if (idx !== -1) backHandlers.splice(idx, 1);
  };
}

/** تسجّل نافذة مفتوحة لزرّ الرجوع ما دامت active صحيحة. */
export function useBackHandler(active: boolean, close: () => void): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!active) return undefined;
    return registerBackHandler(() => closeRef.current());
  }, [active]);
}

if (typeof window !== 'undefined') {
  window.__androidHandleBack = () => {
    const top = backHandlers.pop();
    if (!top) return false;
    try {
      top.close();
    } catch {
      // تجاهل
    }
    return true;
  };
}
