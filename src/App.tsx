import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import {
  Plus,
  CheckCircle2,
  RefreshCw,
  BookmarkCheck,
  Loader2,
  ChevronDown,
} from 'lucide-react';
import { BannerItem, CategoryId, Listing } from './types';
import { CATEGORIES } from './data/mockData';
import { Header } from './components/Header';
import { CategoryBar } from './components/CategoryBar';
import { BannerSlider } from './components/BannerSlider';
import { ListingCard } from './components/ListingCard';
import { ListingDetailModal } from './components/ListingDetailModal';
import { CitySelectorModal } from './components/CitySelectorModal';
import { PostAdModal } from './components/PostAdModal';
import { DeleteConfirmModal } from './components/DeleteConfirmModal';
import { ReportConfirmModal } from './components/ReportConfirmModal';
import { AboutAppModal } from './components/AboutAppModal';
import { OfflineBanner } from './components/OfflineBanner';
import { useBackHandler } from './utils/androidBridge';
import { MARKETPLACE_WEB_APP_URL } from './utils/mediaUpload';
import {
  getMyPublishedPostIds,
  saveMyPublishedPostId,
  removeMyPublishedPostId,
} from './utils/phoneAuth';
import { getSavedSellerProfile } from './utils/sellerProfile';
import {
  getReportedPostIds,
  hasReportedPost,
  markPostAsReported,
} from './utils/reportedPosts';
import {
  subscribeToFirebasePostsBatched,
  loadFirebasePostsInBatches,
  fetchOlderPostsBatch,
  POSTS_LOADING_TIMEOUT_MS,
  BatchedPostsMeta,
  deleteFirebasePost,
  reportFirebasePost,
  toggleFirebasePostSoldStatus,
  sortFirebaseListings,
  isPostExpired,
  cleanupExpiredFirebasePosts,
} from './services/firebasePosts';

const BANNERS_API_URL =
  'https://script.google.com/macros/s/AKfycbxQlQZHJ_GKI9mLlGP60BxdHyqnYw5YMAuQKVfB6aUcu3tK1kjXwfzCS3dydeQJsNw_/exec';

function normalizeArabicForSearch(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback below
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function parseBannerItems(raw: unknown): BannerItem[] {
  let rows: unknown[] = [];
  if (Array.isArray(raw)) {
    rows = raw;
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const candidate =
      obj.data ?? obj.ads ?? obj.banners ?? obj.items ?? obj.records ?? obj.result;
    if (Array.isArray(candidate)) {
      rows = candidate;
    }
  }

  const parsed: BannerItem[] = [];
  rows.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const row = entry as Record<string, unknown>;
    if (row.isActive === false || row.active === false) return;

    const image = String(row.image ?? row.imageUrl ?? row.img ?? '').trim();
    const title = String(row.title ?? '').trim();
    const subtitle = String(row.subtitle ?? row.description ?? '').trim();
    const whatsapp = String(row.whatsapp ?? row.phone ?? '').trim();
    const badgeText = String(row.badgeText ?? row.badge ?? '').trim();

    // تجاهل الصفوف الفارغة التي لا تحتوي على صورة أو عنوان أو وصف فعلي (حتى لو بقي رقم واتساب قديم)
    if (!image && !title && !subtitle) return;

    parsed.push({
      id: String(row.id ?? `sheet-banner-${index}`),
      title,
      subtitle: subtitle || undefined,
      imageUrl: image,
      image,
      whatsapp: whatsapp || undefined,
      badgeText: badgeText || undefined,
      isActive: true,
    });
  });

  return parsed;
}

