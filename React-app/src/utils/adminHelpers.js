/**
 * Pure normalization and lifecycle helper functions for TerraMart Admin Dashboard.
 * Safe to import from React components and Node.js unit tests.
 */

const REVIEW_CONTENT_KEYS = [
    'comment',
    'text',
    'message',
    'rating',
    'userId',
    'userName',
    'customerName',
    'reviewerName',
    'date',
    'createdAt',
    'timestamp',
];

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasReviewFields(obj) {
    if (!isPlainObject(obj)) return false;
    return REVIEW_CONTENT_KEYS.some((key) => obj[key] !== undefined && obj[key] !== null && obj[key] !== '');
}

/**
 * Parse timestamps from createdAt, timestamp, or date (ISO or formatted like "1 Jan 2026").
 */
export function normalizeReviewTimestamp(raw = {}) {
    let sortMs = 0;
    let displayDate = '';

    const rawTimestamp = raw.timestamp;
    if (rawTimestamp !== undefined && rawTimestamp !== null && rawTimestamp !== '') {
        const numericTs = Number(rawTimestamp);
        if (Number.isFinite(numericTs) && numericTs > 0) {
            sortMs = numericTs;
            displayDate = new Date(numericTs).toLocaleDateString();
        }
    }

    if (!sortMs && raw.createdAt !== undefined && raw.createdAt !== null && raw.createdAt !== '') {
        const numericCreated = Number(raw.createdAt);
        const parsed = Number.isFinite(numericCreated) && numericCreated > 0
            ? numericCreated
            : Date.parse(String(raw.createdAt));
        if (Number.isFinite(parsed) && parsed > 0) {
            sortMs = parsed;
            displayDate = new Date(parsed).toLocaleDateString();
        } else if (typeof raw.createdAt === 'string') {
            displayDate = raw.createdAt.trim();
        }
    }

    if (raw.date !== undefined && raw.date !== null && raw.date !== '') {
        const parsedDate = Date.parse(String(raw.date));
        if (!sortMs && Number.isFinite(parsedDate) && parsedDate > 0) {
            sortMs = parsedDate;
        }
        if (!displayDate) {
            displayDate = Number.isFinite(parsedDate) && parsedDate > 0
                ? new Date(parsedDate).toLocaleDateString()
                : String(raw.date).trim();
        }
    }

    return { sortMs, displayDate };
}

/**
 * Parse a review rating strictly; returns null if missing or invalid rather than defaulting to 5.
 */
export function parseReviewRating(rawRating) {
    if (rawRating === undefined || rawRating === null || rawRating === '') return null;
    const num = Number(rawRating);
    if (!Number.isFinite(num) || num <= 0) return null;
    return Math.min(Math.max(num, 1), 5);
}

/**
 * Normalize both nested (/reviews/{productId}/{reviewId}) and legacy flat (/reviews/{reviewId})
 * RTDB review records without mutating or deleting database records.
 */
export function normalizeReviewsTree(rawReviews, products = []) {
    if (!isPlainObject(rawReviews)) return [];

    const productNameById = new Map();
    if (Array.isArray(products)) {
        for (const p of products) {
            if (p && p.id) {
                const name = p.productName || p.name;
                if (name) productNameById.set(p.id, name);
            }
        }
    } else if (isPlainObject(products)) {
        for (const [pid, p] of Object.entries(products)) {
            if (isPlainObject(p)) {
                const name = p.productName || p.name;
                if (name) productNameById.set(pid, name);
            }
        }
    }

    const normalized = [];
    const seenPaths = new Set();
    const seenCompound = new Set();

    const pushNormalizedReview = ({ rtdbPath, reviewId, productId, raw, isNested }) => {
        if (!rtdbPath || seenPaths.has(rtdbPath)) return;
        const compoundKey = `${productId || ''}::${reviewId}`;
        if (seenCompound.has(compoundKey)) return;

        seenPaths.add(rtdbPath);
        seenCompound.add(compoundKey);

        const resolvedProductId = raw.productId || productId || null;
        const { sortMs, displayDate } = normalizeReviewTimestamp(raw);
        const rating = parseReviewRating(raw.rating);
        const comment = typeof raw.comment === 'string'
            ? raw.comment
            : (typeof raw.text === 'string'
                ? raw.text
                : (typeof raw.message === 'string' ? raw.message : ''));

        normalized.push({
            id: rtdbPath,
            reviewId,
            productId: resolvedProductId,
            productName: raw.productName || (resolvedProductId ? productNameById.get(resolvedProductId) : null) || 'Product Feedback',
            rtdbPath,
            isNested,
            userId: raw.userId || null,
            userName: raw.userName || raw.customerName || raw.reviewerName || 'Verified Customer',
            rating,
            comment,
            displayDate,
            sortMs,
            createdAt: raw.createdAt || null,
            date: raw.date || null,
            timestamp: raw.timestamp || null,
            adminResponse: typeof raw.adminResponse === 'string' ? raw.adminResponse : '',
            adminResponded: Boolean(raw.adminResponded || raw.adminResponse),
            respondedAt: raw.respondedAt || null,
            updatedAt: raw.updatedAt || null,
        });
    };

    for (const [topKey, topVal] of Object.entries(rawReviews)) {
        if (!isPlainObject(topVal)) continue;

        const nestedReviewEntries = Object.entries(topVal).filter(
            ([, childVal]) => hasReviewFields(childVal)
        );

        // If this top-level node contains nested review records, treat it strictly as a product group
        if (nestedReviewEntries.length > 0) {
            for (const [childKey, childVal] of nestedReviewEntries) {
                pushNormalizedReview({
                    rtdbPath: `reviews/${topKey}/${childKey}`,
                    reviewId: childKey,
                    productId: childVal.productId || topKey,
                    raw: childVal,
                    isNested: true,
                });
            }
            continue;
        }

        // Otherwise treat as a legacy flat review only if it has actual review fields
        if (hasReviewFields(topVal)) {
            pushNormalizedReview({
                rtdbPath: `reviews/${topKey}`,
                reviewId: topKey,
                productId: topVal.productId || null,
                raw: topVal,
                isNested: false,
            });
        }
    }

    normalized.sort((a, b) => b.sortMs - a.sortMs);
    return normalized;
}

