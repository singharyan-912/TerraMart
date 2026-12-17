import React, { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
    database,
    functions,
    httpsCallable,
    ref,
    push,
    set,
    update,
    query,
    orderByChild,
    equalTo,
    onValue,
} from '../firebase/config';
import {
    isCallableEndpointUnavailable,
    formatCallableFailureMessage,
} from '../utils/callableAvailability';
import { useAuth } from '../context/AuthContext';
import VendorNavbar from '../component/VendorNavbar';
import LoadingSpinner from '../component/LoadingSpinner';
import {
    computeAvailableStock,
    filterAndSortReviews,
    getAllowedOrderTransitions,
    isTerminalOrderStatus,
    paginateItems,
    parseEntityTimestamp,
} from '../utils/adminHelpers';
import {
    computeVendorAnalytics,
    filterVendorOrders,
    filterVendorProducts,
    normalizeAndScopeVendorReviews,
    resolveVendorImage,
    validateProductImageUrl,
} from '../utils/vendorHelpers';
import '../assets/css/vendor.css';

const CATEGORIES = [
    'Solar Energy',
    'Wind Power',
    'Energy Storage',
    'Eco Appliances',
    'Home Goods',
    'Electronics',
    'Personal Care',
];

const TABLE_PAGE_SIZE = 10;
const REVIEW_PAGE_SIZE = 8;

const DEFAULT_ADD_PRODUCT_FORM = {
    name: '',
    price: '',
    category: 'Solar Energy',
    stock: '',
    ecoRating: '8',
    image: '',
    description: '',
};

const DEFAULT_REVIEW_FILTERS = { search: '', rating: 'all', sortBy: 'newest' };

const StarRating = ({ rating = 0, max = 5, hasRating = true, showNumeric = false }) => {
    if (!hasRating || rating === null || rating === undefined) {
        return <span className="review-rating review-rating--unrated">No rating</span>;
    }
    const clamped = Math.min(Math.max(Number(rating) || 0, 0), max);
    const r = Math.round(clamped);
    return (
        <span className="review-rating" aria-label={`${clamped.toFixed(1)} out of ${max} stars`}>
            <span aria-hidden="true">{'★'.repeat(r)}{'☆'.repeat(max - r)}</span>
            {showNumeric && <span className="review-rating-value">{clamped.toFixed(1)}</span>}
        </span>
    );
};

const EmptyState = ({ icon, message }) => (
    <div className="empty-state">
        <i className={`fas fa-${icon}`} aria-hidden="true"></i>
        <p>{message}</p>
    </div>
);

const PaginationBar = ({ pagination, onPageChange, itemLabel = 'records' }) => {
    if (!pagination || pagination.totalItems === 0) return null;
    const { page, totalPages, totalItems, startIndex, endIndex } = pagination;
    return (
        <div className="vendor-pagination-bar">
            <span>
                Showing <strong>{startIndex + 1}–{endIndex}</strong> of <strong>{totalItems}</strong> {itemLabel}
            </span>
            <div className="vendor-pagination-controls">
                <span>Page {page} of {totalPages}</span>
                <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={page <= 1}
                    onClick={() => onPageChange(page - 1)}
                >
                    Previous
                </button>
                <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={page >= totalPages}
                    onClick={() => onPageChange(page + 1)}
                >
                    Next
                </button>
            </div>
        </div>
    );
};

