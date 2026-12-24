// src/pages/AdminDashboard.tsx
import { collection, query, where, orderBy, onSnapshot, doc, deleteDoc } from 'firebase/firestore';
import { getFirestoreDb, firebaseReady as fbReady, getFirebaseAuth } from '../services/firebase';
import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import Papa from 'papaparse';
import { useNavigate } from 'react-router-dom';
import {
  BarChart,
  Users,
  DollarSign,
  Package,
  Upload,
  FileText,
  Trash2,
  Edit2,
  Search,
  AlertTriangle,
  FileCode,
  Settings,
  Database,
  Cloud,
  WifiOff,
  StickyNote,
  Copy,
  X,
  ImageIcon,
  CreditCard,
  Play,
  Loader2, // إضافة أيقونة التحميل
} from 'lucide-react';

import { useCart } from '../App';
import Button from '../components/Button';
import EditProductModal from '../components/EditProductModal';
import AutoApprovalSwitch from '../components/AutoApprovalSwitch';
import OfferTimerSwitch from '../components/OfferTimerSwitch';
// the Telegram auto-approval switch only in a build that asks for it (VITE_AUTO_APPROVAL_UI=on); off by default
const AUTO_APPROVAL_UI = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_AUTO_APPROVAL_UI === 'on';
import { Product, Category, Order } from '../types';
import { db } from '../services/storage';
import SEO from '../components/SEO';
import LazyImage from '../components/LazyImage';
import { isFirebaseInitialized, setFirebaseConfig, removeFirebaseConfig } from '../services/firebase';
import { uploadToCloudinary } from '../services/cloudinary';
import { IS_LIVE, BACKEND_ENABLED } from '../config/deployEnv';
import { isWorkerManaged, inventoryState, inventoryLabelAr, canCancel, deleteBlockedReason, changeStatusViaWorker, problemLineAr, type StatusFailure } from '../services/adminOrders';
import { planCsvImport, csvImportMessageAr, checkCsvRow, type CsvCandidate, type CsvRejection } from '../services/csvImport';
import { CATEGORIES } from '../constants';
import { WHEEL_ENABLED } from '../services/wheel';

// prize wheel settings tab: TEST builds only (VITE_WHEEL_MODE=test); not part of a production bundle's render tree
const WheelAdmin = WHEEL_ENABLED ? React.lazy(() => import('../components/wheel/WheelAdmin')) : null;
const AdminReviewsPanel = React.lazy(() => import('../components/reviews/AdminReviewsPanel'));
const AssistantKnowledgeAdmin = React.lazy(() => import('../components/AssistantKnowledgeAdmin'));
import AdminReviewLink from '../components/reviews/AdminReviewLink';
import { looksVerifiedOrder } from '../services/verifiedReviews';
import { RECENT_WINDOW, OLDER_PAGE, MAX_WINDOW, NEW_ORDERS_CAP, sortNewestFirst, isNewOrder, statsFrom } from '../services/adminOrderFeed';

const PAGE_SIZE = 100;

const cleanForFirestore = <T,>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map((v) => cleanForFirestore(v)).filter((v) => v !== undefined) as any;
  }

  if (value && typeof value === 'object') {
    const out: any = {};
    Object.keys(value as any).forEach((k) => {
      const v = (value as any)[k];
      if (v === undefined) return;
      const cleaned = cleanForFirestore(v);
      if (cleaned === undefined) return;
      out[k] = cleaned;
    });
    return out;
  }

  return value;
};

const normalizeSubCategory = (raw: any): string => {
  const s = String(raw ?? '').trim();
  if (!s) return '';

  const map: Record<string, string> = {
    Pencils: 'pencils',
    Pens: 'pens',
    Markers: 'markers',
    Erasers: 'erasers',
    Sharpeners: 'sharpeners',
    Notebooks: 'notebooks',
    Files: 'files',
    Colors: 'colors',

    'أقلام رصاص': 'pencils',
    'أقلام حبر': 'pens',
    'أقلام تخطيط': 'markers',
    محايات: 'erasers',
    برايات: 'sharpeners',
    دفاتر: 'notebooks',
    'ملفات/حافظات': 'files',
    ألوان: 'colors',

    Age_0_9m: '0-9m',
    Age_1_2: '1-2y',
    Age_2_3: '2-3y',
    Girls: 'girls',
    Boys: 'boys',
    Educational: 'edu',

    '0-9 Months': '0-9m',
    '1-2 Years': '1-2y',
    '2-3 Years': '2-3y',
    'Girls Toys': 'girls',
    'Boys Toys': 'boys',
    EducationalGames: 'edu',

    'ألعاب (من شهر إلى 9 أشهر)': '0-9m',
    'ألعاب (من سنة إلى سنتين)': '1-2y',
    'ألعاب (من سنتين إلى 3 سنوات)': '2-3y',
    'ألعاب بناتي': 'girls',
    'ألعاب ولادي': 'boys',
    'ألعاب تعليمية': 'edu',

    occasion: 'occasion',
    kids: 'kids',
    wrap: 'wrap',
    bouquets: 'bouquets',
    Bundle: 'bundle',
    Discount: 'discount',
    Clearance: 'clearance',

    'هدايا مناسبات': 'occasion',
    'هدايا للأطفال': 'kids',
    'تغليف وورق هدايا': 'wrap',
    'بوكيهات وورد': 'bouquets',
    'باكج/حزمة': 'bundle',
    خصم: 'discount',
    تصفية: 'clearance',
  };

  const looksLikeSlug = /^[a-z0-9-]+$/i.test(s);
  if (looksLikeSlug && s.length <= 40) return s.toLowerCase();

  return (map[s] || s).toLowerCase();
};

const normalizeCategory = (raw: any): Category => {
  const s = String(raw ?? '').trim();
  return (s || 'Stationery') as Category;
};

const normalizeProductForSave = (p: Product): Product => {
  const imagesArr = Array.isArray(p.images) ? p.images.filter(Boolean) : [];
  const primary = (p.image && String(p.image).trim()) || (imagesArr[0] && String(imagesArr[0]).trim()) || '';

  const rawSub: any = (p as any).subCategory ?? (p as any).subcategory ?? (p as any).sub ?? '';

  const fixed: Product = {
    ...p,
    category: normalizeCategory((p as any).category),
    image: primary,
    images: imagesArr,
    ...(rawSub ? { subCategory: normalizeSubCategory(rawSub) } : {}),
  };

  return cleanForFirestore(fixed);
};

const getFirebaseReady = (): boolean => {
  try {
    return typeof isFirebaseInitialized === 'function' ? !!(isFirebaseInitialized as any)() : !!isFirebaseInitialized;
  } catch {
    return false;
  }
};

const safeText = (v: any) => String(v ?? '').trim();

const statusBadge = (status?: string) => {
  const s = safeText(status).toLowerCase();
  if (s === 'new') return 'bg-purple-100 text-purple-700';
  if (s === 'processing') return 'bg-yellow-100 text-yellow-800';
  if (s === 'delivered') return 'bg-green-100 text-green-700';
  if (s === 'shipped') return 'bg-blue-100 text-blue-700';
  if (s === 'cancelled') return 'bg-red-100 text-red-700';
  return 'bg-slate-100 text-slate-700';
};

const toMillis = (v: any): number => {
  if (!v) return 0;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') return Number.isFinite(Date.parse(v)) ? Date.parse(v) : 0;
  if (typeof v?.toMillis === 'function') return v.toMillis();
  if (typeof v?.seconds === 'number') return v.seconds * 1000;
  return 0;
};

