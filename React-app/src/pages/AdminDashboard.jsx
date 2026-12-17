import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useLocation, useNavigate, NavLink } from 'react-router-dom';
import { database, functions, httpsCallable, ref, onValue, update } from '../firebase/config';
import { useAuth } from '../context/AuthContext';
import LoadingSpinner from '../component/LoadingSpinner';
import {
    normalizeReviewsTree,
    buildVendorInitializationPayload,
    getAllowedOrderTransitions,
    isTerminalOrderStatus,
    computeAvailableStock,
    buildPublicProductPayload,
    isOperationRetryEligible,
    parseEntityTimestamp,
    paginateItems,
    filterAndSortUsers,
    filterAndSortProducts,
    filterAndSortOrders,
    filterAndSortReviews,
    validateDashboardLogoUrl,
} from '../utils/adminHelpers';
import {
    isCallableEndpointUnavailable,
    formatCallableFailureMessage,
} from '../utils/callableAvailability';
import '../assets/css/admin.css';

const ALLOWED_ORDER_STATUSES = ['Pending', 'Shipped', 'Fulfilled', 'Cancelled'];
const DEFAULT_ADMIN_LOGO = '/asset/admin-logo.png';
const DEFAULT_SETTINGS = {
    platformName: 'TerraMart Marketplace',
    supportEmail: 'support@terramart.com',
    maintenanceMode: 'off',
    commission: 5,
    dashboardLogo: '',
};
const DEFAULT_USER_FILTERS = { search: '', role: 'all', accountStatus: 'all', sortBy: 'newest' };
const DEFAULT_PRODUCT_FILTERS = { search: '', category: 'all', status: 'all', vendorId: 'all', sortBy: 'newest' };
const DEFAULT_ORDER_FILTERS = { search: '', orderStatus: 'all', paymentStatus: 'all', sortBy: 'newest' };
const DEFAULT_REVIEW_FILTERS = { search: '', rating: 'all', sortBy: 'newest' };
const TABLE_PAGE_SIZE = 10;
const REVIEW_PAGE_SIZE = 8;

const PaginationBar = ({ pagination, onPageChange, itemLabel = 'records' }) => {
    if (!pagination || pagination.totalItems === 0) return null;
    const { page, totalPages, totalItems, startIndex, endIndex } = pagination;
    return (
        <div className="admin-pagination-bar">
            <span>
                Showing <strong>{startIndex + 1}–{endIndex}</strong> of <strong>{totalItems}</strong> {itemLabel}
            </span>
            <div className="admin-pagination-controls">
                <span>Page {page} of {totalPages}</span>
                <button
                    type="button"
                    className="admin-page-btn"
                    disabled={page <= 1}
                    onClick={() => onPageChange(page - 1)}
                >
                    Previous
                </button>
                <button
                    type="button"
                    className="admin-page-btn"
                    disabled={page >= totalPages}
                    onClick={() => onPageChange(page + 1)}
                >
                    Next
                </button>
            </div>
        </div>
    );
};

const resolveProductImage = (product) => {
    const candidates = [
        product?.productImage,
        product?.imageUrl,
        product?.imageURL,
        product?.image,
        product?.images?.[0],
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            return candidate.trim();
        }
    }
    return null;
};