const VendorDashboard = () => {
    const { currentUser, userProfile, vendorProfile, vendorStatus, logout } = useAuth();
    const location = useLocation();
    const navigate = useNavigate();

    const [products, setProducts] = useState([]);
    const [orders, setOrders] = useState([]);
    const [rawReviews, setRawReviews] = useState({});
    const [reviewsLoading, setReviewsLoading] = useState(true);
    const [reviewsError, setReviewsError] = useState('');
    const [loading, setLoading] = useState(true);
    const [logoURL, setLogoURL] = useState(null);
    const [isSidebarOpen, setIsSidebarOpen] = useState(false);

    // Search, filter & pagination states
    const [productSearch, setProductSearch] = useState('');
    const [productCategoryFilter, setProductCategoryFilter] = useState('All');
    const [productStatusFilter, setProductStatusFilter] = useState('all');
    const [productPage, setProductPage] = useState(1);

    const [orderSearch, setOrderSearch] = useState('');
    const [orderStatusFilter, setOrderStatusFilter] = useState('all');
    const [paymentStatusFilter, setPaymentStatusFilter] = useState('all');
    const [orderPage, setOrderPage] = useState(1);

    const [reviewFilters, setReviewFilters] = useState(DEFAULT_REVIEW_FILTERS);
    const [reviewPage, setReviewPage] = useState(1);

    // Image fallback tracking
    const [failedImages, setFailedImages] = useState({});

    // Add Product controlled form & live preview state
    const [addForm, setAddForm] = useState(DEFAULT_ADD_PRODUCT_FORM);
    const [addPreviewFailed, setAddPreviewFailed] = useState(false);
    const [submittingProduct, setSubmittingProduct] = useState(false);
    const [formToast, setFormToast] = useState('');

    // Store profile settings with dirty-state protection
    const [savedStoreForm, setSavedStoreForm] = useState({
        storeName: '',
        phone: '',
        category: 'Solar Energy',
        businessAddress: '',
        description: '',
    });
    const [storeForm, setStoreForm] = useState({
        storeName: '',
        phone: '',
        category: 'Solar Energy',
        businessAddress: '',
        description: '',
    });
    const [settingsExternalUpdate, setSettingsExternalUpdate] = useState(false);
    const [settingsToast, setSettingsToast] = useState('');
    const [savingSettings, setSavingSettings] = useState(false);
    const settingsHydratedRef = useRef(false);
    const settingsDirtyRef = useRef(false);

    // Chart Refs
    const salesChartRef = useRef(null);
    const topProductsChartRef = useRef(null);
    const salesChartInstance = useRef(null);
    const topProductsChartInstance = useRef(null);

    // Modals & Confirmation Dialog State
    const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
    const [previewProduct, setPreviewProduct] = useState(null);
    const [isEditProductModalOpen, setIsEditProductModalOpen] = useState(false);
    const [editingProduct, setEditingProduct] = useState(null);
    const [editPreviewFailed, setEditPreviewFailed] = useState(false);
    const [savingProductEdit, setSavingProductEdit] = useState(false);
    const [busyProductId, setBusyProductId] = useState(null);

    const [selectedOrder, setSelectedOrder] = useState(null);
    const [isStatusDialogOpen, setIsStatusDialogOpen] = useState(false);
    const [updatingOrder, setUpdatingOrder] = useState(null);
    const [newStatus, setNewStatus] = useState('');
    const [savingOrderStatus, setSavingOrderStatus] = useState(false);

    const [isNewOrderModalOpen, setIsNewOrderModalOpen] = useState(false);
    const [creatingManualOrder, setCreatingManualOrder] = useState(false);
    const manualOrderIdemRef = useRef('');
    const [newOrderForm, setNewOrderForm] = useState({
        customerName: '',
        productId: '',
        quantity: 1,
        status: 'Pending',
    });

    const [confirmDialog, setConfirmDialog] = useState(null); // { title, message, confirmLabel, tone, onConfirm }
    const [confirmBusy, setConfirmBusy] = useState(false);
    const [actionFeedback, setActionFeedback] = useState('');
    const feedbackTimerRef = useRef(null);

    const showBannerFeedback = useCallback((msg) => {
        setActionFeedback(msg);
        if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = setTimeout(() => {
            setActionFeedback('');
            feedbackTimerRef.current = null;
        }, 4200);
    }, []);

    useEffect(() => {
        return () => {
            if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
            if (salesChartInstance.current) salesChartInstance.current.destroy();
            if (topProductsChartInstance.current) topProductsChartInstance.current.destroy();
        };
    }, []);

    const isSettingsDirty = useMemo(() => (
        storeForm.storeName !== savedStoreForm.storeName ||
        storeForm.phone !== savedStoreForm.phone ||
        storeForm.category !== savedStoreForm.category ||
        storeForm.businessAddress !== savedStoreForm.businessAddress ||
        storeForm.description !== savedStoreForm.description
    ), [storeForm, savedStoreForm]);

    useEffect(() => {
        settingsDirtyRef.current = isSettingsDirty;
    }, [isSettingsDirty]);

    // Sync store profile safely without overwriting unsaved edits
    useEffect(() => {
        if (!vendorProfile) return;
        const nextSaved = {
            storeName: vendorProfile.storeName || vendorProfile.businessName || '',
            phone: vendorProfile.phone || '',
            category: vendorProfile.category || 'Solar Energy',
            businessAddress: vendorProfile.businessAddress || '',
            description: vendorProfile.description || '',
        };
        setSavedStoreForm(nextSaved);
        if (!settingsHydratedRef.current || !settingsDirtyRef.current) {
            setStoreForm(nextSaved);
            setSettingsExternalUpdate(false);
            settingsHydratedRef.current = true;
        } else {
            setSettingsExternalUpdate(true);
        }
    }, [vendorProfile]);

    // URL Section Resolver
    const currentPath = location.pathname;
    const view = currentPath.includes('products')
        ? 'products'
        : currentPath.includes('add-product')
            ? 'add-product'
            : currentPath.includes('orders')
                ? 'orders'
                : currentPath.includes('analytics')
                    ? 'analytics'
                    : currentPath.includes('reviews')
                        ? 'reviews'
                        : currentPath.includes('settings')
                            ? 'settings'
                            : 'overview';

    // Escape key dismissal for open modals or mobile drawer
    useEffect(() => {
        const hasOverlay = Boolean(
            confirmDialog ||
            previewProduct ||
            selectedOrder ||
            isStatusDialogOpen ||
            isEditProductModalOpen ||
            isNewOrderModalOpen ||
            isProfileModalOpen ||
            isSidebarOpen
        );
        if (!hasOverlay) return;
        const onKeyDown = (e) => {
            if (e.key !== 'Escape') return;
            if (confirmDialog && !confirmBusy) return setConfirmDialog(null);
            if (isStatusDialogOpen && !savingOrderStatus) return setIsStatusDialogOpen(false);
            if (isEditProductModalOpen && !savingProductEdit) return setIsEditProductModalOpen(false);
            if (isNewOrderModalOpen && !creatingManualOrder) return setIsNewOrderModalOpen(false);
            if (selectedOrder) return setSelectedOrder(null);
            if (previewProduct) return setPreviewProduct(null);
            if (isProfileModalOpen) return setIsProfileModalOpen(false);
            if (isSidebarOpen) return setIsSidebarOpen(false);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [
        confirmBusy,
        confirmDialog,
        creatingManualOrder,
        isEditProductModalOpen,
        isNewOrderModalOpen,
        isProfileModalOpen,
        isSidebarOpen,
        isStatusDialogOpen,
        previewProduct,
        savingOrderStatus,
        savingProductEdit,
        selectedOrder,
    ]);

    // Strict UID-scoped RTDB listeners (matching RTDB Security Rules)
    useEffect(() => {
        if (!currentUser?.uid) {
            setProducts([]);
            setOrders([]);
            setRawReviews({});
            setLogoURL(null);
            setLoading(false);
            setReviewsLoading(false);
            return;
        }

        setLoading(true);
        setReviewsLoading(true);
        setReviewsError('');

        const myProductsQuery = query(
            ref(database, 'products'),
            orderByChild('userId'),
            equalTo(currentUser.uid)
        );
        const myOrdersQuery = query(
            ref(database, 'orders'),
            orderByChild('vendorId'),
            equalTo(currentUser.uid)
        );
        const settingsLogoRef = ref(database, 'settings/dashboardLogo');
        const reviewsRef = ref(database, 'reviews');

        const unsubscribeLogo = onValue(
            settingsLogoRef,
            (snapshot) => {
                const val = snapshot.exists() ? snapshot.val() : null;
                setLogoURL(typeof val === 'string' && val.trim() ? val.trim() : null);
            },
            () => setLogoURL(null)
        );

        const unsubscribeProducts = onValue(
            myProductsQuery,
            (snapshot) => {
                if (snapshot.exists()) {
                    const data = snapshot.val();
                    const productList = Object.keys(data)
                        .map((key) => ({ id: key, ...data[key] }))
                        .filter((p) => p.userId === currentUser.uid && !p.archivedByVendor && !p.archivedOwnerDeleted);
                    setProducts(productList);
                } else {
                    setProducts([]);
                }
                setLoading(false);
            },
            (err) => {
                console.error('Vendor products query error:', err);
                setProducts([]);
                setLoading(false);
            }
        );

        const unsubscribeOrders = onValue(
            myOrdersQuery,
            (snapshot) => {
                if (snapshot.exists()) {
                    const data = snapshot.val();
                    const orderList = Object.keys(data)
                        .map((key) => ({ id: key, ...data[key] }))
                        .filter((o) => o.vendorId === currentUser.uid);
                    setOrders(orderList);
                } else {
                    setOrders([]);
                }
            },
            (err) => {
                console.error('Vendor orders query error:', err);
                setOrders([]);
            }
        );

        const unsubscribeReviews = onValue(
            reviewsRef,
            (snapshot) => {
                setRawReviews(snapshot.exists() ? (snapshot.val() || {}) : {});
                setReviewsLoading(false);
                setReviewsError('');
            },
            (err) => {
                console.error('Vendor reviews listener error:', err);
                setRawReviews({});
                setReviewsLoading(false);
                setReviewsError('Unable to load product reviews right now.');
            }
        );

        return () => {
            unsubscribeLogo();
            unsubscribeProducts();
            unsubscribeOrders();
            unsubscribeReviews();
        };
    }, [currentUser?.uid]);

    // Analytics & verified revenue calculation
    const stats = useMemo(
        () => computeVendorAnalytics(products, orders),
        [products, orders]
    );

    // Chart.js lifecycle: initialize/update on analytics view & destroy cleanly on view exit/unmount
    useEffect(() => {
        if (loading || view !== 'analytics' || !window.Chart) {
            if (salesChartInstance.current) {
                salesChartInstance.current.destroy();
                salesChartInstance.current = null;
            }
            if (topProductsChartInstance.current) {
                topProductsChartInstance.current.destroy();
                topProductsChartInstance.current = null;
            }
            return;
        }

        const ctxSales = salesChartRef.current?.getContext('2d');
        if (ctxSales && stats.revenueSeries.length > 0) {
            if (salesChartInstance.current) salesChartInstance.current.destroy();
            salesChartInstance.current = new window.Chart(ctxSales, {
                type: 'line',
                data: {
                    labels: stats.revenueSeries.map((pt) => pt.label),
                    datasets: [{
                        label: 'Verified Revenue ($)',
                        data: stats.revenueSeries.map((pt) => Number(pt.total.toFixed(2))),
                        borderColor: '#0CAF78',
                        backgroundColor: 'rgba(12, 175, 120, 0.14)',
                        fill: true,
                        tension: 0.3,
                        pointBackgroundColor: '#123D2C',
                        pointRadius: 4,
                    }],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: {
                        legend: { display: false },
                        tooltip: {
                            callbacks: {
                                label: (ctx) => `$${Number(ctx.parsed.y || 0).toFixed(2)}`,
                            },
                        },
                    },
                    scales: {
                        y: {
                            beginAtZero: true,
                            ticks: {
                                callback: (v) => `$${v}`,
                            },
                        },
                    },
                },
            });
        } else if (salesChartInstance.current) {
            salesChartInstance.current.destroy();
            salesChartInstance.current = null;
        }

        const ctxProducts = topProductsChartRef.current?.getContext('2d');
        if (ctxProducts && stats.topProductsSeries.length > 0) {
            if (topProductsChartInstance.current) topProductsChartInstance.current.destroy();
            topProductsChartInstance.current = new window.Chart(ctxProducts, {
                type: 'bar',
                data: {
                    labels: stats.topProductsSeries.map((p) =>
                        p.name.length > 26 ? `${p.name.slice(0, 24)}…` : p.name
                    ),
                    datasets: [{
                        label: 'Units Sold',
                        data: stats.topProductsSeries.map((p) => p.units),
                        backgroundColor: '#123D2C',
                        borderRadius: 6,
                    }],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    indexAxis: 'y',
                    plugins: {
                        legend: { display: false },
                    },
                    scales: {
                        x: {
                            beginAtZero: true,
                            ticks: { precision: 0 },
                        },
                    },
                },
            });
        } else if (topProductsChartInstance.current) {
            topProductsChartInstance.current.destroy();
            topProductsChartInstance.current = null;
        }
    }, [loading, stats, view]);

    // Derived sorted/filtered datasets
    const sortedOrders = useMemo(
        () => filterVendorOrders(orders),
        [orders]
    );

    const filteredProducts = useMemo(
        () => filterVendorProducts(products, {
            search: productSearch,
            category: productCategoryFilter,
            status: productStatusFilter,
        }),
        [products, productSearch, productCategoryFilter, productStatusFilter]
    );
    const pagedProducts = useMemo(
        () => paginateItems(filteredProducts, productPage, TABLE_PAGE_SIZE),
        [filteredProducts, productPage]
    );

    const filteredOrders = useMemo(
        () => filterVendorOrders(orders, {
            search: orderSearch,
            orderStatus: orderStatusFilter,
            paymentStatus: paymentStatusFilter,
        }),
        [orders, orderSearch, orderStatusFilter, paymentStatusFilter]
    );
    const pagedOrders = useMemo(
        () => paginateItems(filteredOrders, orderPage, TABLE_PAGE_SIZE),
        [filteredOrders, orderPage]
    );

    const vendorReviews = useMemo(
        () => normalizeAndScopeVendorReviews(rawReviews, products),
        [rawReviews, products]
    );
    const filteredReviews = useMemo(
        () => filterAndSortReviews(vendorReviews, reviewFilters),
        [vendorReviews, reviewFilters]
    );
    const pagedReviews = useMemo(
        () => paginateItems(filteredReviews, reviewPage, REVIEW_PAGE_SIZE),
        [filteredReviews, reviewPage]
    );

    const eligibleManualProducts = useMemo(
        () => products.filter((p) => p.status === 'approved' && computeAvailableStock(p) > 0),
        [products]
    );

    // ─── Action Handlers (strictly via Phase 1 Cloud Functions) ─────────────

    const handleConfirmDialogAction = useCallback(async () => {
        if (!confirmDialog?.onConfirm || confirmBusy) return;
        setConfirmBusy(true);
        try {
            await confirmDialog.onConfirm();
        } finally {
            setConfirmBusy(false);
            setConfirmDialog(null);
        }
    }, [confirmBusy, confirmDialog]);

    const handleEditProduct = (e, product) => {
        e.preventDefault();
        if (product.userId !== currentUser?.uid) {
            showBannerFeedback('❌ You can only edit your own store products.');
            return;
        }
        setEditPreviewFailed(false);
        setEditingProduct({
            ...product,
            productImage: resolveVendorImage(product) || '',
        });
        setIsEditProductModalOpen(true);
    };

    const saveEditedProduct = async (e) => {
        e.preventDefault();
        if (!editingProduct || editingProduct.userId !== currentUser?.uid) {
            showBannerFeedback('❌ Ownership validation failed.');
            return;
        }
        if (savingProductEdit) return;

        const priceNum = parseFloat(editingProduct.price);
        const stockNum = parseInt(editingProduct.stock, 10);
        if (!Number.isFinite(priceNum) || priceNum < 0 || !Number.isInteger(stockNum) || stockNum < 0) {
            showBannerFeedback('❌ Price and stock must be valid non-negative numbers.');
            return;
        }

        const imgCheck = validateProductImageUrl(editingProduct.productImage);
        if (!imgCheck.valid) {
            showBannerFeedback(`❌ ${imgCheck.error}`);
            return;
        }

        setSavingProductEdit(true);
        try {
            const upsertFn = httpsCallable(functions, 'vendorUpsertProduct');
            const res = await upsertFn({
                productId: editingProduct.id,
                productName: editingProduct.productName.trim(),
                category: editingProduct.category,
                price: priceNum,
                stock: stockNum,
                ecoRating: editingProduct.ecoRating || '8',
                productImage: imgCheck.normalized,
                description: editingProduct.description || '',
                resubmit: editingProduct.status === 'rejected',
            });
            setIsEditProductModalOpen(false);
            if (res?.data?.moderationRequired) {
                showBannerFeedback('✅ Product updated and submitted for admin review.');
            } else {
                showBannerFeedback('✅ Live product inventory updated successfully.');
            }
        } catch (err) {
            const unavailable = await isCallableEndpointUnavailable(err, functions, 'vendorUpsertProduct');
            const detail = formatCallableFailureMessage(err, unavailable, 'update this product', 'vendorUpsertProduct');
            showBannerFeedback(`❌ Error updating product: ${detail}`);
        } finally {
            setSavingProductEdit(false);
        }
    };

    const executeDeleteProduct = useCallback(async (product) => {
        if (!product?.id) return;
        setBusyProductId(product.id);
        try {
            const deleteFn = httpsCallable(functions, 'vendorDeleteProduct');
            const res = await deleteFn({ productId: product.id });
            if (res?.data?.archived) {
                showBannerFeedback('📦 Product archived (historical order records preserved) and removed from public marketplace.');
            } else {
                showBannerFeedback('🗑️ Product deleted from your catalog.');
            }
        } catch (err) {
            const unavailable = await isCallableEndpointUnavailable(err, functions, 'vendorDeleteProduct');
            showBannerFeedback('❌ ' + formatCallableFailureMessage(err, unavailable, 'delete or archive this product', 'vendorDeleteProduct'));
        } finally {
            setBusyProductId(null);
        }
    }, [showBannerFeedback]);

    const handleDeleteProduct = (product) => {
        if (product.userId !== currentUser?.uid) {
            showBannerFeedback('❌ You can only delete your own store products.');
            return;
        }
        if (busyProductId) return;
        setConfirmDialog({
            title: 'Delete or Archive Product',
            message: `Remove "${product.productName || 'this product'}"?\n\nIf historical orders reference it, the listing will be safely archived and unpublished from the marketplace instead of erased. Products with active customer checkout reservations cannot be deleted.`,
            confirmLabel: 'Confirm Remove',
            tone: 'danger',
            onConfirm: () => executeDeleteProduct(product),
        });
    };

    const handleAddProductSubmit = async (e) => {
        e.preventDefault();
        if (vendorStatus !== 'approved') {
            setFormToast('❌ Only approved vendors can submit products.');
            return;
        }
        if (submittingProduct) return;

        const priceVal = parseFloat(addForm.price);
        const stockVal = parseInt(addForm.stock, 10);
        if (!addForm.name.trim()) {
            setFormToast('❌ Product name is required.');
            return;
        }
        if (!Number.isFinite(priceVal) || priceVal < 0 || !Number.isInteger(stockVal) || stockVal < 0) {
            setFormToast('❌ Price and stock must be valid non-negative numbers.');
            return;
        }

        const imgCheck = validateProductImageUrl(addForm.image);
        if (!imgCheck.valid) {
            setFormToast(`❌ ${imgCheck.error}`);
            return;
        }

        setSubmittingProduct(true);
        setFormToast('');
        const ecoStr = String(Math.min(Math.max(Math.round(Number(addForm.ecoRating || 8)), 1), 10));
        const normalizedPrice = Number(priceVal.toFixed(2));
        const payload = {
            productName: addForm.name.trim(),
            price: normalizedPrice,
            category: addForm.category || 'Solar Energy',
            stock: stockVal,
            ecoRating: ecoStr,
            productImage: imgCheck.normalized,
            description: addForm.description.trim(),
        };

        try {
            const upsertFn = httpsCallable(functions, 'vendorUpsertProduct');
            await upsertFn(payload);
            setFormToast('✅ Product submitted! It will appear on the public marketplace once approved by Admin.');
            setAddForm(DEFAULT_ADD_PRODUCT_FORM);
            setAddPreviewFailed(false);
            showBannerFeedback('✅ New product submitted for admin approval.');
        } catch (err) {
            const unavailable = await isCallableEndpointUnavailable(err, functions, 'vendorUpsertProduct');
            if (unavailable) {
                try {
                    const nowIso = new Date().toISOString();
                    const newRef = push(ref(database, 'products'));
                    await set(newRef, {
                        ...payload,
                        imageURL: payload.productImage,
                        userId: currentUser.uid,
                        vendorName:
                            vendorProfile?.storeName ||
                            vendorProfile?.businessName ||
                            userProfile?.name ||
                            'Verified Vendor',
                        status: 'pending',
                        createdAt: nowIso,
                        updatedAt: nowIso,
                    });
                    setFormToast('✅ Product submitted! It will appear on the public marketplace once approved by Admin.');
                    setAddForm(DEFAULT_ADD_PRODUCT_FORM);
                    setAddPreviewFailed(false);
                    showBannerFeedback('✅ New product submitted for admin approval.');
                    return;
                } catch (dbErr) {
                    setFormToast('❌ Error: ' + (dbErr?.message || 'Permission denied while creating product.'));
                    return;
                }
            }
            setFormToast('❌ Error: ' + (err?.message || 'Unable to submit product.'));
        } finally {
            setSubmittingProduct(false);
        }
    };

    const handleOpenStatusDialog = (order) => {
        if (order.vendorId !== currentUser?.uid) return;
        const curr = order.orderStatus || order.status || 'Pending';
        setUpdatingOrder(order);
        setNewStatus(curr);
        setIsStatusDialogOpen(true);
    };

    const executeOrderStatusUpdate = useCallback(async (orderId, targetStatus) => {
        setSavingOrderStatus(true);
        try {
            const updateOrderFn = httpsCallable(functions, 'vendorUpdateOrderStatus');
            const res = await updateOrderFn({
                orderId,
                nextStatus: targetStatus,
            });
            setIsStatusDialogOpen(false);
            setSelectedOrder(null);
            if (targetStatus === 'Cancelled') {
                const released = res?.data?.reservationsReleasedCount || 0;
                const restored = res?.data?.inventoryRestoredCount || 0;
                const refundNote = res?.data?.refundStatus === 'pending_manual_refund'
                    ? ' Manual refund pending.'
                    : '';
                showBannerFeedback(`✅ Order cancelled (${released} reservation(s) released, ${restored} stock entry restored).${refundNote}`);
            } else {
                showBannerFeedback(`✅ Order updated to ${targetStatus}.`);
            }
        } catch (err) {
            const unavailable = await isCallableEndpointUnavailable(err, functions, 'vendorUpdateOrderStatus');
            showBannerFeedback('❌ ' + formatCallableFailureMessage(err, unavailable, 'update order status', 'vendorUpdateOrderStatus'));
        } finally {
            setSavingOrderStatus(false);
        }
    }, [showBannerFeedback]);

    const handleSaveOrderStatus = () => {
        if (!updatingOrder || updatingOrder.vendorId !== currentUser?.uid || savingOrderStatus) return;
        const curr = updatingOrder.orderStatus || updatingOrder.status || 'Pending';
        const allowed = getAllowedOrderTransitions(curr);
        if (!allowed.includes(newStatus)) {
            showBannerFeedback(`❌ Invalid transition from ${curr} to ${newStatus}.`);
            return;
        }
        if (newStatus === curr) {
            setIsStatusDialogOpen(false);
            return;
        }
        if (newStatus === 'Cancelled') {
            const payStat = String(updatingOrder.paymentStatus || 'pending').toLowerCase();
            setConfirmDialog({
                title: 'Confirm Order Cancellation',
                message:
                    payStat === 'paid'
                        ? `Cancel paid order #${updatingOrder.id.slice(-8)}?\n\nDeducted inventory will be restored once and the order will be flagged "Manual Refund Pending". This action cannot be undone.`
                        : `Cancel order #${updatingOrder.id.slice(-8)}?\n\nAny active stock reservations will be released back to available stock. This action cannot be undone.`,
                confirmLabel: 'Confirm Cancellation',
                tone: 'danger',
                onConfirm: () => executeOrderStatusUpdate(updatingOrder.id, 'Cancelled'),
            });
            return;
        }
        executeOrderStatusUpdate(updatingOrder.id, newStatus);
    };

    const openManualOrderModal = () => {
        manualOrderIdemRef.current = `manual_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        setNewOrderForm({ customerName: '', productId: '', quantity: 1, status: 'Pending' });
        setIsNewOrderModalOpen(true);
    };

    const handleCreateOrder = async (e) => {
        e.preventDefault();
        if (creatingManualOrder) return;

        const chosenProduct = products.find((p) => p.id === newOrderForm.productId);
        const qty = parseInt(newOrderForm.quantity, 10);
        if (!chosenProduct || chosenProduct.status !== 'approved') {
            showBannerFeedback('❌ Please select an approved in-stock product.');
            return;
        }
        const avail = computeAvailableStock(chosenProduct);
        if (!Number.isInteger(qty) || qty < 1 || qty > avail) {
            showBannerFeedback(`❌ Quantity must be between 1 and ${avail} available unit(s).`);
            return;
        }

        setCreatingManualOrder(true);
        try {
            const createManualOrder = httpsCallable(functions, 'vendorCreateManualOrder');
            const res = await createManualOrder({
                customerName: newOrderForm.customerName.trim(),
                productId: chosenProduct.id,
                quantity: qty,
                status: newOrderForm.status,
                idempotencyKey: manualOrderIdemRef.current || undefined,
            });
            if (res?.data?.ok) {
                setIsNewOrderModalOpen(false);
                setNewOrderForm({ customerName: '', productId: '', quantity: 1, status: 'Pending' });
                showBannerFeedback('✅ Manual order recorded securely and stock updated.');
            }
        } catch (err) {
            const unavailable = await isCallableEndpointUnavailable(err, functions, 'vendorCreateManualOrder');
            showBannerFeedback('❌ ' + formatCallableFailureMessage(err, unavailable, 'create manual orders', 'vendorCreateManualOrder'));
        } finally {
            setCreatingManualOrder(false);
        }
    };

    const handleSaveStoreSettings = async (e) => {
        e.preventDefault();
        if (!currentUser?.uid || savingSettings) return;
        setSettingsToast('');

        if (!storeForm.storeName.trim()) {
            setSettingsToast('❌ Store name is required.');
            return;
        }
        if (storeForm.description.length > 1000) {
            setSettingsToast('❌ Store description cannot exceed 1000 characters.');
            return;
        }

        setSavingSettings(true);
        const committed = {
            storeName: storeForm.storeName.trim(),
            phone: storeForm.phone.trim(),
            category: storeForm.category,
            businessAddress: storeForm.businessAddress.trim(),
            description: storeForm.description.trim(),
        };
        try {
            const updateStoreFn = httpsCallable(functions, 'vendorUpdateStoreProfile');
            const res = await updateStoreFn(committed);
            setSavedStoreForm(committed);
            setStoreForm(committed);
            setSettingsExternalUpdate(false);

            const synced = res?.data?.syncedPublicProductsCount || 0;
            setSettingsToast(
                synced > 0
                    ? `✅ Store profile saved and synced across ${synced} live marketplace product(s).`
                    : '✅ Store profile saved successfully.'
            );
        } catch (err) {
            const unavailable = await isCallableEndpointUnavailable(err, functions, 'vendorUpdateStoreProfile');
            if (unavailable) {
                try {
                    await update(ref(database, `vendors/${currentUser.uid}`), {
                        ...committed,
                        updatedAt: new Date().toISOString(),
                    });
                    setSavedStoreForm(committed);
                    setStoreForm(committed);
                    setSettingsExternalUpdate(false);
                    setSettingsToast('✅ Store profile saved successfully.');
                    return;
                } catch (dbErr) {
                    setSettingsToast('❌ Failed to save store profile: ' + (dbErr?.message || 'Permission error.'));
                    return;
                }
            }
            setSettingsToast('❌ Failed to save store profile: ' + (err?.message || 'Permission or network error.'));
        } finally {
            setSavingSettings(false);
        }
    };

    const handleResetStoreSettings = () => {
        setStoreForm(savedStoreForm);
        setSettingsExternalUpdate(false);
        setSettingsToast('');
    };

    const renderThumb = (product, sizeClass = 'product-thumb') => {
        const imgSrc = resolveVendorImage(product);
        const imgKey = imgSrc ? `${product.id}:${imgSrc}` : '';
        const showImg = Boolean(imgSrc) && !failedImages[imgKey];
        if (showImg) {
            return (
                <img
                    className={sizeClass}
                    src={imgSrc}
                    alt={product.productName || product.name || 'Product'}
                    onError={() => setFailedImages((prev) => (prev[imgKey] ? prev : { ...prev, [imgKey]: true }))}
                />
            );
        }
        return (
            <div className="product-thumb-placeholder" aria-label="No product image">
                <i className="fas fa-image" aria-hidden="true"></i>
            </div>
        );
    };

    // ─── View Renderers ──────────────────────────────────────────────────────

    const renderOverview = () => {
        const lowStockProducts = products.filter((p) => computeAvailableStock(p) < 10);
        return (
            <div className="fade-up section-stack">
                <div className="vendor-stats-grid">
                    {[
                        {
                            to: '/vendor/products',
                            icon: 'box-open',
                            iconTone: 'mint',
                            label: 'Total Products',
                            value: stats.totalProducts,
                            tag: 'Catalog',
                            tagTone: 'good',
                        },
                        {
                            to: '/vendor/orders',
                            icon: 'clock',
                            iconTone: 'amber',
                            label: 'Pending Orders',
                            value: stats.pendingOrders,
                            tag: stats.pendingOrders > 0 ? 'Needs Action' : 'All Clear',
                            tagTone: stats.pendingOrders > 0 ? 'warn' : 'good',
                        },
                        {
                            to: '/vendor/products',
                            icon: 'exclamation-circle',
                            iconTone: 'danger',
                            label: 'Out of Stock',
                            value: stats.outOfStock,
                            tag: stats.outOfStock > 0 ? 'Restock Needed' : 'Healthy',
                            tagTone: stats.outOfStock > 0 ? 'danger' : 'good',
                        },
                        {
                            to: '/vendor/analytics',
                            icon: 'wallet',
                            iconTone: 'blue',
                            label: 'Store Revenue',
                            value: `$${stats.totalRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                            tag: 'Verified Paid',
                            tagTone: 'good',
                        },
                    ].map((card) => (
                        <button
                            key={card.label}
                            type="button"
                            className="vendor-stat-card"
                            onClick={() => navigate(card.to)}
                        >
                            <div className="stat-header">
                                <div className={`stat-icon stat-icon--${card.iconTone}`}>
                                    <i className={`fas fa-${card.icon}`} aria-hidden="true"></i>
                                </div>
                                <span className={`stat-tag stat-tag--${card.tagTone}`}>{card.tag}</span>
                            </div>
                            <div className="stat-body-row">
                                <div className="stat-body">
                                    <h3>{card.value}</h3>
                                    <p>{card.label}</p>
                                </div>
                                <i className="fas fa-arrow-right stat-link-arrow" aria-hidden="true"></i>
                            </div>
                        </button>
                    ))}
                </div>

                <div className="vendor-overview-grid">
                    <div className="vendor-panel-card">
                        <div className="panel-header">
                            <h2>
                                <i className="fas fa-receipt" style={{ color: 'var(--tm-emerald-dark)' }} aria-hidden="true"></i>
                                Recent Orders
                            </h2>
                            <button type="button" className="btn-link" onClick={() => navigate('/vendor/orders')}>
                                View All →
                            </button>
                        </div>
                        <div className="table-responsive">
                            <table className="vendor-table">
                                <thead>
                                    <tr>
                                        <th>Order ID</th>
                                        <th>Customer</th>
                                        <th>Date</th>
                                        <th>Amount</th>
                                        <th>Status</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {sortedOrders.slice(0, 5).map((order) => {
                                        const ordStatus = order.orderStatus || order.status || 'Pending';
                                        const amt = parseFloat(order.amount ?? order.total ?? 0) || 0;
                                        const ordMs = parseEntityTimestamp(order);
                                        return (
                                            <tr key={order.id}>
                                                <td><code className="uid-subtle">#{order.id.slice(-8).toUpperCase()}</code></td>
                                                <td className="cell-primary-sm">{order.customerName || 'Customer'}</td>
                                                <td className="cell-secondary cell-nowrap">
                                                    {ordMs > 0 ? new Date(ordMs).toLocaleDateString() : (order.date || '—')}
                                                </td>
                                                <td className="cell-price">${amt.toFixed(2)}</td>
                                                <td>
                                                    <span className={`status-badge status-with-dot status-${ordStatus.toLowerCase()}`}>
                                                        {ordStatus}
                                                    </span>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                    {sortedOrders.length === 0 && (
                                        <tr>
                                            <td colSpan="5">
                                                <EmptyState icon="receipt" message="No orders for your store yet." />
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    <div className="vendor-panel-card">
                        <div className="panel-header">
                            <h2>
                                <i className="fas fa-boxes-stacked" style={{ color: 'var(--tm-warning)' }} aria-hidden="true"></i>
                                Inventory Alerts
                            </h2>
                            <button type="button" className="btn-link" onClick={() => navigate('/vendor/products')}>
                                Manage →
                            </button>
                        </div>
                        <div className="alert-list">
                            {lowStockProducts.slice(0, 6).map((p) => {
                                const avail = computeAvailableStock(p);
                                const raw = Number(p.stock ?? 0);
                                const reserved = Math.max(0, raw - avail);
                                return (
                                    <div key={p.id} className="alert-item">
                                        {renderThumb(p)}
                                        <div className="alert-item-meta">
                                            <p className="alert-item-name">{p.productName || 'Eco Product'}</p>
                                            <p className="alert-item-sub">
                                                {avail} Available{reserved > 0 ? ` · ${reserved} Reserved` : ''}
                                            </p>
                                        </div>
                                        <span className={`stock-indicator ${avail <= 0 ? 'stock-out' : 'stock-low'}`}>
                                            {avail <= 0 ? 'Out of Stock' : 'Low Stock'}
                                        </span>
                                    </div>
                                );
                            })}
                            {lowStockProducts.length === 0 && (
                                <EmptyState icon="check-circle" message="All product inventory levels look healthy." />
                            )}
                        </div>
                    </div>
                </div>
            </div>
        );
    };

    const renderProducts = () => {
        const hasFilters =
            productSearch.trim() !== '' ||
            productCategoryFilter !== 'All' ||
            productStatusFilter !== 'all';
        return (
            <div className="fade-up">
                <div className="vendor-panel-card">
                    <div className="panel-header">
                        <div className="panel-header-meta">
                            <h2>Store Product Catalog</h2>
                            <span className="status-badge status-neutral">
                                {filteredProducts.length} of {products.length} Products
                            </span>
                        </div>
                        <button
                            type="button"
                            className="btn-primary-sm"
                            onClick={() => navigate('/vendor/add-product')}
                        >
                            <i className="fas fa-plus" aria-hidden="true"></i> Add Product
                        </button>
                    </div>

                    <div className="vendor-filter-toolbar">
                        <div className="vendor-search-wrap">
                            <i className="fas fa-search" aria-hidden="true"></i>
                            <input
                                type="search"
                                className="vendor-filter-input"
                                placeholder="Search products by name, category, or ID…"
                                aria-label="Search products"
                                value={productSearch}
                                onChange={(e) => {
                                    setProductSearch(e.target.value);
                                    setProductPage(1);
                                }}
                            />
                        </div>
                        <select
                            className={`vendor-filter-select ${productCategoryFilter !== 'All' ? 'is-active-filter' : ''}`}
                            aria-label="Filter by category"
                            value={productCategoryFilter}
                            onChange={(e) => {
                                setProductCategoryFilter(e.target.value);
                                setProductPage(1);
                            }}
                        >
                            <option value="All">All Categories</option>
                            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                        <select
                            className={`vendor-filter-select ${productStatusFilter !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter by moderation status"
                            value={productStatusFilter}
                            onChange={(e) => {
                                setProductStatusFilter(e.target.value);
                                setProductPage(1);
                            }}
                        >
                            <option value="all">All Moderation States</option>
                            <option value="approved">Approved</option>
                            <option value="pending">Pending Review</option>
                            <option value="rejected">Rejected</option>
                        </select>
                        {hasFilters && (
                            <button
                                type="button"
                                className="vendor-clear-filters-btn"
                                onClick={() => {
                                    setProductSearch('');
                                    setProductCategoryFilter('All');
                                    setProductStatusFilter('all');
                                    setProductPage(1);
                                }}
                            >
                                Clear Filters
                            </button>
                        )}
                    </div>

                    <div className="table-responsive">
                        <table className="vendor-table">
                            <thead>
                                <tr>
                                    <th>Product</th>
                                    <th>Category</th>
                                    <th>Price</th>
                                    <th>Stock</th>
                                    <th>Moderation</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {pagedProducts.items.map((p) => {
                                    const avail = computeAvailableStock(p);
                                    const raw = Number(p.stock ?? 0);
                                    const reserved = Math.max(0, raw - avail);
                                    const modStatus = String(p.status || 'pending').toLowerCase();
                                    const modLabel = modStatus === 'approved'
                                        ? 'Approved'
                                        : modStatus === 'rejected'
                                            ? 'Rejected'
                                            : 'Pending Review';
                                    const stockClass = avail <= 0 ? 'stock-out' : avail <= 5 ? 'stock-low' : 'stock-in';
                                    const stockLabel = avail <= 0 ? 'Out of Stock' : avail <= 5 ? 'Low Stock' : 'In Stock';
                                    const isBusy = busyProductId === p.id;
                                    return (
                                        <tr key={p.id}>
                                            <td>
                                                <div className="product-cell">
                                                    {renderThumb(p)}
                                                    <div className="product-cell-meta">
                                                        <div className="product-name">{p.productName || 'Unnamed Product'}</div>
                                                        <code className="uid-subtle">ID: {p.id.slice(0, 12)}</code>
                                                        {modStatus === 'rejected' && p.rejectionReason && (
                                                            <p className="product-rejection-note">
                                                                Reason: {p.rejectionReason}
                                                            </p>
                                                        )}
                                                    </div>
                                                </div>
                                            </td>
                                            <td><span className="category-tag">{p.category || 'General'}</span></td>
                                            <td className="cell-price">${parseFloat(p.price || 0).toFixed(2)}</td>
                                            <td>
                                                <div className="stock-cell">
                                                    <span className={`stock-indicator ${stockClass}`}>
                                                        {stockLabel}
                                                    </span>
                                                    <span className="stock-reserved-note">
                                                        {avail} Available{reserved > 0 ? ` · ${reserved} Reserved` : ''}
                                                    </span>
                                                </div>
                                            </td>
                                            <td>
                                                <span
                                                    className={`status-badge status-with-dot status-${modStatus}`}
                                                    title={
                                                        modStatus === 'pending'
                                                            ? 'Awaiting administrator approval before public listing'
                                                            : modStatus === 'rejected'
                                                                ? 'Needs edits and resubmission before review'
                                                                : 'Live on public marketplace'
                                                    }
                                                >
                                                    {modLabel}
                                                </span>
                                            </td>
                                            <td>
                                                <div className="table-actions-row">
                                                    <button
                                                        type="button"
                                                        className="btn-icon"
                                                        aria-label={`Preview ${p.productName || 'product'}`}
                                                        title="Preview Product"
                                                        onClick={() => setPreviewProduct(p)}
                                                    >
                                                        <i className="fas fa-eye" aria-hidden="true"></i>
                                                    </button>
                                                    {modStatus === 'rejected' ? (
                                                        <button
                                                            type="button"
                                                            className="btn-soft-warning"
                                                            disabled={isBusy}
                                                            onClick={(e) => handleEditProduct(e, p)}
                                                            title="Edit & resubmit rejected listing for review"
                                                        >
                                                            <i className="fas fa-rotate-right" aria-hidden="true"></i>
                                                            <span>Resubmit</span>
                                                        </button>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            className="btn-icon"
                                                            aria-label={`Edit ${p.productName || 'product'}`}
                                                            title="Edit Product"
                                                            disabled={isBusy}
                                                            onClick={(e) => handleEditProduct(e, p)}
                                                        >
                                                            <i className="fas fa-pen" aria-hidden="true"></i>
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        className="btn-icon delete"
                                                        aria-label={`Delete or archive ${p.productName || 'product'}`}
                                                        title="Delete or Archive Product"
                                                        disabled={isBusy}
                                                        onClick={() => handleDeleteProduct(p)}
                                                    >
                                                        <i className="fas fa-trash-alt" aria-hidden="true"></i>
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                                {pagedProducts.totalItems === 0 && (
                                    <tr>
                                        <td colSpan="6">
                                            <EmptyState
                                                icon="box-open"
                                                message={hasFilters ? 'No products match your active filters.' : 'No products listed yet.'}
                                            />
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                    <PaginationBar pagination={pagedProducts} onPageChange={setProductPage} itemLabel="products" />
                </div>
            </div>
        );
    };

    const renderAddProductView = () => {
        const imgCheck = validateProductImageUrl(addForm.image);
        const showPreviewImg = Boolean(imgCheck.valid && imgCheck.normalized) && !addPreviewFailed;
        return (
            <div className="fade-up vendor-form-grid-layout">
                <section className="vendor-panel-card" aria-labelledby="add-product-heading">
                    <div className="panel-header">
                        <h2 id="add-product-heading">
                            <i className="fas fa-plus-circle" style={{ color: 'var(--tm-emerald-dark)' }} aria-hidden="true"></i>
                            Submit Sustainable Product
                        </h2>
                        <span className="status-badge status-with-dot status-pending">Admin Review Required</span>
                    </div>

                    {formToast && (
                        <div
                            role="status"
                            className={`vendor-alert ${formToast.startsWith('❌') ? 'vendor-alert--danger' : 'vendor-alert--success'}`}
                            style={{ margin: '1rem 1.35rem 0' }}
                        >
                            <span>{formToast}</span>
                        </div>
                    )}

                    <form onSubmit={handleAddProductSubmit}>
                        <div className="modern-form">
                            <div className="form-row">
                                <div className="form-group">
                                    <label htmlFor="add-prod-name">Product Name *</label>
                                    <input
                                        id="add-prod-name"
                                        className="form-control"
                                        required
                                        disabled={submittingProduct}
                                        placeholder="e.g., 100W Foldable Solar Panel"
                                        value={addForm.name}
                                        onChange={(e) => setAddForm((f) => ({ ...f, name: e.target.value }))}
                                    />
                                </div>
                                <div className="form-group">
                                    <label htmlFor="add-prod-price">Price (USD) *</label>
                                    <input
                                        id="add-prod-price"
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        className="form-control"
                                        required
                                        disabled={submittingProduct}
                                        placeholder="0.00"
                                        value={addForm.price}
                                        onChange={(e) => setAddForm((f) => ({ ...f, price: e.target.value }))}
                                    />
                                </div>
                            </div>

                            <div className="form-row">
                                <div className="form-group">
                                    <label htmlFor="add-prod-cat">Category *</label>
                                    <select
                                        id="add-prod-cat"
                                        className="form-control"
                                        disabled={submittingProduct}
                                        value={addForm.category}
                                        onChange={(e) => setAddForm((f) => ({ ...f, category: e.target.value }))}
                                    >
                                        {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                                    </select>
                                </div>
                                <div className="form-group">
                                    <label htmlFor="add-prod-stock">Initial Stock *</label>
                                    <input
                                        id="add-prod-stock"
                                        type="number"
                                        min="0"
                                        step="1"
                                        className="form-control"
                                        required
                                        disabled={submittingProduct}
                                        placeholder="10"
                                        value={addForm.stock}
                                        onChange={(e) => setAddForm((f) => ({ ...f, stock: e.target.value }))}
                                    />
                                </div>
                            </div>

                            <div className="form-row">
                                <div className="form-group">
                                    <label htmlFor="add-prod-eco">Eco Rating (1–10)</label>
                                    <input
                                        id="add-prod-eco"
                                        type="number"
                                        min="1"
                                        max="10"
                                        className="form-control"
                                        disabled={submittingProduct}
                                        value={addForm.ecoRating}
                                        onChange={(e) => setAddForm((f) => ({ ...f, ecoRating: e.target.value }))}
                                    />
                                    <span className="form-help-text">Self-reported score (verified during moderation).</span>
                                </div>
                                <div className="form-group">
                                    <label htmlFor="add-prod-img">Product Image URL</label>
                                    <input
                                        id="add-prod-img"
                                        type="url"
                                        className="form-control"
                                        disabled={submittingProduct}
                                        placeholder="https://example.com/product.jpg"
                                        value={addForm.image}
                                        onChange={(e) => {
                                            setAddPreviewFailed(false);
                                            setAddForm((f) => ({ ...f, image: e.target.value }));
                                        }}
                                    />
                                    {!imgCheck.valid && <span className="form-error-text">{imgCheck.error}</span>}
                                    {imgCheck.valid && addPreviewFailed && (
                                        <span className="form-error-text">Unable to load preview from that URL.</span>
                                    )}
                                </div>
                            </div>

                            <div className="form-group">
                                <label htmlFor="add-prod-desc">Sustainability &amp; Product Description</label>
                                <textarea
                                    id="add-prod-desc"
                                    className="form-control"
                                    rows="4"
                                    disabled={submittingProduct}
                                    placeholder="Describe recycled materials, efficiency certifications, warranty, and energy impact…"
                                    value={addForm.description}
                                    onChange={(e) => setAddForm((f) => ({ ...f, description: e.target.value }))}
                                />
                            </div>
                        </div>

                        <div className="form-action-bar">
                            <span className="cell-secondary">New products start as Pending Review before appearing on TerraMart.</span>
                            <div className="table-actions-row">
                                <button
                                    type="button"
                                    className="btn-secondary"
                                    disabled={submittingProduct}
                                    onClick={() => navigate('/vendor/products')}
                                >
                                    View Catalog
                                </button>
                                <button
                                    type="submit"
                                    className="btn-primary"
                                    disabled={submittingProduct || !imgCheck.valid}
                                >
                                    <i className={`fas fa-${submittingProduct ? 'spinner fa-spin' : 'paper-plane'}`} aria-hidden="true"></i>
                                    {submittingProduct ? 'Submitting…' : 'Submit for Approval'}
                                </button>
                            </div>
                        </div>
                    </form>
                </section>

                <aside className="vendor-panel-card" aria-label="Live listing preview">
                    <div className="panel-header">
                        <h2>
                            <i className="fas fa-eye" style={{ color: 'var(--tm-emerald-dark)' }} aria-hidden="true"></i>
                            Listing Preview
                        </h2>
                    </div>
                    <div className="panel-body section-stack">
                        <div className="image-preview-stage">
                            {showPreviewImg ? (
                                <img
                                    src={imgCheck.normalized}
                                    alt={addForm.name || 'New product preview'}
                                    onError={() => setAddPreviewFailed(true)}
                                />
                            ) : (
                                <div className="image-preview-fallback">
                                    <i className="fas fa-image" aria-hidden="true"></i>
                                    <span>{addPreviewFailed ? 'Broken image URL' : 'Paste an image URL to preview'}</span>
                                </div>
                            )}
                        </div>
                        <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', marginBottom: 6 }}>
                                <span className="category-tag">{addForm.category}</span>
                                <span className="status-badge status-approved">Eco {addForm.ecoRating || '8'}/10</span>
                            </div>
                            <h3 style={{ margin: '0 0 4px', fontSize: '1.05rem', color: 'var(--tm-forest)' }}>
                                {addForm.name.trim() || 'Product Title Preview'}
                            </h3>
                            <p className="cell-price" style={{ margin: '0 0 8px', fontSize: '1.15rem' }}>
                                ${(parseFloat(addForm.price) || 0).toFixed(2)}
                            </p>
                            <p className="cell-secondary" style={{ margin: 0 }}>
                                {addForm.description.trim() || 'Product sustainability overview and specifications will appear here.'}
                            </p>
                        </div>
                    </div>
                </aside>
            </div>
        );
    };

    const renderOrders = () => {
        const hasFilters =
            orderSearch.trim() !== '' ||
            orderStatusFilter !== 'all' ||
            paymentStatusFilter !== 'all';
        return (
            <div className="fade-up">
                <div className="vendor-panel-card">
                    <div className="panel-header">
                        <div className="panel-header-meta">
                            <h2>Store Orders &amp; Fulfillment</h2>
                            <span className="status-badge status-neutral">
                                {filteredOrders.length} of {orders.length} Orders
                            </span>
                        </div>
                        <button type="button" className="btn-primary-sm" onClick={openManualOrderModal}>
                            <i className="fas fa-plus" aria-hidden="true"></i> New Manual Order
                        </button>
                    </div>

                    <div className="vendor-filter-toolbar">
                        <div className="vendor-search-wrap">
                            <i className="fas fa-search" aria-hidden="true"></i>
                            <input
                                type="search"
                                className="vendor-filter-input"
                                placeholder="Search by order ID, customer, or items…"
                                aria-label="Search orders"
                                value={orderSearch}
                                onChange={(e) => {
                                    setOrderSearch(e.target.value);
                                    setOrderPage(1);
                                }}
                            />
                        </div>
                        <select
                            className={`vendor-filter-select ${orderStatusFilter !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter by order status"
                            value={orderStatusFilter}
                            onChange={(e) => {
                                setOrderStatusFilter(e.target.value);
                                setOrderPage(1);
                            }}
                        >
                            <option value="all">All Order Statuses</option>
                            <option value="Pending">Pending</option>
                            <option value="Shipped">Shipped</option>
                            <option value="Fulfilled">Fulfilled</option>
                            <option value="Cancelled">Cancelled</option>
                        </select>
                        <select
                            className={`vendor-filter-select ${paymentStatusFilter !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter by payment status"
                            value={paymentStatusFilter}
                            onChange={(e) => {
                                setPaymentStatusFilter(e.target.value);
                                setOrderPage(1);
                            }}
                        >
                            <option value="all">All Payment Statuses</option>
                            <option value="paid">Paid</option>
                            <option value="pending">Pending</option>
                            <option value="failed">Failed</option>
                            <option value="cancelled">Cancelled</option>
                        </select>
                        {hasFilters && (
                            <button
                                type="button"
                                className="vendor-clear-filters-btn"
                                onClick={() => {
                                    setOrderSearch('');
                                    setOrderStatusFilter('all');
                                    setPaymentStatusFilter('all');
                                    setOrderPage(1);
                                }}
                            >
                                Clear Filters
                            </button>
                        )}
                    </div>

                    <div className="table-responsive">
                        <table className="vendor-table">
                            <thead>
                                <tr>
                                    <th>Order ID</th>
                                    <th>Customer</th>
                                    <th>Date</th>
                                    <th>Items</th>
                                    <th>Total</th>
                                    <th>Payment</th>
                                    <th>Order Status</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {pagedOrders.items.map((order) => {
                                    const ordStatus = order.orderStatus || order.status || 'Pending';
                                    const payStatus = String(order.paymentStatus || 'pending').toLowerCase();
                                    const amt = parseFloat(order.amount ?? order.total ?? 0) || 0;
                                    const isTerminal = isTerminalOrderStatus(ordStatus);
                                    const ordMs = parseEntityTimestamp(order);
                                    const itemCount = Array.isArray(order.items) ? order.items.length : 1;
                                    return (
                                        <tr key={order.id}>
                                            <td><code className="uid-subtle">#{order.id.slice(-8).toUpperCase()}</code></td>
                                            <td>
                                                <div className="cell-primary-sm">{order.customerName || 'Customer'}</div>
                                                {order.manualEntry && <span className="cell-secondary">Manual Entry</span>}
                                            </td>
                                            <td className="cell-secondary cell-nowrap">
                                                {ordMs > 0 ? new Date(ordMs).toLocaleDateString() : (order.date || '—')}
                                            </td>
                                            <td className="cell-secondary">
                                                <div>{order.productName || 'Order items'}</div>
                                                {Array.isArray(order.items) && (
                                                    <span>{itemCount} line item{itemCount === 1 ? '' : 's'}</span>
                                                )}
                                            </td>
                                            <td className="cell-price">${amt.toFixed(2)}</td>
                                            <td>
                                                <div className="payment-status-stack">
                                                    <span className={`status-badge status-with-dot status-${payStatus}`}>
                                                        {payStatus}
                                                    </span>
                                                    {order.refundStatus === 'pending_manual_refund' && (
                                                        <span className="status-badge status-with-dot status-manual-refund">
                                                            Manual Refund Pending
                                                        </span>
                                                    )}
                                                </div>
                                            </td>
                                            <td>
                                                <span className={`status-badge status-with-dot status-${ordStatus.toLowerCase()}`}>
                                                    {ordStatus}
                                                </span>
                                            </td>
                                            <td>
                                                <div className="table-actions-row">
                                                    <button
                                                        type="button"
                                                        className="btn-secondary btn-sm"
                                                        onClick={() => setSelectedOrder(order)}
                                                    >
                                                        Details
                                                    </button>
                                                    {!isTerminal && (
                                                        <button
                                                            type="button"
                                                            className="btn-primary-sm"
                                                            onClick={() => handleOpenStatusDialog(order)}
                                                        >
                                                            Update
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                                {pagedOrders.totalItems === 0 && (
                                    <tr>
                                        <td colSpan="8">
                                            <EmptyState
                                                icon="receipt"
                                                message={hasFilters ? 'No orders match the active filters.' : 'No orders found for your store.'}
                                            />
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                    <PaginationBar pagination={pagedOrders} onPageChange={setOrderPage} itemLabel="orders" />
                </div>
            </div>
        );
    };

    const renderAnalytics = () => (
        <div className="fade-up section-stack">
            <div className="vendor-stats-grid">
                {[
                    {
                        icon: 'calendar-check',
                        iconTone: 'mint',
                        label: 'Monthly Revenue',
                        value: `$${stats.monthlyRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                        tag: 'This Month',
                        tagTone: 'good',
                    },
                    {
                        icon: 'cubes',
                        iconTone: 'blue',
                        label: 'Units Sold',
                        value: stats.unitsSold,
                        tag: 'Verified Orders',
                        tagTone: 'good',
                    },
                    {
                        icon: 'award',
                        iconTone: 'amber',
                        label: 'Top Product',
                        value: stats.topProduct,
                        tag: 'Best Seller',
                        tagTone: 'warn',
                        compact: true,
                    },
                    {
                        icon: 'chart-line',
                        iconTone: 'mint',
                        label: 'Average Order Value',
                        value: `$${stats.avgOrderValue.toFixed(2)}`,
                        tag: `${stats.paidOrderCount} Order${stats.paidOrderCount === 1 ? '' : 's'}`,
                        tagTone: 'good',
                    },
                ].map((card) => (
                    <div key={card.label} className="vendor-stat-card">
                        <div className="stat-header">
                            <div className={`stat-icon stat-icon--${card.iconTone}`}>
                                <i className={`fas fa-${card.icon}`} aria-hidden="true"></i>
                            </div>
                            <span className={`stat-tag stat-tag--${card.tagTone}`}>{card.tag}</span>
                        </div>
                        <div className="stat-body-row">
                            <div className="stat-body">
                                <h3 className={card.compact ? 'stat-value--compact' : ''} title={String(card.value)}>
                                    {card.value}
                                </h3>
                                <p>{card.label}</p>
                            </div>
                        </div>
                    </div>
                ))}
            </div>

            <div className="vendor-charts-grid">
                <section className="vendor-panel-card" aria-labelledby="chart-sales-title">
                    <div className="panel-header">
                        <h2 id="chart-sales-title">
                            <i className="fas fa-chart-area" style={{ color: 'var(--tm-emerald-dark)' }} aria-hidden="true"></i>
                            Verified Revenue Over Time
                        </h2>
                        <span className="status-badge status-neutral">Chronological</span>
                    </div>
                    {stats.revenueSeries.length > 0 ? (
                        <div className="chart-canvas-wrap">
                            <canvas ref={salesChartRef}></canvas>
                        </div>
                    ) : (
                        <EmptyState icon="chart-line" message="No paid or fulfilled orders yet to plot revenue." />
                    )}
                </section>

                <section className="vendor-panel-card" aria-labelledby="chart-top-products-title">
                    <div className="panel-header">
                        <h2 id="chart-top-products-title">
                            <i className="fas fa-trophy" style={{ color: 'var(--tm-warning)' }} aria-hidden="true"></i>
                            Top Selling Products
                        </h2>
                        <span className="status-badge status-neutral">By Units</span>
                    </div>
                    {stats.topProductsSeries.length > 0 ? (
                        <div className="chart-canvas-wrap">
                            <canvas ref={topProductsChartRef}></canvas>
                        </div>
                    ) : (
                        <EmptyState icon="box-open" message="Product unit breakdown will appear once orders settle." />
                    )}
                </section>
            </div>
        </div>
    );

    const renderReviews = () => {
        const hasFilters =
            reviewFilters.search !== '' ||
            reviewFilters.rating !== 'all' ||
            reviewFilters.sortBy !== 'newest';
        return (
            <div className="fade-up">
                <div className="vendor-panel-card">
                    <div className="panel-header">
                        <div className="panel-header-meta">
                            <h2>Product Customer Reviews</h2>
                            <span className="status-badge status-neutral">
                                {filteredReviews.length} of {vendorReviews.length} Reviews
                            </span>
                        </div>
                        <span className="cell-secondary">Read-only verified product feedback</span>
                    </div>

                    <div className="vendor-filter-toolbar">
                        <div className="vendor-search-wrap">
                            <i className="fas fa-search" aria-hidden="true"></i>
                            <input
                                type="search"
                                className="vendor-filter-input"
                                placeholder="Search by reviewer, product, or comment…"
                                aria-label="Search store reviews"
                                value={reviewFilters.search}
                                onChange={(e) => {
                                    setReviewFilters((f) => ({ ...f, search: e.target.value }));
                                    setReviewPage(1);
                                }}
                            />
                        </div>
                        <select
                            className={`vendor-filter-select ${reviewFilters.rating !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter reviews by rating"
                            value={reviewFilters.rating}
                            onChange={(e) => {
                                setReviewFilters((f) => ({ ...f, rating: e.target.value }));
                                setReviewPage(1);
                            }}
                        >
                            <option value="all">All Ratings</option>
                            <option value="5">5 Stars</option>
                            <option value="4">4 Stars</option>
                            <option value="3">3 Stars</option>
                            <option value="2">2 Stars</option>
                            <option value="1">1 Star</option>
                            <option value="unrated">Unrated</option>
                        </select>
                        <select
                            className={`vendor-filter-select ${reviewFilters.sortBy !== 'newest' ? 'is-active-filter' : ''}`}
                            aria-label="Sort reviews"
                            value={reviewFilters.sortBy}
                            onChange={(e) => {
                                setReviewFilters((f) => ({ ...f, sortBy: e.target.value }));
                                setReviewPage(1);
                            }}
                        >
                            <option value="newest">Newest First</option>
                            <option value="oldest">Oldest First</option>
                        </select>
                        {hasFilters && (
                            <button
                                type="button"
                                className="vendor-clear-filters-btn"
                                onClick={() => {
                                    setReviewFilters(DEFAULT_REVIEW_FILTERS);
                                    setReviewPage(1);
                                }}
                            >
                                Clear Filters
                            </button>
                        )}
                    </div>

                    {reviewsError ? (
                        <div className="panel-body">
                            <div className="vendor-alert vendor-alert--danger" role="alert">
                                <span>{reviewsError}</span>
                            </div>
                        </div>
                    ) : reviewsLoading ? (
                        <LoadingSpinner />
                    ) : (
                        <div className="review-list">
                            {pagedReviews.totalItems === 0 ? (
                                <EmptyState
                                    icon="comments"
                                    message={hasFilters ? 'No reviews match the active filters.' : 'No customer reviews for your products yet.'}
                                />
                            ) : (
                                pagedReviews.items.map((review) => (
                                    <article key={review.rtdbPath} className="vendor-review-card">
                                        <div className="review-card-header">
                                            <div className="reviewer-info">
                                                <div className="reviewer-avatar">
                                                    {(review.userName || 'C').charAt(0).toUpperCase()}
                                                </div>
                                                <div>
                                                    <h4>{review.userName || 'Verified Customer'}</h4>
                                                    <p>{review.productName || 'Store Product'}</p>
                                                </div>
                                            </div>
                                            <div className="review-meta">
                                                <StarRating
                                                    rating={review.rating ?? 0}
                                                    hasRating={review.rating !== null}
                                                    showNumeric
                                                />
                                                {review.displayDate && (
                                                    <span className="review-date">{review.displayDate}</span>
                                                )}
                                            </div>
                                        </div>

                                        {review.comment && <p className="review-comment">{review.comment}</p>}

                                        {review.adminResponse && (
                                            <div className="admin-reply-box">
                                                <div className="reply-header">
                                                    <i className="fas fa-shield-halved" aria-hidden="true"></i>
                                                    <span>Admin Response</span>
                                                </div>
                                                <p>{review.adminResponse}</p>
                                            </div>
                                        )}
                                    </article>
                                ))
                            )}
                        </div>
                    )}
                    <PaginationBar pagination={pagedReviews} onPageChange={setReviewPage} itemLabel="reviews" />
                </div>
            </div>
        );
    };

    const renderSettings = () => (
        <div className="fade-up vendor-form-grid-layout">
            <section className="vendor-panel-card" aria-labelledby="store-settings-heading">
                <div className="panel-header">
                    <div className="panel-header-meta">
                        <h2 id="store-settings-heading">
                            <i className="fas fa-store" style={{ color: 'var(--tm-emerald-dark)' }} aria-hidden="true"></i>
                            Store Profile Settings
                        </h2>
                        <span className={`status-badge status-with-dot ${isSettingsDirty ? 'status-pending' : 'status-approved'}`}>
                            {isSettingsDirty ? 'Unsaved Edits' : `Status: ${vendorStatus || 'approved'}`}
                        </span>
                    </div>
                </div>

                {settingsExternalUpdate && (
                    <div role="alert" className="vendor-alert vendor-alert--warning" style={{ margin: '1rem 1.35rem 0' }}>
                        <span>Your store record updated in the database while you have unsaved edits.</span>
                        <button type="button" className="btn-soft-warning" onClick={handleResetStoreSettings}>
                            Load Latest
                        </button>
                    </div>
                )}

                {settingsToast && (
                    <div
                        role="status"
                        className={`vendor-alert ${settingsToast.startsWith('❌') ? 'vendor-alert--danger' : 'vendor-alert--success'}`}
                        style={{ margin: '1rem 1.35rem 0' }}
                    >
                        <span>{settingsToast}</span>
                    </div>
                )}

                <form onSubmit={handleSaveStoreSettings}>
                    <div className="modern-form">
                        <div className="form-group">
                            <label htmlFor="vendor-store-name">Store Name *</label>
                            <input
                                id="vendor-store-name"
                                type="text"
                                className="form-control"
                                required
                                maxLength={140}
                                disabled={savingSettings}
                                value={storeForm.storeName}
                                onChange={(e) => setStoreForm((f) => ({ ...f, storeName: e.target.value }))}
                            />
                            <span className="form-help-text">
                                Updating Store Name syncs automatically across your active marketplace product listings.
                            </span>
                        </div>

                        <div className="form-group">
                            <label htmlFor="vendor-store-email">Store Email (read-only)</label>
                            <input id="vendor-store-email" type="email" className="form-control" value={currentUser?.email || ''} disabled />
                        </div>

                        <div className="form-row">
                            <div className="form-group">
                                <label htmlFor="vendor-store-phone">Contact Phone</label>
                                <input
                                    id="vendor-store-phone"
                                    type="tel"
                                    className="form-control"
                                    maxLength={40}
                                    disabled={savingSettings}
                                    value={storeForm.phone}
                                    onChange={(e) => setStoreForm((f) => ({ ...f, phone: e.target.value }))}
                                />
                            </div>
                            <div className="form-group">
                                <label htmlFor="vendor-store-cat">Primary Category</label>
                                <select
                                    id="vendor-store-cat"
                                    className="form-control"
                                    disabled={savingSettings}
                                    value={storeForm.category}
                                    onChange={(e) => setStoreForm((f) => ({ ...f, category: e.target.value }))}
                                >
                                    {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                                </select>
                            </div>
                        </div>

                        <div className="form-group">
                            <label htmlFor="vendor-store-address">Business Location</label>
                            <input
                                id="vendor-store-address"
                                type="text"
                                className="form-control"
                                maxLength={300}
                                disabled={savingSettings}
                                placeholder="City, State / Country"
                                value={storeForm.businessAddress}
                                onChange={(e) => setStoreForm((f) => ({ ...f, businessAddress: e.target.value }))}
                            />
                        </div>

                        <div className="form-group">
                            <label htmlFor="vendor-store-desc">
                                Store Description ({storeForm.description.length}/1000)
                            </label>
                            <textarea
                                id="vendor-store-desc"
                                className="form-control"
                                rows="4"
                                maxLength={1000}
                                disabled={savingSettings}
                                value={storeForm.description}
                                onChange={(e) => setStoreForm((f) => ({ ...f, description: e.target.value }))}
                            />
                        </div>
                    </div>

                    <div className="form-action-bar">
                        <span className="cell-secondary">Approval &amp; moderation controls remain managed by TerraMart Admin.</span>
                        <div className="table-actions-row">
                            {isSettingsDirty && (
                                <button
                                    type="button"
                                    className="btn-secondary"
                                    disabled={savingSettings}
                                    onClick={handleResetStoreSettings}
                                >
                                    Cancel
                                </button>
                            )}
                            <button
                                type="submit"
                                className="btn-primary"
                                disabled={savingSettings || !isSettingsDirty}
                            >
                                <i className={`fas fa-${savingSettings ? 'spinner fa-spin' : 'save'}`} aria-hidden="true"></i>
                                {savingSettings ? 'Saving…' : 'Save Store Profile'}
                            </button>
                        </div>
                    </div>
                </form>
            </section>

            <aside className="vendor-panel-card" aria-label="Store identity preview">
                <div className="panel-header">
                    <h2>
                        <i className="fas fa-id-badge" style={{ color: 'var(--tm-emerald-dark)' }} aria-hidden="true"></i>
                        Store Identity Preview
                    </h2>
                </div>
                <div className="store-preview-card">
                    <div className="store-preview-banner">
                        <div className="store-preview-avatar">
                            {(storeForm.storeName || 'V').charAt(0).toUpperCase()}
                        </div>
                        <div style={{ minWidth: 0 }}>
                            <h3 className="store-preview-name">{storeForm.storeName || 'Your Store Name'}</h3>
                            <span className="category-tag">{storeForm.category}</span>
                        </div>
                    </div>
                    <div className="store-preview-meta">
                        <div><strong>Location:</strong> {storeForm.businessAddress || 'Not specified'}</div>
                        <div><strong>Phone:</strong> {storeForm.phone || 'Not specified'}</div>
                        <div><strong>About:</strong> {storeForm.description || 'No store description provided.'}</div>
                    </div>
                </div>
            </aside>
        </div>
    );

    const displayStoreName = vendorProfile?.storeName || userProfile?.name || currentUser?.displayName || 'Vendor Store';
    const sectionMetaMap = {
        overview: { title: 'Dashboard', sub: `${displayStoreName} · Store performance & active fulfillment` },
        products: { title: 'Products', sub: 'Manage catalog inventory, moderation states, and live stock' },
        'add-product': { title: 'Add Product', sub: 'Submit new sustainable technology for administrator review' },
        orders: { title: 'Orders', sub: 'Fulfill customer checkouts, inspect shipping details, and record manual orders' },
        analytics: { title: 'Analytics', sub: 'Track verified paid revenue, unit sales, and top-performing gear' },
        reviews: { title: 'Reviews', sub: 'Customer feedback on products owned by your store' },
        settings: { title: 'Store Settings', sub: 'Keep your TerraMart store profile and public storefront metadata up to date' },
    };
    const activeMeta = sectionMetaMap[view] || sectionMetaMap.overview;

    return (
        <div className={`vendor-layout ${isSidebarOpen ? 'sidebar-open' : ''}`}>
            <VendorNavbar
                logo={logoURL}
                storeName={displayStoreName}
                pendingOrders={stats.pendingOrders}
                isOpen={isSidebarOpen}
                onClose={() => setIsSidebarOpen(false)}
            />

            {isSidebarOpen && (
                <div className="sidebar-overlay" onClick={() => setIsSidebarOpen(false)} />
            )}

            <main className="vendor-main">
                <header className="vendor-topbar">
                    <div className="vendor-topbar-inner">
                        <div className="topbar-left">
                            <button
                                type="button"
                                className="mobile-toggle"
                                aria-label="Open navigation menu"
                                aria-expanded={isSidebarOpen}
                                onClick={() => setIsSidebarOpen(true)}
                            >
                                <i className="fas fa-bars" aria-hidden="true"></i>
                            </button>
                            <p className="topbar-breadcrumb" aria-label="Breadcrumb">
                                <i className="fas fa-store" style={{ fontSize: '0.75rem' }} aria-hidden="true"></i>
                                <span>Vendor</span>
                                <span aria-hidden="true">/</span>
                                <strong>{activeMeta.title}</strong>
                            </p>
                        </div>

                        <div className="topbar-right">
                            <button
                                type="button"
                                className="user-profile-pill"
                                onClick={() => setIsProfileModalOpen(true)}
                                aria-label="Open store account menu"
                            >
                                <span className="user-avatar">{displayStoreName.charAt(0).toUpperCase()}</span>
                                <span className="user-store-label">{displayStoreName}</span>
                                <span className="user-role-tag">Approved Seller</span>
                            </button>
                        </div>
                    </div>
                </header>

                <div className="vendor-content-wrapper">
                    <div className="page-header">
                        <div className="page-header-text">
                            <h1>{activeMeta.title}</h1>
                            <p>{activeMeta.sub}</p>
                        </div>
                        {view === 'overview' && (
                            <div className="page-header-actions">
                                <button
                                    type="button"
                                    className="btn-primary"
                                    onClick={() => navigate('/vendor/add-product')}
                                >
                                    <i className="fas fa-plus" aria-hidden="true"></i> Add Product
                                </button>
                            </div>
                        )}
                    </div>

                    {actionFeedback && (
                        <div
                            role="status"
                            className={`vendor-alert ${
                                actionFeedback.startsWith('❌')
                                    ? 'vendor-alert--danger'
                                    : actionFeedback.startsWith('⚠️')
                                        ? 'vendor-alert--warning'
                                        : 'vendor-alert--success'
                            }`}
                        >
                            <span>{actionFeedback}</span>
                            <button
                                type="button"
                                className="vendor-alert-dismiss"
                                aria-label="Dismiss notification"
                                onClick={() => {
                                    if (feedbackTimerRef.current) {
                                        clearTimeout(feedbackTimerRef.current);
                                        feedbackTimerRef.current = null;
                                    }
                                    setActionFeedback('');
                                }}
                            >
                                &times;
                            </button>
                        </div>
                    )}

                    {loading ? (
                        <LoadingSpinner />
                    ) : (
                        view === 'overview' ? renderOverview() :
                        view === 'products' ? renderProducts() :
                        view === 'orders' ? renderOrders() :
                        view === 'analytics' ? renderAnalytics() :
                        view === 'reviews' ? renderReviews() :
                        view === 'settings' ? renderSettings() :
                        view === 'add-product' ? renderAddProductView() : renderOverview()
                    )}
                </div>
            </main>

            {/* Store Account Modal */}
            {isProfileModalOpen && (
                <div className="vendor-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="vendor-profile-modal-title">
                    <div className="vendor-modal-dialog vendor-modal-dialog--sm">
                        <div className="vendor-modal-header">
                            <h3 id="vendor-profile-modal-title">Store Account</h3>
                            <button type="button" className="vendor-modal-close" aria-label="Close modal" onClick={() => setIsProfileModalOpen(false)}>&times;</button>
                        </div>
                        <div className="vendor-modal-body section-stack">
                            <div className="store-preview-banner">
                                <div className="store-preview-avatar">{displayStoreName.charAt(0).toUpperCase()}</div>
                                <div>
                                    <h4 className="store-preview-name">{displayStoreName}</h4>
                                    <span className="status-badge status-with-dot status-approved">Approved Seller</span>
                                </div>
                            </div>
                            <div className="detail-kv">
                                <span className="detail-label">Account Email</span>
                                <span className="detail-value">{currentUser?.email || '—'}</span>
                            </div>
                            {vendorProfile?.category && (
                                <div className="detail-kv">
                                    <span className="detail-label">Primary Category</span>
                                    <span className="detail-value">{vendorProfile.category}</span>
                                </div>
                            )}
                        </div>
                        <div className="vendor-modal-footer">
                            <button type="button" className="btn-secondary" onClick={() => { setIsProfileModalOpen(false); navigate('/vendor/settings'); }}>
                                Store Settings
                            </button>
                            <button type="button" className="btn-soft-danger" onClick={async () => { await logout(); navigate('/login'); }}>
                                Sign Out
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Read-Only Product Preview Modal */}
            {previewProduct && (() => {
                const avail = computeAvailableStock(previewProduct);
                const raw = Number(previewProduct.stock ?? 0);
                const reserved = Math.max(0, raw - avail);
                const modStatus = String(previewProduct.status || 'pending').toLowerCase();
                return (
                    <div className="vendor-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="vendor-preview-title">
                        <div className="vendor-modal-dialog">
                            <div className="vendor-modal-header">
                                <h3 id="vendor-preview-title">Product Preview</h3>
                                <button type="button" className="vendor-modal-close" aria-label="Close modal" onClick={() => setPreviewProduct(null)}>&times;</button>
                            </div>
                            <div className="vendor-modal-body section-stack">
                                <div className="image-preview-stage">
                                    {resolveVendorImage(previewProduct) && !failedImages[`${previewProduct.id}:${resolveVendorImage(previewProduct)}`] ? (
                                        <img
                                            src={resolveVendorImage(previewProduct)}
                                            alt={previewProduct.productName || 'Product'}
                                            onError={() => {
                                                const k = `${previewProduct.id}:${resolveVendorImage(previewProduct)}`;
                                                setFailedImages((prev) => ({ ...prev, [k]: true }));
                                            }}
                                        />
                                    ) : (
                                        <div className="image-preview-fallback">
                                            <i className="fas fa-image" aria-hidden="true"></i>
                                            <span>No preview image available</span>
                                        </div>
                                    )}
                                </div>

                                <div className="vendor-detail-grid">
                                    <div className="detail-kv detail-kv--full">
                                        <span className="detail-label">Product Name</span>
                                        <strong className="detail-value">{previewProduct.productName || 'Unnamed Product'}</strong>
                                    </div>
                                    <div className="detail-kv">
                                        <span className="detail-label">Price</span>
                                        <strong className="detail-value">${parseFloat(previewProduct.price || 0).toFixed(2)}</strong>
                                    </div>
                                    <div className="detail-kv">
                                        <span className="detail-label">Moderation Status</span>
                                        <span className={`status-badge status-with-dot status-${modStatus}`}>{modStatus}</span>
                                    </div>
                                    <div className="detail-kv">
                                        <span className="detail-label">Available Stock</span>
                                        <span className="detail-value">{avail} Available{reserved > 0 ? ` (${reserved} Reserved)` : ''}</span>
                                    </div>
                                    <div className="detail-kv">
                                        <span className="detail-label">Eco Rating</span>
                                        <span className="detail-value">{previewProduct.ecoRating || '8'} / 10</span>
                                    </div>
                                    {previewProduct.rejectionReason && (
                                        <div className="detail-kv detail-kv--full">
                                            <span className="detail-label">Rejection Reason</span>
                                            <span className="detail-value" style={{ color: 'var(--tm-danger)' }}>{previewProduct.rejectionReason}</span>
                                        </div>
                                    )}
                                    <div className="detail-kv detail-kv--full">
                                        <span className="detail-label">Description</span>
                                        <span className="detail-value">{previewProduct.description || 'No description provided.'}</span>
                                    </div>
                                </div>
                            </div>
                            <div className="vendor-modal-footer">
                                <button type="button" className="btn-secondary" onClick={() => setPreviewProduct(null)}>
                                    Close
                                </button>
                                <button
                                    type="button"
                                    className="btn-primary-sm"
                                    onClick={(e) => {
                                        const target = previewProduct;
                                        setPreviewProduct(null);
                                        handleEditProduct(e, target);
                                    }}
                                >
                                    {modStatus === 'rejected' ? 'Edit & Resubmit' : 'Edit Product'}
                                </button>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Edit / Resubmit Product Modal */}
            {isEditProductModalOpen && editingProduct && (() => {
                const editImgCheck = validateProductImageUrl(editingProduct.productImage);
                return (
                    <div className="vendor-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="edit-product-title">
                        <div className="vendor-modal-dialog">
                            <div className="vendor-modal-header">
                                <h3 id="edit-product-title">
                                    {editingProduct.status === 'rejected' ? 'Edit & Resubmit Product' : 'Edit Product'}
                                </h3>
                                <button type="button" className="vendor-modal-close" aria-label="Close modal" disabled={savingProductEdit} onClick={() => setIsEditProductModalOpen(false)}>&times;</button>
                            </div>
                            <form onSubmit={saveEditedProduct} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
                                <div className="vendor-modal-body modern-form" style={{ padding: '1.25rem 1.35rem' }}>
                                    {editingProduct.status === 'rejected' && (
                                        <div className="vendor-alert vendor-alert--warning" style={{ marginBottom: 0 }}>
                                            <span>
                                                <strong>Previous rejection:</strong> {editingProduct.rejectionReason || 'Rejected by moderator.'} Saving resubmits for admin review.
                                            </span>
                                        </div>
                                    )}
                                    {editingProduct.status === 'approved' && (
                                        <div className="vendor-alert vendor-alert--info" style={{ marginBottom: 0 }}>
                                            <span>Stock-only edits sync live. Editing name, category, price, image, or description submits for admin re-review.</span>
                                        </div>
                                    )}
                                    <div className="form-group">
                                        <label htmlFor="edit-prod-name">Product Name *</label>
                                        <input id="edit-prod-name" className="form-control" required disabled={savingProductEdit} value={editingProduct.productName || ''} onChange={(e) => setEditingProduct({ ...editingProduct, productName: e.target.value })} />
                                    </div>
                                    <div className="form-row">
                                        <div className="form-group">
                                            <label htmlFor="edit-prod-cat">Category</label>
                                            <select id="edit-prod-cat" className="form-control" disabled={savingProductEdit} value={editingProduct.category || 'Solar Energy'} onChange={(e) => setEditingProduct({ ...editingProduct, category: e.target.value })}>
                                                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                                            </select>
                                        </div>
                                        <div className="form-group">
                                            <label htmlFor="edit-prod-price">Price ($) *</label>
                                            <input id="edit-prod-price" className="form-control" required disabled={savingProductEdit} type="number" min="0" step="0.01" value={editingProduct.price ?? 0} onChange={(e) => setEditingProduct({ ...editingProduct, price: e.target.value })} />
                                        </div>
                                    </div>
                                    <div className="form-row">
                                        <div className="form-group">
                                            <label htmlFor="edit-prod-stock">Base Stock *</label>
                                            <input id="edit-prod-stock" className="form-control" required disabled={savingProductEdit} type="number" min="0" value={editingProduct.stock ?? 0} onChange={(e) => setEditingProduct({ ...editingProduct, stock: e.target.value })} />
                                        </div>
                                        <div className="form-group">
                                            <label htmlFor="edit-prod-eco">Eco Rating (1–10)</label>
                                            <input id="edit-prod-eco" className="form-control" disabled={savingProductEdit} type="number" min="1" max="10" value={editingProduct.ecoRating ?? 8} onChange={(e) => setEditingProduct({ ...editingProduct, ecoRating: e.target.value })} />
                                        </div>
                                    </div>
                                    <div className="form-group">
                                        <label htmlFor="edit-prod-img">Image URL (leave blank to clear)</label>
                                        <input
                                            id="edit-prod-img"
                                            type="text"
                                            className="form-control"
                                            disabled={savingProductEdit}
                                            placeholder="https://... or /asset/..."
                                            value={editingProduct.productImage ?? ''}
                                            onChange={(e) => {
                                                setEditPreviewFailed(false);
                                                setEditingProduct({ ...editingProduct, productImage: e.target.value });
                                            }}
                                        />
                                        {!editImgCheck.valid && <span className="form-error-text">{editImgCheck.error}</span>}
                                        {editImgCheck.valid && editImgCheck.normalized && (
                                            <div className="image-preview-stage" style={{ aspectRatio: '16 / 9' }}>
                                                {!editPreviewFailed ? (
                                                    <img src={editImgCheck.normalized} alt="Edited product preview" onError={() => setEditPreviewFailed(true)} />
                                                ) : (
                                                    <div className="image-preview-fallback">
                                                        <i className="fas fa-image" aria-hidden="true"></i>
                                                        <span>Image URL could not load preview</span>
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                    <div className="form-group">
                                        <label htmlFor="edit-prod-desc">Description</label>
                                        <textarea id="edit-prod-desc" className="form-control" rows="3" disabled={savingProductEdit} value={editingProduct.description || ''} onChange={(e) => setEditingProduct({ ...editingProduct, description: e.target.value })} />
                                    </div>
                                </div>
                                <div className="vendor-modal-footer">
                                    <button type="button" className="btn-secondary" disabled={savingProductEdit} onClick={() => setIsEditProductModalOpen(false)}>
                                        Cancel
                                    </button>
                                    <button className="btn-primary-sm" type="submit" disabled={savingProductEdit || !editImgCheck.valid}>
                                        {savingProductEdit ? 'Saving…' : (editingProduct.status === 'rejected' ? 'Save & Resubmit' : 'Save Changes')}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                );
            })()}

            {/* Order Details Modal */}
            {selectedOrder && (() => {
                const ordStatus = selectedOrder.orderStatus || selectedOrder.status || 'Pending';
                const payStatus = String(selectedOrder.paymentStatus || 'pending').toLowerCase();
                const ordMs = parseEntityTimestamp(selectedOrder);
                const subtotalVal = selectedOrder.subtotal !== undefined && selectedOrder.subtotal !== null
                    ? Number(selectedOrder.subtotal)
                    : null;
                const shippingVal = Number(selectedOrder.shipping || 0);
                const carbonVal = Number(selectedOrder.carbonOffset || 0);
                const totalVal = parseFloat(selectedOrder.amount ?? selectedOrder.total ?? 0) || 0;
                const isTerminal = isTerminalOrderStatus(ordStatus);

                return (
                    <div className="vendor-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="order-details-title">
                        <div className="vendor-modal-dialog vendor-modal-dialog--lg">
                            <div className="vendor-modal-header">
                                <h3 id="order-details-title">
                                    Order #{selectedOrder.id.slice(-8).toUpperCase()}
                                </h3>
                                <button type="button" className="vendor-modal-close" aria-label="Close modal" onClick={() => setSelectedOrder(null)}>&times;</button>
                            </div>
                            <div className="vendor-modal-body">
                                <div className="vendor-detail-grid">
                                    <div className="detail-kv">
                                        <span className="detail-label">Customer Name</span>
                                        <strong className="detail-value">{selectedOrder.customerName || 'Anonymous Customer'}</strong>
                                    </div>
                                    <div className="detail-kv">
                                        <span className="detail-label">Order Date</span>
                                        <span className="detail-value">
                                            {ordMs > 0 ? new Date(ordMs).toLocaleString() : (selectedOrder.date || '—')}
                                        </span>
                                    </div>
                                    {selectedOrder.customerEmail && (
                                        <div className="detail-kv">
                                            <span className="detail-label">Customer Email</span>
                                            <span className="detail-value">{selectedOrder.customerEmail}</span>
                                        </div>
                                    )}
                                    {selectedOrder.customerPhone && (
                                        <div className="detail-kv">
                                            <span className="detail-label">Customer Phone</span>
                                            <span className="detail-value">{selectedOrder.customerPhone}</span>
                                        </div>
                                    )}
                                    {selectedOrder.shippingAddress && (
                                        <div className="detail-kv detail-kv--full">
                                            <span className="detail-label">Shipping Address</span>
                                            <span className="detail-value">{selectedOrder.shippingAddress}</span>
                                        </div>
                                    )}
                                    <div className="detail-kv">
                                        <span className="detail-label">Order Status</span>
                                        <div>
                                            <span className={`status-badge status-with-dot status-${ordStatus.toLowerCase()}`}>
                                                {ordStatus}
                                            </span>
                                        </div>
                                    </div>
                                    <div className="detail-kv">
                                        <span className="detail-label">Payment &amp; Refund</span>
                                        <div className="payment-status-stack">
                                            <span className={`status-badge status-with-dot status-${payStatus}`}>
                                                {payStatus}
                                            </span>
                                            {selectedOrder.refundStatus === 'pending_manual_refund' && (
                                                <span className="status-badge status-with-dot status-manual-refund">
                                                    Manual Refund Pending
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                <div className="order-items-box">
                                    {Array.isArray(selectedOrder.items) && selectedOrder.items.length > 0 ? (
                                        selectedOrder.items.map((item, idx) => (
                                            <div key={`${item.productId || idx}`} className="order-item-row">
                                                <div>
                                                    <div className="cell-primary-sm">{item.productName || 'Eco Product'}</div>
                                                    <div className="cell-secondary">
                                                        Qty {item.quantity || 1} &times; ${Number(item.unitPrice || 0).toFixed(2)}
                                                    </div>
                                                </div>
                                                <span className="cell-price">
                                                    ${Number(item.lineTotal ?? ((item.unitPrice || 0) * (item.quantity || 1))).toFixed(2)}
                                                </span>
                                            </div>
                                        ))
                                    ) : (
                                        <div className="order-item-row">
                                            <div>
                                                <div className="cell-primary-sm">{selectedOrder.productName || 'Order Item'}</div>
                                                <div className="cell-secondary">Qty {selectedOrder.quantity || 1}</div>
                                            </div>
                                            <span className="cell-price">${totalVal.toFixed(2)}</span>
                                        </div>
                                    )}
                                </div>

                                <div className="order-financial-box">
                                    {subtotalVal !== null && (
                                        <div className="financial-line">
                                            <span>Items Subtotal</span>
                                            <span>${subtotalVal.toFixed(2)}</span>
                                        </div>
                                    )}
                                    {shippingVal > 0 && (
                                        <div className="financial-line">
                                            <span>Shipping Fee</span>
                                            <span>${shippingVal.toFixed(2)}</span>
                                        </div>
                                    )}
                                    {carbonVal > 0 && (
                                        <div className="financial-line">
                                            <span>Carbon Offset</span>
                                            <span>${carbonVal.toFixed(2)}</span>
                                        </div>
                                    )}
                                    <div className="financial-line financial-line--total">
                                        <span>Order Total</span>
                                        <span>${totalVal.toFixed(2)}</span>
                                    </div>
                                </div>
                            </div>
                            <div className="vendor-modal-footer">
                                <button type="button" className="btn-secondary" onClick={() => setSelectedOrder(null)}>
                                    Close
                                </button>
                                {!isTerminal && (
                                    <button
                                        type="button"
                                        className="btn-primary-sm"
                                        onClick={() => {
                                            const target = selectedOrder;
                                            setSelectedOrder(null);
                                            handleOpenStatusDialog(target);
                                        }}
                                    >
                                        Update Order Status
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Status Update Dialog */}
            {isStatusDialogOpen && updatingOrder && (() => {
                const currOrderStatus = updatingOrder.orderStatus || updatingOrder.status || 'Pending';
                const payStat = String(updatingOrder.paymentStatus || 'pending').toLowerCase();
                const unpaidBlocked = updatingOrder.manualEntry !== true && (payStat === 'pending' || payStat === 'failed');
                return (
                    <div className="vendor-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="order-status-modal-title">
                        <div className="vendor-modal-dialog vendor-modal-dialog--sm">
                            <div className="vendor-modal-header">
                                <h3 id="order-status-modal-title">Update Order Status</h3>
                                <button type="button" className="vendor-modal-close" aria-label="Close modal" disabled={savingOrderStatus} onClick={() => setIsStatusDialogOpen(false)}>&times;</button>
                            </div>
                            <div className="vendor-modal-body section-stack">
                                {updatingOrder.shippingAddress && (
                                    <div className="detail-kv">
                                        <span className="detail-label">Shipping Destination</span>
                                        <span className="detail-value">
                                            {updatingOrder.shippingAddress}
                                            {updatingOrder.customerPhone ? ` · ${updatingOrder.customerPhone}` : ''}
                                        </span>
                                    </div>
                                )}
                                {unpaidBlocked && (
                                    <div className="vendor-alert vendor-alert--warning" style={{ marginBottom: 0 }}>
                                        <span>
                                            Payment is <strong>{payStat}</strong>. Orders cannot be shipped or fulfilled until payment is confirmed. You may still cancel if needed.
                                        </span>
                                    </div>
                                )}
                                <div className="radio-group">
                                    {getAllowedOrderTransitions(currOrderStatus).map((s) => {
                                        const isShippingBlocked = unpaidBlocked && (s === 'Shipped' || s === 'Fulfilled');
                                        return (
                                            <label
                                                key={s}
                                                className={`radio-option ${isShippingBlocked ? 'is-disabled' : ''}`}
                                            >
                                                <input
                                                    type="radio"
                                                    name="stat"
                                                    disabled={savingOrderStatus || isShippingBlocked}
                                                    checked={newStatus === s}
                                                    onChange={() => setNewStatus(s)}
                                                />
                                                <span>{s}</span>
                                            </label>
                                        );
                                    })}
                                </div>
                            </div>
                            <div className="vendor-modal-footer">
                                <button type="button" className="btn-secondary" disabled={savingOrderStatus} onClick={() => setIsStatusDialogOpen(false)}>
                                    Cancel
                                </button>
                                <button type="button" className="btn-primary-sm" disabled={savingOrderStatus} onClick={handleSaveOrderStatus}>
                                    {savingOrderStatus ? 'Applying…' : 'Apply Status'}
                                </button>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* New Manual Order Modal (validated server-side via Cloud Function) */}
            {isNewOrderModalOpen && (() => {
                const chosen = eligibleManualProducts.find((p) => p.id === newOrderForm.productId);
                const availForChosen = chosen ? computeAvailableStock(chosen) : 0;
                const qtyNum = parseInt(newOrderForm.quantity, 10) || 0;
                const estTotal = chosen && qtyNum > 0 ? (Number(chosen.price || 0) * qtyNum) : 0;
                return (
                    <div className="vendor-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="manual-order-title">
                        <div className="vendor-modal-dialog">
                            <div className="vendor-modal-header">
                                <h3 id="manual-order-title">Record Manual Order</h3>
                                <button type="button" className="vendor-modal-close" aria-label="Close modal" disabled={creatingManualOrder} onClick={() => setIsNewOrderModalOpen(false)}>&times;</button>
                            </div>
                            <form onSubmit={handleCreateOrder} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
                                <div className="vendor-modal-body modern-form" style={{ padding: '1.25rem 1.35rem' }}>
                                    <div className="form-group">
                                        <label htmlFor="manual-cust-name">Customer Name *</label>
                                        <input id="manual-cust-name" className="form-control" required disabled={creatingManualOrder} value={newOrderForm.customerName} onChange={(e) => setNewOrderForm({ ...newOrderForm, customerName: e.target.value })} />
                                    </div>
                                    <div className="form-row">
                                        <div className="form-group">
                                            <label htmlFor="manual-prod-select">Approved Product *</label>
                                            <select id="manual-prod-select" className="form-control" required disabled={creatingManualOrder} value={newOrderForm.productId} onChange={(e) => setNewOrderForm({ ...newOrderForm, productId: e.target.value })}>
                                                <option value="">Select Approved Product</option>
                                                {eligibleManualProducts.map((p) => {
                                                    const avail = computeAvailableStock(p);
                                                    return (
                                                        <option key={p.id} value={p.id}>
                                                            {p.productName} (${parseFloat(p.price || 0).toFixed(2)} · Avail: {avail})
                                                        </option>
                                                    );
                                                })}
                                            </select>
                                        </div>
                                        <div className="form-group">
                                            <label htmlFor="manual-qty">Quantity *</label>
                                            <input id="manual-qty" className="form-control" type="number" min="1" max={Math.max(1, availForChosen)} required disabled={creatingManualOrder} value={newOrderForm.quantity} onChange={(e) => setNewOrderForm({ ...newOrderForm, quantity: e.target.value })} />
                                        </div>
                                    </div>
                                    {chosen && (
                                        <div className="order-financial-box">
                                            <div className="financial-line">
                                                <span>Unit Price</span>
                                                <span>${parseFloat(chosen.price || 0).toFixed(2)}</span>
                                            </div>
                                            <div className="financial-line">
                                                <span>Available Stock</span>
                                                <span>{availForChosen}</span>
                                            </div>
                                            <div className="financial-line financial-line--total">
                                                <span>Calculated Order Total</span>
                                                <span>${estTotal.toFixed(2)}</span>
                                            </div>
                                        </div>
                                    )}
                                </div>
                                <div className="vendor-modal-footer">
                                    <button type="button" className="btn-secondary" disabled={creatingManualOrder} onClick={() => setIsNewOrderModalOpen(false)}>
                                        Cancel
                                    </button>
                                    <button className="btn-primary-sm" type="submit" disabled={creatingManualOrder || eligibleManualProducts.length === 0}>
                                        {creatingManualOrder ? 'Recording…' : 'Create Order'}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                );
            })()}

            {/* Reusable Styled Confirmation Modal (Zero native window.confirm) */}
            {confirmDialog && (
                <div className="vendor-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="vendor-confirm-title">
                    <div className="vendor-modal-dialog vendor-modal-dialog--sm">
                        <div className="vendor-modal-header">
                            <h3 id="vendor-confirm-title">
                                <i
                                    className={`fas fa-${confirmDialog.tone === 'danger' ? 'triangle-exclamation' : 'circle-question'}`}
                                    style={{ color: confirmDialog.tone === 'danger' ? 'var(--tm-danger)' : 'var(--tm-emerald)' }}
                                    aria-hidden="true"
                                ></i>
                                {confirmDialog.title}
                            </h3>
                            <button type="button" className="vendor-modal-close" aria-label="Close confirmation" disabled={confirmBusy} onClick={() => setConfirmDialog(null)}>&times;</button>
                        </div>
                        <div className="vendor-modal-body" style={{ whiteSpace: 'pre-line' }}>
                            {confirmDialog.message}
                        </div>
                        <div className="vendor-modal-footer">
                            <button type="button" className="btn-secondary" disabled={confirmBusy} onClick={() => setConfirmDialog(null)}>
                                Cancel
                            </button>
                            <button
                                type="button"
                                className={confirmDialog.tone === 'danger' ? 'btn-soft-danger' : 'btn-primary-sm'}
                                disabled={confirmBusy}
                                onClick={handleConfirmDialogAction}
                            >
                                {confirmBusy ? 'Processing…' : (confirmDialog.confirmLabel || 'Confirm')}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default VendorDashboard;