export default function App() {
  // State
  const [listings, setListings] = useState<Listing[]>([]);
  const [banners, setBanners] = useState<BannerItem[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<CategoryId>('all');
  const [selectedCity, setSelectedCity] = useState<string>('جميع المحافظات');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [favorites, setFavorites] = useState<string[]>([]);
  const [showMyAds, setShowMyAds] = useState<boolean>(false);
  const [myPostIds, setMyPostIds] = useState<string[]>(() =>
    getMyPublishedPostIds()
  );

  const [currentUserPhone, setCurrentUserPhone] = useState<string>(
    () => getSavedSellerProfile()?.phone || ''
  );
  const [appsScriptUrl] = useState<string>(MARKETPLACE_WEB_APP_URL);
  const [isLoadingListings, setIsLoadingListings] = useState<boolean>(true);
  const [isPostsConfirmedEmpty, setIsPostsConfirmedEmpty] = useState<boolean>(false);
  const [hasMorePosts, setHasMorePosts] = useState<boolean>(false);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);

  // Modals
  const [selectedListing, setSelectedListing] = useState<Listing | null>(null);
  const [isCityModalOpen, setIsCityModalOpen] = useState(false);
  const [isPostAdModalOpen, setIsPostAdModalOpen] = useState(false);
  const [isAboutAppModalOpen, setIsAboutAppModalOpen] = useState(false);
  const aboutApiUrl =
    'https://script.google.com/macros/s/AKfycbx1455M9KUfCL68_1pqlBrekGbVJwCnBL3DNvWC_xhjfY2neJ1uh2kio-Y8MFb9wH6c6A/exec';
  const [listingToDelete, setListingToDelete] = useState<Listing | null>(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [listingToReport, setListingToReport] = useState<Listing | null>(null);
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  const [reportedPostIds, setReportedPostIds] = useState<string[]>(() =>
    getReportedPostIds()
  );
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const feedScrollRef = useRef<HTMLDivElement>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPostsRef = useRef<Map<string, Listing>>(new Map());
  const olderListingsRef = useRef<Map<string, Listing>>(new Map());
  const oldestCursorKeyRef = useRef<string | null>(null);
  const isLoadingMoreRef = useRef<boolean>(false);
  const refreshCancelRef = useRef<(() => void) | null>(null);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToastMessage(msg);
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 3500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // زرّ الرجوع في تطبيق أندرويد يغلق النافذة المفتوحة الأحدث أوّلًا، ثمّ يرجع من «إعلاناتي» إلى الرئيسية
  useBackHandler(showMyAds, () => setShowMyAds(false));
  useBackHandler(selectedListing !== null, () => setSelectedListing(null));
  useBackHandler(isCityModalOpen, () => setIsCityModalOpen(false));
  useBackHandler(isPostAdModalOpen, () => setIsPostAdModalOpen(false));
  useBackHandler(isAboutAppModalOpen, () => setIsAboutAppModalOpen(false));
  useBackHandler(isDeleteModalOpen, () => setIsDeleteModalOpen(false));
  useBackHandler(isReportModalOpen, () => setIsReportModalOpen(false));

  const loadLiveBanners = useCallback(async (signal?: AbortSignal) => {
    try {
      const sep = BANNERS_API_URL.includes('?') ? '&' : '?';
      const response = await fetch(`${BANNERS_API_URL}${sep}_t=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store',
        redirect: 'follow',
        signal,
      });
      if (!response.ok) {
        if (!signal?.aborted) setBanners([]);
        return;
      }
      const raw = await response.json();
      if (signal?.aborted) return;
      setBanners(parseBannerItems(raw));
    } catch {
      if (!signal?.aborted) setBanners([]);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadLiveBanners(controller.signal);
    return () => controller.abort();
  }, [loadLiveBanners]);

  const applyBatchedListings = useCallback(
    (liveListings: Listing[], meta: BatchedPostsMeta, resetOlder = false) => {
      if (resetOlder) {
        olderListingsRef.current.clear();
        oldestCursorKeyRef.current = meta.oldestKey;
        setHasMorePosts(meta.hasMore);
      } else if (
        oldestCursorKeyRef.current === null &&
        olderListingsRef.current.size === 0
      ) {
        oldestCursorKeyRef.current = meta.oldestKey;
        setHasMorePosts(meta.hasMore);
      }

      const liveIds = new Set(liveListings.map((item) => item.id));
      const olderItems: Listing[] = [];
      olderListingsRef.current.forEach((olderItem, olderId) => {
        if (!liveIds.has(olderId) && !isPostExpired(olderItem.createdAtMs)) {
          olderItems.push(olderItem);
        }
      });

      const pendingItems: Listing[] = [];
      pendingPostsRef.current.forEach((pendingItem, pendingId) => {
        if (!liveIds.has(pendingId)) {
          pendingItems.push(pendingItem);
        }
      });

      const merged =
        pendingItems.length > 0 || olderItems.length > 0
          ? sortFirebaseListings([...pendingItems, ...liveListings, ...olderItems])
          : liveListings;

      setListings(merged);
      setMyPostIds(getMyPublishedPostIds());
      setIsPostsConfirmedEmpty(
        meta.isConfirmedEmpty &&
          pendingItems.length === 0 &&
          olderItems.length === 0 &&
          !meta.hasMore
      );
      setIsLoadingListings(false);
    },
    []
  );

  const handleLoadMorePosts = useCallback(async () => {
    if (isLoadingMoreRef.current || !oldestCursorKeyRef.current) return;

    isLoadingMoreRef.current = true;
    setIsLoadingMore(true);

    try {
      let cursor: string | null = oldestCursorKeyRef.current;
      let nextHasMore = false;
      const fetchedItems: Listing[] = [];

      // Advance past any all-expired historical batch quietly
      for (let attempt = 0; attempt < 3 && cursor; attempt++) {
        const res = await fetchOlderPostsBatch(cursor, POSTS_LOADING_TIMEOUT_MS);
        cursor = res.nextCursorKey;
        nextHasMore = res.hasMore;
        if (res.listings.length > 0) {
          fetchedItems.push(...res.listings);
          break;
        }
        if (!nextHasMore) break;
      }

      oldestCursorKeyRef.current = cursor;
      setHasMorePosts(nextHasMore);

      if (fetchedItems.length > 0) {
        fetchedItems.forEach((item) => {
          olderListingsRef.current.set(item.id, item);
        });
        setListings((prev) => {
          const existingMap = new Map<string, Listing>();
          prev.forEach((item) => existingMap.set(item.id, item));
          fetchedItems.forEach((item) => {
            if (!existingMap.has(item.id)) {
              existingMap.set(item.id, item);
            }
          });
          return sortFirebaseListings(Array.from(existingMap.values()));
        });
      }
    } catch {
      // Quietly handle transient load-more failures without intrusive error alerts
    } finally {
      isLoadingMoreRef.current = false;
      setIsLoadingMore(false);
    }
  }, []);

  const runExpiredPostsCleanup = useCallback(
    async (isCancelled?: () => boolean) => {
      try {
        const { deletedIds } = await cleanupExpiredFirebasePosts(
          POSTS_LOADING_TIMEOUT_MS
        );
        if (isCancelled?.() || deletedIds.length === 0) return;

        const deletedSet = new Set(deletedIds);
        deletedIds.forEach((id) => {
          olderListingsRef.current.delete(id);
          pendingPostsRef.current.delete(id);
        });
        setMyPostIds(getMyPublishedPostIds());
        setListings((prev) => prev.filter((item) => !deletedSet.has(item.id)));
      } catch {
        // Quietly ignore cleanup errors
      }
    },
    []
  );

  const loadLiveListings = useCallback(
    async (showFeedback = false) => {
      refreshCancelRef.current?.();
      let cancelled = false;
      refreshCancelRef.current = () => {
        cancelled = true;
      };

      setIsLoadingListings(true);
      void loadLiveBanners();
      void runExpiredPostsCleanup(() => cancelled);

      let feedbackShown = false;
      try {
        await loadFirebasePostsInBatches(
          (batchListings, meta) => {
            if (cancelled) return;
            applyBatchedListings(batchListings, meta, true);
            if (showFeedback && !feedbackShown) {
              feedbackShown = true;
              const activeCount = batchListings.filter(
                (item) => item.status === 'active' && !isPostExpired(item.createdAtMs)
              ).length;
              if (activeCount > 0) {
                showToast(`تم تحديث الإعلانات (${activeCount} إعلان)`);
              } else if (meta.isConfirmedEmpty) {
                showToast('لا توجد إعلانات متاحة حالياً');
              }
            }
          },
          POSTS_LOADING_TIMEOUT_MS,
          () => cancelled
        );
      } catch {
        // Silent fallback without displaying connection/fetch error alerts
      } finally {
        if (!cancelled) {
          setIsLoadingListings(false);
        }
      }
    },
    [applyBatchedListings, loadLiveBanners, runExpiredPostsCleanup, showToast]
  );

  useEffect(() => {
    let settled = false;
    let unmounted = false;
    setIsLoadingListings(true);

    void runExpiredPostsCleanup(() => unmounted);

    const maxLoadingTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        setIsLoadingListings(false);
      }
    }, POSTS_LOADING_TIMEOUT_MS);

    const unsubscribe = subscribeToFirebasePostsBatched(
      (batchListings, meta) => {
        settled = true;
        clearTimeout(maxLoadingTimer);
        applyBatchedListings(batchListings, meta, false);
      },
      () => {
        settled = true;
        clearTimeout(maxLoadingTimer);
        setIsLoadingListings(false);
      }
    );

    return () => {
      unmounted = true;
      clearTimeout(maxLoadingTimer);
      refreshCancelRef.current?.();
      unsubscribe();
    };
  }, [applyBatchedListings, runExpiredPostsCleanup]);

  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (
      !sentinel ||
      !hasMorePosts ||
      isLoadingListings ||
      isLoadingMore ||
      showMyAds ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void handleLoadMorePosts();
        }
      },
      { root: null, rootMargin: '160px' }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    hasMorePosts,
    isLoadingListings,
    isLoadingMore,
    showMyAds,
    handleLoadMorePosts,
  ]);

  // Delete Listing Handlers
  const handleRequestDelete = (listing: Listing) => {
    setListingToDelete(listing);
    setIsDeleteModalOpen(true);
  };

  const handleConfirmDelete = async (listing: Listing) => {
    try {
      await deleteFirebasePost(listing.id);
      removeMyPublishedPostId(listing.id);
      olderListingsRef.current.delete(listing.id);
      setMyPostIds(getMyPublishedPostIds());
      setListings((prev) => prev.filter((item) => item.id !== listing.id));
      setFavorites((prev) => prev.filter((id) => id !== listing.id));
      setSelectedListing((prev) => (prev?.id === listing.id ? null : prev));
      setListingToDelete(null);
      showToast('تم حذف الإعلان بنجاح');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'تعذر حذف الإعلان، يرجى المحاولة مرة أخرى'
      );
    }
  };

  // Report Listing Handlers
  const handleRequestReport = (listing: Listing, e: React.MouseEvent) => {
    e.stopPropagation();
    if (reportedPostIds.includes(listing.id) || hasReportedPost(listing.id)) {
      showToast('لقد قمت بالإبلاغ عن هذا الإعلان مسبقاً');
      return;
    }
    setListingToReport(listing);
    setIsReportModalOpen(true);
  };

  const handleConfirmReport = async (listing: Listing) => {
    if (hasReportedPost(listing.id)) {
      setReportedPostIds(getReportedPostIds());
      showToast('لقد قمت بالإبلاغ عن هذا الإعلان مسبقاً');
      return;
    }

    try {
      const result = await reportFirebasePost(listing.id);
      const updatedIds = markPostAsReported(listing.id);
      setReportedPostIds(updatedIds);
      setListings((prev) =>
        prev.map((item) =>
          item.id === listing.id
            ? { ...item, reports: result.reports, status: result.status }
            : item
        )
      );
      if (result.status === 'reported') {
        setSelectedListing((prev) => (prev?.id === listing.id ? null : prev));
        showToast('تم إرسال بلاغك بنجاح، وتم إخفاء الإعلان تلقائياً للمراجعة');
      } else {
        showToast('تم إرسال بلاغك بنجاح، شكراً لمساعدتنا في الحفاظ على جودة السوق');
      }
      setListingToReport(null);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'تعذر إرسال البلاغ، يرجى المحاولة مرة أخرى'
      );
    }
  };


  // Toggle favorite
  const handleToggleFavorite = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setFavorites((prev) => {
      const exists = prev.includes(id);
      const next = exists ? prev.filter((item) => item !== id) : [...prev, id];
      showToast(exists ? 'تمت الإزالة من المفضلة' : 'تمت الإضافة للمفضلة ❤️');
      return next;
    });
  };

  // Toggle Sold Status (Owner management)
  const handleToggleSold = async (listing: Listing) => {
    try {
      const nextSold = await toggleFirebasePostSoldStatus(
        listing.id,
        !listing.isSold
      );
      setListings((prev) =>
        prev.map((item) =>
          item.id === listing.id ? { ...item, isSold: nextSold } : item
        )
      );
      setSelectedListing((prev) =>
        prev && prev.id === listing.id ? { ...prev, isSold: nextSold } : prev
      );
      showToast(
        nextSold
          ? 'تم تحديد الإعلان كـ "تم البيع"'
          : 'تمت إعادة تفعيل الإعلان كمتاح للبيع'
      );
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : 'تعذر تحديث حالة الإعلان، يرجى المحاولة مرة أخرى'
      );
    }
  };

  // Share Listing (Native mobile share sheet or copy formatted details to clipboard)
  const handleShareListing = async (listing: Listing, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    // داخل تطبيق أندرويد عنوان الصفحة داخليّ لا يفتحه غيره، فيُشارَك رابط الموقع العامّ
    const PUBLIC_SITE_URL = 'https://iqhulux-create.github.io/iraq-poultry-market/';
    const origin =
      typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
    const appUrl = origin.includes('appassets.androidplatform.net')
      ? PUBLIC_SITE_URL
      : origin
        ? `${origin}${import.meta.env.BASE_URL}`
        : '';
    const shareText = [
      `🐓 ${listing.title}`,
      `💰 السعر: ${listing.price.toLocaleString('ar-IQ')} د.ع`,
      `📍 الموقع: ${listing.city} - ${listing.district}`,
      `👤 المعلن: ${listing.seller_name || listing.sellerName}`,
      listing.isSold
        ? '⚠️ الحالة: تم البيع'
        : listing.phone?.trim()
          ? `📞 للتواصل: ${listing.phone}`
          : '',
      appUrl ? `🔗 رابط السوق: ${appUrl}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: listing.title,
          text: shareText,
          ...(appUrl ? { url: appUrl } : {}),
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }

    const copied = await copyTextToClipboard(shareText);
    if (copied) {
      showToast('تم نسخ تفاصيل الإعلان للمشاركة');
    } else {
      showToast('تعذر نسخ تفاصيل الإعلان، يرجى المحاولة يدوياً');
    }
  };

  // Contact actions (direct & immediate execution with zero toast/wait notifications)
  const handleContact = (type: 'call' | 'whatsapp', listing: Listing, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (listing.isSold || !listing.phone?.trim()) {
      return;
    }
    if (type === 'call') {
      const cleanPhone = String(listing.phone || '').replace(/[^\d+]/g, '') || listing.phone;
      window.location.href = `tel:${cleanPhone}`;
    } else {
      const cleanWhatsapp = String(listing.whatsapp || '').replace(/[^\d]/g, '') || listing.whatsapp;
      window.open(
        `https://wa.me/${cleanWhatsapp}?text=${encodeURIComponent('السلام عليكم، بخصوص إعلانك: ' + listing.title)}`,
        '_blank',
        'noopener,noreferrer'
      );
    }
  };

  // Active listings only (status === 'active' and within 15 days); reported/expired posts stay hidden
  const activeListings = useMemo(
    () =>
      listings.filter(
        (item) => item.status === 'active' && !isPostExpired(item.createdAtMs)
      ),
    [listings]
  );

  // Ads published from this device only
  const myActiveListings = useMemo(
    () => activeListings.filter((item) => myPostIds.includes(item.id)),
    [activeListings, myPostIds]
  );

  const baseFeedListings = showMyAds ? myActiveListings : activeListings;

  // Live category badge counts synced with current feed pool (and selected city)
  const matchesSelectedCity = useCallback(
    (itemCity: string) => {
      if (selectedCity === 'جميع المحافظات') return true;
      if (itemCity.includes(selectedCity)) return true;
      if (selectedCity === 'الموصل' && itemCity.includes('نينوى')) return true;
      return false;
    },
    [selectedCity]
  );

  const categoriesWithLiveCounts = useMemo(() => {
    const cityScoped =
      selectedCity === 'جميع المحافظات'
        ? baseFeedListings
        : baseFeedListings.filter((item) => matchesSelectedCity(item.city));

    return CATEGORIES.map((cat) => ({
      ...cat,
      badgeCount:
        cat.id === 'all'
          ? cityScoped.length
          : cityScoped.filter((item) => item.category === cat.id).length,
    }));
  }, [baseFeedListings, selectedCity, matchesSelectedCity]);

  // Filter listings
  const filteredListings = useMemo(() => {
    const normalizedQuery = normalizeArabicForSearch(searchQuery);
    const queryTokens = normalizedQuery ? normalizedQuery.split(' ') : [];

    return baseFeedListings.filter((item) => {
      // Category filter
      if (selectedCategory !== 'all' && item.category !== selectedCategory) {
        return false;
      }

      // City filter
      if (!matchesSelectedCity(item.city)) {
        return false;
      }

      // Instant search query filter (Arabic-normalized across title, desc, location, breed, seller, and category)
      if (queryTokens.length > 0) {
        const categoryLabel =
          CATEGORIES.find((c) => c.id === item.category)?.label || '';
        const searchableText = normalizeArabicForSearch(
          [
            item.title,
            item.description,
            item.district,
            item.city,
            item.details?.breed || '',
            item.seller_name || item.sellerName || '',
            categoryLabel,
          ].join(' ')
        );
        if (!queryTokens.every((token) => searchableText.includes(token))) {
          return false;
        }
      }

      return true;
    });
  }, [baseFeedListings, selectedCategory, selectedCity, searchQuery]);

  const handleToggleMyAds = useCallback(() => {
    setShowMyAds((prev) => {
      const next = !prev;
      if (next) {
        setSelectedCategory('all');
        setSelectedCity('جميع المحافظات');
        setSearchQuery('');
      }
      return next;
    });
    requestAnimationFrame(() => {
      feedScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }, []);

  // Handle adding new listing immediately to main feed (instant optimistic UX + background RTDB save)
  const handleAddListing = (
    newListing: Listing,
    _syncedToBackend?: boolean,
    successMessage?: string,
    commitInBackground?: () => Promise<Listing>
  ) => {
    saveMyPublishedPostId(newListing.id);
    setMyPostIds(getMyPublishedPostIds());
    if (newListing.phone && newListing.phone !== '07701234567') {
      setCurrentUserPhone(newListing.phone);
    }
    if (commitInBackground) {
      pendingPostsRef.current.set(newListing.id, newListing);
    }
    setShowMyAds(false);
    setSelectedCategory('all');
    setSelectedCity('جميع المحافظات');
    setSearchQuery('');
    setListings((prev) =>
      sortFirebaseListings([
        newListing,
        ...prev.filter((item) => item.id !== newListing.id),
      ])
    );
    showToast(successMessage || 'تم نشر إعلانك في القائمة الرئيسية بنجاح! 🎉');

    requestAnimationFrame(() => {
      feedScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    if (commitInBackground) {
      void commitInBackground()
        .then((finalListing) => {
          pendingPostsRef.current.delete(newListing.id);
          setListings((prev) =>
            sortFirebaseListings([
              finalListing,
              ...prev.filter((item) => item.id !== finalListing.id),
            ])
          );
        })
        .catch((err) => {
          pendingPostsRef.current.delete(newListing.id);
          removeMyPublishedPostId(newListing.id);
          setMyPostIds(getMyPublishedPostIds());
          setListings((prev) => prev.filter((item) => item.id !== newListing.id));
          showToast(
            err instanceof Error
              ? err.message
              : 'تعذر حفظ الإعلان في السحابة، يرجى المحاولة مرة أخرى.'
          );
        });
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-slate-800 flex flex-col font-['Cairo',sans-serif]" dir="rtl">
      {/* Main App Container */}
      <main className="flex-1 flex justify-center w-full">
        <div className="max-w-3xl w-full min-h-screen bg-[#F8F9FA] sm:border-x sm:border-slate-200/70 sm:shadow-xs relative flex flex-col">
          {/* App Header (Search + City Selection Filter + Branding + About App) */}
          <Header
            selectedCity={selectedCity}
            onOpenCitySelector={() => setIsCityModalOpen(true)}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            totalListingsCount={filteredListings.length}
            onOpenAboutApp={() => setIsAboutAppModalOpen(true)}
            showMyAds={showMyAds}
            myAdsCount={myActiveListings.length}
            onToggleMyAds={handleToggleMyAds}
          />

          {/* Horizontal Scrollable Category Bar with Pills */}
          <CategoryBar
            categories={categoriesWithLiveCounts}
            selectedCategory={selectedCategory}
            onSelectCategory={(id) => setSelectedCategory(id)}
          />

          {/* Scrollable Feed Area (70px bottom padding clears native Android bottom banner ad) */}
          <div
            ref={feedScrollRef}
            className="flex-1 overflow-y-auto p-3.5 pb-[70px] space-y-3 bg-[#F8F9FA]"
          >
            {/* Top Banner Slider (Shown exclusively when Google Sheets API returns non-empty ads and not in My Ads mode) */}
            {banners.length > 0 && !showMyAds && <BannerSlider banners={banners} />}

            {/* My Ads Mode Context Header */}
            {showMyAds && (
              <div className="bg-[#EAFBF1] border border-[#27AE60]/25 rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 font-bold text-[#219653]">
                  <BookmarkCheck className="w-4 h-4 shrink-0" />
                  <span>إعلاناتي المنشورة من هذا الجهاز ({myActiveListings.length})</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMyAds(false)}
                  className="px-2.5 py-1 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-[#27AE60]/20 font-bold text-[11px] shrink-0 cursor-pointer transition-colors"
                >
                  عرض كل الإعلانات
                </button>
              </div>
            )}

            {/* Live Feed Header & Refresh Action */}
            <div className="flex items-center justify-between px-1">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-600">
                {isLoadingListings ? (
                  <div className="flex items-center gap-2" aria-label="جاري تحميل المنشورات">
                    <span className="w-4 h-4 rounded-full border-2 border-[#27AE60]/25 border-t-[#27AE60] animate-spin inline-block" />
                    <span className="text-slate-500 font-semibold">جاري تحميل المنشورات...</span>
                  </div>
                ) : (
                  <span>الإعلانات ({filteredListings.length})</span>
                )}
              </div>
              <button
                type="button"
                onClick={() => loadLiveListings(true)}
                disabled={isLoadingListings}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-[#27AE60] hover:bg-[#EAFBF1] px-2.5 py-1 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isLoadingListings ? 'animate-spin' : ''}`}
                />
                <span>تحديث</span>
              </button>
            </div>

            {/* Listings Grid / List, Calm Loading State, or Empty State */}
            {isLoadingListings && filteredListings.length === 0 ? (
              <div className="space-y-3" aria-busy="true" aria-label="جاري تحميل المنشورات">
                <div className="bg-white rounded-2xl py-4 px-4 border border-slate-100 shadow-[0_2px_8px_rgba(0,0,0,0.03)] flex items-center justify-center gap-2.5 text-xs sm:text-sm font-semibold text-slate-500">
                  <span className="w-4 h-4 rounded-full border-2 border-[#27AE60]/25 border-t-[#27AE60] animate-spin inline-block shrink-0" />
                  <span>جاري تحميل المنشورات...</span>
                </div>
                {[0, 1, 2].map((skeletonIdx) => (
                  <div
                    key={skeletonIdx}
                    className="bg-white rounded-2xl p-3 border border-slate-100 shadow-[0_2px_8px_rgba(0,0,0,0.03)] flex flex-col sm:flex-row gap-3 animate-pulse"
                  >
                    <div className="w-full aspect-[16/10] sm:aspect-square sm:w-28 sm:h-28 rounded-xl bg-slate-200/75 shrink-0" />
                    <div className="flex-1 flex flex-col justify-between py-0.5 space-y-2.5">
                      <div className="space-y-2">
                        <div className="h-4 bg-slate-200/80 rounded-lg w-4/5" />
                        <div className="h-3 bg-slate-100 rounded-lg w-3/5" />
                        <div className="h-3 bg-slate-100 rounded-lg w-2/5" />
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-slate-50">
                        <div className="h-5 bg-emerald-100/80 rounded-lg w-24" />
                        <div className="flex items-center gap-1.5">
                          <div className="h-8 w-14 bg-slate-100 rounded-lg" />
                          <div className="h-8 w-16 bg-emerald-100/70 rounded-lg" />
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredListings.length > 0 ? (
              <div className="space-y-3">
                {filteredListings.map((listing, index) => (
                  <React.Fragment key={listing.id}>
                    <ListingCard
                      listing={listing}
                      onSelect={setSelectedListing}
                      isFavorite={favorites.includes(listing.id)}
                      onToggleFavorite={handleToggleFavorite}
                      onQuickContact={handleContact}
                      isReported={reportedPostIds.includes(listing.id)}
                      onReport={handleRequestReport}
                      onShare={handleShareListing}
                      showOwnerActions={showMyAds}
                      onToggleSold={handleToggleSold}
                      onRequestDelete={handleRequestDelete}
                    />

                    {/* Prominent "+ إضافة إعلان" Inline Button/Banner Directly Below First Product Item */}
                    {index === 0 && (
                      <div className="py-1">
                        <button
                          onClick={() => setIsPostAdModalOpen(true)}
                          className="w-full flex items-center justify-between p-3 sm:p-3.5 bg-[#27AE60] hover:bg-[#219653] text-white rounded-2xl shadow-[0_6px_20px_rgba(39,174,96,0.35)] hover:shadow-[0_8px_24px_rgba(39,174,96,0.45)] transition-all duration-200 active:scale-[0.99] cursor-pointer border-2 border-white/30 select-none group"
                          aria-label="+ إضافة إعلان"
                          title="+ إضافة إعلان"
                        >
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-full bg-white/20 flex items-center justify-center shrink-0 group-hover:rotate-90 transition-transform duration-200">
                              <Plus className="w-5 h-5 stroke-[3]" />
                            </div>
                            <div className="text-right">
                              <span className="text-sm sm:text-base font-extrabold block leading-tight">
                                + إضافة إعلان
                              </span>
                              <span className="text-[11px] text-white/90 block mt-0.5">
                                انشر دواجنك أو طيورك أو أعلافك مجاناً وبدون عمولة
                              </span>
                            </div>
                          </div>
                          <div className="px-3.5 py-1.5 bg-white text-[#27AE60] font-extrabold text-xs rounded-full shadow-xs shrink-0 group-hover:scale-105 transition-transform">
                            أضف الآن
                          </div>
                        </button>
                      </div>
                    )}
                  </React.Fragment>
                ))}

                {/* Progressive Load More Trigger (Scroll sentinel + manual button) */}
                {hasMorePosts && !showMyAds && (
                  <div
                    ref={loadMoreSentinelRef}
                    className="pt-2 pb-1 flex flex-col items-center justify-center"
                  >
                    <button
                      type="button"
                      disabled={isLoadingMore}
                      onClick={() => void handleLoadMorePosts()}
                      className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-white hover:bg-[#EAFBF1] text-[#219653] border border-[#27AE60]/30 text-xs font-extrabold shadow-xs transition-all cursor-pointer disabled:opacity-60"
                    >
                      {isLoadingMore ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>جاري تحميل المزيد...</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-4 h-4" />
                          <span>عرض المزيد من الإعلانات</span>
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              /* Empty State */
              (() => {
                const hasActiveFilters =
                  Boolean(searchQuery.trim()) ||
                  selectedCity !== 'جميع المحافظات' ||
                  selectedCategory !== 'all';

                if (showMyAds && !hasActiveFilters) {
                  return (
                    <div className="bg-white rounded-2xl p-8 text-center border border-slate-100 shadow-xs my-6 flex flex-col items-center justify-center">
                      <div className="w-16 h-16 rounded-full bg-[#EAFBF1] text-[#27AE60] flex items-center justify-center mx-auto mb-3">
                        <BookmarkCheck className="w-8 h-8" />
                      </div>
                      <h3 className="text-base font-bold text-slate-800 mb-1.5">
                        لا توجد لديك إعلانات منشورة بعد
                      </h3>
                      <p className="text-xs sm:text-sm text-slate-500 max-w-sm mx-auto mb-5 leading-relaxed">
                        الإعلانات التي تنشرها من هذا الجهاز ستظهر هنا تلقائياً لتتمكن من إدارتها وتحديدها كـ &quot;تم البيع&quot; أو حذفها بسهولة.
                      </p>
                      <div className="flex flex-col sm:flex-row items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => setShowMyAds(false)}
                          className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all cursor-pointer"
                        >
                          تصفح جميع الإعلانات
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsPostAdModalOpen(true)}
                          className="px-4 py-2.5 bg-[#27AE60] hover:bg-[#219653] text-white rounded-xl text-xs font-bold shadow-xs active:scale-95 transition-all flex items-center gap-1.5 cursor-pointer"
                        >
                          <Plus className="w-4 h-4 stroke-[3]" />
                          <span>+ إضافة إعلان</span>
                        </button>
                      </div>
                    </div>
                  );
                }

                const showNoMatchMessage = baseFeedListings.length > 0 || hasActiveFilters;

                if (!showNoMatchMessage && !isPostsConfirmedEmpty) {
                  return (
                    <div className="bg-white rounded-2xl p-8 text-center border border-slate-100 shadow-xs my-6 flex flex-col items-center justify-center">
                      <div className="w-16 h-16 rounded-full bg-[#EAFBF1] text-[#27AE60] text-2xl flex items-center justify-center mx-auto mb-3">
                        🐓
                      </div>
                      <h3 className="text-base font-bold text-slate-800 mb-1.5">
                        بانتظار وصول المنشورات
                      </h3>
                      <p className="text-xs sm:text-sm text-slate-500 max-w-sm mx-auto mb-5 leading-relaxed">
                        اضغط على زر التحديث لعرض أحدث المنشورات المتاحة في السوق.
                      </p>
                      <div className="flex flex-col sm:flex-row items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => loadLiveListings(true)}
                          className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>تحديث القائمة</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsPostAdModalOpen(true)}
                          className="px-4 py-2.5 bg-[#27AE60] hover:bg-[#219653] text-white rounded-xl text-xs font-bold shadow-xs active:scale-95 transition-all flex items-center gap-1.5 cursor-pointer"
                        >
                          <Plus className="w-4 h-4 stroke-[3]" />
                          <span>+ إضافة إعلان</span>
                        </button>
                      </div>
                    </div>
                  );
                }

                return (
                  <div className="bg-white rounded-2xl p-8 text-center border border-slate-100 shadow-xs my-6 flex flex-col items-center justify-center">
                    <div className="w-16 h-16 rounded-full bg-slate-100 text-3xl flex items-center justify-center mx-auto mb-3">
                      {showNoMatchMessage ? '🔍' : '🐓'}
                    </div>
                    <h3 className="text-base font-bold text-slate-800 mb-1.5">
                      {showNoMatchMessage
                        ? 'لا توجد نتائج مطابقة'
                        : 'لا توجد منشورات حالياً'}
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-500 max-w-sm mx-auto mb-5 leading-relaxed">
                      {showNoMatchMessage
                        ? 'لا توجد إعلانات مطابقة لبحثك حالياً، جرب البحث بكلمة أخرى أو تصفح جميع المحافظات'
                        : 'كن أول من يضيف إعلاناً في سوق الدواجن والطيور العراقي، وسيظهر هنا فوراً للمشترين.'}
                    </p>
                    <div className="flex flex-col sm:flex-row items-center justify-center gap-2">
                      {hasActiveFilters && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCategory('all');
                            setSelectedCity('جميع المحافظات');
                            setSearchQuery('');
                          }}
                          className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all cursor-pointer"
                        >
                          تصفح جميع المحافظات
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setIsPostAdModalOpen(true)}
                        className="px-4 py-2.5 bg-[#27AE60] hover:bg-[#219653] text-white rounded-xl text-xs font-bold shadow-xs active:scale-95 transition-all flex items-center gap-1.5 cursor-pointer"
                      >
                        <Plus className="w-4 h-4 stroke-[3]" />
                        <span>+ إضافة إعلان</span>
                      </button>
                    </div>
                  </div>
                );
              })()
            )}
          </div>
        </div>
      </main>

      {/* Auto-dismissing Toast Notification */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-[72px] left-1/2 -translate-x-1/2 z-[90] max-w-[90vw] bg-slate-900/95 text-white text-xs sm:text-sm font-bold px-4 py-2.5 rounded-full shadow-xl border border-white/10 backdrop-blur-xs flex items-center gap-2 animate-in fade-in slide-in-from-bottom-3 duration-200"
        >
          <CheckCircle2 className="w-4 h-4 text-[#27AE60] shrink-0" />
          <span className="truncate">{toastMessage}</span>
        </div>
      )}

      <OfflineBanner />

      {/* Modals */}
      <ListingDetailModal
        listing={selectedListing}
        onClose={() => setSelectedListing(null)}
        isFavorite={selectedListing ? favorites.includes(selectedListing.id) : false}
        onToggleFavorite={handleToggleFavorite}
        onContact={handleContact}
        currentUserPhone={currentUserPhone}
        onRequestDelete={handleRequestDelete}
        onToggleSold={handleToggleSold}
        onShare={handleShareListing}
      />

      <DeleteConfirmModal
        isOpen={isDeleteModalOpen}
        onClose={() => setIsDeleteModalOpen(false)}
        listing={listingToDelete}
        onConfirmDelete={handleConfirmDelete}
      />

      <ReportConfirmModal
        isOpen={isReportModalOpen}
        onClose={() => setIsReportModalOpen(false)}
        listing={listingToReport}
        onConfirmReport={handleConfirmReport}
      />

      <CitySelectorModal
        isOpen={isCityModalOpen}
        onClose={() => setIsCityModalOpen(false)}
        selectedCity={selectedCity}
        onSelectCity={(city) => {
          setSelectedCity(city);
        }}
      />

      <PostAdModal
        isOpen={isPostAdModalOpen}
        onClose={() => setIsPostAdModalOpen(false)}
        onAddListing={handleAddListing}
        currentUserPhone={currentUserPhone}
        appsScriptUrl={appsScriptUrl}
      />

      <AboutAppModal
        isOpen={isAboutAppModalOpen}
        onClose={() => setIsAboutAppModalOpen(false)}
        apiUrl={aboutApiUrl}
      />
    </div>
  );
}