const AdminDashboard: React.FC = () => {
  const navigate = useNavigate();
  const { addProducts, importNewProducts, deleteProduct, updateProduct, showToast, t, products, language, user, refreshProducts } = useCart() as any;

  // 🚨🚨 ضع إيميلك الشخصي الحقيقي هنا بين الأقواس (مثال: admin@gmail.com) 🚨🚨
  const MY_ADMIN_EMAIL = "mohmmedmostakl@gmail.com".toLowerCase();

  // 🛡️ حارس الأمن الصارم
  useEffect(() => {
    if (!user) {
      navigate('/');
      return;
    }
    if (user.email?.toLowerCase() !== MY_ADMIN_EMAIL) {
      showToast('أنت غير مصرح لك بدخول لوحة التحكم السرية.', 'error');
      navigate('/');
    }
  }, [user, navigate, showToast]);

  // the admin opened the dashboard: the FULL catalogue (what the admin edits must never be the visitors' aggregate),
  // and the public aggregate rebuilt from it when it differs (services/catalogueAggregate.ts) — once per opening
  const freshOnOpen = useRef(false);
  useEffect(() => {
    if (freshOnOpen.current || !user || user.email?.toLowerCase() !== MY_ADMIN_EMAIL) return;
    freshOnOpen.current = true;
    refreshProducts?.({ fresh: true })?.catch?.(() => {});
  }, [user, refreshProducts]); // eslint-disable-line react-hooks/exhaustive-deps

  const [activeTab, setActiveTab] = useState<'overview' | 'products' | 'orders' | 'settings' | 'wheel' | 'reviews' | 'assistant'>('overview');
  
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingOrderId, setProcessingOrderId] = useState<string | null>(null); // للتحكم بمنع الأخطاء أثناء الضغط

  // orders shown (see the ORDERS effects below): the latest window, or the search results over it — never all orders
  const [orderWindow, setOrderWindow] = useState(RECENT_WINDOW);
  const [recentOrders, setRecentOrders] = useState<Order[]>([]);
  const [olderExist, setOlderExist] = useState(false);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [orderSearchInput, setOrderSearchInput] = useState('');
  const [orderSearch, setOrderSearch] = useState('');
  const [searchResults, setSearchResults] = useState<Order[] | null>(null);
  const [statsTick, setStatsTick] = useState(0);
  const [newOrdersLive, setNewOrdersLive] = useState(0);
  const [newOrdersServer, setNewOrdersServer] = useState(0);
  // deleted in this tab: hidden at once (the live list drops it a moment later)
  const [hiddenOrderIds, setHiddenOrderIds] = useState<Set<string>>(() => new Set());
  const orders = useMemo(() => {
    let list: Order[] = recentOrders;
    if (orderSearch) {
      const q = orderSearch.toLowerCase();
      const local = recentOrders.filter((o: any) => [o.id, o.address?.name, o.address?.phone, o.customerEmail].some((v) => String(v || '').toLowerCase().includes(q)));
      const byId = new Map<string, Order>();
      for (const o of [...(searchResults || []), ...local]) byId.set(String(o.id), o);
      list = sortNewestFirst([...byId.values()] as any[]) as Order[];
    }
    return hiddenOrderIds.size ? list.filter((o) => !hiddenOrderIds.has(String(o.id))) : list;
  }, [recentOrders, orderSearch, searchResults, hiddenOrderIds]);
  const [stats, setStats] = useState({ sales: 0, orders: 0, users: 0, avg: 0 });

  // exact: the live "new" list, or the server count when more than the live cap are waiting
  const newOrdersCount = newOrdersLive < NEW_ORDERS_CAP ? newOrdersLive : Math.max(newOrdersLive, newOrdersServer);
  const prevNewIdsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);
  // order id -> inventory state (stock on delivery) seen in the previous snapshot (null until the first snapshot)
  const inventoryStatesRef = useRef<Map<string, string> | null>(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [page, setPage] = useState(1);

  const [firebaseConfigInput, setFirebaseConfigInput] = useState('');

  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [uploadedUrls, setUploadedUrls] = useState<string[]>([]);
  const [uploadError, setUploadError] = useState<string>('');

  const [receiptModal, setReceiptModal] = useState<{ open: boolean; orderId?: string; url?: string }>({
    open: false,
    orderId: undefined,
    url: undefined,
  });
  
  const [orderDetailsModal, setOrderDetailsModal] = useState<{
    open: boolean;
    order: Order | null;
  }>({
    open: false,
    order: null,
  });

  const firebaseReady = useMemo(() => getFirebaseReady(), []);

  const moneyFmt = useMemo(() => {
    try {
      return new Intl.NumberFormat(language === 'ar' ? 'ar-JO' : 'en-JO', {
        style: 'currency',
        currency: 'JOD',
        maximumFractionDigits: 2,
      });
    } catch {
      return null;
    }
  }, [language]);

  const money = useCallback(
    (n?: number) => {
      const x = typeof n === 'number' && Number.isFinite(n) ? n : 0;
      return moneyFmt ? moneyFmt.format(x) : `JOD ${x.toFixed(2)}`;
    },
    [moneyFmt]
  );

  const copyToClipboard = useCallback(
    async (text: string, okMsg?: string) => {
      try {
        await navigator.clipboard.writeText(String(text ?? ''));
        showToast(okMsg || (t('copied') ?? 'تم النسخ'), 'success');
      } catch {
        showToast(t('copyFailed') ?? 'تعذر النسخ', 'error');
      }
    },
    [showToast, t]
  );

  const dateTimeFmt = useMemo(() => {
    try {
      return new Intl.DateTimeFormat(language === 'ar' ? 'ar-JO' : 'en-JO', {
        dateStyle: 'medium',
        timeStyle: 'short',
      });
    } catch {
      return null;
    }
  }, [language]);

  const formatDateTime = useCallback(
    (value: any) => {
      const ms = toMillis(value);
      if (!ms) return safeText(value) || '—';
      return dateTimeFmt ? dateTimeFmt.format(new Date(ms)) : new Date(ms).toLocaleString();
    },
    [dateTimeFmt]
  );

  const paymentLabel = useCallback(
    (paymentMethod?: string) => {
      const pm = safeText(paymentMethod).toLowerCase();
      if (!pm) return '—';
      if (pm === 'cod') return t('cod') ?? 'الدفع عند الاستلام';
      if (pm === 'cliq') return t('cliq') ?? 'CliQ';
      if (pm === 'card') return t('creditCard') ?? 'بطاقة';
      if (pm === 'paypal') return 'PayPal';
      return paymentMethod || '—';
    },
    [t]
  );

  const openOrderDetails = useCallback((order: Order) => {
    setOrderDetailsModal({ open: true, order });
  }, []);

  const closeOrderDetails = useCallback(() => {
    setOrderDetailsModal({ open: false, order: null });
  }, []);

  const selectedOrder: any = orderDetailsModal.order;
  const selectedOrderStatus = safeText(selectedOrder?.status).toLowerCase();
  const selectedOrderCliqRef = safeText(selectedOrder?.paymentDetails?.cliqReference);
  const selectedOrderReceipt = safeText(selectedOrder?.paymentDetails?.receiptImage);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchTerm), 250);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch]);

  // ORDERS (2026-12-24, services/adminOrderFeed.ts): the latest orders live + the "new" ones live + the totals from
  // Firestore aggregation; older orders through "load older orders" or the search box. Never the whole collection.
  useEffect(() => {
    let first = true;
    setOrdersLoading(true);
    const unsub = db.orders.subscribeRecent(orderWindow, (list, full) => {
      const sorted = sortNewestFirst(list as any[]);
      setRecentOrders(sorted as Order[]);
      setOlderExist(full);
      setOrdersLoading(false);
      if (!first) setStatsTick((n) => n + 1);
      first = false;

      // Stock on delivery: the Worker deducts on delivery / puts back on a return. Only the products it changed are
      // read again (it stamps them in the same commit) — also for a change made in another tab or by another admin.
      // Only an order ALREADY seen in another state counts (an older order entering the window is not a move).
      const states = new Map<string, string>(
        sorted.filter((o: any) => isWorkerManaged(o)).map((o: any) => [String(o.id), String(inventoryState(o) || '')])
      );
      const before = inventoryStatesRef.current;
      inventoryStatesRef.current = new Map([...(before || []), ...states]);
      if (before) {
        const moved = [...states].some(([id, st]) => (st === 'deducted' || st === 'restocked') && before.has(id) && before.get(id) !== st);
        if (moved) refreshProducts?.({ fresh: true, changedOnly: true })?.catch?.(() => {});
      }
    }, (error: any) => {
      console.error('Admin orders subscription error:', error);
      setOrdersLoading(false);
      showToast?.('فشل تحميل الطلبات من قاعدة البيانات. راجع Console.', 'error');
    });
    return () => {
      try { unsub?.(); } catch {}
    };
  }, [orderWindow, showToast]); // eslint-disable-line react-hooks/exhaustive-deps

  // the orders still "new": the badge and the "new order" toast, live, whatever their age
  useEffect(() => {
    let first = true;
    const unsub = db.orders.subscribeNew((list) => {
      const newIds = list.filter(isNewOrder).map((o: any) => String(o.id));
      setNewOrdersLive(newIds.length);
      const prev = prevNewIdsRef.current;
      if (initializedRef.current) {
        if (newIds.some((id) => !prev.has(id))) showToast?.('✅ طلب جديد وصل!', 'success');
      } else {
        initializedRef.current = true;
      }
      prevNewIdsRef.current = new Set(newIds);
      if (!first) setStatsTick((n) => n + 1);
      first = false;
    }, (error: any) => console.error('Admin new-orders subscription error:', error));
    return () => {
      try { unsub?.(); } catch {}
    };
  }, [showToast]);

  // the totals: counted by Firestore (1 read per 1,000 orders), asked again shortly after an order changes
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const r = await db.orders.stats();
        if (!alive) return;
        const totalUsers = JSON.parse(localStorage.getItem('anta_users') || '[]').length;
        setStats(statsFrom({ count: r.count, sales: r.sales }, totalUsers));
        setNewOrdersServer(r.newCount);
      } catch (e) {
        console.warn('orders: totals not available', e);
      }
    }, statsTick === 0 ? 0 : 1500);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [statsTick]);

  // search: by order number / phone / e-mail = an exact query on ALL orders (old ones too), live
  useEffect(() => {
    const timer = setTimeout(() => setOrderSearch(orderSearchInput.trim()), 400);
    return () => clearTimeout(timer);
  }, [orderSearchInput]);
  useEffect(() => {
    if (!orderSearch) {
      setSearchResults(null);
      return;
    }
    setSearchResults(null);
    const unsub = db.orders.subscribeSearch(orderSearch, (list) => setSearchResults(list), (error: any) => {
      console.error('Admin order search error:', error);
      showToast?.('تعذّر البحث في الطلبات. حاول مرة أخرى.', 'error');
    });
    return () => {
      try { unsub?.(); } catch {}
    };
  }, [orderSearch, showToast]);

  const handleDeleteProduct = async (id: string) => {
    if (window.confirm(t('confirmDelete') ?? 'Are you sure you want to delete this product?')) {
      try {
        await deleteProduct(id);
      } catch (e) {
        // the visitors' list could not be updated first -> the product was NOT deleted (storage.deleteProductEverywhere)
        console.error(e);
        showToast('لم يُحذف المنتج: تعذّر تحديث قائمة المنتجات للزبائن. حاول مرة أخرى.', 'error');
      }
    }
  };

  const handleEditClick = (product: Product) => {
  const normalized = normalizeProductForSave(product);
  navigate('/admin/product/edit', { state: { product: normalized } });
};

  const handleAddNewProduct = () => {
  navigate('/admin/product/new');
};
  const handleSaveProduct = async (updatedProduct: Product) => {
    try {
      const safeProduct = normalizeProductForSave(updatedProduct);
      const exists = products.some((p: any) => p.id === safeProduct.id);

      if (exists) {
        // baseline = the product the editor was opened with (stock changed meanwhile is kept, see stockMerge.ts)
        await updateProduct(safeProduct, editingProduct ?? products.find((p: any) => p.id === safeProduct.id) ?? null);
        showToast(t('updated') ?? 'تم تحديث المنتج', 'success');
      } else {
        await addProducts([safeProduct]);
        showToast(t('created') ?? 'تم إضافة المنتج', 'success');
      }

      setEditingProduct(null);
      setIsEditModalOpen(false);
      setActiveTab('products');
    } catch (e: any) {
      showToast(e?.message || t('saveError') || 'حدث خطأ أثناء الحفظ', 'error');
    }
  };

  // 🚀 [تعديل 1]: تحسين تحديث حالة الطلب ليكون احترافي ومحمي من التعليق
  const handleUpdateOrderStatus = async (id: string, newStatus: any) => {
    // orders are accepted automatically: moving to "processing" STARTS the preparation (no acceptance step)
    const actionNames: any = { processing: 'بدء تجهيز الطلب', shipped: 'شحن الطلب', delivered: 'تسليم الطلب', cancelled: 'إلغاء الطلب' };

    // Orders of the order Worker with stock on DELIVERY: the status (and the stock) change ONLY through the Worker,
    // in one atomic step — delivered deducts once, cancelled releases the reservation, a return puts the stock back
    // once after an explicit confirmation. The Firestore rules refuse a direct status write for these orders.
    const current: any = orders.find((o: any) => o.id === id) || (orderDetailsModal.order as any);
    const viaWorker = isWorkerManaged(current);
    const currentStatus = String(current?.status || '').toLowerCase();
    let confirmReturn = false;

    if (viaWorker && newStatus === 'cancelled' && currentStatus === 'delivered') {
      // a return: the stock is put back ONLY when the goods really came back
      if (!window.confirm('إلغاء طلب تم تسليمه = إرجاع.\n\nهل استُرجعت المنتجات فعليًا وهي صالحة للبيع؟\n\nموافق: نعم — ألغِ الطلب وأعِد الكميات إلى المخزون.\nإلغاء: لا — لا تغيّر شيئًا.')) return;
      confirmReturn = true;
    } else {
      const note = viaWorker && newStatus === 'delivered' ? '\n\nسيُخصم المخزون الآن (مرة واحدة فقط).' : viaWorker && newStatus === 'cancelled' ? '\n\nسيُفك حجز الكمية ولن يُخصم شيء من المخزون.' : '';
      // تأكيد قبل العملية لتجنب الخطأ
      if (!window.confirm(`هل أنت متأكد من ${actionNames[newStatus] || newStatus}؟${note}`)) return;
    }

    setProcessingOrderId(id); // تشغيل التحميل
    let newInventory: string | null = null;
    try {
      if (viaWorker) {
        // VITE_ORDER_ADMIN_URL (optional) keeps the dashboard on the Worker that holds these orders even if order
        // CREATION is ever pointed back to the old Worker (rollback); unset = the same Worker as the checkout
        const adminWorkerUrl = BACKEND_ENABLED ? String(import.meta.env.VITE_ORDER_ADMIN_URL || import.meta.env.VITE_WORKER_URL || '') : '';
        const r = await changeStatusViaWorker(adminWorkerUrl, id, newStatus, { confirmReturn }, {
          fetch: (url, init) => window.fetch(url, init as RequestInit) as any,
          getIdToken: async (refresh) => (await getFirebaseAuth()?.currentUser?.getIdToken(refresh)) ?? null,
        });
        if (!r.ok) {
          const f = r as StatusFailure;
          const detail = f.problems?.length
            ? `\n${f.problems.map((p) => problemLineAr(p, (current?.items?.[p.index]?.name) || p.productId || `#${p.index + 1}`)).join('\n')}`
            : '';
          showToast(`${f.messageAr}${detail}`, 'error');
          return;
        }
        // the stock just moved: reload the product list so the dashboard shows it
        if (r.inventory === 'deducted' || r.inventory === 'restocked') refreshProducts?.({ fresh: true }).catch?.(() => {});
        newInventory = r.inventory;
      } else {
        await db.orders.updateStatus(id, newStatus);
      }

      // تحديث النافذة المنبثقة إذا كانت مفتوحة
      setOrderDetailsModal((prev) => {
        if (!prev.order || (prev.order as any).id !== id) return prev;
        return {
          ...prev,
          order: {
            ...(prev.order as any),
            status: newStatus,
            updatedAt: new Date().toISOString(),
            seenByAdmin: true,
            ...(newInventory ? { inventory: { policy: (prev.order as any).inventory?.policy || 'on_delivery', state: newInventory } } : {}),
          },
        };
      });

      showToast(`تم ${actionNames[newStatus] || newStatus} بنجاح!`, 'success');

      // إرسال إيميل التنبيه بالخفاء بدون انتظار (عشان ما يعلّق الموقع أبدًا)
      const orderToNotify: any = orders.find((o: any) => o.id === id);
      // 🛡️ Deploy guard: no customer e-mail from a sandbox build (the API refuses in sandbox as well).
      if (IS_LIVE && orderToNotify && orderToNotify.customerEmail) {
        // the e-mail function only acts for a VERIFIED admin: send this admin's Firebase ID token.
        // The status change itself is already saved; an e-mail failure is reported to the admin, not hidden.
        const sendsEmail = newStatus === 'accepted' || newStatus === 'shipped';
        const warn = (why: string) =>
          showToast(`تم تحديث حالة الطلب، لكن لم يُرسل البريد للزبون (${why}).`, 'error');
        (async () => {
          const idToken = await getFirebaseAuth()?.currentUser?.getIdToken().catch(() => null);
          if (!idToken) {
            if (sendsEmail) warn('انتهت جلسة الدخول، سجّل الدخول من جديد');
            return;
          }
          const r = await fetch('/api/notify-customer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
            body: JSON.stringify({
              email: orderToNotify.customerEmail,
              name: orderToNotify.address?.fullName || 'عميلنا العزيز',
              orderId: id,
              status: newStatus
            })
          });
          if (!r.ok) {
            const code = await r.json().then((b: any) => b?.code).catch(() => null);
            warn(code || `HTTP ${r.status}`);
          }
        })().catch((err) => {
          console.error('Customer e-mail error:', err);
          if (sendsEmail) warn('تعذر الاتصال بخدمة البريد');
        });
      }
    } catch (e: any) {
      console.error(e);
      showToast('حدث خطأ أثناء تحديث حالة الطلب.', 'error');
    } finally {
      setProcessingOrderId(null); // إيقاف التحميل
    }
  };

  // 🚀 [تعديل 2]: إضافة دالة حذف الطلب الاحترافية والآمنة
  const handleDeleteOrder = async (id: string) => {
    // a Worker order whose quantity is still reserved: deleting it would keep the stock blocked forever
    const blocked = deleteBlockedReason(orders.find((o: any) => o.id === id) as any);
    if (blocked) {
      showToast(blocked, 'error');
      return;
    }
    if (!window.confirm('⚠️ تحذير خطير: هل أنت متأكد من حذف هذا الطلب نهائياً؟\n\nلا يمكن التراجع عن هذه الخطوة!')) return;

    setProcessingOrderId(id); // تشغيل التحميل
    try {
      if (db.orders && typeof (db.orders as any).delete === 'function') {
        await (db.orders as any).delete(id);
      } else {
        const firestoreDb = getFirestoreDb();
        await deleteDoc(doc(firestoreDb, 'orders', id));
      }

      setHiddenOrderIds((prev) => new Set(prev).add(id));
      setStatsTick((n) => n + 1);
      showToast('تم حذف الطلب نهائياً', 'success');
      
      if (orderDetailsModal.order?.id === id) {
        closeOrderDetails();
      }
    } catch (err: any) {
      console.error(err);
      showToast('حدث خطأ أثناء حذف الطلب. تأكد من اتصال الإنترنت.', 'error');
    } finally {
      setProcessingOrderId(null); // إيقاف التحميل
    }
  };

  const generateSitemap = () => {
    const baseUrl = window.location.origin;
    const date = new Date().toISOString().split('T')[0];

    let xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${baseUrl}</loc>
    <lastmod>${date}</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${baseUrl}#/shop</loc>
    <lastmod>${date}</lastmod>
    <changefreq>daily</changefreq>
    <priority>0.8</priority>
  </url>`;

    products.forEach((p: any) => {
      xml += `
  <url>
    <loc>${baseUrl}#/product/${p.id}</loc>
    <lastmod>${date}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.7</priority>
  </url>`;
    });

    xml += `\n</urlset>`;

    const blob = new Blob([xml], { type: 'text/xml' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'sitemap.xml';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast(t('generateSuccess'), 'success');
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => setIsDragging(false);

  const processFile = async (file: File) => {
    if (file.type !== 'text/csv' && !file.name.endsWith('.csv')) {
      showToast('CSV files only', 'error');
      return;
    }

    setIsProcessing(true);

    const reader = new FileReader();
    reader.onload = async (e) => {
      const text = (e.target?.result as string) || '';
      const parsed = Papa.parse<Record<string, string>>(text, {
        header: true,
        skipEmptyLines: true,
        dynamicTyping: false,
        transformHeader: (h) => h.trim(),
      });

      if (parsed.errors?.length) {
        console.error(parsed.errors);
        showToast('CSV format error (check headers / quotes)', 'error');
        setIsProcessing(false);
        return;
      }

      const rows = parsed.data || [];
      const candidates: CsvCandidate<Product>[] = [];
      const incomplete: CsvRejection[] = [];
      // categories the store really uses: the defined list + those of the existing products (e.g. BabyGear, Gifts)
      const allowedCategories = new Set<string>([...CATEGORIES.map((c) => c.id), ...products.map((p: any) => String(p.category || '')).filter(Boolean)]);

      rows.forEach((row, idx) => {
        // row number as the admin sees it in a spreadsheet (line 1 = the header)
        const rowNo = idx + 2;
        if (!Object.values(row).some((v) => String(v ?? '').trim())) return;
        // a row missing its id, name, price, stock, category or a real image is REFUSED — never filled with a
        // placeholder (no demo picture, no price 0, no default category, no "No description")
        const check = checkCsvRow(row, allowedCategories);
        if ('errors' in check) { incomplete.push({ row: rowNo, id: check.id, reason: check.errors[0], details: check.errors }); return; }
        const f = check.fields;
        const product: Product = {
          id: f.id,
          name: f.name,
          nameEn: f.nameEn,
          price: f.price,
          ...(f.originalPrice ? { originalPrice: f.originalPrice } : {}),
          category: f.category as Category,
          ...(f.subCategory ? { subCategory: normalizeSubCategory(f.subCategory) } : {}),
          stock: f.stock,
          description: f.description,
          details: (row as any).details ? String((row as any).details) : undefined,
          brand: (row as any).brand ? String((row as any).brand) : undefined,
          videoUrl: (row.videoUrl || (row as any).VideoUrl || (row as any).video || '').toString().trim() || undefined,
          isNew: (row as any).isNew ? ['true', '1', 'yes', 'y'].includes(String((row as any).isNew).toLowerCase()) : undefined,
          image: f.image,
          images: f.images,
          rating: 0,
          reviews: 0,
          ratingAvg: 0,
          ratingCount: 0,
        };
        candidates.push({ row: rowNo, product: normalizeProductForSave(product) });
      });

      try {
        // CSV never changes an existing product (stock, colours / sizes, ratings, price …): rows with an existing id
        // are refused — checked against the loaded list AND again in the Firestore transaction that creates them
        const plan = planCsvImport(candidates, products.map((p: any) => String(p.id)));
        const rejected = [...incomplete, ...plan.rejected];
        let added = 0;
        if (plan.accepted.length > 0) {
          const r = await importNewProducts(plan.accepted.map((c) => c.product));
          added = r.added.length;
          const late = new Set(r.existing);
          for (const c of plan.accepted) if (late.has(String(c.product.id))) rejected.push({ row: c.row, id: String(c.product.id), reason: 'EXISTS' });
        }
        rejected.sort((a, b) => a.row - b.row);
        if (added === 0 && rejected.length === 0) showToast('No valid products found', 'info');
        else showToast(csvImportMessageAr(added, rejected), rejected.length ? 'error' : 'success');
      } catch (err: any) {
        showToast(err?.message || 'Import failed', 'error');
      } finally {
        setIsProcessing(false);
      }
    };

    reader.readAsText(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const files = e.dataTransfer.files;
    if (files.length > 0) processFile(files[0]);
  };

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) processFile(e.target.files[0]);
  };

  const handleConnectFirebase = () => {
    if (!IS_LIVE) {
      showToast('نسخة اختبار: ربط Firebase معطّل.', 'error');
      return;
    }
    try {
      const config = JSON.parse(firebaseConfigInput);
      setFirebaseConfig(config);
      showToast(t('firebaseConnected') ?? 'Firebase connected', 'success');
    } catch {
      showToast('Invalid JSON format', 'error');
    }
  };

  const handleUploadImages = async (files: FileList | null) => {
    if (!files || files.length === 0) return;

    setUploadError('');
    setUploading(true);

    try {
      const list = Array.from(files).slice(0, 10);
      const urls: string[] = [];

      for (const file of list) {
        const url = await uploadToCloudinary(file);
        urls.push(url);
      }

      setUploadedUrls(urls);
      showToast(`Uploaded ${urls.length} images`, 'success');
    } catch (err: any) {
      setUploadError(err?.message || 'Upload failed');
      showToast('Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  const filteredProducts = useMemo(() => {
    const term = debouncedSearch.trim().toLowerCase();
    if (!term) return products;

    return products.filter((p: any) => {
      const n = (p.nameEn || p.name || '').toLowerCase();
      const c = String(p.category || '').toLowerCase();
      const sub = String(p.subCategory || p.subcategory || '').toLowerCase();
      return n.includes(term) || c.includes(term) || sub.includes(term);
    });
  }, [products, debouncedSearch]);

  const totalPages = useMemo(() => Math.max(1, Math.ceil(filteredProducts.length / PAGE_SIZE)), [filteredProducts.length]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const pagedProducts = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filteredProducts.slice(start, start + PAGE_SIZE);
  }, [filteredProducts, page]);

  const lowStockCount = products.filter((p: any) => p.stock > 0 && p.stock < 10).length;
  const outOfStockCount = products.filter((p: any) => p.stock === 0).length;

  const toThumb = (url?: string) => {
    return url || '';
  };

  const fromIdx = Math.min((page - 1) * PAGE_SIZE + 1, filteredProducts.length || 0);
  const toIdx = Math.min(page * PAGE_SIZE, filteredProducts.length || 0);

  if (!user || user.email?.toLowerCase() !== MY_ADMIN_EMAIL) {
    return null; 
  }

  return (
    <div className="min-h-screen bg-slate-50 py-12">
      <SEO title={t('dashboard')} noIndex={true} />
      <div className="container mx-auto px-4 lg:px-8">
        <h1 className="text-3xl font-bold mb-8 text-slate-900">{t('dashboard')}</h1>

        {/* Tabs */}
        <div className="flex gap-4 mb-8 border-b border-slate-200 overflow-x-auto">
          <button
            onClick={() => setActiveTab('overview')}
            className={`pb-4 px-2 font-bold transition-colors whitespace-nowrap ${
              activeTab === 'overview' ? 'text-secondary-DEFAULT border-b-2 border-secondary-DEFAULT' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            {t('overview')}
          </button>

          <button
            onClick={() => setActiveTab('products')}
            className={`pb-4 px-2 font-bold transition-colors whitespace-nowrap ${
              activeTab === 'products' ? 'text-secondary-DEFAULT border-b-2 border-secondary-DEFAULT' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            {t('productInventory')}
          </button>

          <button
            onClick={() => setActiveTab('orders')}
            className={`pb-4 px-2 font-bold transition-colors whitespace-nowrap ${
              activeTab === 'orders' ? 'text-secondary-DEFAULT border-b-2 border-secondary-DEFAULT' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            {t('orderManagement')}
            {newOrdersCount > 0 && (
              <span className="ms-2 inline-flex items-center justify-center min-w-[20px] h-5 px-2 rounded-full bg-red-600 text-white text-xs font-extrabold">
                {newOrdersCount}
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('settings')}
            className={`pb-4 px-2 font-bold transition-colors whitespace-nowrap flex items-center gap-2 ${
              activeTab === 'settings' ? 'text-secondary-DEFAULT border-b-2 border-secondary-DEFAULT' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Settings size={18} /> {t('settings')}
          </button>

          <button
            onClick={() => setActiveTab('reviews')}
            data-testid="admin-tab-reviews"
            className={`pb-4 px-2 font-bold transition-colors whitespace-nowrap flex items-center gap-2 ${
              activeTab === 'reviews' ? 'text-secondary-DEFAULT border-b-2 border-secondary-DEFAULT' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <span aria-hidden="true">★</span> التقييمات
          </button>

          <button
            onClick={() => setActiveTab('assistant')}
            data-testid="admin-tab-assistant"
            className={`pb-4 px-2 font-bold transition-colors whitespace-nowrap flex items-center gap-2 ${
              activeTab === 'assistant' ? 'text-secondary-DEFAULT border-b-2 border-secondary-DEFAULT' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <span aria-hidden="true">💬</span> المساعد
          </button>

          {WheelAdmin && (
            <button
              onClick={() => setActiveTab('wheel')}
              data-testid="admin-tab-wheel"
              className={`pb-4 px-2 font-bold transition-colors whitespace-nowrap flex items-center gap-2 ${
                activeTab === 'wheel' ? 'text-secondary-DEFAULT border-b-2 border-secondary-DEFAULT' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <span aria-hidden="true">🎡</span> دولاب الحظ
            </button>
          )}
        </div>

        {activeTab === 'reviews' && (
          <React.Suspense fallback={<p className="p-6 text-slate-500">…</p>}>
            <AdminReviewsPanel products={products || []} />
          </React.Suspense>
        )}

        {activeTab === 'assistant' && (
          <React.Suspense fallback={<p className="p-6 text-slate-500">…</p>}>
            <AssistantKnowledgeAdmin />
          </React.Suspense>
        )}

        {WheelAdmin && activeTab === 'wheel' && (
          <React.Suspense fallback={<p className="p-6 text-slate-500">…</p>}>
            <WheelAdmin />
          </React.Suspense>
        )}

        {/* OVERVIEW */}
        {activeTab === 'overview' && (
          <div className="animate-in fade-in">
            <div
              className={`mb-8 p-4 rounded-2xl flex items-center gap-3 border ${
                firebaseReady ? 'bg-green-50 border-green-200 text-green-700' : 'bg-slate-100 border-slate-200 text-slate-500'
              }`}
            >
              {firebaseReady ? <Cloud size={24} /> : <WifiOff size={24} />}
              <span className="font-bold">{firebaseReady ? t('firebaseConnected') : t('firebaseNotConnected')}</span>
            </div>

            {/* Stats */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
              {[
                { title: t('totalSales'), value: money(stats.sales), icon: DollarSign, color: 'bg-emerald-50 text-emerald-600', border: 'border-emerald-100' },
                { title: t('newOrders'), value: newOrdersCount, icon: Package, color: 'bg-amber-50 text-amber-600', border: 'border-amber-100' },
                { title: t('users'), value: stats.users.toLocaleString(), icon: Users, color: 'bg-sky-50 text-sky-600', border: 'border-sky-100' },
                { title: language === 'ar' ? 'متوسط قيمة الطلب' : 'Avg Value', value: money(stats.avg), icon: BarChart, color: 'bg-slate-50 text-slate-600', border: 'border-slate-100' },
              ].map((stat, idx) => (
                <div key={idx} className={`bg-white p-6 rounded-[2rem] border ${stat.border} shadow-sm hover:shadow-md transition-all duration-300 group`}>
                  <div className="flex items-center gap-4">
                    <div className={`w-12 h-12 rounded-2xl flex items-center justify-center transition-transform group-hover:scale-110 ${stat.color}`}>
                      <stat.icon size={24} />
                    </div>
                    <div>
                      <p className="text-slate-400 text-[10px] font-black uppercase tracking-widest">{stat.title}</p>
                      <p className="text-2xl font-black text-slate-900 tracking-tight">{stat.value}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {(lowStockCount > 0 || outOfStockCount > 0) && (
              <div className="bg-red-50 border border-red-100 rounded-2xl p-6 mb-12 flex flex-col md:flex-row items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 bg-red-100 text-red-600 rounded-full flex items-center justify-center shrink-0">
                    <AlertTriangle size={24} />
                  </div>
                  <div>
                    <h3 className="font-bold text-red-900 text-lg">{t('inventoryAlertsTitle')}</h3>
                    <p className="text-red-700 text-sm">{t('inventoryAlertsMsg', { out: outOfStockCount, low: lowStockCount })}</p>
                  </div>
                </div>
                <Button onClick={() => setActiveTab('products')} className="bg-red-600 hover:bg-red-700 text-white shadow-none border-none whitespace-nowrap">
                  {t('manageInventory')}
                </Button>
              </div>
            )}

            {/* Upload & Tools */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-12">
              <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-100">
                <h3 className="font-bold text-lg mb-6 flex items-center gap-2">
                  <Upload size={20} className="text-secondary-DEFAULT" />
                  رفع صور المنتج (Cloudinary)
                </h3>

                <div className="bg-slate-50 p-6 rounded-2xl">
                  <p className="text-slate-600 mb-4 text-sm">اختر من 3 إلى 10 صور، سيتم رفعها وستظهر روابطها تحت.</p>

                  <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center">
                    <input type="file" accept="image/*" multiple onChange={(e) => handleUploadImages(e.target.files)} className="block w-full text-sm" disabled={uploading} />
                    <button
                      type="button"
                      onClick={() => setUploadedUrls([])}
                      className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-100"
                      disabled={uploading}
                    >
                      مسح الروابط
                    </button>
                  </div>

                  {uploading && <div className="mt-3 text-sm text-slate-600">جاري رفع الصور…</div>}
                  {uploadError && <div className="mt-3 text-sm text-red-600">خطأ: {uploadError}</div>}

                  {uploadedUrls.length > 0 && (
                    <div className="mt-4">
                      <div className="text-sm font-bold text-slate-800 mb-2">روابط الصور:</div>
                      <div className="grid grid-cols-1 gap-2">
                        {uploadedUrls.map((url, idx) => (
                          <div key={idx} className="flex items-center gap-2">
                            <input value={url} readOnly className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs" />
                            <button type="button" className="px-3 py-2 rounded-xl bg-slate-900 text-white text-xs" onClick={() => copyToClipboard(url, 'تم نسخ الرابط')}>
                              نسخ
                            </button>
                          </div>
                        ))}
                      </div>
                      <div className="mt-3 text-xs text-slate-500">
                        إذا بدك تحطهم في CSV: انسخهم وافصل بينهم بـ <span className="font-bold">|</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* CSV Upload */}
              <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-100">
                <h3 className="font-bold text-lg mb-6 flex items-center gap-2">
                  <Upload size={20} className="text-secondary-DEFAULT" />
                  {t('uploadProducts')} (Bulk Upload)
                </h3>

                <div
                  className={`border-2 border-dashed rounded-2xl p-12 text-center transition-all duration-300 ${
                    isDragging ? 'border-secondary-DEFAULT bg-secondary-light/10' : 'border-slate-200 hover:border-secondary-DEFAULT hover:bg-slate-50'
                  }`}
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                >
                  {isProcessing ? (
                    <div className="flex flex-col items-center">
                      <div className="w-12 h-12 border-4 border-slate-200 border-t-secondary-DEFAULT rounded-full animate-spin mb-4"></div>
                      <p className="text-slate-500 font-bold">{t('processingFile')}</p>
                    </div>
                  ) : (
                    <>
                      <div className="w-16 h-16 bg-slate-100 text-slate-400 rounded-full flex items-center justify-center mx-auto mb-4">
                        <FileText size={32} />
                      </div>
                      <p className="text-lg font-bold text-slate-700 mb-2">{t('dragDropCsv')}</p>
                      <p className="text-slate-400 text-sm mb-6">{t('chooseFile')} (Max 5MB)</p>
                      <input type="file" id="csvUpload" accept=".csv" className="hidden" onChange={handleFileInput} />
                      <label htmlFor="csvUpload">
                        <Button variant="outline" className="cursor-pointer" onClick={() => document.getElementById('csvUpload')?.click()}>
                          {t('chooseFile')}
                        </Button>
                      </label>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* SEO Tools */}
            <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-100">
              <h3 className="font-bold text-lg mb-6 flex items-center gap-2">
                <FileCode size={20} className="text-secondary-DEFAULT" />
                {t('seoTools')}
              </h3>
              <div className="bg-slate-50 p-6 rounded-2xl text-center">
                <p className="text-slate-600 mb-4 text-sm">{t('sitemapDesc')}</p>
                <Button onClick={generateSitemap} className="w-full">
                  {t('generateSitemap')}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* PRODUCTS */}
        {activeTab === 'products' && (
          <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-100 animate-in fade-in">
            <div className="flex flex-col lg:flex-row justify-between lg:items-center mb-6 gap-4">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <h3 className="font-bold text-lg">
                  {t('productManagement')} ({filteredProducts.length})
                </h3>
                <Button onClick={handleAddNewProduct} className="whitespace-nowrap">
                  ➕ إضافة منتج جديد
                </Button>
              </div>

              <div className="relative w-full md:w-auto">
                <input
                  type="text"
                  placeholder={t('searchProducts')}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full md:w-64 pl-10 pr-4 py-2 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-secondary-DEFAULT"
                />
                <Search className="absolute left-3 top-2.5 text-slate-400" size={16} />
              </div>
            </div>

            {/* Pagination */}
            <div className="flex items-center justify-between mb-4">
              <div className="text-sm text-slate-500">
                {filteredProducts.length === 0 ? 'لا يوجد نتائج' : `عرض ${fromIdx} - ${toIdx} من ${filteredProducts.length}`}
              </div>

              <div className="flex gap-2">
                <button className="px-3 py-2 rounded-lg border border-slate-200 disabled:opacity-50" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  السابق
                </button>
                <div className="px-3 py-2 text-sm text-slate-600">
                  {page} / {totalPages}
                </div>
                <button className="px-3 py-2 rounded-lg border border-slate-200 disabled:opacity-50" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
                  التالي
                </button>
              </div>
            </div>

            <div className="overflow-x-auto max-h-[600px] rounded-xl border border-slate-100">
              <table className="w-full text-sm text-left rtl:text-right">
                <thead className="text-xs text-slate-500 uppercase bg-slate-50 sticky top-0 z-10">
                  <tr>
                    <th className="px-4 py-3">{t('image')}</th>
                    <th className="px-4 py-3">{t('name')}</th>
                    <th className="px-4 py-3">{t('categories')}</th>
                    <th className="px-4 py-3">الفرع</th>
                    <th className="px-4 py-3">{t('price')}</th>
                    <th className="px-4 py-3">{t('stockLevel')}</th>
                    <th className="px-4 py-3 text-center">{t('actions')}</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100">
                  {pagedProducts.map((p: any) => (
                    <tr key={p.id} className="hover:bg-slate-50 transition-colors">
                      <td className="px-4 py-3">
                        <LazyImage
                          src={toThumb(p.image)}
                          alt={p.nameEn || p.name}
                          className="w-10 h-10 rounded-md object-cover border border-slate-200"
                          containerClassName="w-10 h-10 rounded-md shrink-0"
                        />
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex flex-col">
                          <span className="font-bold text-slate-700">{p.nameEn || p.name}</span>
                          {p.videoUrl && (
                            <div className="flex items-center gap-1 mt-1 text-[10px] font-black text-sky-500 uppercase tracking-tighter">
                              <Play size={10} className="fill-current" /> {language === 'ar' ? 'فيديو متاح' : 'Video Available'}
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <span className="px-2 py-1 bg-slate-100 rounded-md text-xs">{p.category}</span>
                      </td>

                      <td className="px-4 py-3">
                        <span className="px-2 py-1 bg-slate-100 rounded-md text-xs">{String(p.subCategory || p.subcategory || '') || '—'}</span>
                      </td>

                      <td className="px-4 py-3 font-medium">{p.price}</td>

                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className={`w-2 h-2 rounded-full ${p.stock > 10 ? 'bg-green-500' : p.stock > 0 ? 'bg-yellow-500' : 'bg-red-500'}`} />
                          <span
                            className={`px-2 py-1 rounded-full text-xs font-bold ${
                              p.stock > 10 ? 'bg-green-100 text-green-700' : p.stock > 0 ? 'bg-yellow-100 text-yellow-700' : 'bg-red-100 text-red-700'
                            }`}
                          >
                            {p.stock === 0 ? t('outOfStock') : p.stock}
                          </span>
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex justify-center gap-2">
                          <button onClick={() => handleEditClick(p)} className="p-2 text-blue-500 hover:bg-blue-50 rounded-lg transition-colors" title="Edit Product & Inventory">
                            <Edit2 size={16} />
                          </button>
                          <button onClick={() => handleDeleteProduct(p.id)} className="p-2 text-red-500 hover:bg-red-50 rounded-lg transition-colors" title="Delete Product">
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ORDERS (🚀 التعديل الاحترافي هنا) */}
        {activeTab === 'orders' && (
          <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-100 animate-in fade-in">
            {/* Telegram auto-approval switch: NOT used under the owner's final policy (orders accepted automatically,
                stock on delivery, Telegram = notifications only). Shown only in a build that explicitly enables it. */}
            {AUTO_APPROVAL_UI && <AutoApprovalSwitch />}
            {/* offer timer (siteSettings/offerTimer): admins only; changes no price, discount or wheel setting */}
            <OfferTimerSwitch />
            <h3 className="font-bold text-lg mb-6 flex items-center gap-3">
              {t('orderManagement')}
              {newOrdersCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-[22px] h-6 px-2 rounded-full bg-red-600 text-white text-xs font-extrabold">
                  {newOrdersCount}
                </span>
              )}
            </h3>

            {/* search: order number / phone / e-mail = ALL orders (old ones too); a name = the orders loaded below */}
            <div className="mb-4 flex flex-col sm:flex-row gap-2 sm:items-center">
              <div className="relative flex-1">
                <Search size={16} className="absolute top-1/2 -translate-y-1/2 start-3 text-slate-400" />
                <input
                  type="search"
                  data-testid="order-search"
                  value={orderSearchInput}
                  onChange={(e) => setOrderSearchInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') setOrderSearch(orderSearchInput.trim()); }}
                  placeholder="ابحث برقم الطلب أو هاتف الزبون أو بريده (كل الطلبات)، أو بالاسم (الطلبات المعروضة)"
                  className="w-full ps-9 pe-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-slate-200"
                />
              </div>
              <button type="button" data-testid="order-search-go" onClick={() => setOrderSearch(orderSearchInput.trim())} className="px-3 py-2 rounded-lg border border-slate-200 text-sm font-bold">
                بحث
              </button>
            </div>
            <p className="text-xs text-slate-500 mb-3" data-testid="orders-window-note">
              {orderSearch
                ? (searchResults === null ? 'جارٍ البحث…' : `نتائج البحث: ${orders.length}`)
                : `يعرض أحدث ${recentOrders.length} طلب (تتحدّث مباشرة)`}
            </p>

            <div className="overflow-x-auto">
              {/* phones: the table keeps a readable width and scrolls sideways (the order number no longer breaks letter by letter) */}
              <table className="w-full min-w-[760px] text-sm text-left rtl:text-right">
                <thead className="text-xs text-slate-500 uppercase bg-slate-50">
                  <tr>
                    <th className="px-4 py-3">ID</th>
                    <th className="px-4 py-3">{t('customer')}</th>
                    <th className="px-4 py-3">{t('status')}</th>
                    <th className="px-4 py-3">{t('payment')}</th>
                    <th className="px-4 py-3">ملاحظة</th>
                    <th className="px-4 py-3">{t('total')}</th>
                    <th className="px-4 py-3 text-center">{t('actions')}</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100">
                  {orders.map((order: any) => {
                    const note = safeText(order.note);
                    const pm = safeText(order.paymentMethod).toLowerCase();
                    const cliqRef = safeText(order.paymentDetails?.cliqReference);
                    const receipt = safeText(order.paymentDetails?.receiptImage);
                    const st = safeText(order.status).toLowerCase();
                    const isProcessingThis = processingOrderId === order.id; // حماية الزر

                    return (
                      <tr key={order.id} className={`transition-colors align-top ${isProcessingThis ? 'bg-slate-50 opacity-50 pointer-events-none' : 'hover:bg-slate-50'}`}>
                        <td className="px-4 py-3">
                          <div className="flex items-start gap-2">
                            <div className="font-medium text-secondary-dark whitespace-nowrap">
                              {order.id}
                              {Array.isArray((order as any).items) && (order as any).items.some((it: any) => it?.gift === true) && (
                                <span className="ms-1 inline-block rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-black text-amber-900" data-testid="admin-gift-badge" title="يتضمن هدية عجلة الجوائز">🎁 هدية</span>
                              )}
                              {(order as any).wheelPrize && (order as any).wheelPrize.type !== 'gift' && (
                                <span className="ms-1 inline-block rounded-full bg-gold-100 px-1.5 py-0.5 text-[10px] font-black text-gold-800" data-testid="admin-prize-badge" title={safeText((order as any).wheelPrize.label)}>
                                  🎡 {(order as any).wheelPrize.type === 'discount' ? `خصم ${Number((order as any).wheelPrize.discountJod) || 0} د.أ` : 'توصيل مجاني'}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              className="p-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50"
                              title={t('copy') ?? 'Copy'}
                              onClick={() => copyToClipboard(order.id, 'تم نسخ رقم الطلب')}
                            >
                              <Copy size={14} className="text-slate-600" />
                            </button>
                          </div>
                        </td>

                        <td className="px-4 py-3">
                          <div>
                            <p className="font-bold">{safeText(order.address?.fullName) || '—'}</p>
                            <p className="text-xs text-slate-400">{safeText(order.address?.city) || '—'}</p>
                          </div>
                        </td>

                        <td className="px-4 py-3">
                          <span className={`px-2 py-1 rounded-full text-xs font-bold uppercase flex w-max items-center gap-1 ${statusBadge(order.status)}`}>
                            {isProcessingThis && <Loader2 size={12} className="animate-spin" />}
                            {t(order.status ?? '') ?? safeText(order.status) ?? '—'}
                          </span>
                        </td>

                        <td className="px-4 py-3 text-slate-600 text-xs">
                          <div className="flex items-start gap-2">
                            <div>
                              <div className="uppercase font-bold flex items-center gap-1">
                                <CreditCard size={14} /> {pm || '—'}
                              </div>
                              {pm === 'cliq' && (
                                <div className="mt-1 space-y-1">
                                  {cliqRef && (
                                    <div className="flex items-center gap-2">
                                      <span className="text-[11px] text-blue-700 font-bold">Ref:</span>
                                      <span className="text-[11px] text-blue-700 break-all">{cliqRef}</span>
                                      <button
                                        type="button"
                                        className="p-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50"
                                        title="Copy CliQ ref"
                                        onClick={() => copyToClipboard(cliqRef, 'تم نسخ رقم مرجع CliQ')}
                                      >
                                        <Copy size={13} className="text-slate-600" />
                                      </button>
                                    </div>
                                  )}
                                  {receipt && (
                                    <button
                                      type="button"
                                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-bold text-slate-700 mt-1"
                                      onClick={() => setReceiptModal({ open: true, orderId: order.id, url: receipt })}
                                    >
                                      <ImageIcon size={14} /> معاينة الإيصال
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>

                        <td className="px-4 py-3">
                          {note ? (
                            <div className="max-w-[280px]">
                              <div className="flex items-center gap-2 mb-1">
                                <StickyNote size={14} className="text-secondary-DEFAULT" />
                                <span className="text-[11px] font-bold text-slate-600">{t('orderNote') ?? 'ملاحظة'}</span>
                                <button
                                  type="button"
                                  className="p-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50"
                                  title="Copy note"
                                  onClick={() => copyToClipboard(note, 'تم نسخ الملاحظة')}
                                >
                                  <Copy size={13} className="text-slate-600" />
                                </button>
                              </div>
                              <div className="text-xs text-slate-700 bg-slate-50 border border-slate-100 rounded-xl p-2 whitespace-pre-wrap break-words line-clamp-3">
                                {note}
                              </div>
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>

                        <td className="px-4 py-3 font-bold whitespace-nowrap">{money(Number(order.total || 0))}</td>

                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center justify-center gap-2">
                            <button
                              disabled={isProcessingThis}
                              onClick={() => openOrderDetails(order)}
                              className="px-3 py-1.5 bg-slate-50 text-slate-700 rounded-xl text-xs font-bold hover:bg-slate-100 border border-slate-200"
                            >
                              تفاصيل
                            </button>
                            
                            {st === 'new' && (
                              <button
                                disabled={isProcessingThis}
                                onClick={() => handleUpdateOrderStatus(order.id, 'processing')}
                                className="px-3 py-1.5 bg-emerald-50 text-emerald-700 rounded-xl text-xs font-bold hover:bg-emerald-100 border border-emerald-100"
                              >
                                بدء التجهيز
                              </button>
                            )}
                            
                            {st === 'processing' && (
                              <button
                                disabled={isProcessingThis}
                                onClick={() => handleUpdateOrderStatus(order.id, 'shipped')}
                                className="px-3 py-1.5 bg-blue-50 text-blue-700 rounded-xl text-xs font-bold hover:bg-blue-100 border border-blue-100"
                              >
                                شحن
                              </button>
                            )}
                            
                            {st === 'shipped' && (
                              <button
                                disabled={isProcessingThis}
                                onClick={() => handleUpdateOrderStatus(order.id, 'delivered')}
                                className="px-3 py-1.5 bg-green-50 text-green-700 rounded-xl text-xs font-bold hover:bg-green-100 border border-green-100"
                              >
                                تسليم
                              </button>
                            )}

                            {/* زر الحذف الجديد */}
                            <button
                              disabled={isProcessingThis}
                              onClick={() => handleDeleteOrder(order.id)}
                              className="p-1.5 text-red-500 hover:bg-red-50 hover:text-red-700 rounded-lg transition-colors border border-transparent hover:border-red-100"
                              title="حذف الطلب"
                            >
                              <Trash2 size={16} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {orders.length === 0 && !ordersLoading && <div className="text-center py-10 text-slate-500">{orderSearch ? 'لا توجد طلبات مطابقة.' : 'لا توجد طلبات بعد.'}</div>}
              {!orderSearch && olderExist && orderWindow < MAX_WINDOW && (
                <div className="flex justify-center pt-4">
                  <button type="button" data-testid="orders-load-older" onClick={() => setOrderWindow((n) => Math.min(MAX_WINDOW, n + OLDER_PAGE))} className="px-4 py-2 rounded-lg border border-slate-200 text-sm font-bold">
                    تحميل طلبات أقدم
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* SETTINGS */}
        {activeTab === 'settings' && (
          <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-100 animate-in fade-in max-w-2xl mx-auto">
            <div className="flex items-center gap-4 mb-6">
              <div className="w-12 h-12 bg-secondary-light/20 text-secondary-DEFAULT rounded-full flex items-center justify-center">
                <Database size={24} />
              </div>
              <div>
                <h3 className="font-bold text-lg">{t('databaseSettings')}</h3>
                <p className={`text-sm ${firebaseReady ? 'text-green-600' : 'text-slate-500'}`}>{firebaseReady ? t('firebaseConnected') : t('firebaseNotConnected')}</p>
              </div>
            </div>

            {!firebaseReady ? (
              <div className="space-y-4">
                <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 text-sm text-blue-800">{t('databaseDesc')}</div>
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-2">Firebase Configuration JSON</label>
                  <textarea
                    value={firebaseConfigInput}
                    onChange={(e) => setFirebaseConfigInput(e.target.value)}
                    placeholder={t('pasteConfigPlaceholder')}
                    rows={8}
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 font-mono text-xs focus:ring-2 focus:ring-secondary-DEFAULT outline-none"
                  />
                </div>
                <Button onClick={handleConnectFirebase} className="w-full">
                  {t('connectFirebase')}
                </Button>
              </div>
            ) : (
              <div className="text-center py-8">
                <div className="w-20 h-20 bg-green-100 text-green-600 rounded-full flex items-center justify-center mx-auto mb-4 animate-bounce">
                  <Cloud size={40} />
                </div>
                <h3 className="text-xl font-bold text-slate-900 mb-2">{t('firebaseConnected')}</h3>
                <p className="text-slate-500 mb-8">All your data (products, orders, users) is now syncing with Firestore.</p>
                <Button
                  variant="outline"
                  onClick={() => {
                    removeFirebaseConfig();
                    showToast(t('disconnected') ?? 'Disconnected', 'success');
                    window.location.reload();
                  }}
                  className="border-red-200 text-red-500 hover:bg-red-50"
                >
                  {t('disconnectFirebase')}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 🚀 Order Details Modal */}
      {orderDetailsModal.open && selectedOrder && (
        <div className="fixed inset-0 z-[79] flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm" onClick={closeOrderDetails} />
          <div className="relative z-[80] w-full max-w-5xl bg-white rounded-3xl border border-slate-100 shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="p-5 border-b border-slate-100 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm text-slate-500">تفاصيل الطلب</p>
                <p className="font-bold text-slate-900 break-all">{safeText(selectedOrder?.id)}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className={`px-2 py-1 rounded-full text-xs font-bold uppercase ${statusBadge(selectedOrder?.status)}`}>
                    {t(selectedOrder?.status ?? '') ?? safeText(selectedOrder?.status) ?? '—'}
                  </span>
                  <span className="text-xs text-slate-500">
                    أُنشئ: {formatDateTime(selectedOrder?.createdAt || selectedOrder?.date)}
                  </span>
                </div>
              </div>
              <button type="button" className="p-2 rounded-xl border border-slate-200 hover:bg-slate-50" onClick={closeOrderDetails} aria-label="Close">
                <X size={18} />
              </button>
            </div>

            <div className="p-5 overflow-y-auto bg-slate-50">
              <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
                <div className="xl:col-span-2 space-y-5">
                  <div className="bg-white rounded-2xl border border-slate-100 p-4">
                    <h4 className="font-bold text-slate-900 mb-4">المنتجات المطلوبة</h4>
                    {(selectedOrder as any)?.wheelPrize && (
                      <div className="mb-3 rounded-2xl border border-gold-200 bg-gold-50 p-3 text-sm font-bold text-ink-900" data-testid="admin-prize-detail">
                        🎡 جائزة الدولاب: {safeText((selectedOrder as any).wheelPrize.label)}
                        {(selectedOrder as any).wheelPrize.type === 'discount' && ` — خصم ${Number((selectedOrder as any).wheelPrize.discountJod) || 0} د.أ محسوب في الإجمالي`}
                        {(selectedOrder as any).wheelPrize.type === 'free_delivery' && ` — أُعفي التوصيل ${Number((selectedOrder as any).wheelPrize.shippingWaivedJod) || 0} د.أ (محسوب في الإجمالي)`}
                        {(selectedOrder as any).wheelPrize.type === 'gift' && ' — هدية مجانية: غلّفها مع الطلب ولا تُحصّل قيمتها'}
                      </div>
                    )}
                    <div className="space-y-3">
                      {(selectedOrder?.items || []).map((item: any, idx: number) => (
                        <div key={`${item?.productId || item?.id || idx}${item?.gift ? '-gift' : ''}`} data-testid={item?.gift ? 'admin-gift-item' : undefined} className={`flex gap-3 p-3 rounded-2xl border shadow-sm ${item?.gift ? 'border-amber-300 bg-amber-50' : 'border-slate-100 bg-slate-50'}`}>
                          <LazyImage
                            src={safeText(item?.selectedVariant?.image || item?.image)}
                            alt={safeText(item?.name) || `item-${idx + 1}`}
                            className="w-16 h-16 rounded-xl object-cover bg-white"
                            containerClassName="w-16 h-16 rounded-xl shrink-0"
                          />

                          <div className="flex-1 min-w-0">
                            {item?.gift && (
                              <span className="inline-block mb-1 rounded-full bg-amber-200 px-2 py-0.5 text-[11px] font-black text-amber-900">🎁 هدية عجلة الجوائز — مجانية، لا تُحصَّل قيمتها، تُغلَّف مع الطلب</span>
                            )}
                            <p className="font-bold text-slate-900 break-words leading-snug">{safeText(item?.name) || '—'}</p>
                            <p className="text-[10px] text-slate-400 mt-1">Product ID: {safeText(item?.productId) || '—'}</p>

                            {item?.selectedVariant && (
                              <div className="mt-2 flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-2.5 py-1 w-fit shadow-sm">
                                {item.selectedVariant.type === 'color' && item.selectedVariant.colorCode && (
                                  <span
                                    className="w-3.5 h-3.5 rounded-full border border-black/10 shadow-inner block shrink-0"
                                    style={{
                                      background: item.selectedVariant.colorCode2
                                        ? `linear-gradient(135deg, ${item.selectedVariant.colorCode} 50%, ${item.selectedVariant.colorCode2} 50%)`
                                        : item.selectedVariant.colorCode
                                    }}
                                  />
                                )}
                                <span className="text-[11px] font-bold text-slate-700">
                                  {item.selectedVariant.label || 'لون مخصص'}
                                </span>
                              </div>
                            )}

                            <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-600 bg-white p-2 rounded-xl border border-slate-100 w-fit">
                              <span>الكمية: <span className="font-black text-slate-900">{Number(item?.quantity || 0)}</span></span>
                              <span className="w-px h-4 bg-slate-200" />
                              <span>السعر: <span className="font-black text-sky-600">{money(Number(item?.price || 0))}</span></span>
                            </div>
                          </div>
                        </div>
                      ))}
                      {(!selectedOrder?.items || selectedOrder.items.length === 0) && (
                        <div className="text-sm text-slate-500">لا توجد عناصر داخل هذا الطلب.</div>
                      )}
                    </div>
                  </div>

                  <div className="bg-white rounded-2xl border border-slate-100 p-4">
                    <h4 className="font-bold text-slate-900 mb-4">بيانات العميل والتوصيل</h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                      <div>
                        <p className="text-slate-500 mb-1">الاسم</p>
                        <p className="font-bold text-slate-900 break-words">{safeText(selectedOrder?.address?.fullName) || '—'}</p>
                      </div>
                      <div>
                        <p className="text-slate-500 mb-1">الهاتف</p>
                        <div className="flex items-center gap-2">
                          <p className="font-bold text-slate-900 break-all">{safeText(selectedOrder?.address?.phone) || '—'}</p>
                          {safeText(selectedOrder?.address?.phone) && (
                            <button type="button" className="p-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50" onClick={() => copyToClipboard(safeText(selectedOrder?.address?.phone), 'تم نسخ رقم الهاتف')}>
                              <Copy size={13} className="text-slate-600" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="md:col-span-2">
                        <p className="text-slate-500 mb-1">البريد الإلكتروني</p>
                        <div className="flex items-center gap-2">
                          <p className="font-bold text-slate-900 break-all">{safeText(selectedOrder?.customerEmail) || '—'}</p>
                          {safeText(selectedOrder?.customerEmail) && (
                            <button type="button" className="p-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50" onClick={() => copyToClipboard(safeText(selectedOrder?.customerEmail), 'تم نسخ البريد الإلكتروني')}>
                              <Copy size={13} className="text-slate-600" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div>
                        <p className="text-slate-500 mb-1">المحافظة / المدينة</p>
                        <p className="font-bold text-slate-900">{safeText(selectedOrder?.address?.city) || '—'}</p>
                      </div>
                      <div>
                        <p className="text-slate-500 mb-1">طريقة الشحن</p>
                        <p className="font-bold text-slate-900">{safeText(selectedOrder?.shippingMethod) || '—'}</p>
                      </div>
                      <div className="md:col-span-2">
                        <p className="text-slate-500 mb-1">العنوان الكامل</p>
                        <p className="font-bold text-slate-900 break-words">{safeText(selectedOrder?.address?.street) || '—'}</p>
                      </div>
                    </div>
                  </div>

                  {safeText(selectedOrder?.note) && (
                    <div className="bg-white rounded-2xl border border-slate-100 p-4">
                      <h4 className="font-bold text-slate-900 mb-3">ملاحظة الطلب</h4>
                      <div className="flex items-start gap-2">
                        <div className="flex-1 text-sm text-slate-700 whitespace-pre-wrap break-words bg-slate-50 border border-slate-100 rounded-2xl p-3">
                          {safeText(selectedOrder?.note)}
                        </div>
                        <button type="button" className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50" onClick={() => copyToClipboard(safeText(selectedOrder?.note), 'تم نسخ الملاحظة')}>
                          <Copy size={14} className="text-slate-600" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-5">
                  <div className="bg-white rounded-2xl border border-slate-100 p-4">
                    <h4 className="font-bold text-slate-900 mb-4">ملخص مالي</h4>
                    <div className="space-y-2 text-sm">
                      <div className="flex justify-between gap-3">
                        <span className="text-slate-500">المجموع الفرعي</span>
                        <span className="font-bold text-slate-900">{money(Number(selectedOrder?.subtotal || 0))}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-slate-500">الخصم</span>
                        <span className="font-bold text-green-700">-{money(Number(selectedOrder?.discountAmount || 0))}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-slate-500">الشحن</span>
                        <span className="font-bold text-slate-900">{money(Number(selectedOrder?.shippingCost || 0))}</span>
                      </div>
                      <div className="flex justify-between gap-3 pt-2 mt-2 border-t border-slate-100">
                        <span className="text-slate-700 font-bold">الإجمالي</span>
                        <span className="font-extrabold text-slate-900">{money(Number(selectedOrder?.total || 0))}</span>
                      </div>
                    </div>
                  </div>

                  <div className="bg-white rounded-2xl border border-slate-100 p-4">
                    <h4 className="font-bold text-slate-900 mb-4">الدفع</h4>
                    <div className="space-y-3 text-sm">
                      <div>
                        <p className="text-slate-500 mb-1">طريقة الدفع</p>
                        <p className="font-bold text-slate-900">{paymentLabel(selectedOrder?.paymentMethod)}</p>
                      </div>
                      {selectedOrderCliqRef && (
                        <div>
                          <p className="text-slate-500 mb-1">مرجع CliQ</p>
                          <div className="flex items-center gap-2">
                            <p className="font-bold text-slate-900 break-all">{selectedOrderCliqRef}</p>
                            <button type="button" className="p-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50" onClick={() => copyToClipboard(selectedOrderCliqRef, 'تم نسخ مرجع CliQ')}>
                              <Copy size={13} className="text-slate-600" />
                            </button>
                          </div>
                        </div>
                      )}
                      {selectedOrderReceipt && (
                        <div className="pt-2">
                          <button type="button" className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-sm font-bold text-slate-700" onClick={() => setReceiptModal({ open: true, orderId: selectedOrder?.id, url: selectedOrderReceipt })}>
                            <ImageIcon size={16} /> معاينة إيصال CliQ
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {selectedOrderStatus === 'delivered' && (
              <div className="px-5 pb-4">
                <AdminReviewLink key={safeText(selectedOrder?.id)} orderId={safeText(selectedOrder?.id)} phone={safeText(selectedOrder?.address?.phone)} fullName={safeText(selectedOrder?.address?.fullName)} eligible={looksVerifiedOrder(selectedOrder)} />
              </div>
            )}
            <div className="p-5 border-t border-slate-100 bg-white rounded-b-3xl">
              <div className="flex flex-wrap items-center gap-2">
                {selectedOrderStatus === 'new' && (
                  <Button disabled={processingOrderId === selectedOrder.id} onClick={() => handleUpdateOrderStatus(selectedOrder.id, 'processing')}>بدء التجهيز</Button>
                )}
                {selectedOrderStatus === 'processing' && (
                  <Button disabled={processingOrderId === selectedOrder.id} onClick={() => handleUpdateOrderStatus(selectedOrder.id, 'shipped')}>قيد الشحن</Button>
                )}
                {selectedOrderStatus === 'shipped' && (
                  <Button disabled={processingOrderId === selectedOrder.id} onClick={() => handleUpdateOrderStatus(selectedOrder.id, 'delivered')}>تم التسليم</Button>
                )}
                {canCancel(selectedOrder) && (
                  <Button disabled={processingOrderId === selectedOrder.id} variant="outline" onClick={() => handleUpdateOrderStatus(selectedOrder.id, 'cancelled')} className="border-red-200 text-red-600 hover:bg-red-50">
                    {selectedOrderStatus === 'delivered' ? 'إلغاء الطلب (إرجاع المنتجات)' : 'إلغاء الطلب'}
                  </Button>
                )}
                {inventoryState(selectedOrder) && (
                  <span data-testid="order-inventory-state" className="text-xs font-bold text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5">
                    المخزون: {inventoryLabelAr(selectedOrder)}
                  </span>
                )}
                
                {/* زر حذف الطلب من داخل التفاصيل */}
                <Button 
                  disabled={processingOrderId === selectedOrder.id} 
                  variant="outline" 
                  onClick={() => handleDeleteOrder(selectedOrder.id)} 
                  className="border-red-500 text-red-600 hover:bg-red-50 hover:text-red-700"
                >
                  <Trash2 size={16} className="ml-2 rtl:ml-2 rtl:mr-0 ltr:ml-0 ltr:mr-2" /> حذف نهائي
                </Button>

                <Button variant="outline" onClick={closeOrderDetails} className="mr-auto rtl:mr-auto rtl:ml-0 ltr:ml-auto ltr:mr-0">إغلاق</Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ✅ Receipt Modal */}
      {receiptModal.open && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm" onClick={() => setReceiptModal({ open: false })} />
          <div className="relative z-[81] w-full max-w-2xl bg-white rounded-3xl border border-slate-100 shadow-2xl overflow-hidden">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <div className="min-w-0">
                <p className="text-sm text-slate-500">إيصال CliQ</p>
                <p className="font-bold text-slate-900 break-all">{safeText(receiptModal.orderId)}</p>
              </div>
              <button type="button" className="p-2 rounded-xl border border-slate-200 hover:bg-slate-50" onClick={() => setReceiptModal({ open: false })} aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div className="p-5 bg-slate-50">
              {receiptModal.url ? (
                <img src={receiptModal.url} alt="CliQ receipt" className="w-full max-h-[70vh] object-contain rounded-2xl bg-white border border-slate-100" />
              ) : (
                <div className="text-center text-slate-500 py-10">لا يوجد صورة إيصال.</div>
              )}
              <div className="mt-4 flex flex-col sm:flex-row gap-3">
                <Button variant="outline" className="w-full" onClick={() => copyToClipboard(receiptModal.url || '', 'تم نسخ رابط الإيصال')}>
                  <Copy size={16} className="ml-2 rtl:ml-2 rtl:mr-0 ltr:ml-0 ltr:mr-2" /> نسخ رابط الإيصال
                </Button>
                <Button className="w-full" onClick={() => setReceiptModal({ open: false })}>إغلاق</Button>
              </div>
            </div>
          </div>
        </div>
      )}

      <EditProductModal isOpen={isEditModalOpen} onClose={() => setIsEditModalOpen(false)} product={editingProduct} onSave={handleSaveProduct} />
    </div>
  );
};

export default AdminDashboard;