/**
 * Initialize a vendor profile consistently with Signup registration schema,
 * always starting as pending approval (never auto-approved).
 */
export function buildVendorInitializationPayload(uid, userRecord = {}, nowIso = new Date().toISOString()) {
    const ownerName =
        userRecord.name ||
        [userRecord.firstName, userRecord.lastName].filter(Boolean).join(' ').trim() ||
        userRecord.email ||
        'Vendor';

    return {
        vendorId: uid,
        ownerUid: uid,
        ownerName,
        email: userRecord.email || '',
        storeName: userRecord.storeName || (ownerName ? `${ownerName}'s Store` : 'Vendor Store'),
        description: userRecord.description || 'Pending vendor verification.',
        category: userRecord.category || 'Environmental',
        phone: userRecord.phone || '',
        businessAddress: userRecord.businessAddress || '',
        approvalStatus: 'pending',
        statusUpdatedAt: nowIso,
        createdAt: userRecord.createdAt || nowIso,
    };
}

/**
 * Valid order status transitions; Fulfilled and Cancelled are terminal states.
 */
export const ORDER_TRANSITIONS = {
    Pending: ['Pending', 'Shipped', 'Fulfilled', 'Cancelled'],
    Shipped: ['Shipped', 'Fulfilled', 'Cancelled'],
    Fulfilled: ['Fulfilled'],
    Cancelled: ['Cancelled'],
};

export function getAllowedOrderTransitions(currentStatus = 'Pending') {
    const normalized = String(currentStatus || 'Pending').trim();
    const matched = Object.keys(ORDER_TRANSITIONS).find(
        (k) => k.toLowerCase() === normalized.toLowerCase()
    );
    return ORDER_TRANSITIONS[matched || 'Pending'];
}

export function isTerminalOrderStatus(status = 'Pending') {
    const s = String(status || '').trim().toLowerCase();
    return s === 'fulfilled' || s === 'cancelled';
}

/**
 * Compute currently available product stock by subtracting active non-expired reservations.
 * Matches backend functions/index.js computeAvailableStock formula exactly.
 */
export function computeAvailableStock(product, nowMs = Date.now()) {
    const baseStock = Number(product?.stock);
    if (!Number.isFinite(baseStock) || baseStock <= 0) return 0;
    const reservations = product?.reservations || {};
    let reservedTotal = 0;
    if (isPlainObject(reservations)) {
        for (const res of Object.values(reservations)) {
            if (res && res.status === 'reserved' && Number(res.expiresAt) > nowMs) {
                reservedTotal += Math.max(0, Number(res.quantity) || 0);
            }
        }
    }
    return Math.max(0, baseStock - reservedTotal);
}

/**
 * Build public_products payload using reservation-aware available stock.
 */
export function buildPublicProductPayload(id, product = {}, vendor = null, nowMs = Date.now()) {
    const availableStock = computeAvailableStock(product, nowMs);
    const isoNow = new Date(nowMs).toISOString();
    return {
        id,
        productName: product.productName || product.name || 'Eco Product',
        price: Number(product.price) || 0,
        category: product.category || 'Environmental',
        ecoRating: product.ecoRating || '8',
        productImage: product.productImage || product.imageURL || product.imageUrl || product.image || '',
        imageURL: product.imageURL || product.productImage || '',
        description: product.description || '',
        stock: availableStock,
        userId: product.userId || '',
        vendorName:
            (vendor && (vendor.storeName || vendor.businessName)) ||
            product.vendorName ||
            product.storeName ||
            'Verified Vendor',
        material: product.material || null,
        certifications: product.certifications || null,
        carbonImpact: product.carbonImpact || null,
        sustainability: product.sustainability || null,
        status: 'approved',
        createdAt: product.createdAt || product.addedDate || isoNow,
        updatedAt: isoNow,
    };
}

