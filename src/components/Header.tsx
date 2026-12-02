import React, { useState } from 'react';
import { Search, MapPin, X, Info, BookmarkCheck } from 'lucide-react';

interface HeaderProps {
  selectedCity: string;
  onOpenCitySelector: () => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  totalListingsCount: number;
  onOpenAboutApp: () => void;
  showMyAds: boolean;
  myAdsCount: number;
  onToggleMyAds: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  selectedCity,
  onOpenCitySelector,
  searchQuery,
  onSearchChange,
  onOpenAboutApp,
  showMyAds,
  myAdsCount,
  onToggleMyAds,
}) => {
  const [isFocused, setIsFocused] = useState(false);

  return (
    <header className="bg-white border-b border-slate-100 shadow-[0_2px_10px_rgba(0,0,0,0.02)] sticky top-0 z-20">
      <div className="px-2.5 sm:px-4 pt-3 pb-3">
        {/* Top Branding Row & Actions */}
        <div className="flex items-center justify-between gap-1.5 sm:gap-2 mb-3">
          {/* Brand Wordmark */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl sm:rounded-2xl bg-[#27AE60] text-white flex items-center justify-center shrink-0 shadow-sm shadow-[#27AE60]/20">
              <span className="text-lg sm:text-2xl">🐓</span>
            </div>
            <h1 className="text-[13px] min-[400px]:text-[14px] sm:text-lg font-bold text-slate-900 leading-tight whitespace-nowrap">
              سوق الدواجن والطيور العراقي
            </h1>
          </div>

          {/* Top-Left Slot: My Ads Button & About App Button */}
          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleMyAds}
              aria-pressed={showMyAds}
              title="عرض إعلاناتي المنشورة من هذا الجهاز"
              className={`h-8 sm:h-9 px-2 sm:px-3 rounded-full text-[11px] sm:text-xs font-bold border flex items-center gap-1 sm:gap-1.5 transition-all active:scale-95 cursor-pointer shrink-0 ${
                showMyAds
                  ? 'bg-[#27AE60] text-white border-[#27AE60] shadow-xs shadow-[#27AE60]/25'
                  : 'bg-[#F8F9FA] hover:bg-[#EAFBF1] text-slate-700 hover:text-[#27AE60] border-slate-200 hover:border-[#27AE60]/40'
              }`}
            >
              <BookmarkCheck className="w-3.5 h-3.5 shrink-0" />
              <span>إعلاناتي</span>
              {myAdsCount > 0 && (
                <span
                  className={`text-[10px] font-extrabold px-1.5 py-0.2 rounded-full leading-tight ${
                    showMyAds
                      ? 'bg-white/25 text-white'
                      : 'bg-[#EAFBF1] text-[#27AE60]'
                  }`}
                >
                  {myAdsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={onOpenAboutApp}
              title="حول التطبيق"
              aria-label="حول التطبيق"
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-[#EAFBF1] hover:bg-[#d6f5e3] text-[#1e8449] hover:text-[#145a32] border border-[#27AE60]/55 hover:border-[#27AE60] flex items-center justify-center transition-all active:scale-95 shadow-xs cursor-pointer shrink-0"
            >
              <Info className="w-4 h-4 sm:w-[18px] sm:h-[18px]" strokeWidth={2.25} />
            </button>
          </div>
        </div>

        {/* City Filter & Search Bar Row */}
        <div className="flex items-center gap-2">
          {/* City Selector Button */}
          <button
            onClick={onOpenCitySelector}
            className="flex items-center gap-1.5 px-3 h-11 bg-[#F8F9FA] hover:bg-slate-100 border border-slate-200/80 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 transition-colors shrink-0 active:scale-95"
            aria-label="اختيار المحافظة"
          >
            <MapPin className="w-4 h-4 text-[#27AE60]" />
            <span className="max-w-[85px] sm:max-w-[120px] truncate">{selectedCity}</span>
            <span className="text-[10px] text-slate-400">▼</span>
          </button>

          {/* Search Input Field */}
          <div
            className={`flex-1 relative flex items-center h-11 bg-[#F8F9FA] border rounded-xl px-3 transition-all ${
              isFocused
                ? 'border-[#27AE60] ring-2 ring-[#27AE60]/15 bg-white shadow-xs'
                : 'border-slate-200/80 hover:border-slate-300'
            }`}
          >
            <Search className="w-4 h-4 text-slate-400 shrink-0 ml-2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              onFocus={() => setIsFocused(true)}
              onBlur={() => setIsFocused(false)}
              placeholder="ابحث عن دواجن، طيور، أعلاف..."
              className="w-full bg-transparent text-xs sm:text-sm text-slate-800 placeholder-slate-400 focus:outline-hidden"
              dir="rtl"
            />
            {searchQuery && (
              <button
                onClick={() => onSearchChange('')}
                className="w-5 h-5 flex items-center justify-center rounded-full bg-slate-200 hover:bg-slate-300 text-slate-600 transition-colors shrink-0"
                aria-label="مسح البحث"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
