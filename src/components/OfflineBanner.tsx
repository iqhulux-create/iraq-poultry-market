import React, { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';

/**
 * شريط يظهر أعلى الشاشة عند انقطاع الإنترنت، ويختفي وحده عند عودته.
 * في تطبيق أندرويد يُبلغ التطبيقُ الصفحةَ بحال الشبكة، فتعمل الأحداث نفسها.
 */
export function OfflineBanner() {
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator === 'undefined' ? true : navigator.onLine
  );

  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="fixed top-0 inset-x-0 z-[100] flex justify-center px-3 pt-[max(env(safe-area-inset-top),0.5rem)] pointer-events-none"
    >
      <div className="max-w-3xl w-full bg-slate-900/95 text-white rounded-2xl shadow-xl px-4 py-3 flex items-center gap-3">
        <WifiOff className="w-5 h-5 text-amber-400 shrink-0" />
        <div className="min-w-0">
          <p className="text-sm font-bold">لا يوجد اتصال بالإنترنت</p>
          <p className="text-xs text-slate-300">تحقق من الشبكة، وسيتم تحديث الإعلانات تلقائياً عند عودة الاتصال.</p>
        </div>
      </div>
    </div>
  );
}