/**
 * Only fall back to direct RTDB admin calls when Cloud Functions are unavailable/unimplemented.
 * Never mask functions/internal, permission-denied, or failed-precondition errors.
 */
export function isFunctionUnavailableError(err) {
    const code = String(err?.code || '').toLowerCase();
    return code === 'functions/not-found' || code === 'functions/unimplemented';
}

/**
 * Only partial_claims_pending and partial_rtdb_pending are eligible for adminRetryOperation.
 * Permanently failed or completed operations must not be retried automatically.
 */
export function isOperationRetryEligible(op) {
    if (!isPlainObject(op)) return false;
    if (op.status === 'partial_claims_pending') return true;
    if (op.status === 'partial_rtdb_pending' && op.type === 'user_delete' && op.authDeleted === true) {
        return true;
    }
    return false;
}

/**
 * Parse numeric or string timestamps (timestamp, createdAt, addedDate, date) safely.
 */
export function parseEntityTimestamp(record = {}) {
    if (!isPlainObject(record)) return 0;
    const candidates = [record.timestamp, record.createdAt, record.addedDate, record.date];
    for (const raw of candidates) {
        if (raw === undefined || raw === null || raw === '') continue;
        const asNum = Number(raw);
        if (Number.isFinite(asNum) && asNum > 0) return asNum;
        const parsed = Date.parse(String(raw));
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return 0;
}

/**
 * Slice items safely for paginated admin tables/lists.
 */
export function paginateItems(items = [], page = 1, pageSize = 10) {
    const safeList = Array.isArray(items) ? items : [];
    const safePageSize = Math.max(1, Number(pageSize) || 10);
    const totalItems = safeList.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
    const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
    const startIndex = (safePage - 1) * safePageSize;
    const endIndex = Math.min(startIndex + safePageSize, totalItems);
    return {
        items: safeList.slice(startIndex, endIndex),
        page: safePage,
        pageSize: safePageSize,
        totalItems,
        totalPages,
        startIndex,
        endIndex,
    };
}

/**
 * Filter & sort users by search (name/email/UID), role, accountStatus, and date/name.
 */
export function filterAndSortUsers(users = [], filters = {}) {
    const q = String(filters.search || '').trim().toLowerCase();
    const roleFilter = filters.role || 'all';
    const statusFilter = filters.accountStatus || 'all';
    const sortBy = filters.sortBy || 'newest';

    const filtered = (Array.isArray(users) ? users : []).filter((u) => {
        if (!u) return false;
        const uRole = (u.role || 'customer').toLowerCase();
        const uStatus = (u.accountStatus || (u.status === 'inactive' ? 'suspended' : 'active')).toLowerCase();
        if (roleFilter !== 'all' && uRole !== roleFilter.toLowerCase()) return false;
        if (statusFilter !== 'all' && uStatus !== statusFilter.toLowerCase()) return false;
        if (q) {
            const fullName = (u.name || [u.firstName, u.lastName].filter(Boolean).join(' ') || '').toLowerCase();
            const email = String(u.email || '').toLowerCase();
            const uid = String(u.id || u.uid || '').toLowerCase();
            if (!fullName.includes(q) && !email.includes(q) && !uid.includes(q)) return false;
        }
        return true;
    });

    return [...filtered].sort((a, b) => {
        if (sortBy === 'name_asc') {
            return String(a.name || a.email || '').localeCompare(String(b.name || b.email || ''));
        }
        if (sortBy === 'name_desc') {
            return String(b.name || b.email || '').localeCompare(String(a.name || a.email || ''));
        }
        const diff = parseEntityTimestamp(a) - parseEntityTimestamp(b);
        return sortBy === 'oldest' ? diff : -diff;
    });
}

/**
 * Filter & sort products by search (name/ID), category, status, vendorId, and price/date/stock.
 */
export function filterAndSortProducts(products = [], filters = {}) {
    const q = String(filters.search || '').trim().toLowerCase();
    const categoryFilter = filters.category || 'all';
    const statusFilter = filters.status || 'all';
    const vendorFilter = filters.vendorId || 'all';
    const sortBy = filters.sortBy || 'newest';

    const filtered = (Array.isArray(products) ? products : []).filter((p) => {
        if (!p) return false;
        const pStatus = (p.status || 'pending').toLowerCase();
        const pCat = (p.category || 'General').toLowerCase();
        if (statusFilter !== 'all' && pStatus !== statusFilter.toLowerCase()) return false;
        if (categoryFilter !== 'all' && pCat !== categoryFilter.toLowerCase()) return false;
        if (vendorFilter !== 'all' && p.userId !== vendorFilter) return false;
        if (q) {
            const pName = String(p.productName || p.name || '').toLowerCase();
            const pid = String(p.id || '').toLowerCase();
            if (!pName.includes(q) && !pid.includes(q)) return false;
        }
        return true;
    });

    return [...filtered].sort((a, b) => {
        if (sortBy === 'price_asc') return (Number(a.price) || 0) - (Number(b.price) || 0);
        if (sortBy === 'price_desc') return (Number(b.price) || 0) - (Number(a.price) || 0);
        if (sortBy === 'stock_asc') return computeAvailableStock(a) - computeAvailableStock(b);
        if (sortBy === 'stock_desc') return computeAvailableStock(b) - computeAvailableStock(a);
        const diff = parseEntityTimestamp(a) - parseEntityTimestamp(b);
        return sortBy === 'oldest' ? diff : -diff;
    });
}

/**
 * Filter & sort orders by search (order ID/customer), orderStatus, paymentStatus, and date/total.
 */
export function filterAndSortOrders(orders = [], filters = {}) {
    const q = String(filters.search || '').trim().toLowerCase();
    const orderStatusFilter = filters.orderStatus || 'all';
    const paymentStatusFilter = filters.paymentStatus || 'all';
    const sortBy = filters.sortBy || 'newest';

    const filtered = (Array.isArray(orders) ? orders : []).filter((o) => {
        if (!o) return false;
        const ordStatus = (o.orderStatus || o.status || 'Pending').toLowerCase();
        const payStatus = (o.paymentStatus || 'pending').toLowerCase();
        if (orderStatusFilter !== 'all' && ordStatus !== orderStatusFilter.toLowerCase()) return false;
        if (paymentStatusFilter !== 'all' && payStatus !== paymentStatusFilter.toLowerCase()) return false;
        if (q) {
            const oid = String(o.id || o.orderId || '').toLowerCase();
            const cust = String(o.customerName || o.customerEmail || '').toLowerCase();
            if (!oid.includes(q) && !cust.includes(q)) return false;
        }
        return true;
    });

    return [...filtered].sort((a, b) => {
        const amtA = Number(a.amount ?? a.totalPrice ?? a.total ?? 0) || 0;
        const amtB = Number(b.amount ?? b.totalPrice ?? b.total ?? 0) || 0;
        if (sortBy === 'total_desc') return amtB - amtA;
        if (sortBy === 'total_asc') return amtA - amtB;
        const diff = parseEntityTimestamp(a) - parseEntityTimestamp(b);
        return sortBy === 'oldest' ? diff : -diff;
    });
}

/**
 * Filter & sort normalized reviews by reviewer/product search, rating, and newest/oldest.
 */
export function filterAndSortReviews(reviews = [], filters = {}) {
    const q = String(filters.search || '').trim().toLowerCase();
    const ratingFilter = filters.rating || 'all';
    const sortBy = filters.sortBy || 'newest';

    const filtered = (Array.isArray(reviews) ? reviews : []).filter((r) => {
        if (!r) return false;
        if (ratingFilter !== 'all') {
            if (ratingFilter === 'unrated') {
                if (r.rating !== null && r.rating !== undefined) return false;
            } else {
                const target = Number(ratingFilter);
                if (r.rating === null || r.rating === undefined || Math.round(r.rating) !== target) {
                    return false;
                }
            }
        }
        if (q) {
            const reviewer = String(r.userName || '').toLowerCase();
            const productName = String(r.productName || '').toLowerCase();
            const productId = String(r.productId || '').toLowerCase();
            const comment = String(r.comment || '').toLowerCase();
            if (!reviewer.includes(q) && !productName.includes(q) && !productId.includes(q) && !comment.includes(q)) {
                return false;
            }
        }
        return true;
    });

    return [...filtered].sort((a, b) => {
        const diff = (Number(a.sortMs) || 0) - (Number(b.sortMs) || 0);
        return sortBy === 'oldest' ? diff : -diff;
    });
}

/**
 * Validate dashboardLogo setting URL/path. Empty string is allowed (resets to default asset).
 */
export function validateDashboardLogoUrl(value) {
    const trimmed = String(value || '').trim();
    if (!trimmed) {
        return { valid: true, normalized: '' };
    }
    if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !/\s/.test(trimmed)) {
        return { valid: true, normalized: trimmed };
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            return { valid: true, normalized: trimmed };
        }
    } catch {
        // invalid URL
    }
    return {
        valid: false,
        normalized: trimmed,
        error: 'Logo must be a valid https://, http://, or /asset/... path (or leave blank for default).',
    };
}