const StarRating = ({ rating = 0, max = 5, hasRating = true, showNumeric = false }) => {
    if (!hasRating || rating === null || rating === undefined) {
        return (
            <span className="review-rating review-rating--unrated">
                No rating
            </span>
        );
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
        <i className={`fas fa-${icon}`}></i>
        <p>{message}</p>
    </div>
);

const AdminDashboard = () => {
    const location = useLocation();
    const navigate = useNavigate();
    const { currentUser, userProfile, isAdminVerified, logout } = useAuth();

    const [loading, setLoading] = useState(true);
    const [stats, setStats] = useState({
        totalUsers: 0,
        pendingVendors: 0,
        activeListings: 0,
        pendingOrders: 0,
        newReviews: 0,
    });
    const [data, setData] = useState({
        users: [],
        vendors: [],
        products: [],
        orders: [],
        reviews: [],
        settings: {},
    });

    const [rawReviews, setRawReviews] = useState({});
    const [adminOperations, setAdminOperations] = useState([]);
    const [vendorFilterTab, setVendorFilterTab] = useState('all');
    const [vendorSearch, setVendorSearch] = useState('');
    const [recoveryCollapsed, setRecoveryCollapsed] = useState(true);
    const [copiedUid, setCopiedUid] = useState(false);
    const [selectedVendor, setSelectedVendor] = useState(null);
    const [actionReasonModal, setActionReasonModal] = useState(null); // { vendor, action: 'rejected' | 'suspended' }
    const [reasonText, setReasonText] = useState('');
    const [confirmDialog, setConfirmDialog] = useState(null); // { title, message, confirmLabel, tone, onConfirm }
    const [confirmBusy, setConfirmBusy] = useState(false);
    const [adminFeedback, setAdminFeedback] = useState('');

    // Review reply state (keyed by unique rtdbPath)
    const [replyingTo, setReplyingTo] = useState(null);
    const [replyText, setReplyText] = useState('');
    const [editingReply, setEditingReply] = useState(null);
    const [editReplyText, setEditReplyText] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    // Per-entity loading, image fallback, and rollback guards
    const [busyUserId, setBusyUserId] = useState(null);
    const [busyProductId, setBusyProductId] = useState(null);
    const [updatingOrderId, setUpdatingOrderId] = useState(null);
    const [retryingOpId, setRetryingOpId] = useState(null);
    const [reconcilingVendorId, setReconcilingVendorId] = useState(null);
    const [failedImages, setFailedImages] = useState({});
    const [orderStatusOverrides, setOrderStatusOverrides] = useState({});
    const feedbackTimerRef = useRef(null);

    // Settings state (protected against live RTDB overwrite while dirty)
    const [savedSettings, setSavedSettings] = useState(DEFAULT_SETTINGS);
    const [settingsForm, setSettingsForm] = useState(DEFAULT_SETTINGS);
    const [settingsExternalUpdate, setSettingsExternalUpdate] = useState(false);
    const [isSavingSettings, setIsSavingSettings] = useState(false);
    const [logoPreviewError, setLogoPreviewError] = useState(false);
    const settingsHydratedRef = useRef(false);
    const settingsDirtyRef = useRef(false);

    // Search, filter, sort, and pagination states
    const [userFilters, setUserFilters] = useState(DEFAULT_USER_FILTERS);
    const [userPage, setUserPage] = useState(1);
    const [productFilters, setProductFilters] = useState(DEFAULT_PRODUCT_FILTERS);
    const [productPage, setProductPage] = useState(1);
    const [orderFilters, setOrderFilters] = useState(DEFAULT_ORDER_FILTERS);
    const [orderPage, setOrderPage] = useState(1);
    const [reviewFilters, setReviewFilters] = useState(DEFAULT_REVIEW_FILTERS);
    const [reviewPage, setReviewPage] = useState(1);

    const [isSidebarOpen, setIsSidebarOpen] = useState(false);

    const isSettingsDirty = useMemo(() => (
        settingsForm.platformName !== savedSettings.platformName ||
        settingsForm.supportEmail !== savedSettings.supportEmail ||
        settingsForm.maintenanceMode !== savedSettings.maintenanceMode ||
        String(settingsForm.commission) !== String(savedSettings.commission) ||
        (settingsForm.dashboardLogo || '') !== (savedSettings.dashboardLogo || '')
    ), [settingsForm, savedSettings]);

    useEffect(() => {
        settingsDirtyRef.current = isSettingsDirty;
    }, [isSettingsDirty]);

    const showFeedback = useCallback((msg, options = {}) => {
        setAdminFeedback(msg);
        if (feedbackTimerRef.current) {
            clearTimeout(feedbackTimerRef.current);
            feedbackTimerRef.current = null;
        }
        const shouldPersist = Boolean(options.persistent) || (msg.startsWith('⚠️') && msg.includes('Op:'));
        if (!shouldPersist) {
            feedbackTimerRef.current = setTimeout(() => {
                setAdminFeedback('');
                feedbackTimerRef.current = null;
            }, 4200);
        }
    }, []);

    useEffect(() => {
        return () => {
            if (feedbackTimerRef.current) {
                clearTimeout(feedbackTimerRef.current);
            }
        };
    }, []);

    useEffect(() => {
        const hasOpenModal = Boolean(confirmDialog || actionReasonModal || selectedVendor || isSidebarOpen);
        if (!hasOpenModal) return;
        const onKeyDown = (e) => {
            if (e.key !== 'Escape') return;
            if (confirmDialog && !confirmBusy) {
                setConfirmDialog(null);
                return;
            }
            if (actionReasonModal && !isSubmitting) {
                setActionReasonModal(null);
                setReasonText('');
                return;
            }
            if (selectedVendor && !isSubmitting) {
                setSelectedVendor(null);
                return;
            }
            if (isSidebarOpen) {
                setIsSidebarOpen(false);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [actionReasonModal, confirmBusy, confirmDialog, isSidebarOpen, isSubmitting, selectedVendor]);

    const handleCopyUid = useCallback(async (uid) => {
        if (!uid) return;
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(uid);
                setCopiedUid(true);
                setTimeout(() => setCopiedUid(false), 1800);
            }
        } catch {
            showFeedback('ℹ️ Select and copy the UID directly from the panel.');
        }
    }, [showFeedback]);

    const handleLogout = async () => {
        await logout();
        navigate('/login');
    };

    useEffect(() => {
        const usersRef = ref(database, 'users');
        const vendorsRef = ref(database, 'vendors');
        const productsRef = ref(database, 'products');
        const ordersRef = ref(database, 'orders');
        const reviewsRef = ref(database, 'reviews');
        const settingsRef = ref(database, 'settings');
        const operationsRef = ref(database, 'admin_operations');

        let settled = 0;
        const markSettled = () => {
            settled++;
            if (settled >= 7) setLoading(false);
        };

        const unsubUsers = onValue(
            usersRef,
            (snap) => {
                const obj = snap.val() || {};
                const list = Object.keys(obj).map((id) => ({ id, ...obj[id] }));
                setData((p) => ({ ...p, users: list }));
                setStats((p) => ({ ...p, totalUsers: list.length }));
                markSettled();
            },
            () => markSettled()
        );

        const unsubVendors = onValue(
            vendorsRef,
            (snap) => {
                const obj = snap.val() || {};
                const list = Object.keys(obj).map((id) => ({
                    id,
                    ...obj[id],
                    approvalStatus: obj[id]?.approvalStatus || 'pending',
                }));
                setData((p) => ({ ...p, vendors: list }));
                setStats((p) => ({
                    ...p,
                    pendingVendors: list.filter((v) => v.approvalStatus === 'pending').length,
                }));
                markSettled();
            },
            () => markSettled()
        );

        const unsubProducts = onValue(
            productsRef,
            (snap) => {
                const obj = snap.val() || {};
                const list = Object.keys(obj).map((id) => ({ id, ...obj[id] }));
                setData((p) => ({ ...p, products: list }));
                setStats((p) => ({ ...p, activeListings: list.length }));
                markSettled();
            },
            () => markSettled()
        );

        const unsubOrders = onValue(
            ordersRef,
            (snap) => {
                const obj = snap.val() || {};
                const list = Object.keys(obj).map((id) => ({ id, ...obj[id] }));
                setData((p) => ({ ...p, orders: list }));
                setStats((p) => ({
                    ...p,
                    pendingOrders: list.filter((o) => (o.orderStatus || o.status || '').toLowerCase() === 'pending').length,
                }));
                markSettled();
            },
            () => markSettled()
        );

        const unsubReviews = onValue(
            reviewsRef,
            (snap) => {
                setRawReviews(snap.val() || {});
                markSettled();
            },
            () => markSettled()
        );

        const unsubSettings = onValue(
            settingsRef,
            (snap) => {
                const s = snap.val() || {};
                const nextSaved = {
                    platformName: s.platformName || DEFAULT_SETTINGS.platformName,
                    supportEmail: s.supportEmail || DEFAULT_SETTINGS.supportEmail,
                    maintenanceMode: s.maintenanceMode || DEFAULT_SETTINGS.maintenanceMode,
                    commission: s.commission ?? DEFAULT_SETTINGS.commission,
                    dashboardLogo: typeof s.dashboardLogo === 'string' ? s.dashboardLogo : '',
                };
                setData((p) => ({ ...p, settings: s }));
                setSavedSettings(nextSaved);
                if (!settingsHydratedRef.current || !settingsDirtyRef.current) {
                    setSettingsForm(nextSaved);
                    setSettingsExternalUpdate(false);
                    setLogoPreviewError(false);
                    settingsHydratedRef.current = true;
                } else {
                    setSettingsExternalUpdate(true);
                }
                markSettled();
            },
            () => markSettled()
        );

        const unsubOperations = onValue(
            operationsRef,
            (snap) => {
                const obj = snap.val() || {};
                const list = Object.keys(obj)
                    .map((id) => ({ operationId: id, ...obj[id] }))
                    .sort((a, b) => Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0));
                setAdminOperations(list);
                markSettled();
            },
            () => {
                setAdminOperations([]);
                markSettled();
            }
        );

        return () => {
            unsubUsers();
            unsubVendors();
            unsubProducts();
            unsubOrders();
            unsubReviews();
            unsubSettings();
            unsubOperations();
        };
    }, []);

    // Section Resolver
    const getSection = () => {
        const path = location.pathname;
        if (path.includes('/admin/vendors')) return 'vendors';
        if (path.includes('/admin/users')) return 'management';
        if (path.includes('/admin/products')) return 'products';
        if (path.includes('/admin/orders')) return 'orders';
        if (path.includes('/admin/reviews')) return 'reviews';
        if (path.includes('/admin/settings')) return 'settings';
        return 'dashboard';
    };

    const section = getSection();
    const adminDisplayName = userProfile?.name || currentUser?.displayName || currentUser?.email?.split('@')[0] || 'Admin';

    const sectionTitles = {
        dashboard: { title: 'Dashboard', sub: `Welcome back, ${adminDisplayName}` },
        vendors: { title: 'Vendor Approvals', sub: 'Review, approve, reject, and moderate vendor stores' },
        management: { title: 'User Management', sub: 'Manage platform users and roles' },
        products: { title: 'Product Listings', sub: 'Moderate & approve vendor product listings' },
        orders: { title: 'Order Management', sub: 'Track and manage marketplace orders' },
        reviews: { title: 'Customer Reviews', sub: 'Respond to customer feedback' },
        settings: { title: 'Platform Settings', sub: 'Configure TerraMart marketplace settings' },
    };

    // Open Reject/Suspend modal safely without stacking backdrops over Vendor Details
    const openReasonModal = useCallback((vendor, action) => {
        setSelectedVendor(null);
        setReasonText('');
        setActionReasonModal({ vendor, action });
    }, []);

    // Admin Vendor Status Transition (Cloud Function first; RTDB & Auth claims tracked separately with recovery)
    const executeVendorStatusChange = async (vendor, newStatus, reason = '') => {
        if (!vendor?.id || isSubmitting) return;
        setIsSubmitting(true);
        const operationKey = `vendor_${vendor.id}_${newStatus}_${Date.now()}`;
        try {
            const callFn = httpsCallable(functions, 'adminSetVendorStatus');
            const res = await callFn({ vendorUid: vendor.id, newStatus, reason, operationKey });
            if (res?.data?.partialFailure) {
                showFeedback(
                    `⚠️ Vendor "${vendor.storeName || vendor.id}" updated to ${newStatus} in RTDB, but custom claims sync is pending (Op: ${res.data.operationId}). Retry in Vendor Approvals > Recovery.`
                );
            } else {
                showFeedback(`✅ Vendor "${vendor.storeName || vendor.id}" marked as ${newStatus}.`);
            }
            setSelectedVendor(null);
            setActionReasonModal(null);
            setReasonText('');
        } catch (fnErr) {
            // Fall back ONLY when Cloud Function endpoint is undeployed/unimplemented (never mask server HTTP 500 or permission errors)
            const unavailable = await isCallableEndpointUnavailable(fnErr, functions, 'adminSetVendorStatus');
            if (unavailable) {
                try {
                    const nowIso = new Date().toISOString();
                    const trimmedReason = String(reason || '').trim();
                    const updates = {
                        [`vendors/${vendor.id}/approvalStatus`]: newStatus,
                        [`vendors/${vendor.id}/statusUpdatedAt`]: nowIso,
                        [`users/${vendor.id}/accountStatus`]: newStatus === 'suspended' ? 'suspended' : 'active',
                        [`users/${vendor.id}/updatedAt`]: nowIso,
                    };
                    if (newStatus === 'approved') {
                        updates[`vendors/${vendor.id}/approvedBy`] = currentUser.uid;
                        updates[`vendors/${vendor.id}/approvedAt`] = nowIso;
                        updates[`vendors/${vendor.id}/rejectionReason`] = null;
                        updates[`vendors/${vendor.id}/suspensionReason`] = null;
                        updates[`vendors/${vendor.id}/suspendedBy`] = null;
                        updates[`vendors/${vendor.id}/suspendedAt`] = null;
                    } else if (newStatus === 'rejected') {
                        updates[`vendors/${vendor.id}/rejectionReason`] = trimmedReason || 'Application did not meet verification requirements.';
                        updates[`vendors/${vendor.id}/reviewedBy`] = currentUser.uid;
                        updates[`vendors/${vendor.id}/reviewedAt`] = nowIso;
                    } else if (newStatus === 'suspended') {
                        updates[`vendors/${vendor.id}/suspendedBy`] = currentUser.uid;
                        updates[`vendors/${vendor.id}/suspendedAt`] = nowIso;
                        updates[`vendors/${vendor.id}/suspensionReason`] = trimmedReason || 'Suspended by administrator.';
                    }

                    // Keep public_products consistent using reservation-aware stock while preserving /products and /orders
                    data.products
                        .filter((p) => p.userId === vendor.id)
                        .forEach((p) => {
                            if (newStatus === 'approved' && p.status === 'approved') {
                                updates[`public_products/${p.id}`] = buildPublicProductPayload(p.id, p, vendor);
                            } else {
                                updates[`public_products/${p.id}`] = null;
                            }
                        });

                    await update(ref(database), updates);
                    showFeedback(`✅ Vendor "${vendor.storeName || vendor.id}" marked as ${newStatus}.`);
                    setSelectedVendor(null);
                    setActionReasonModal(null);
                    setReasonText('');
                } catch (dbErr) {
                    console.error('Vendor status RTDB fallback failed:', dbErr?.code || 'unknown');
                    showFeedback(`❌ Permission error: ${dbErr.message}. Ensure admin custom claims are active (sign out and sign back in if recently granted).`);
                }
            } else {
                console.error('Vendor status update failed:', fnErr?.code || 'unknown');
                showFeedback(`❌ ${fnErr.message || 'Unable to update vendor status.'}`);
            }
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleProductStatusChange = async (product, newStatus) => {
        if (!product?.id || busyProductId) return;
        setBusyProductId(product.id);
        try {
            const callFn = httpsCallable(functions, 'adminSetProductStatus');
            await callFn({ productId: product.id, newStatus });
            showFeedback(`✅ Product "${product.productName || product.name}" ${newStatus}.`);
        } catch (fnErr) {
            if (await isCallableEndpointUnavailable(fnErr, functions, 'adminSetProductStatus')) {
                const vendor = data.vendors.find((v) => v.id === product.userId);
                if (newStatus === 'approved' && (!vendor || vendor.approvalStatus !== 'approved')) {
                    showFeedback('❌ Cannot approve product because its vendor is not approved.');
                    return;
                }
                const nowIso = new Date().toISOString();
                const updates = {
                    [`products/${product.id}/status`]: newStatus,
                    [`products/${product.id}/reviewedBy`]: currentUser.uid,
                    [`products/${product.id}/reviewedAt`]: nowIso,
                    [`public_products/${product.id}`]:
                        newStatus === 'approved' ? buildPublicProductPayload(product.id, product, vendor) : null,
                };
                try {
                    await update(ref(database), updates);
                    showFeedback(`✅ Product "${product.productName || product.name}" ${newStatus}.`);
                } catch (dbErr) {
                    console.error('Product moderation RTDB fallback failed:', dbErr?.code || 'unknown');
                    showFeedback(`❌ ${dbErr.message}`);
                }
            } else {
                console.error('Product moderation failed:', fnErr?.code || 'unknown');
                showFeedback(`❌ ${fnErr.message}`);
            }
        } finally {
            setBusyProductId(null);
        }
    };

    const executeUpdateUserRole = useCallback(async (user, newRole) => {
        const id = user?.id;
        if (!id) return;
        const previousRole = user.role || 'customer';

        setBusyUserId(id);
        try {
            const callFn = httpsCallable(functions, 'adminSetUserRole');
            const res = await callFn({ targetUid: id, newRole });
            if (res?.data?.partialFailure) {
                showFeedback(`⚠️ Role updated to ${newRole} in database, but custom claims sync is pending (Op: ${res.data.operationId}).`);
            } else if (res?.data?.unpublishedProductsCount > 0) {
                showFeedback(`✅ Role updated to ${newRole}. Unpublished ${res.data.unpublishedProductsCount} product(s); historical orders preserved.`);
            } else {
                showFeedback(`✅ Role updated to ${newRole}.`);
            }
        } catch (fnErr) {
            if (await isCallableEndpointUnavailable(fnErr, functions, 'adminSetUserRole')) {
                try {
                    const nowIso = new Date().toISOString();
                    const updates = {
                        [`users/${id}/role`]: newRole,
                        [`users/${id}/updatedAt`]: nowIso,
                    };
                    const existingVendor = data.vendors.find((v) => v.id === id);

                    if (newRole === 'vendor') {
                        if (!existingVendor) {
                            updates[`vendors/${id}`] = buildVendorInitializationPayload(id, user, nowIso);
                        } else {
                            const safeStatus =
                                existingVendor.approvalStatus === 'rejected' || existingVendor.approvalStatus === 'suspended'
                                    ? existingVendor.approvalStatus
                                    : 'pending';
                            updates[`vendors/${id}/approvalStatus`] = safeStatus;
                            updates[`vendors/${id}/statusUpdatedAt`] = nowIso;
                        }
                        data.products
                            .filter((p) => p.userId === id)
                            .forEach((p) => {
                                updates[`public_products/${p.id}`] = null;
                            });
                    } else if (previousRole === 'vendor') {
                        if (existingVendor) {
                            updates[`vendors/${id}/approvalStatus`] = 'suspended';
                            updates[`vendors/${id}/statusUpdatedAt`] = nowIso;
                            updates[`vendors/${id}/suspendedBy`] = currentUser?.uid || 'admin';
                            updates[`vendors/${id}/suspendedAt`] = nowIso;
                            updates[`vendors/${id}/suspensionReason`] = 'Account role changed by administrator.';
                        }
                        data.products
                            .filter((p) => p.userId === id)
                            .forEach((p) => {
                                updates[`public_products/${p.id}`] = null;
                            });
                    }

                    await update(ref(database), updates);
                    showFeedback(`⚠️ Role updated to ${newRole} in RTDB (deploy Cloud Functions to sync Auth custom claims).`);
                } catch (dbErr) {
                    console.error('Role update RTDB fallback failed:', dbErr?.code || 'unknown');
                    showFeedback(`❌ Failed to update role: ${dbErr.message || 'Permission denied.'}`);
                }
            } else {
                console.error('Role update failed:', fnErr?.code || 'unknown');
                showFeedback(`❌ ${fnErr.message || 'Failed to update user role.'}`);
            }
        } finally {
            setBusyUserId(null);
        }
    }, [currentUser?.uid, data.products, data.vendors, showFeedback]);

    const handleUpdateUserRole = useCallback((user, newRole) => {
        const id = user?.id;
        if (!id || busyUserId) return;
        const previousRole = user.role || 'customer';
        if (previousRole === newRole) return;

        if (id === currentUser?.uid && newRole !== 'admin') {
            showFeedback('❌ You cannot demote your own active admin account.');
            return;
        }

        const label = user.email || user.name || id;
        let confirmMsg = `Change role for "${label}" from "${previousRole}" to "${newRole}"?`;
        let tone = 'primary';
        if (previousRole === 'vendor' && newRole !== 'vendor') {
            confirmMsg = `Demoting vendor "${label}" to "${newRole}" will suspend their vendor profile and unpublish their public listings while preserving historical orders. Continue?`;
            tone = 'danger';
        } else if (newRole === 'vendor') {
            confirmMsg = `Assigning vendor role to "${label}" will initialize a pending vendor profile requiring admin approval before publishing products. Continue?`;
            tone = 'warning';
        } else if (newRole === 'admin') {
            confirmMsg = `Grant administrator privileges to "${label}"?`;
            tone = 'warning';
        }

        setConfirmDialog({
            title: 'Confirm Role Change',
            message: confirmMsg,
            confirmLabel: `Set Role to ${newRole}`,
            tone,
            onConfirm: () => executeUpdateUserRole(user, newRole),
        });
    }, [busyUserId, currentUser?.uid, executeUpdateUserRole, showFeedback]);

    const executeToggleCustomerStatus = useCallback(async (user, nextStatus, actionLabel) => {
        const id = user?.id;
        if (!id) return;

        setBusyUserId(id);
        try {
            const callFn = httpsCallable(functions, 'adminSetUserAccountStatus');
            const res = await callFn({ targetUid: id, newStatus: nextStatus });
            if (res?.data?.partialFailure) {
                showFeedback(`⚠️ Customer marked ${nextStatus} in database, but custom claims sync is pending (Op: ${res.data.operationId}).`);
            } else {
                showFeedback(`✅ Customer account ${nextStatus === 'suspended' ? 'suspended' : 'reactivated'}.`);
            }
        } catch (fnErr) {
            if (await isCallableEndpointUnavailable(fnErr, functions, 'adminSetUserAccountStatus')) {
                try {
                    const nowIso = new Date().toISOString();
                    await update(ref(database, `users/${id}`), {
                        accountStatus: nextStatus,
                        statusUpdatedAt: nowIso,
                        statusUpdatedBy: currentUser?.uid || 'admin',
                        suspensionReason: nextStatus === 'suspended' ? 'Account suspended by administrator.' : null,
                        updatedAt: nowIso,
                    });
                    showFeedback(`✅ Customer account ${nextStatus === 'suspended' ? 'suspended' : 'reactivated'}.`);
                } catch (dbErr) {
                    console.error('Customer status RTDB update failed:', dbErr?.code || 'unknown');
                    showFeedback(`❌ Failed to ${actionLabel} account: ${dbErr.message || 'Permission denied.'}`);
                }
            } else {
                console.error('Customer status update failed:', fnErr?.code || 'unknown');
                showFeedback(`❌ ${fnErr.message || `Failed to ${actionLabel} account.`}`);
            }
        } finally {
            setBusyUserId(null);
        }
    }, [currentUser?.uid, showFeedback]);

    const handleToggleCustomerStatus = useCallback((user) => {
        const id = user?.id;
        if (!id || busyUserId) return;
        if (id === currentUser?.uid) {
            showFeedback('❌ Cannot suspend your own active admin account.');
            return;
        }
        if ((user.role || 'customer') !== 'customer') {
            showFeedback('❌ Use Vendor Approvals to manage vendor account suspensions.');
            return;
        }

        const currentStatus = user.accountStatus || (user.status === 'inactive' ? 'suspended' : 'active');
        const nextStatus = currentStatus === 'suspended' ? 'active' : 'suspended';
        const actionLabel = nextStatus === 'suspended' ? 'suspend' : 'reactivate';

        setConfirmDialog({
            title: nextStatus === 'suspended' ? 'Suspend Customer Account' : 'Reactivate Customer Account',
            message: `Are you sure you want to ${actionLabel} customer "${user.email || user.name || id}"?`,
            confirmLabel: nextStatus === 'suspended' ? 'Suspend Account' : 'Reactivate Account',
            tone: nextStatus === 'suspended' ? 'danger' : 'primary',
            onConfirm: () => executeToggleCustomerStatus(user, nextStatus, actionLabel),
        });
    }, [busyUserId, currentUser?.uid, executeToggleCustomerStatus, showFeedback]);

    const handleRetryOperation = useCallback(async (op) => {
        const opId = op?.operationId;
        if (!opId || retryingOpId || !isOperationRetryEligible(op)) return;

        setRetryingOpId(opId);
        showFeedback(`🔄 Retrying operation ${opId}…`);
        try {
            const callFn = httpsCallable(functions, 'adminRetryOperation');
            const res = await callFn({ operationId: opId });
            const r = res?.data || {};
            if (r.alreadyCompleted || r.status === 'completed') {
                showFeedback(`✅ Operation "${opId}" recovered and completed.`);
            } else {
                showFeedback(`⚠️ Operation "${opId}" still pending (${r.status || 'partial'}). Check auth state and retry.`);
            }
        } catch (err) {
            console.error('Operation retry failed:', err?.code || 'unknown');
            showFeedback(`❌ Retry failed for "${opId}": ${err.message || 'Unable to complete operation.'}`);
        } finally {
            setRetryingOpId(null);
        }
    }, [retryingOpId, showFeedback]);

    const executeReconcileLegacyVendor = useCallback(async (user) => {
        const uid = user?.id;
        if (!uid) return;
        const label = user.email || user.name || uid;

        setReconcilingVendorId(uid);
        try {
            const callFn = httpsCallable(functions, 'adminReconcileLegacyVendor');
            const res = await callFn({ targetUid: uid });
            if (res?.data?.alreadyExists) {
                showFeedback(`ℹ️ Vendor profile for "${label}" already exists.`);
            } else if (res?.data?.partialFailure) {
                showFeedback(`⚠️ Pending vendor profile created for "${label}", but custom claims sync is pending (Op: ${res.data.operationId}).`);
            } else {
                showFeedback(`✅ Reconciled legacy vendor "${label}" as Pending Approval.`);
            }
        } catch (fnErr) {
            if (await isCallableEndpointUnavailable(fnErr, functions, 'adminReconcileLegacyVendor')) {
                try {
                    const nowIso = new Date().toISOString();
                    await update(ref(database), {
                        [`vendors/${uid}`]: {
                            ...buildVendorInitializationPayload(uid, user, nowIso),
                            reconciledLegacy: true,
                        },
                    });
                    showFeedback(`⚠️ Reconciled legacy vendor "${label}" in RTDB as Pending (deploy Cloud Functions to sync custom claims).`);
                } catch (dbErr) {
                    console.error('Legacy vendor RTDB reconciliation failed:', dbErr?.code || 'unknown');
                    showFeedback(`❌ Failed to reconcile legacy vendor: ${dbErr.message || 'Permission denied.'}`);
                }
            } else {
                console.error('Legacy vendor reconciliation failed:', fnErr?.code || 'unknown');
                showFeedback(`❌ ${fnErr.message || 'Failed to reconcile legacy vendor.'}`);
            }
        } finally {
            setReconcilingVendorId(null);
        }
    }, [showFeedback]);

    const handleReconcileLegacyVendor = useCallback((user) => {
        const uid = user?.id;
        if (!uid || reconcilingVendorId) return;
        const label = user.email || user.name || uid;

        setConfirmDialog({
            title: 'Reconcile Legacy Vendor',
            message: `Create a pending vendor profile for legacy vendor "${label}"?\n\nThey will remain pending until explicitly approved.`,
            confirmLabel: 'Create Pending Profile',
            tone: 'primary',
            onConfirm: () => executeReconcileLegacyVendor(user),
        });
    }, [executeReconcileLegacyVendor, reconcilingVendorId]);

    const executeDeleteProduct = useCallback(async (id) => {
        if (!id) return;
        setBusyProductId(id);
        try {
            await update(ref(database), {
                [`products/${id}`]: null,
                [`public_products/${id}`]: null,
            });
            showFeedback('🗑️ Product removed.');
        } catch (err) {
            console.error('Product deletion failed:', err?.code || 'unknown');
            showFeedback(`❌ Failed to remove product: ${err.message || 'Permission or network error.'}`);
        } finally {
            setBusyProductId(null);
        }
    }, [showFeedback]);

    const handleDeleteProduct = useCallback((id) => {
        if (!id || busyProductId) return;
        setConfirmDialog({
            title: 'Remove Product Listing',
            message: 'Are you sure you want to remove this product?\n\nThis action deletes the listing from the marketplace catalog.',
            confirmLabel: 'Delete Product',
            tone: 'danger',
            onConfirm: () => executeDeleteProduct(id),
        });
    }, [busyProductId, executeDeleteProduct]);

    const executeUpdateOrder = useCallback(async (id, nextStatus, previousStatus) => {
        setUpdatingOrderId(id);
        setOrderStatusOverrides((prev) => ({ ...prev, [id]: nextStatus }));

        try {
            const callFn = httpsCallable(functions, 'adminUpdateOrderStatus');
            const res = await callFn({ orderId: id, nextStatus });
            const r = res?.data || {};
            if (r.alreadyCancelled) {
                showFeedback('ℹ️ Order was already cancelled; no duplicate inventory restored.');
            } else if (nextStatus === 'Cancelled') {
                const refundMsg = r.refundStatus === 'pending_manual_refund'
                    ? ' Payment remains "paid" (manual refund pending).'
                    : '';
                showFeedback(
                    `✅ Order cancelled (restored ${r.inventoryRestoredCount || 0} item(s), released ${r.reservationsReleasedCount || 0} reservation(s)).${refundMsg}`
                );
            } else {
                showFeedback(`✅ Order status updated to ${nextStatus}.`);
            }
        } catch (fnErr) {
            if (await isCallableEndpointUnavailable(fnErr, functions, 'adminUpdateOrderStatus')) {
                if (nextStatus === 'Cancelled') {
                    console.error('Order cancellation blocked: adminUpdateOrderStatus unavailable.');
                    showFeedback('❌ Order cancellation requires Cloud Function adminUpdateOrderStatus for safe inventory reconciliation.');
                } else {
                    try {
                        await update(ref(database, `orders/${id}`), {
                            orderStatus: nextStatus,
                            status: nextStatus,
                            updatedAt: new Date().toISOString(),
                        });
                        showFeedback(`✅ Order status updated to ${nextStatus}.`);
                    } catch (dbErr) {
                        console.error('Order update RTDB fallback failed:', dbErr?.code || 'unknown');
                        showFeedback(`❌ Failed to update order status (reverted to ${previousStatus}): ${dbErr.message || 'Permission or network error.'}`);
                    }
                }
            } else {
                console.error('Order update failed:', fnErr?.code || 'unknown');
                showFeedback(`❌ Failed to update order status (reverted to ${previousStatus}): ${fnErr.message || 'Permission or transition error.'}`);
            }
        } finally {
            setOrderStatusOverrides((prev) => {
                const next = { ...prev };
                delete next[id];
                return next;
            });
            setUpdatingOrderId(null);
        }
    }, [showFeedback]);

    const handleUpdateOrder = useCallback((id, nextStatus) => {
        if (!id || updatingOrderId) return;
        if (!ALLOWED_ORDER_STATUSES.includes(nextStatus)) {
            showFeedback('❌ Invalid order status selected.');
            return;
        }

        const currentOrder = data.orders.find((o) => o.id === id);
        const previousStatus = currentOrder?.orderStatus || currentOrder?.status || 'Pending';
        if (nextStatus === previousStatus) return;

        const allowedNext = getAllowedOrderTransitions(previousStatus);
        if (!allowedNext.includes(nextStatus)) {
            showFeedback(`❌ Transition from ${previousStatus} to ${nextStatus} is not permitted.`);
            return;
        }

        if (nextStatus === 'Cancelled') {
            const pStatus = String(currentOrder?.paymentStatus || 'pending').toLowerCase();
            const refundNotice = pStatus === 'paid'
                ? 'Payment was already captured — status will remain "paid" with "pending_manual_refund" until processed manually.'
                : 'Unpaid order reservations will be released back to available stock.';
            setConfirmDialog({
                title: `Cancel Order #${id.substring(0, 10)}`,
                message: `Are you sure you want to cancel this order?\n\n${refundNotice}\nThis cannot be undone.`,
                confirmLabel: 'Confirm Cancellation',
                tone: 'danger',
                onConfirm: () => executeUpdateOrder(id, nextStatus, previousStatus),
            });
            return;
        }

        executeUpdateOrder(id, nextStatus, previousStatus);
    }, [data.orders, executeUpdateOrder, showFeedback, updatingOrderId]);

    const executeDeleteUser = useCallback(async (user) => {
        const userId = user?.id;
        if (!userId) return;
        const label = user.email || user.name || userId;

        setBusyUserId(userId);
        try {
            const callFn = httpsCallable(functions, 'adminDeleteUser');
            const res = await callFn({ targetUid: userId });
            const r = res?.data || {};
            if (r.partialFailure) {
                showFeedback(`⚠️ Auth account deleted, but RTDB cleanup requires retry (Op: ${r.operationId}).`);
            } else {
                const preservedNote = r.preservedOrdersCount > 0 ? ` (${r.preservedOrdersCount} historical order(s) preserved)` : '';
                showFeedback(`🗑️ User "${label}" deleted cleanly.${preservedNote}`);
            }
        } catch (err) {
            console.error('User deletion failed:', err?.code || 'unknown');
            if (await isCallableEndpointUnavailable(err, functions, 'adminDeleteUser')) {
                showFeedback(`❌ ${formatCallableFailureMessage(err, true, 'delete user accounts securely', 'adminDeleteUser')}`);
            } else {
                showFeedback(`❌ Failed to delete user: ${err.message || 'Operation aborted; records preserved.'}`);
            }
        } finally {
            setBusyUserId(null);
        }
    }, [showFeedback]);

    const handleDeleteUser = useCallback((user) => {
        const userId = user?.id;
        if (!userId || busyUserId) return;
        if (userId === currentUser?.uid) {
            showFeedback('❌ Cannot delete your own active admin account.');
            return;
        }

        const label = user.email || user.name || userId;
        setConfirmDialog({
            title: 'Delete User Account',
            message: `Delete user "${label}"?\n\nThis will delete their Firebase Auth login, user profile, cart, wishlist, and unreferenced vendor listings. Historical order records will be preserved.`,
            confirmLabel: 'Delete User',
            tone: 'danger',
            onConfirm: () => executeDeleteUser(user),
        });
    }, [busyUserId, currentUser?.uid, executeDeleteUser, showFeedback]);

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

    const handleSendReply = async (review) => {
        const path = review?.rtdbPath;
        if (!path || !replyText.trim() || isSubmitting) return;
        setIsSubmitting(true);
        try {
            await update(ref(database, path), {
                adminResponse: replyText.trim(),
                adminResponded: true,
                respondedAt: new Date().toISOString(),
            });
            setReplyingTo(null);
            setReplyText('');
            showFeedback('✅ Response sent.');
        } catch (err) {
            console.error('Review reply failed:', err?.code || 'unknown');
            showFeedback(`❌ Failed to send response: ${err.message || 'Permission or network error.'}`);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleEditReply = async (review) => {
        const path = review?.rtdbPath;
        if (!path || !editReplyText.trim() || isSubmitting) return;
        setIsSubmitting(true);
        try {
            await update(ref(database, path), {
                adminResponse: editReplyText.trim(),
                adminResponded: true,
                updatedAt: new Date().toISOString(),
            });
            setEditingReply(null);
            setEditReplyText('');
            showFeedback('✅ Response updated.');
        } catch (err) {
            console.error('Review reply edit failed:', err?.code || 'unknown');
            showFeedback(`❌ Failed to update response: ${err.message || 'Permission or network error.'}`);
        } finally {
            setIsSubmitting(false);
        }
    };

    const logoValidation = useMemo(
        () => validateDashboardLogoUrl(settingsForm.dashboardLogo),
        [settingsForm.dashboardLogo]
    );

    const handleResetSettings = useCallback(() => {
        setSettingsForm(savedSettings);
        setSettingsExternalUpdate(false);
        setLogoPreviewError(false);
        showFeedback('ℹ️ Reverted unsaved settings changes.');
    }, [savedSettings, showFeedback]);

    const handleLoadLatestSettings = useCallback(() => {
        setSettingsForm(savedSettings);
        setSettingsExternalUpdate(false);
        setLogoPreviewError(false);
        showFeedback('ℹ️ Loaded latest marketplace settings from database.');
    }, [savedSettings, showFeedback]);

    const handleSaveSettings = async (e) => {
        e.preventDefault();
        if (isSavingSettings) return;

        if (!settingsForm.platformName.trim()) {
            showFeedback('❌ Platform Name cannot be empty.');
            return;
        }
        if (!settingsForm.supportEmail.trim()) {
            showFeedback('❌ Support Email cannot be empty.');
            return;
        }
        if (!logoValidation.valid) {
            showFeedback(`❌ ${logoValidation.error}`);
            return;
        }
        if (logoValidation.normalized && logoPreviewError) {
            showFeedback('❌ Dashboard logo image could not be loaded. Previous logo preserved.');
            return;
        }

        const commissionNum = Number(settingsForm.commission);
        if (!Number.isFinite(commissionNum) || commissionNum < 0 || commissionNum > 50) {
            showFeedback('❌ Commission fee must be between 0% and 50%.');
            return;
        }

        setIsSavingSettings(true);
        try {
            const payload = {
                platformName: settingsForm.platformName.trim(),
                supportEmail: settingsForm.supportEmail.trim(),
                maintenanceMode: settingsForm.maintenanceMode === 'on' ? 'on' : 'off',
                commission: commissionNum,
                dashboardLogo: logoValidation.normalized || null,
                updatedAt: new Date().toISOString(),
            };
            await update(ref(database, 'settings'), payload);
            const committed = {
                platformName: payload.platformName,
                supportEmail: payload.supportEmail,
                maintenanceMode: payload.maintenanceMode,
                commission: payload.commission,
                dashboardLogo: logoValidation.normalized,
            };
            setSavedSettings(committed);
            setSettingsForm(committed);
            setSettingsExternalUpdate(false);
            showFeedback('✅ Marketplace settings saved.');
        } catch (err) {
            console.error('Failed to save settings:', err?.code || 'unknown');
            showFeedback('❌ Failed to save settings: ' + (err.message || 'Permission or network error.'));
        } finally {
            setIsSavingSettings(false);
        }
    };

    // Filtered vendors list (preserves vendorFilterTab status filtering + optional search)
    const filteredVendors = useMemo(() => {
        const q = vendorSearch.trim().toLowerCase();
        return data.vendors.filter((v) => {
            if (vendorFilterTab !== 'all' && (v.approvalStatus || 'pending') !== vendorFilterTab) {
                return false;
            }
            if (!q) return true;
            const fields = [v.storeName, v.businessName, v.ownerName, v.email, v.category, v.ownerUid, v.id];
            return fields.some((val) => typeof val === 'string' && val.toLowerCase().includes(q));
        });
    }, [data.vendors, vendorFilterTab, vendorSearch]);

    // Normalized reviews supporting both /reviews/{productId}/{reviewId} and legacy flat /reviews/{reviewId}
    const normalizedReviews = useMemo(
        () => normalizeReviewsTree(rawReviews, data.products),
        [rawReviews, data.products]
    );

    useEffect(() => {
        setStats((p) => (p.newReviews === normalizedReviews.length ? p : { ...p, newReviews: normalizedReviews.length }));
    }, [normalizedReviews.length]);

    // Sorted recent orders for Overview (using true timestamps, never key order)
    const recentOrders = useMemo(
        () => filterAndSortOrders(data.orders, { sortBy: 'newest' }).slice(0, 5),
        [data.orders]
    );

    // Filtered & paginated Users
    const filteredUsers = useMemo(
        () => filterAndSortUsers(data.users, userFilters),
        [data.users, userFilters]
    );
    const pagedUsers = useMemo(
        () => paginateItems(filteredUsers, userPage, TABLE_PAGE_SIZE),
        [filteredUsers, userPage]
    );

    // Dynamic categories & vendors for Product filters
    const productCategories = useMemo(() => {
        const cats = new Set(data.products.map((p) => p.category || 'General').filter(Boolean));
        return Array.from(cats).sort((a, b) => a.localeCompare(b));
    }, [data.products]);

    const productVendorOptions = useMemo(() => {
        const map = new Map();
        data.vendors.forEach((v) => map.set(v.id, v.storeName || v.businessName || v.ownerName || v.id));
        data.products.forEach((p) => {
            if (p.userId && !map.has(p.userId)) {
                map.set(p.userId, p.vendorName || p.storeName || p.userId.slice(0, 10));
            }
        });
        return Array.from(map.entries())
            .map(([id, label]) => ({ id, label }))
            .sort((a, b) => a.label.localeCompare(b.label));
    }, [data.products, data.vendors]);

    // Filtered & paginated Products
    const filteredProducts = useMemo(
        () => filterAndSortProducts(data.products, productFilters),
        [data.products, productFilters]
    );
    const pagedProducts = useMemo(
        () => paginateItems(filteredProducts, productPage, TABLE_PAGE_SIZE),
        [filteredProducts, productPage]
    );

    // Filtered & paginated Orders
    const filteredOrders = useMemo(
        () => filterAndSortOrders(data.orders, orderFilters),
        [data.orders, orderFilters]
    );
    const pagedOrders = useMemo(
        () => paginateItems(filteredOrders, orderPage, TABLE_PAGE_SIZE),
        [filteredOrders, orderPage]
    );

    // Filtered & paginated Reviews
    const filteredReviews = useMemo(
        () => filterAndSortReviews(normalizedReviews, reviewFilters),
        [normalizedReviews, reviewFilters]
    );
    const pagedReviews = useMemo(
        () => paginateItems(filteredReviews, reviewPage, REVIEW_PAGE_SIZE),
        [filteredReviews, reviewPage]
    );

    // Unresolved partial failures / failed operations tracked in /admin_operations
    const unresolvedOperations = useMemo(
        () => adminOperations.filter((op) => op.status !== 'completed'),
        [adminOperations]
    );
    const retryableOperationsCount = useMemo(
        () => unresolvedOperations.filter(isOperationRetryEligible).length,
        [unresolvedOperations]
    );

    // Legacy vendor accounts where /users/{uid}.role === 'vendor' but /vendors/{uid} is missing
    const legacyVendorUsers = useMemo(() => {
        const vendorIds = new Set(data.vendors.map((v) => v.id));
        return data.users.filter((u) => (u.role || '').toLowerCase() === 'vendor' && !vendorIds.has(u.id));
    }, [data.users, data.vendors]);

    // ─── Section Renderers ───────────────────────────────────────────────────

    const renderDashboardOverview = () => {
        const pendingVendorPreview = data.vendors.filter((v) => v.approvalStatus === 'pending').slice(0, 5);
        const latestReviewsPreview = normalizedReviews.slice(0, 3);
        return (
            <div className="fade-up">
                <div className="admin-stats-grid">
                    {[
                        {
                            to: '/admin/users',
                            icon: 'users-cog',
                            bg: '#E9F5EE',
                            color: '#123D2C',
                            label: 'Total Users',
                            value: stats.totalUsers,
                            trend: 'Registered',
                            up: true,
                        },
                        {
                            to: '/admin/vendors',
                            icon: 'store',
                            bg: '#FFFBEB',
                            color: '#D97706',
                            label: 'Pending Vendors',
                            value: stats.pendingVendors,
                            trend: stats.pendingVendors > 0 ? 'Needs Review' : 'All Reviewed',
                            up: stats.pendingVendors === 0,
                        },
                        {
                            to: '/admin/products',
                            icon: 'box-open',
                            bg: '#EFF6FF',
                            color: '#1D4ED8',
                            label: 'Catalog Products',
                            value: stats.activeListings,
                            trend: 'Total',
                            up: true,
                        },
                        {
                            to: '/admin/orders',
                            icon: 'hourglass-half',
                            bg: '#FEF2F2',
                            color: '#DC2626',
                            label: 'Pending Orders',
                            value: stats.pendingOrders,
                            trend: stats.pendingOrders > 0 ? 'Active' : 'Clear',
                            up: stats.pendingOrders === 0,
                        },
                    ].map((card) => (
                        <button
                            key={card.to}
                            type="button"
                            className="admin-stat-card"
                            onClick={() => navigate(card.to)}
                        >
                            <div className="stat-header">
                                <div className="stat-icon" style={{ background: card.bg, color: card.color }}>
                                    <i className={`fas fa-${card.icon}`} aria-hidden="true"></i>
                                </div>
                                <span className={`stat-trend ${card.up ? 'trend-up' : 'trend-down'}`}>
                                    {card.trend}
                                </span>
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

                <div className="admin-content-layout">
                    <div className="admin-panel-card">
                        <div className="panel-header">
                            <h2>
                                <i className="fas fa-store" style={{ color: 'var(--tm-emerald-dark)' }} aria-hidden="true"></i>
                                Pending Vendor Applications
                            </h2>
                            <button type="button" className="btn-link" onClick={() => navigate('/admin/vendors')}>
                                Manage Vendors →
                            </button>
                        </div>
                        <div className="table-responsive">
                            <table className="admin-table">
                                <thead>
                                    <tr><th>Store</th><th>Owner</th><th>Submitted</th><th>Actions</th></tr>
                                </thead>
                                <tbody>
                                    {pendingVendorPreview.map((v) => (
                                        <tr key={v.id}>
                                            <td style={{ fontWeight: 600 }}>{v.storeName || v.businessName || 'Unnamed Store'}</td>
                                            <td>{v.ownerName || v.email || '—'}</td>
                                            <td style={{ fontSize: '0.8rem', color: 'var(--tm-muted)' }}>
                                                {v.createdAt ? new Date(v.createdAt).toLocaleDateString() : 'Legacy'}
                                            </td>
                                            <td>
                                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                                    <button
                                                        type="button"
                                                        className="btn-soft-success"
                                                        disabled={isSubmitting}
                                                        onClick={() => executeVendorStatusChange(v, 'approved')}
                                                    >
                                                        Approve
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="btn-secondary"
                                                        style={{ height: 34, padding: '0 10px', fontSize: '0.8rem' }}
                                                        onClick={() => setSelectedVendor(v)}
                                                    >
                                                        Details
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                    {pendingVendorPreview.length === 0 && (
                                        <tr><td colSpan="4"><EmptyState icon="check-circle" message="No pending vendor applications" /></td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    <div className="admin-panel-card">
                        <div className="panel-header">
                            <h2>
                                <i className="fas fa-receipt" style={{ color: 'var(--admin-secondary)' }} aria-hidden="true"></i>
                                Recent Orders
                            </h2>
                            <button type="button" className="btn-link" onClick={() => navigate('/admin/orders')}>
                                View All →
                            </button>
                        </div>
                        <div className="table-responsive">
                            <table className="admin-table">
                                <thead>
                                    <tr><th>Order ID</th><th>Customer</th><th>Status</th><th>Total</th></tr>
                                </thead>
                                <tbody>
                                    {recentOrders.map((order) => (
                                        <tr key={order.id}>
                                            <td style={{ fontFamily: 'monospace', fontSize: '0.8rem', color: 'var(--tm-muted)' }}>
                                                #{order.id.substring(0, 8)}
                                            </td>
                                            <td style={{ fontWeight: 600 }}>{order.customerName || 'Customer'}</td>
                                            <td>
                                                <span className={`status-badge status-${(order.orderStatus || order.status || 'pending').toLowerCase()}`}>
                                                    {order.orderStatus || order.status || 'Pending'}
                                                </span>
                                            </td>
                                            <td style={{ fontWeight: 700, color: 'var(--tm-forest)' }}>
                                                ${Number(order.amount ?? order.totalPrice ?? order.total ?? 0).toFixed(2)}
                                            </td>
                                        </tr>
                                    ))}
                                    {recentOrders.length === 0 && (
                                        <tr><td colSpan="4"><EmptyState icon="receipt" message="No orders yet" /></td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>

                <div className="admin-panel-card" style={{ marginTop: '1.25rem' }}>
                    <div className="panel-header">
                        <div className="panel-header-meta">
                            <h2>
                                <i className="fas fa-comment-dots" style={{ color: 'var(--tm-emerald-dark)' }} aria-hidden="true"></i>
                                Customer Reviews
                            </h2>
                            <span className="status-badge status-approved">
                                {stats.newReviews} Total Review{stats.newReviews === 1 ? '' : 's'}
                            </span>
                        </div>
                        <button type="button" className="btn-link" onClick={() => navigate('/admin/reviews')}>
                            View All →
                        </button>
                    </div>

                    {latestReviewsPreview.length === 0 ? (
                        <EmptyState icon="comments" message="No customer reviews yet." />
                    ) : (
                        <div className="overview-reviews-grid">
                            {latestReviewsPreview.map((review) => (
                                <div key={review.rtdbPath} className="overview-review-card">
                                    <div className="overview-review-top">
                                        <div className="overview-reviewer">
                                            <div className="reviewer-avatar" style={{ width: 34, height: 34, fontSize: '0.85rem' }}>
                                                {(review.userName || 'C').charAt(0).toUpperCase()}
                                            </div>
                                            <div style={{ minWidth: 0 }}>
                                                <h4>{review.userName || 'Verified Customer'}</h4>
                                                <p>{review.productName || 'Product Feedback'}</p>
                                            </div>
                                        </div>
                                        <div className="overview-review-rating">
                                            <StarRating rating={review.rating ?? 0} hasRating={review.rating !== null} />
                                            {review.rating !== null && <span>{Number(review.rating).toFixed(1)}</span>}
                                        </div>
                                    </div>

                                    <p className="overview-review-comment">
                                        {review.comment || 'No written comment provided.'}
                                    </p>

                                    <div className="overview-review-footer">
                                        <span className={`status-badge ${review.adminResponded ? 'status-replied' : 'status-needs-reply'}`}>
                                            {review.adminResponded ? 'Replied' : 'Needs Reply'}
                                        </span>
                                        {review.displayDate && (
                                            <span className="review-date">{review.displayDate}</span>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>
        );
    };

    const renderVendorManagement = () => {
        const pendingCount = data.vendors.filter((v) => v.approvalStatus === 'pending').length;
        const approvedCount = data.vendors.filter((v) => v.approvalStatus === 'approved').length;
        const restrictedCount = data.vendors.filter(
            (v) => v.approvalStatus === 'rejected' || v.approvalStatus === 'suspended'
        ).length;
        const hasVendorFilters = vendorFilterTab !== 'all' || vendorSearch.trim() !== '';
        const hasUnresolvedOps = unresolvedOperations.length > 0;
        const showRecoveryBody = hasUnresolvedOps || !recoveryCollapsed;

        return (
            <div className="fade-up section-stack">
                <div className="section-summary-strip" aria-label="Vendor summary metrics">
                    <button
                        type="button"
                        className={`summary-chip-card ${vendorFilterTab === 'all' ? 'is-selected' : ''}`}
                        onClick={() => setVendorFilterTab('all')}
                    >
                        <span className="summary-chip-label">Total Stores</span>
                        <strong className="summary-chip-value">{data.vendors.length}</strong>
                    </button>
                    <button
                        type="button"
                        className={`summary-chip-card ${vendorFilterTab === 'pending' ? 'is-selected' : ''}`}
                        onClick={() => setVendorFilterTab('pending')}
                    >
                        <span className="summary-chip-label">Pending Review</span>
                        <strong className="summary-chip-value summary-chip-value--warning">{pendingCount}</strong>
                    </button>
                    <button
                        type="button"
                        className={`summary-chip-card ${vendorFilterTab === 'approved' ? 'is-selected' : ''}`}
                        onClick={() => setVendorFilterTab('approved')}
                    >
                        <span className="summary-chip-label">Approved Active</span>
                        <strong className="summary-chip-value summary-chip-value--success">{approvedCount}</strong>
                    </button>
                    <button
                        type="button"
                        className={`summary-chip-card ${vendorFilterTab === 'suspended' || vendorFilterTab === 'rejected' ? 'is-selected' : ''}`}
                        onClick={() => setVendorFilterTab(vendorFilterTab === 'suspended' ? 'rejected' : 'suspended')}
                    >
                        <span className="summary-chip-label">Rejected / Suspended</span>
                        <strong className="summary-chip-value summary-chip-value--danger">{restrictedCount}</strong>
                    </button>
                </div>

                <div className="admin-panel-card">
                    <div className="panel-header">
                        <div className="panel-header-meta">
                            <h2>Vendor Applications &amp; Stores</h2>
                            <span className="status-badge status-neutral">
                                {filteredVendors.length} of {data.vendors.length} Stores
                            </span>
                        </div>
                    </div>

                    <div className="admin-filter-toolbar">
                        <div className="admin-search-wrap">
                            <i className="fas fa-search" aria-hidden="true"></i>
                            <input
                                type="search"
                                className="admin-filter-input"
                                placeholder="Search by store name, owner, email, or UID…"
                                aria-label="Search vendors"
                                value={vendorSearch}
                                onChange={(e) => setVendorSearch(e.target.value)}
                            />
                        </div>
                        <select
                            className={`admin-filter-select ${vendorFilterTab !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter vendors by approval status"
                            value={vendorFilterTab}
                            onChange={(e) => setVendorFilterTab(e.target.value)}
                        >
                            <option value="all">All Statuses ({data.vendors.length})</option>
                            <option value="pending">Pending ({pendingCount})</option>
                            <option value="approved">Approved ({approvedCount})</option>
                            <option value="rejected">Rejected ({data.vendors.filter((v) => v.approvalStatus === 'rejected').length})</option>
                            <option value="suspended">Suspended ({data.vendors.filter((v) => v.approvalStatus === 'suspended').length})</option>
                        </select>
                        {hasVendorFilters && (
                            <button
                                type="button"
                                className="admin-clear-filters-btn"
                                onClick={() => {
                                    setVendorFilterTab('all');
                                    setVendorSearch('');
                                }}
                            >
                                Clear Filters
                            </button>
                        )}
                    </div>

                    <div className="table-responsive">
                        <table className="admin-table">
                            <thead>
                                <tr>
                                    <th>Store</th>
                                    <th>Owner &amp; Contact</th>
                                    <th>Category</th>
                                    <th>Submitted</th>
                                    <th>Status</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filteredVendors.map((v) => {
                                    const status = (v.approvalStatus || 'pending').toLowerCase();
                                    return (
                                        <tr key={v.id}>
                                            <td>
                                                <div className="cell-primary">{v.storeName || v.businessName || 'Unnamed Store'}</div>
                                                <code className="uid-subtle">UID: {v.id}</code>
                                            </td>
                                            <td>
                                                <div className="cell-primary-sm">{v.ownerName || '—'}</div>
                                                <div className="cell-secondary">
                                                    {v.email || '—'} {v.phone ? `· ${v.phone}` : ''}
                                                </div>
                                            </td>
                                            <td><span className="category-tag">{v.category || 'General'}</span></td>
                                            <td className="cell-secondary cell-nowrap">
                                                {v.createdAt ? new Date(v.createdAt).toLocaleDateString() : 'Legacy'}
                                            </td>
                                            <td>
                                                <span className={`status-badge status-with-dot status-${status}`}>
                                                    {status}
                                                </span>
                                            </td>
                                            <td>
                                                <div className="table-actions-row">
                                                    <button
                                                        type="button"
                                                        className="btn-secondary btn-sm"
                                                        onClick={() => setSelectedVendor(v)}
                                                    >
                                                        View
                                                    </button>

                                                    {(status === 'pending' || status === 'rejected') && (
                                                        <button
                                                            type="button"
                                                            className="btn-primary-sm"
                                                            disabled={isSubmitting}
                                                            onClick={() => executeVendorStatusChange(v, 'approved')}
                                                        >
                                                            Approve
                                                        </button>
                                                    )}

                                                    {status === 'pending' && (
                                                        <button
                                                            type="button"
                                                            className="btn-soft-danger"
                                                            disabled={isSubmitting}
                                                            onClick={() => openReasonModal(v, 'rejected')}
                                                        >
                                                            Reject
                                                        </button>
                                                    )}

                                                    {status === 'approved' && (
                                                        <button
                                                            type="button"
                                                            className="btn-soft-warning"
                                                            disabled={isSubmitting}
                                                            onClick={() => openReasonModal(v, 'suspended')}
                                                        >
                                                            Suspend
                                                        </button>
                                                    )}

                                                    {status === 'suspended' && (
                                                        <button
                                                            type="button"
                                                            className="btn-soft-success"
                                                            disabled={isSubmitting}
                                                            onClick={() => executeVendorStatusChange(v, 'approved')}
                                                        >
                                                            Reactivate
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                                {filteredVendors.length === 0 && (
                                    <tr>
                                        <td colSpan="6">
                                            <EmptyState
                                                icon="store"
                                                message={hasVendorFilters ? 'No vendors match the active filters.' : 'No vendors registered yet.'}
                                            />
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>

                {/* Legacy Vendor Accounts Missing /vendors/{uid} */}
                {legacyVendorUsers.length > 0 && (
                    <div className="admin-panel-card admin-panel-card--warning">
                        <div className="panel-header">
                            <div className="panel-header-meta">
                                <h2>
                                    <i className="fas fa-user-clock" style={{ color: 'var(--tm-warning)' }} aria-hidden="true"></i>
                                    Legacy Vendor Accounts Missing Store Profile ({legacyVendorUsers.length})
                                </h2>
                            </div>
                            <span className="status-badge status-with-dot status-pending">Reconciliation Required</span>
                        </div>
                        <div className="table-responsive">
                            <table className="admin-table">
                                <thead>
                                    <tr>
                                        <th>User</th>
                                        <th>UID</th>
                                        <th>Status</th>
                                        <th>Reconcile</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {legacyVendorUsers.map((lu) => {
                                        const isRec = reconcilingVendorId === lu.id;
                                        return (
                                            <tr key={lu.id}>
                                                <td>
                                                    <div className="cell-primary-sm">{lu.name || 'Legacy Vendor'}</div>
                                                    <div className="cell-secondary">{lu.email || '—'}</div>
                                                </td>
                                                <td><code className="uid-subtle">{lu.id}</code></td>
                                                <td>
                                                    <span className="status-badge status-with-dot status-pending">Missing /vendors record</span>
                                                </td>
                                                <td>
                                                    <button
                                                        type="button"
                                                        className="btn-primary-sm"
                                                        disabled={isRec}
                                                        onClick={() => handleReconcileLegacyVendor(lu)}
                                                    >
                                                        {isRec ? 'Creating…' : 'Create Pending Profile'}
                                                    </button>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}

                {/* Admin Operation Recovery Queue (highlighted when unresolved, collapsible when healthy) */}
                <div className={`admin-panel-card ${hasUnresolvedOps ? 'admin-panel-card--warning' : ''}`}>
                    <div className="panel-header">
                        <div className="panel-header-meta">
                            <h2>
                                <i
                                    className={`fas fa-${hasUnresolvedOps ? 'triangle-exclamation' : 'shield-check'}`}
                                    style={{ color: hasUnresolvedOps ? 'var(--tm-danger)' : 'var(--tm-emerald-dark)' }}
                                    aria-hidden="true"
                                ></i>
                                Admin Operation Recovery Queue ({unresolvedOperations.length})
                            </h2>
                            <span className={`status-badge status-with-dot ${hasUnresolvedOps ? 'status-rejected' : 'status-approved'}`}>
                                {hasUnresolvedOps ? `${unresolvedOperations.length} Unresolved` : 'Queue Healthy'}
                            </span>
                        </div>
                        {!hasUnresolvedOps && (
                            <button
                                type="button"
                                className="btn-secondary btn-sm"
                                aria-expanded={!recoveryCollapsed}
                                onClick={() => setRecoveryCollapsed((prev) => !prev)}
                            >
                                {recoveryCollapsed ? 'Show Queue' : 'Hide Queue'}
                            </button>
                        )}
                    </div>

                    {showRecoveryBody && (
                        hasUnresolvedOps ? (
                            <div className="table-responsive">
                                <table className="admin-table">
                                    <thead>
                                        <tr>
                                            <th>Operation ID</th>
                                            <th>Type &amp; Target</th>
                                            <th>Status</th>
                                            <th>Failure Reason</th>
                                            <th>Retries</th>
                                            <th>Action</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {unresolvedOperations.map((op) => {
                                            const eligible = isOperationRetryEligible(op);
                                            const isRetrying = retryingOpId === op.operationId;
                                            return (
                                                <tr key={op.operationId} className={op.status === 'failed' ? 'row-permanent-failure' : ''}>
                                                    <td><code className="uid-subtle">{op.operationId}</code></td>
                                                    <td>
                                                        <div className="cell-primary-sm">{op.type || 'operation'}</div>
                                                        <div className="cell-secondary">
                                                            Target: <code className="uid-subtle">{op.targetUid || '—'}</code>
                                                        </div>
                                                    </td>
                                                    <td>
                                                        <span className={`status-badge status-with-dot ${op.status === 'failed' ? 'status-failed' : 'status-pending'}`}>
                                                            {op.status}
                                                        </span>
                                                    </td>
                                                    <td className="cell-reason">
                                                        {op.originalError || op.lastError || 'Pending completion'}
                                                    </td>
                                                    <td className="cell-secondary">{op.retryCount || 0}</td>
                                                    <td>
                                                        {eligible ? (
                                                            <button
                                                                type="button"
                                                                className="btn-primary-sm"
                                                                disabled={Boolean(retryingOpId)}
                                                                onClick={() => handleRetryOperation(op)}
                                                            >
                                                                {isRetrying ? (
                                                                    <>
                                                                        <i className="fas fa-spinner fa-spin" aria-hidden="true"></i>
                                                                        Retrying…
                                                                    </>
                                                                ) : (
                                                                    'Retry Sync'
                                                                )}
                                                            </button>
                                                        ) : (
                                                            <span className={`status-badge ${op.status === 'failed' ? 'status-failed' : 'status-neutral'}`}>
                                                                {op.status === 'failed' ? 'Permanent Failure' : 'In Progress'}
                                                            </span>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        ) : (
                            <EmptyState
                                icon="check-circle"
                                message="No unresolved or partially failed administrative operations."
                            />
                        )
                    )}
                </div>
            </div>
        );
    };

    const renderUserManagement = () => {
        const hasUserFilters =
            userFilters.search !== '' ||
            userFilters.role !== 'all' ||
            userFilters.accountStatus !== 'all' ||
            userFilters.sortBy !== 'newest';
        return (
            <div className="fade-up">
                <div className="admin-panel-card">
                    <div className="panel-header">
                        <div className="panel-header-meta">
                            <h2>Platform Users</h2>
                            <span className="status-badge status-neutral">
                                {filteredUsers.length} of {data.users.length} Users
                            </span>
                        </div>
                    </div>

                    <div className="admin-filter-toolbar">
                        <div className="admin-search-wrap">
                            <i className="fas fa-search" aria-hidden="true"></i>
                            <input
                                type="search"
                                className="admin-filter-input"
                                placeholder="Search by name, email, or UID…"
                                aria-label="Search users"
                                value={userFilters.search}
                                onChange={(e) => {
                                    setUserFilters((f) => ({ ...f, search: e.target.value }));
                                    setUserPage(1);
                                }}
                            />
                        </div>
                        <select
                            className={`admin-filter-select ${userFilters.role !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter by role"
                            value={userFilters.role}
                            onChange={(e) => {
                                setUserFilters((f) => ({ ...f, role: e.target.value }));
                                setUserPage(1);
                            }}
                        >
                            <option value="all">All Roles</option>
                            <option value="customer">Customer</option>
                            <option value="vendor">Vendor</option>
                            <option value="admin">Admin</option>
                        </select>
                        <select
                            className={`admin-filter-select ${userFilters.accountStatus !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter by account status"
                            value={userFilters.accountStatus}
                            onChange={(e) => {
                                setUserFilters((f) => ({ ...f, accountStatus: e.target.value }));
                                setUserPage(1);
                            }}
                        >
                            <option value="all">All Statuses</option>
                            <option value="active">Active</option>
                            <option value="suspended">Suspended</option>
                        </select>
                        <select
                            className={`admin-filter-select ${userFilters.sortBy !== 'newest' ? 'is-active-filter' : ''}`}
                            aria-label="Sort users"
                            value={userFilters.sortBy}
                            onChange={(e) => {
                                setUserFilters((f) => ({ ...f, sortBy: e.target.value }));
                                setUserPage(1);
                            }}
                        >
                            <option value="newest">Newest Joined</option>
                            <option value="oldest">Oldest Joined</option>
                            <option value="name_asc">Name (A–Z)</option>
                            <option value="name_desc">Name (Z–A)</option>
                        </select>
                        {hasUserFilters && (
                            <button
                                type="button"
                                className="admin-clear-filters-btn"
                                onClick={() => {
                                    setUserFilters(DEFAULT_USER_FILTERS);
                                    setUserPage(1);
                                }}
                            >
                                Clear Filters
                            </button>
                        )}
                    </div>

                    <div className="table-responsive">
                        <table className="admin-table">
                            <thead>
                                <tr>
                                    <th>User</th>
                                    <th>Role</th>
                                    <th>Status</th>
                                    <th>Joined</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {pagedUsers.items.map((user) => {
                                    const uRole = user.role || 'customer';
                                    const accStatus = user.accountStatus || (user.status === 'inactive' ? 'suspended' : 'active');
                                    const isSelf = user.id === currentUser?.uid;
                                    const isBusy = busyUserId === user.id;
                                    const joinedMs = parseEntityTimestamp(user);
                                    return (
                                        <tr key={user.id}>
                                            <td>
                                                <div className="user-identity-cell">
                                                    <div className="user-mini-avatar">
                                                        {(user.name || user.email || 'U').charAt(0).toUpperCase()}
                                                    </div>
                                                    <div className="user-identity-meta">
                                                        <div className="cell-primary-sm">{user.name || 'No Name'}</div>
                                                        <div className="cell-secondary">{user.email || '—'}</div>
                                                        <code className="uid-subtle">UID: {user.id}</code>
                                                    </div>
                                                </div>
                                            </td>
                                            <td>
                                                <select
                                                    className="role-select"
                                                    aria-label={`Change role for ${user.name || user.email || user.id}`}
                                                    value={uRole}
                                                    disabled={isSelf || isBusy}
                                                    onChange={(e) => handleUpdateUserRole(user, e.target.value)}
                                                >
                                                    <option value="customer">Customer</option>
                                                    <option value="vendor">Vendor</option>
                                                    <option value="admin">Admin</option>
                                                </select>
                                            </td>
                                            <td>
                                                <span className={`status-badge status-with-dot ${accStatus === 'suspended' ? 'status-suspended' : 'status-active'}`}>
                                                    {accStatus}
                                                </span>
                                            </td>
                                            <td className="cell-secondary cell-nowrap">
                                                {joinedMs > 0 ? new Date(joinedMs).toLocaleDateString() : 'N/A'}
                                            </td>
                                            <td>
                                                <div className="table-actions-row">
                                                    {uRole === 'customer' && !isSelf && (
                                                        <button
                                                            type="button"
                                                            className={accStatus === 'suspended' ? 'btn-soft-success' : 'btn-soft-warning'}
                                                            disabled={isBusy}
                                                            onClick={() => handleToggleCustomerStatus(user)}
                                                            title={accStatus === 'suspended' ? 'Reactivate customer account' : 'Suspend customer account'}
                                                        >
                                                            {isBusy ? 'Saving…' : accStatus === 'suspended' ? 'Reactivate' : 'Suspend'}
                                                        </button>
                                                    )}
                                                    {uRole === 'vendor' && (
                                                        <button
                                                            type="button"
                                                            className="btn-link-subtle"
                                                            onClick={() => navigate('/admin/vendors')}
                                                            title="Manage vendor approval and suspension in Vendor Approvals"
                                                        >
                                                            Managed in Vendors →
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        className="btn-icon delete"
                                                        aria-label={isSelf ? 'Cannot delete active admin' : `Delete ${user.name || user.email || 'user'}`}
                                                        title={isSelf ? 'Cannot delete active admin' : 'Delete User'}
                                                        disabled={isSelf || isBusy}
                                                        onClick={() => handleDeleteUser(user)}
                                                    >
                                                        <i className="fas fa-trash-alt" aria-hidden="true"></i>
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                                {pagedUsers.totalItems === 0 && (
                                    <tr>
                                        <td colSpan="5">
                                            <EmptyState
                                                icon="user-slash"
                                                message={hasUserFilters ? 'No users match the active filters.' : 'No users found'}
                                            />
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                    <PaginationBar pagination={pagedUsers} onPageChange={setUserPage} itemLabel="users" />
                </div>
            </div>
        );
    };

    const renderProductListings = () => {
        const hasProductFilters =
            productFilters.search !== '' ||
            productFilters.category !== 'all' ||
            productFilters.status !== 'all' ||
            productFilters.vendorId !== 'all' ||
            productFilters.sortBy !== 'newest';
        return (
            <div className="fade-up">
                <div className="admin-panel-card">
                    <div className="panel-header">
                        <div className="panel-header-meta">
                            <h2>Catalog Inventory &amp; Moderation</h2>
                            <span className="status-badge status-neutral">
                                {filteredProducts.length} of {data.products.length} Products
                            </span>
                        </div>
                    </div>

                    <div className="admin-filter-toolbar">
                        <div className="admin-search-wrap">
                            <i className="fas fa-search" aria-hidden="true"></i>
                            <input
                                type="search"
                                className="admin-filter-input"
                                placeholder="Search by product name or ID…"
                                aria-label="Search products"
                                value={productFilters.search}
                                onChange={(e) => {
                                    setProductFilters((f) => ({ ...f, search: e.target.value }));
                                    setProductPage(1);
                                }}
                            />
                        </div>
                        <select
                            className={`admin-filter-select ${productFilters.category !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter by category"
                            value={productFilters.category}
                            onChange={(e) => {
                                setProductFilters((f) => ({ ...f, category: e.target.value }));
                                setProductPage(1);
                            }}
                        >
                            <option value="all">All Categories</option>
                            {productCategories.map((cat) => (
                                <option key={cat} value={cat}>{cat}</option>
                            ))}
                        </select>
                        <select
                            className={`admin-filter-select ${productFilters.status !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter by moderation status"
                            value={productFilters.status}
                            onChange={(e) => {
                                setProductFilters((f) => ({ ...f, status: e.target.value }));
                                setProductPage(1);
                            }}
                        >
                            <option value="all">All Statuses</option>
                            <option value="pending">Pending</option>
                            <option value="approved">Approved</option>
                            <option value="rejected">Rejected</option>
                        </select>
                        <select
                            className={`admin-filter-select ${productFilters.vendorId !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter by vendor"
                            value={productFilters.vendorId}
                            onChange={(e) => {
                                setProductFilters((f) => ({ ...f, vendorId: e.target.value }));
                                setProductPage(1);
                            }}
                        >
                            <option value="all">All Vendors</option>
                            {productVendorOptions.map((v) => (
                                <option key={v.id} value={v.id}>{v.label}</option>
                            ))}
                        </select>
                        <select
                            className={`admin-filter-select ${productFilters.sortBy !== 'newest' ? 'is-active-filter' : ''}`}
                            aria-label="Sort products"
                            value={productFilters.sortBy}
                            onChange={(e) => {
                                setProductFilters((f) => ({ ...f, sortBy: e.target.value }));
                                setProductPage(1);
                            }}
                        >
                            <option value="newest">Newest Listed</option>
                            <option value="oldest">Oldest Listed</option>
                            <option value="price_asc">Price: Low to High</option>
                            <option value="price_desc">Price: High to Low</option>
                            <option value="stock_desc">Stock: High to Low</option>
                            <option value="stock_asc">Stock: Low to High</option>
                        </select>
                        {hasProductFilters && (
                            <button
                                type="button"
                                className="admin-clear-filters-btn"
                                onClick={() => {
                                    setProductFilters(DEFAULT_PRODUCT_FILTERS);
                                    setProductPage(1);
                                }}
                            >
                                Clear Filters
                            </button>
                        )}
                    </div>

                    <div className="table-responsive">
                        <table className="admin-table">
                            <thead>
                                <tr>
                                    <th>Product</th>
                                    <th>Category</th>
                                    <th>Vendor</th>
                                    <th>Price</th>
                                    <th>Stock</th>
                                    <th>Status</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {pagedProducts.items.map((product) => {
                                    const imgSrc = resolveProductImage(product);
                                    const imgKey = imgSrc ? `${product.id}:${imgSrc}` : '';
                                    const showImg = Boolean(imgSrc) && !failedImages[imgKey];
                                    const pStatus = (product.status || 'pending').toLowerCase();
                                    const availStock = computeAvailableStock(product);
                                    const rawStock = Number(product.stock ?? 0);
                                    const isProductBusy = busyProductId === product.id;
                                    const stockStateClass = availStock <= 0
                                        ? 'stock-out'
                                        : availStock <= 5
                                            ? 'stock-low'
                                            : 'stock-in';
                                    const stockLabel = availStock <= 0
                                        ? 'Out of Stock (0)'
                                        : availStock <= 5
                                            ? `Low Stock (${availStock})`
                                            : `In Stock (${availStock})`;
                                    return (
                                        <tr key={product.id}>
                                            <td>
                                                <div className="product-cell">
                                                    {showImg ? (
                                                        <img
                                                            className="product-thumb"
                                                            src={imgSrc}
                                                            alt={product.productName || product.name || 'Product'}
                                                            onError={() => {
                                                                setFailedImages((prev) => (prev[imgKey] ? prev : { ...prev, [imgKey]: true }));
                                                            }}
                                                        />
                                                    ) : (
                                                        <div className="product-thumb-placeholder" aria-label="Product image placeholder">
                                                            <i className="fas fa-image" aria-hidden="true"></i>
                                                        </div>
                                                    )}
                                                    <div className="product-cell-meta">
                                                        <div className="product-name">{product.productName || product.name || 'Unnamed Product'}</div>
                                                        <code className="uid-subtle">ID: {product.id}</code>
                                                    </div>
                                                </div>
                                            </td>
                                            <td><span className="category-tag">{product.category || 'General'}</span></td>
                                            <td className="cell-secondary">
                                                {product.vendorName || product.storeName || product.userId?.slice(0, 10) || '—'}
                                            </td>
                                            <td className="cell-price">
                                                ${Number(product.price || 0).toFixed(2)}
                                            </td>
                                            <td>
                                                <div className="stock-cell">
                                                    <span className={`stock-indicator ${stockStateClass}`}>
                                                        {stockLabel}
                                                    </span>
                                                    {availStock !== rawStock && (
                                                        <span className="stock-reserved-note">
                                                            {rawStock - availStock} reserved
                                                        </span>
                                                    )}
                                                </div>
                                            </td>
                                            <td>
                                                <span className={`status-badge status-with-dot status-${pStatus}`}>
                                                    {pStatus}
                                                </span>
                                            </td>
                                            <td>
                                                <div className="table-actions-row">
                                                    {pStatus !== 'approved' && (
                                                        <button
                                                            type="button"
                                                            className="btn-primary-sm btn-row-action"
                                                            disabled={isProductBusy}
                                                            onClick={() => handleProductStatusChange(product, 'approved')}
                                                            aria-label={`Approve ${product.productName || product.name || 'product'}`}
                                                            title="Approve & publish to public marketplace"
                                                        >
                                                            <i className="fas fa-check" aria-hidden="true"></i>
                                                            <span className="action-btn-label">Approve</span>
                                                        </button>
                                                    )}
                                                    {pStatus !== 'rejected' && (
                                                        <button
                                                            type="button"
                                                            className="btn-soft-danger btn-row-action"
                                                            disabled={isProductBusy}
                                                            onClick={() => handleProductStatusChange(product, 'rejected')}
                                                            aria-label={`Reject ${product.productName || product.name || 'product'}`}
                                                            title="Reject / unpublish from marketplace"
                                                        >
                                                            <i className="fas fa-ban" aria-hidden="true"></i>
                                                            <span className="action-btn-label">Reject</span>
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        className="btn-icon"
                                                        aria-label={`Preview ${product.productName || product.name || 'product'}`}
                                                        title="Preview Product (Admin)"
                                                        onClick={() => navigate(`/admin/products/${product.id}`)}
                                                    >
                                                        <i className="fas fa-eye" aria-hidden="true"></i>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="btn-icon delete"
                                                        aria-label={`Delete ${product.productName || product.name || 'product'}`}
                                                        title="Delete Product"
                                                        disabled={isProductBusy}
                                                        onClick={() => handleDeleteProduct(product.id)}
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
                                        <td colSpan="7">
                                            <EmptyState
                                                icon="box-open"
                                                message={hasProductFilters ? 'No products match the active filters.' : 'No products found'}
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

    const renderOrderManagement = () => {
        const hasOrderFilters =
            orderFilters.search !== '' ||
            orderFilters.orderStatus !== 'all' ||
            orderFilters.paymentStatus !== 'all' ||
            orderFilters.sortBy !== 'newest';
        return (
            <div className="fade-up">
                <div className="admin-panel-card">
                    <div className="panel-header">
                        <div className="panel-header-meta">
                            <h2>Global Orders</h2>
                            <span className="status-badge status-neutral">
                                {filteredOrders.length} of {data.orders.length} Orders
                            </span>
                        </div>
                        <span className="status-badge status-with-dot status-pending">{stats.pendingOrders} Pending</span>
                    </div>

                    <div className="admin-filter-toolbar">
                        <div className="admin-search-wrap">
                            <i className="fas fa-search" aria-hidden="true"></i>
                            <input
                                type="search"
                                className="admin-filter-input"
                                placeholder="Search by order ID or customer…"
                                aria-label="Search orders"
                                value={orderFilters.search}
                                onChange={(e) => {
                                    setOrderFilters((f) => ({ ...f, search: e.target.value }));
                                    setOrderPage(1);
                                }}
                            />
                        </div>
                        <select
                            className={`admin-filter-select ${orderFilters.orderStatus !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter by order status"
                            value={orderFilters.orderStatus}
                            onChange={(e) => {
                                setOrderFilters((f) => ({ ...f, orderStatus: e.target.value }));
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
                            className={`admin-filter-select ${orderFilters.paymentStatus !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter by payment status"
                            value={orderFilters.paymentStatus}
                            onChange={(e) => {
                                setOrderFilters((f) => ({ ...f, paymentStatus: e.target.value }));
                                setOrderPage(1);
                            }}
                        >
                            <option value="all">All Payment Statuses</option>
                            <option value="pending">Pending</option>
                            <option value="paid">Paid</option>
                            <option value="failed">Failed</option>
                            <option value="cancelled">Cancelled</option>
                        </select>
                        <select
                            className={`admin-filter-select ${orderFilters.sortBy !== 'newest' ? 'is-active-filter' : ''}`}
                            aria-label="Sort orders"
                            value={orderFilters.sortBy}
                            onChange={(e) => {
                                setOrderFilters((f) => ({ ...f, sortBy: e.target.value }));
                                setOrderPage(1);
                            }}
                        >
                            <option value="newest">Newest Orders</option>
                            <option value="oldest">Oldest Orders</option>
                            <option value="total_desc">Total: High to Low</option>
                            <option value="total_asc">Total: Low to High</option>
                        </select>
                        {hasOrderFilters && (
                            <button
                                type="button"
                                className="admin-clear-filters-btn"
                                onClick={() => {
                                    setOrderFilters(DEFAULT_ORDER_FILTERS);
                                    setOrderPage(1);
                                }}
                            >
                                Clear Filters
                            </button>
                        )}
                    </div>

                    <div className="table-responsive">
                        <table className="admin-table">
                            <thead>
                                <tr>
                                    <th>Order ID</th>
                                    <th>Customer</th>
                                    <th>Vendor</th>
                                    <th>Date</th>
                                    <th>Total</th>
                                    <th>Order Status</th>
                                    <th>Payment</th>
                                </tr>
                            </thead>
                            <tbody>
                                {pagedOrders.items.map((order) => {
                                    const ordStatus = order.orderStatus || order.status || 'Pending';
                                    const displayedStatus = orderStatusOverrides[order.id] ?? ordStatus;
                                    const isUpdating = updatingOrderId === order.id;
                                    const isTerminal = isTerminalOrderStatus(ordStatus);
                                    const allowedOptions = getAllowedOrderTransitions(ordStatus);
                                    const amt = Number(order.amount ?? order.totalPrice ?? order.total ?? 0).toFixed(2);
                                    const ordMs = parseEntityTimestamp(order);
                                    const payStatus = String(order.paymentStatus || 'pending').toLowerCase();
                                    return (
                                        <tr key={order.id}>
                                            <td>
                                                <code className="uid-subtle">#{order.id.substring(0, 10)}</code>
                                            </td>
                                            <td>
                                                <div className="cell-primary-sm">{order.customerName || 'Anonymous'}</div>
                                                {order.customerEmail && (
                                                    <div className="cell-secondary">{order.customerEmail}</div>
                                                )}
                                            </td>
                                            <td className="cell-secondary">
                                                {order.vendorName || order.vendorId?.slice(0, 10) || '—'}
                                            </td>
                                            <td className="cell-secondary cell-nowrap">
                                                {ordMs > 0 ? new Date(ordMs).toLocaleDateString() : order.date || '—'}
                                            </td>
                                            <td className="cell-price">
                                                ${amt}
                                            </td>
                                            <td>
                                                {isTerminal ? (
                                                    <span
                                                        className={`status-badge status-with-dot status-${ordStatus.toLowerCase()}`}
                                                        title={`${ordStatus} orders are locked`}
                                                    >
                                                        {ordStatus}
                                                    </span>
                                                ) : (
                                                    <div className="order-status-control">
                                                        <span className={`status-dot status-dot--${displayedStatus.toLowerCase()}`} aria-hidden="true" />
                                                        <select
                                                            className="order-status-select"
                                                            aria-label={`Update status for order ${order.id.substring(0, 10)}`}
                                                            value={displayedStatus}
                                                            disabled={isUpdating}
                                                            onChange={(e) => handleUpdateOrder(order.id, e.target.value)}
                                                        >
                                                            {allowedOptions.map((opt) => (
                                                                <option key={opt} value={opt}>{opt}</option>
                                                            ))}
                                                        </select>
                                                    </div>
                                                )}
                                            </td>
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
                                        </tr>
                                    );
                                })}
                                {pagedOrders.totalItems === 0 && (
                                    <tr>
                                        <td colSpan="7">
                                            <EmptyState
                                                icon="receipt"
                                                message={hasOrderFilters ? 'No orders match the active filters.' : 'No orders found'}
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

    const renderReviewOverview = () => {
        const hasReviewFilters =
            reviewFilters.search !== '' ||
            reviewFilters.rating !== 'all' ||
            reviewFilters.sortBy !== 'newest';
        return (
            <div className="fade-up">
                <div className="admin-panel-card">
                    <div className="panel-header">
                        <div className="panel-header-meta">
                            <h2>Customer Feedback</h2>
                            <span className="status-badge status-neutral">
                                {filteredReviews.length} of {normalizedReviews.length} Reviews
                            </span>
                        </div>
                    </div>

                    <div className="admin-filter-toolbar">
                        <div className="admin-search-wrap">
                            <i className="fas fa-search" aria-hidden="true"></i>
                            <input
                                type="search"
                                className="admin-filter-input"
                                placeholder="Search by reviewer, product, or comment…"
                                aria-label="Search reviews"
                                value={reviewFilters.search}
                                onChange={(e) => {
                                    setReviewFilters((f) => ({ ...f, search: e.target.value }));
                                    setReviewPage(1);
                                }}
                            />
                        </div>
                        <select
                            className={`admin-filter-select ${reviewFilters.rating !== 'all' ? 'is-active-filter' : ''}`}
                            aria-label="Filter by rating"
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
                            className={`admin-filter-select ${reviewFilters.sortBy !== 'newest' ? 'is-active-filter' : ''}`}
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
                        {hasReviewFilters && (
                            <button
                                type="button"
                                className="admin-clear-filters-btn"
                                onClick={() => {
                                    setReviewFilters(DEFAULT_REVIEW_FILTERS);
                                    setReviewPage(1);
                                }}
                            >
                                Clear Filters
                            </button>
                        )}
                    </div>

                    <div className="review-list">
                        {pagedReviews.totalItems === 0 ? (
                            <EmptyState
                                icon="comments"
                                message={hasReviewFilters ? 'No reviews match the active filters.' : 'No customer reviews yet.'}
                            />
                        ) : (
                            pagedReviews.items.map((review) => (
                                <article key={review.rtdbPath} className="admin-review-card">
                                    <div className="review-card-header">
                                        <div className="reviewer-info">
                                            <div className="reviewer-avatar">
                                                {(review.userName || 'C').charAt(0).toUpperCase()}
                                            </div>
                                            <div>
                                                <h4>{review.userName || 'Verified Customer'}</h4>
                                                <p>
                                                    {review.productName || 'Product Feedback'}
                                                    {review.productId ? (
                                                        <code className="uid-subtle uid-inline">
                                                            {review.productId}
                                                        </code>
                                                    ) : null}
                                                </p>
                                            </div>
                                        </div>
                                        <div className="review-meta">
                                            <StarRating
                                                rating={review.rating ?? 0}
                                                hasRating={review.rating !== null}
                                                showNumeric
                                            />
                                            <span className={`status-badge status-with-dot ${review.adminResponded ? 'status-replied' : 'status-needs-reply'}`}>
                                                {review.adminResponded ? 'Replied' : 'Needs Reply'}
                                            </span>
                                            {review.displayDate && (
                                                <span className="review-date">{review.displayDate}</span>
                                            )}
                                        </div>
                                    </div>

                                    {review.comment && <p className="review-comment">{review.comment}</p>}

                                    {review.adminResponse ? (
                                        editingReply === review.rtdbPath ? (
                                            <div className="reply-form">
                                                <textarea
                                                    aria-label="Edit admin reply"
                                                    value={editReplyText}
                                                    disabled={isSubmitting}
                                                    onChange={(e) => setEditReplyText(e.target.value)}
                                                    autoFocus
                                                />
                                                <div className="reply-actions">
                                                    <button
                                                        type="button"
                                                        className="btn-secondary btn-sm"
                                                        disabled={isSubmitting}
                                                        onClick={() => { setEditingReply(null); setEditReplyText(''); }}
                                                    >
                                                        Cancel
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="btn-primary-sm"
                                                        disabled={isSubmitting || !editReplyText.trim()}
                                                        onClick={() => handleEditReply(review)}
                                                    >
                                                        {isSubmitting ? 'Updating…' : 'Update Reply'}
                                                    </button>
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="admin-reply-box">
                                                <div className="reply-header-row">
                                                    <div className="reply-header">
                                                        <i className="fas fa-reply" aria-hidden="true"></i>
                                                        <span>Admin Response</span>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        className="edit-reply-btn"
                                                        onClick={() => { setEditingReply(review.rtdbPath); setEditReplyText(review.adminResponse); }}
                                                    >
                                                        <i className="fas fa-pencil-alt" aria-hidden="true"></i> Edit
                                                    </button>
                                                </div>
                                                <p>{review.adminResponse}</p>
                                            </div>
                                        )
                                    ) : replyingTo === review.rtdbPath ? (
                                        <div className="reply-form">
                                            <textarea
                                                aria-label="Write admin reply"
                                                value={replyText}
                                                disabled={isSubmitting}
                                                onChange={(e) => setReplyText(e.target.value)}
                                                placeholder="Write a helpful response to this review…"
                                                autoFocus
                                            />
                                            <div className="reply-actions">
                                                <button
                                                    type="button"
                                                    className="btn-secondary btn-sm"
                                                    disabled={isSubmitting}
                                                    onClick={() => { setReplyingTo(null); setReplyText(''); }}
                                                >
                                                    Cancel
                                                </button>
                                                <button
                                                    type="button"
                                                    className="btn-primary-sm"
                                                    disabled={isSubmitting || !replyText.trim()}
                                                    onClick={() => handleSendReply(review)}
                                                >
                                                    {isSubmitting ? 'Sending…' : 'Send Response'}
                                                </button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="review-actions-row">
                                            <button
                                                type="button"
                                                className="btn-reply-trigger"
                                                onClick={() => setReplyingTo(review.rtdbPath)}
                                            >
                                                <i className="fas fa-comment-dots" aria-hidden="true"></i> Reply to Review
                                            </button>
                                        </div>
                                    )}
                                </article>
                            ))
                        )}
                    </div>
                    <PaginationBar pagination={pagedReviews} onPageChange={setReviewPage} itemLabel="reviews" />
                </div>
            </div>
        );
    };

    const renderSystemSettings = () => {
        const previewSrc =
            logoValidation.valid && logoValidation.normalized && !logoPreviewError
                ? logoValidation.normalized
                : (savedSettings.dashboardLogo || DEFAULT_ADMIN_LOGO);
        return (
            <div className="fade-up settings-shell">
                {settingsExternalUpdate && (
                    <div role="alert" className="admin-alert admin-alert--warning">
                        <span>
                            <i className="fas fa-triangle-exclamation" style={{ marginRight: 8 }} aria-hidden="true"></i>
                            Database settings changed externally while you have unsaved edits.
                        </span>
                        <button
                            type="button"
                            className="btn-soft-warning"
                            onClick={handleLoadLatestSettings}
                        >
                            Load Latest
                        </button>
                    </div>
                )}

                <form className="settings-sections-stack" onSubmit={handleSaveSettings}>
                    <div className="settings-sections-grid">
                        {/* Group 1: General */}
                        <section className="admin-panel-card settings-section-card" aria-labelledby="settings-general-heading">
                            <div className="panel-header">
                                <h2 id="settings-general-heading">
                                    <i className="fas fa-sliders" style={{ color: 'var(--tm-emerald-dark)' }} aria-hidden="true"></i>
                                    General Information
                                </h2>
                            </div>
                            <div className="settings-section-body">
                                <div className="form-group">
                                    <label htmlFor="tm-platform-name">Platform Name</label>
                                    <input
                                        id="tm-platform-name"
                                        type="text"
                                        className="form-control"
                                        disabled={isSavingSettings}
                                        value={settingsForm.platformName}
                                        onChange={(e) => setSettingsForm((f) => ({ ...f, platformName: e.target.value }))}
                                    />
                                    <span className="form-help-text">Displayed across admin metadata and store notifications.</span>
                                </div>
                                <div className="form-group">
                                    <label htmlFor="tm-support-email">Support Email</label>
                                    <input
                                        id="tm-support-email"
                                        type="email"
                                        className="form-control"
                                        disabled={isSavingSettings}
                                        value={settingsForm.supportEmail}
                                        onChange={(e) => setSettingsForm((f) => ({ ...f, supportEmail: e.target.value }))}
                                    />
                                    <span className="form-help-text">Primary customer and vendor escalation address.</span>
                                </div>
                            </div>
                        </section>

                        {/* Group 2: Operations & Commission */}
                        <section className="admin-panel-card settings-section-card" aria-labelledby="settings-ops-heading">
                            <div className="panel-header">
                                <h2 id="settings-ops-heading">
                                    <i className="fas fa-percent" style={{ color: 'var(--tm-emerald-dark)' }} aria-hidden="true"></i>
                                    Operations &amp; Commission
                                </h2>
                            </div>
                            <div className="settings-section-body">
                                <div className="form-group">
                                    <label htmlFor="tm-maintenance-mode">Maintenance Mode</label>
                                    <select
                                        id="tm-maintenance-mode"
                                        className="form-control"
                                        disabled={isSavingSettings}
                                        value={settingsForm.maintenanceMode}
                                        onChange={(e) => setSettingsForm((f) => ({ ...f, maintenanceMode: e.target.value }))}
                                    >
                                        <option value="off">Off — Site is Live</option>
                                        <option value="on">On — Under Maintenance</option>
                                    </select>
                                    <span className="form-help-text">Controls global maintenance status stored at <code>settings/maintenanceMode</code>.</span>
                                </div>
                                <div className="form-group">
                                    <label htmlFor="tm-commission">Commission Fee (%)</label>
                                    <input
                                        id="tm-commission"
                                        type="number"
                                        className="form-control"
                                        disabled={isSavingSettings}
                                        value={settingsForm.commission}
                                        onChange={(e) => setSettingsForm((f) => ({ ...f, commission: e.target.value }))}
                                        min={0}
                                        max={50}
                                    />
                                    <span className="form-help-text">Marketplace fee percentage applied between 0% and 50%.</span>
                                </div>
                            </div>
                        </section>
                    </div>

                    {/* Group 3: Branding & Logo */}
                    <section className="admin-panel-card settings-section-card" aria-labelledby="settings-branding-heading">
                        <div className="panel-header">
                            <div className="panel-header-meta">
                                <h2 id="settings-branding-heading">
                                    <i className="fas fa-image" style={{ color: 'var(--tm-emerald-dark)' }} aria-hidden="true"></i>
                                    Branding &amp; Logo
                                </h2>
                            </div>
                            <span className={`status-badge status-with-dot ${isSettingsDirty ? 'status-pending' : 'status-approved'}`}>
                                {isSettingsDirty ? 'Unsaved Changes' : 'All Changes Saved'}
                            </span>
                        </div>
                        <div className="settings-section-body">
                            <div className="form-group">
                                <label htmlFor="tm-dashboard-logo">Dashboard Logo URL</label>
                                <div className="logo-input-row">
                                    <input
                                        id="tm-dashboard-logo"
                                        type="text"
                                        className="form-control"
                                        placeholder="https://... or /asset/admin-logo.png (blank for default)"
                                        disabled={isSavingSettings}
                                        value={settingsForm.dashboardLogo}
                                        onChange={(e) => {
                                            setLogoPreviewError(false);
                                            setSettingsForm((f) => ({ ...f, dashboardLogo: e.target.value }));
                                        }}
                                    />
                                    {settingsForm.dashboardLogo && (
                                        <button
                                            type="button"
                                            className="btn-secondary"
                                            disabled={isSavingSettings}
                                            onClick={() => {
                                                setLogoPreviewError(false);
                                                setSettingsForm((f) => ({ ...f, dashboardLogo: '' }));
                                            }}
                                        >
                                            Use Default
                                        </button>
                                    )}
                                </div>
                                {!logoValidation.valid ? (
                                    <span className="form-error-text">{logoValidation.error}</span>
                                ) : (
                                    <span className="form-help-text">
                                        Shared across the Admin sidebar and Vendor dashboard header (<code>settings/dashboardLogo</code>).
                                    </span>
                                )}
                            </div>

                            <div className="admin-logo-swatches">
                                <div className="logo-swatch-card logo-swatch-card--light">
                                    <span className="logo-swatch-label">Light Surface Preview</span>
                                    <img
                                        src={previewSrc}
                                        alt="Dashboard Logo Preview on Light Background"
                                        className="logo-swatch-img"
                                        onError={(e) => {
                                            if (logoValidation.normalized) {
                                                setLogoPreviewError(true);
                                            }
                                            if (!e.currentTarget.src.endsWith(DEFAULT_ADMIN_LOGO)) {
                                                e.currentTarget.src = DEFAULT_ADMIN_LOGO;
                                            }
                                        }}
                                    />
                                </div>
                                <div className="logo-swatch-card logo-swatch-card--dark">
                                    <span className="logo-swatch-label">Sidebar Dark Preview</span>
                                    <img
                                        src={previewSrc}
                                        alt="Dashboard Logo Preview on Dark Background"
                                        className="logo-swatch-img"
                                        onError={(e) => {
                                            if (logoValidation.normalized) {
                                                setLogoPreviewError(true);
                                            }
                                            if (!e.currentTarget.src.endsWith(DEFAULT_ADMIN_LOGO)) {
                                                e.currentTarget.src = DEFAULT_ADMIN_LOGO;
                                            }
                                        }}
                                    />
                                </div>
                            </div>

                            <p className="logo-preview-status">
                                {logoPreviewError
                                    ? 'Image failed to load — fallback default logo preview shown. Previous saved logo is preserved until a valid image loads.'
                                    : logoValidation.normalized
                                        ? 'Custom logo URL valid and ready to save.'
                                        : 'Using default TerraMart logo.'}
                            </p>
                        </div>

                        <div className="settings-action-bar">
                            <span className="cell-secondary">
                                {isSettingsDirty ? 'You have unsaved platform configuration edits.' : 'Settings match live Firebase database.'}
                            </span>
                            <div className="table-actions-row">
                                {isSettingsDirty && (
                                    <button
                                        type="button"
                                        className="btn-secondary"
                                        disabled={isSavingSettings}
                                        onClick={handleResetSettings}
                                    >
                                        Discard Changes
                                    </button>
                                )}
                                <button
                                    type="submit"
                                    className="btn-primary"
                                    disabled={isSavingSettings || !isSettingsDirty || !logoValidation.valid}
                                >
                                    <i className={`fas fa-${isSavingSettings ? 'spinner fa-spin' : 'save'}`} aria-hidden="true"></i>
                                    {isSavingSettings ? 'Saving…' : 'Save Changes'}
                                </button>
                            </div>
                        </div>
                    </section>
                </form>
            </div>
        );
    };

    const { title, sub } = sectionTitles[section] || sectionTitles.dashboard;
    const sidebarLogoSrc = savedSettings.dashboardLogo || DEFAULT_ADMIN_LOGO;

    return (
        <div className={`admin-layout ${isSidebarOpen ? 'sidebar-open' : ''}`}>
            <aside className={`sidebar ${isSidebarOpen ? 'open' : ''}`}>
                <div className="sidebar-header">
                    <img
                        src={sidebarLogoSrc}
                        className="logo-icon"
                        alt="TerraMart Logo"
                        onError={(e) => {
                            if (!e.currentTarget.src.endsWith(DEFAULT_ADMIN_LOGO)) {
                                e.currentTarget.src = DEFAULT_ADMIN_LOGO;
                            }
                        }}
                    />
                    <h2>Terra<span>Mart</span></h2>
                    <button
                        type="button"
                        className="sidebar-close-btn"
                        aria-label="Close navigation menu"
                        onClick={() => setIsSidebarOpen(false)}
                    >
                        <i className="fas fa-times" aria-hidden="true"></i>
                    </button>
                </div>

                <nav className="sidebar-nav" aria-label="Admin navigation">
                    <div className="sidebar-section-label">Main</div>
                    <ul>
                        <li>
                            <NavLink to="/admin/dashboard" className={({ isActive }) => isActive ? 'active' : ''} onClick={() => setIsSidebarOpen(false)}>
                                <i className="fas fa-th-large" aria-hidden="true"></i><span>Dashboard</span>
                            </NavLink>
                        </li>
                        <li>
                            <NavLink to="/admin/vendors" className={({ isActive }) => isActive ? 'active' : ''} onClick={() => setIsSidebarOpen(false)}>
                                <i className="fas fa-store" aria-hidden="true"></i><span>Vendors</span>
                                {stats.pendingVendors > 0 && (
                                    <span className="sidebar-badge">{stats.pendingVendors}</span>
                                )}
                            </NavLink>
                        </li>
                        <li>
                            <NavLink to="/admin/users" className={({ isActive }) => isActive ? 'active' : ''} onClick={() => setIsSidebarOpen(false)}>
                                <i className="fas fa-users" aria-hidden="true"></i><span>User Management</span>
                            </NavLink>
                        </li>
                        <li>
                            <NavLink to="/admin/products" className={({ isActive }) => isActive ? 'active' : ''} onClick={() => setIsSidebarOpen(false)}>
                                <i className="fas fa-shopping-bag" aria-hidden="true"></i><span>Products</span>
                            </NavLink>
                        </li>
                    </ul>

                    <div className="sidebar-section-label">Operations</div>
                    <ul>
                        <li>
                            <NavLink to="/admin/orders" className={({ isActive }) => isActive ? 'active' : ''} onClick={() => setIsSidebarOpen(false)}>
                                <i className="fas fa-chart-line" aria-hidden="true"></i><span>Orders</span>
                            </NavLink>
                        </li>
                        <li>
                            <NavLink to="/admin/reviews" className={({ isActive }) => isActive ? 'active' : ''} onClick={() => setIsSidebarOpen(false)}>
                                <i className="fas fa-comment-dots" aria-hidden="true"></i><span>Reviews</span>
                            </NavLink>
                        </li>
                        <li>
                            <NavLink to="/admin/settings" className={({ isActive }) => isActive ? 'active' : ''} onClick={() => setIsSidebarOpen(false)}>
                                <i className="fas fa-cog" aria-hidden="true"></i><span>Settings</span>
                            </NavLink>
                        </li>
                    </ul>
                </nav>

                <div className="sidebar-footer">
                    <button type="button" className="sidebar-footer-btn" onClick={handleLogout}>
                        <i className="fas fa-sign-out-alt" aria-hidden="true"></i> Logout
                    </button>
                </div>
            </aside>

            {isSidebarOpen && <div className="sidebar-overlay" onClick={() => setIsSidebarOpen(false)} />}

            <main className="admin-main">
                <header className="admin-topbar">
                    <div className="admin-topbar-inner">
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
                                <i className="fas fa-home" style={{ fontSize: '0.75rem' }} aria-hidden="true"></i>
                                <span>Admin</span>
                                <span aria-hidden="true">/</span>
                                <strong>{title}</strong>
                            </p>
                        </div>

                        <div className="topbar-right">
                            <div className="user-profile-pill">
                                <div className="user-avatar">{adminDisplayName.charAt(0).toUpperCase()}</div>
                                <span>{adminDisplayName}</span>
                                <span className="user-role-tag">Admin</span>
                            </div>
                        </div>
                    </div>
                </header>

                <div className="admin-content-wrapper">
                    <div className="page-header">
                        <h1>{title}</h1>
                        <p>{sub}</p>
                    </div>

                    {!isAdminVerified && (
                        <div role="alert" className="admin-alert admin-alert--warning">
                            <span>
                                <i className="fas fa-shield-halved" style={{ marginRight: 8 }} aria-hidden="true"></i>
                                Custom claim <code>admin: true</code> is not yet present on your Firebase ID token. Run <code>node scripts/set_custom_claims.cjs {currentUser?.uid} admin</code> and sign in again to authorize privileged RTDB operations.
                            </span>
                        </div>
                    )}

                    {retryableOperationsCount > 0 && section !== 'vendors' && (
                        <div role="alert" className="admin-alert admin-alert--warning">
                            <span>
                                <i className="fas fa-triangle-exclamation" style={{ marginRight: 8 }} aria-hidden="true"></i>
                                {retryableOperationsCount} incomplete admin operation(s) require recovery sync.
                            </span>
                            <button
                                type="button"
                                className="btn-soft-warning"
                                onClick={() => navigate('/admin/vendors')}
                            >
                                Open Recovery Queue →
                            </button>
                        </div>
                    )}

                    {adminFeedback && (
                        <div
                            role="status"
                            className={`admin-alert ${
                                adminFeedback.startsWith('❌')
                                    ? 'admin-alert--danger'
                                    : adminFeedback.startsWith('⚠️')
                                        ? 'admin-alert--warning'
                                        : 'admin-alert--success'
                            }`}
                        >
                            <span>{adminFeedback}</span>
                            <button
                                type="button"
                                className="admin-alert-dismiss"
                                aria-label="Dismiss notification"
                                onClick={() => {
                                    if (feedbackTimerRef.current) {
                                        clearTimeout(feedbackTimerRef.current);
                                        feedbackTimerRef.current = null;
                                    }
                                    setAdminFeedback('');
                                }}
                            >
                                &times;
                            </button>
                        </div>
                    )}

                    {loading ? (
                        <LoadingSpinner />
                    ) : (
                        <>
                            {section === 'dashboard' && renderDashboardOverview()}
                            {section === 'vendors' && renderVendorManagement()}
                            {section === 'management' && renderUserManagement()}
                            {section === 'products' && renderProductListings()}
                            {section === 'orders' && renderOrderManagement()}
                            {section === 'reviews' && renderReviewOverview()}
                            {section === 'settings' && renderSystemSettings()}
                        </>
                    )}
                </div>
            </main>

            {/* Vendor Details Modal */}
            {selectedVendor && (
                <div className="admin-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="vendor-details-title">
                    <div className="admin-modal-dialog admin-modal-dialog--lg">
                        <div className="admin-modal-header">
                            <div className="modal-title-group">
                                <h3 id="vendor-details-title">
                                    {selectedVendor.storeName || selectedVendor.businessName || 'Vendor Details'}
                                </h3>
                                <span className={`status-badge status-with-dot status-${(selectedVendor.approvalStatus || 'pending').toLowerCase()}`}>
                                    {selectedVendor.approvalStatus || 'pending'}
                                </span>
                            </div>
                            <button
                                type="button"
                                className="admin-modal-close"
                                aria-label="Close modal"
                                disabled={isSubmitting}
                                onClick={() => setSelectedVendor(null)}
                            >
                                &times;
                            </button>
                        </div>

                        <div className="admin-modal-body">
                            <div className="admin-detail-grid admin-detail-grid--2col">
                                <div className="detail-kv">
                                    <span className="detail-label">Store Name</span>
                                    <strong className="detail-value">{selectedVendor.storeName || selectedVendor.businessName || 'Unnamed Store'}</strong>
                                </div>
                                <div className="detail-kv">
                                    <span className="detail-label">Owner Name</span>
                                    <span className="detail-value">{selectedVendor.ownerName || '—'}</span>
                                </div>
                                <div className="detail-kv">
                                    <span className="detail-label">Email</span>
                                    <span className="detail-value">{selectedVendor.email || '—'}</span>
                                </div>
                                <div className="detail-kv">
                                    <span className="detail-label">Registered</span>
                                    <span className="detail-value">
                                        {selectedVendor.createdAt ? new Date(selectedVendor.createdAt).toLocaleString() : 'Legacy'}
                                    </span>
                                </div>
                                <div className="detail-kv detail-kv--full">
                                    <span className="detail-label">Owner UID</span>
                                    <div className="uid-copy-row">
                                        <code className="uid-code-block">{selectedVendor.ownerUid || selectedVendor.id}</code>
                                        <button
                                            type="button"
                                            className="btn-secondary btn-sm"
                                            onClick={() => handleCopyUid(selectedVendor.ownerUid || selectedVendor.id)}
                                        >
                                            <i className={`fas fa-${copiedUid ? 'check' : 'copy'}`} aria-hidden="true"></i>
                                            {copiedUid ? 'Copied' : 'Copy UID'}
                                        </button>
                                    </div>
                                </div>
                                {selectedVendor.phone && (
                                    <div className="detail-kv">
                                        <span className="detail-label">Phone</span>
                                        <span className="detail-value">{selectedVendor.phone}</span>
                                    </div>
                                )}
                                {selectedVendor.category && (
                                    <div className="detail-kv">
                                        <span className="detail-label">Category</span>
                                        <span className="detail-value">{selectedVendor.category}</span>
                                    </div>
                                )}
                                {selectedVendor.businessAddress && (
                                    <div className="detail-kv detail-kv--full">
                                        <span className="detail-label">Business Location</span>
                                        <span className="detail-value">{selectedVendor.businessAddress}</span>
                                    </div>
                                )}
                                {selectedVendor.rejectionReason && (
                                    <div className="detail-kv detail-kv--full detail-kv--danger">
                                        <span className="detail-label">Rejection Reason</span>
                                        <span className="detail-value">{selectedVendor.rejectionReason}</span>
                                    </div>
                                )}
                                {selectedVendor.suspensionReason && (
                                    <div className="detail-kv detail-kv--full detail-kv--warning">
                                        <span className="detail-label">Suspension Reason</span>
                                        <span className="detail-value">{selectedVendor.suspensionReason}</span>
                                    </div>
                                )}
                                {selectedVendor.description && (
                                    <div className="detail-kv detail-kv--full">
                                        <span className="detail-label">Store Description</span>
                                        <p className="detail-description">{selectedVendor.description}</p>
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="admin-modal-footer">
                            <button type="button" className="btn-secondary" disabled={isSubmitting} onClick={() => setSelectedVendor(null)}>
                                Close
                            </button>
                            {selectedVendor.approvalStatus !== 'approved' && (
                                <button
                                    type="button"
                                    className="btn-primary-sm"
                                    disabled={isSubmitting}
                                    onClick={() => executeVendorStatusChange(selectedVendor, 'approved')}
                                >
                                    {isSubmitting ? 'Processing…' : 'Approve Vendor'}
                                </button>
                            )}
                            {selectedVendor.approvalStatus === 'pending' && (
                                <button
                                    type="button"
                                    className="btn-soft-danger"
                                    disabled={isSubmitting}
                                    onClick={() => openReasonModal(selectedVendor, 'rejected')}
                                >
                                    Reject
                                </button>
                            )}
                            {selectedVendor.approvalStatus === 'approved' && (
                                <button
                                    type="button"
                                    className="btn-soft-warning"
                                    disabled={isSubmitting}
                                    onClick={() => openReasonModal(selectedVendor, 'suspended')}
                                >
                                    Suspend
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Reject / Suspend Reason Modal */}
            {actionReasonModal && (
                <div className="admin-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="reason-modal-title">
                    <div className="admin-modal-dialog admin-modal-dialog--sm">
                        <div className="admin-modal-header">
                            <h3 id="reason-modal-title">
                                {actionReasonModal.action === 'rejected' ? 'Reject Vendor Application' : 'Suspend Vendor Account'}
                            </h3>
                            <button
                                type="button"
                                className="admin-modal-close"
                                aria-label="Close modal"
                                disabled={isSubmitting}
                                onClick={() => { setActionReasonModal(null); setReasonText(''); }}
                            >
                                &times;
                            </button>
                        </div>

                        <div className="admin-modal-body">
                            <p className="modal-target-summary">
                                Store: <strong>{actionReasonModal.vendor.storeName || actionReasonModal.vendor.id}</strong>
                            </p>
                            <label htmlFor="vendor-reason-input" className="modal-field-label">
                                {actionReasonModal.action === 'rejected' ? 'Rejection Reason' : 'Suspension Note (optional)'}
                            </label>
                            <textarea
                                id="vendor-reason-input"
                                rows={3}
                                className="admin-modal-textarea"
                                placeholder={actionReasonModal.action === 'rejected' ? 'Reason for rejection (shown to vendor)...' : 'Optional suspension note...'}
                                value={reasonText}
                                onChange={(e) => setReasonText(e.target.value)}
                                disabled={isSubmitting}
                            />
                        </div>

                        <div className="admin-modal-footer">
                            <button type="button" className="btn-secondary" disabled={isSubmitting} onClick={() => { setActionReasonModal(null); setReasonText(''); }}>
                                Cancel
                            </button>
                            <button
                                type="button"
                                className={actionReasonModal.action === 'rejected' ? 'btn-soft-danger' : 'btn-soft-warning'}
                                disabled={isSubmitting}
                                onClick={() => executeVendorStatusChange(actionReasonModal.vendor, actionReasonModal.action, reasonText)}
                            >
                                {isSubmitting ? 'Processing…' : `Confirm ${actionReasonModal.action}`}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Reusable Confirmation Modal (replaces native window.confirm) */}
            {confirmDialog && (
                <div className="admin-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirm-modal-title">
                    <div className="admin-modal-dialog admin-modal-dialog--sm">
                        <div className="admin-modal-header">
                            <h3 id="confirm-modal-title">
                                <i
                                    className={`fas fa-${confirmDialog.tone === 'danger' ? 'triangle-exclamation' : 'circle-question'}`}
                                    style={{ color: confirmDialog.tone === 'danger' ? 'var(--tm-danger)' : confirmDialog.tone === 'warning' ? 'var(--tm-warning)' : 'var(--tm-emerald)' }}
                                    aria-hidden="true"
                                ></i>
                                {confirmDialog.title}
                            </h3>
                            <button
                                type="button"
                                className="admin-modal-close"
                                aria-label="Close confirmation"
                                disabled={confirmBusy}
                                onClick={() => setConfirmDialog(null)}
                            >
                                &times;
                            </button>
                        </div>

                        <div className="admin-modal-body" style={{ whiteSpace: 'pre-line' }}>
                            {confirmDialog.message}
                        </div>

                        <div className="admin-modal-footer">
                            <button
                                type="button"
                                className="btn-secondary"
                                disabled={confirmBusy}
                                onClick={() => setConfirmDialog(null)}
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                className={
                                    confirmDialog.tone === 'danger'
                                        ? 'btn-soft-danger'
                                        : confirmDialog.tone === 'warning'
                                            ? 'btn-soft-warning'
                                            : 'btn-primary-sm'
                                }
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

export default AdminDashboard;
