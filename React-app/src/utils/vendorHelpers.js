/**
 * Pure analytics, filtering, validation, and scoping helpers for TerraMart Vendor Dashboard.
 * Safe to import from React components and Node.js unit tests.
 */

import {
    computeAvailableStock,
    normalizeReviewsTree,
    parseEntityTimestamp,
} from './adminHelpers.js';

export function resolveVendorImage(product) {
    const candidates = [
        product?.productImage,
        product?.imageURL,
        product?.imageUrl,
        product?.image,
        product?.images?.[0],
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            return candidate.trim();
        }
    }
    return null;
}

export function validateProductImageUrl(value) {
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
        // fall through to invalid result
    }
    return {
        valid: false,
        normalized: trimmed,
        error: 'Image URL must start with https://, http://, or a valid /asset/... path.',
    };
}

/**
 * Determine whether an order contributes to verified vendor store revenue
 * and return its product subtotal (excluding customer-level shipping/carbon offset).
 */
export function getVerifiedOrderRevenue(order) {
    if (!order || typeof order !== 'object') {
        return { eligible: false, revenue: 0 };
    }
    const ordStatus = String(order.orderStatus || order.status || 'Pending').trim().toLowerCase();
    if (ordStatus === 'cancelled') {
        return { eligible: false, revenue: 0 };
    }

    const payStatus = String(order.paymentStatus || 'pending').trim().toLowerCase();
    const isPaid = payStatus === 'paid';
    const isFulfilledManual =
        order.manualEntry === true &&
        payStatus !== 'failed' &&
        (ordStatus === 'shipped' || ordStatus === 'fulfilled');

    if (!isPaid && !isFulfilledManual) {
        return { eligible: false, revenue: 0 };
    }

    // Prefer vendor subtotal so shipping/carbon charges attached to order[0] are never counted as product revenue
    const rawAmount =
        order.subtotal !== undefined && order.subtotal !== null
            ? Number(order.subtotal)
            : Number(order.amount ?? order.total ?? 0);

    return {
        eligible: true,
        revenue: Number.isFinite(rawAmount) && rawAmount > 0 ? rawAmount : 0,
    };
}

/**
 * Compute overview & analytics metrics from vendor-owned products and orders.
 */
export function computeVendorAnalytics(products = [], orders = [], nowDate = new Date()) {
    const safeProducts = Array.isArray(products) ? products : [];
    const safeOrders = Array.isArray(orders) ? orders : [];

    const totalProducts = safeProducts.length;
    const outOfStock = safeProducts.filter((p) => computeAvailableStock(p, nowDate.getTime()) <= 0).length;
    const pendingOrders = safeOrders.filter(
        (o) => String(o?.orderStatus || o?.status || 'Pending').trim().toLowerCase() === 'pending'
    ).length;

    const currentMonth = nowDate.getMonth();
    const currentYear = nowDate.getFullYear();

    let totalRevenue = 0;
    let monthlyRevenue = 0;
    let unitsSold = 0;
    let paidOrderCount = 0;
    const revenueByIsoDay = new Map();
    const productSales = new Map();

    for (const order of safeOrders) {
        const { eligible, revenue } = getVerifiedOrderRevenue(order);
        if (!eligible) continue;

        paidOrderCount++;
        totalRevenue += revenue;

        const ms = parseEntityTimestamp(order);
        if (ms > 0) {
            const d = new Date(ms);
            if (d.getMonth() === currentMonth && d.getFullYear() === currentYear) {
                monthlyRevenue += revenue;
            }
            const isoDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            const existingDay = revenueByIsoDay.get(isoDay) || {
                isoDay,
                label: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }),
                total: 0,
            };
            existingDay.total += revenue;
            revenueByIsoDay.set(isoDay, existingDay);
        }

        if (Array.isArray(order.items) && order.items.length > 0) {
            for (const item of order.items) {
                const q = Math.max(0, Number(item?.quantity) || 1);
                const name = String(item?.productName || 'Eco Product').trim();
                productSales.set(name, (productSales.get(name) || 0) + q);
                unitsSold += q;
            }
        } else {
            const qty = Math.max(0, parseInt(order.quantity, 10) || 1);
            const rawName = String(order.productName || 'Eco Product').split('(')[0].trim() || 'Eco Product';
            productSales.set(rawName, (productSales.get(rawName) || 0) + qty);
            unitsSold += qty;
        }
    }

    const revenueSeries = Array.from(revenueByIsoDay.values()).sort((a, b) =>
        a.isoDay.localeCompare(b.isoDay)
    );
    const topProductsSeries = Array.from(productSales.entries())
        .map(([name, units]) => ({ name, units }))
        .sort((a, b) => b.units - a.units);

    const topProduct = topProductsSeries.length > 0 ? topProductsSeries[0].name : 'N/A';
    const avgOrderValue = paidOrderCount > 0 ? totalRevenue / paidOrderCount : 0;

    return {
        totalProducts,
        pendingOrders,
        outOfStock,
        totalRevenue,
        monthlyRevenue,
        unitsSold,
        topProduct,
        avgOrderValue,
        paidOrderCount,
        revenueSeries,
        topProductsSeries: topProductsSeries.slice(0, 6),
    };
}

export function filterVendorProducts(products = [], { search = '', category = 'All', status = 'all' } = {}) {
    const q = String(search || '').trim().toLowerCase();
    const cat = category || 'All';
    const mod = String(status || 'all').toLowerCase();

    return (Array.isArray(products) ? products : []).filter((p) => {
        if (!p) return false;
        const pStatus = String(p.status || 'pending').toLowerCase();
        if (cat !== 'All' && (p.category || '') !== cat) return false;
        if (mod !== 'all' && pStatus !== mod) return false;
        if (q) {
            const name = String(p.productName || p.name || '').toLowerCase();
            const pCat = String(p.category || '').toLowerCase();
            const pid = String(p.id || '').toLowerCase();
            if (!name.includes(q) && !pCat.includes(q) && !pid.includes(q)) return false;
        }
        return true;
    });
}

export function filterVendorOrders(orders = [], { search = '', orderStatus = 'all', paymentStatus = 'all' } = {}) {
    const q = String(search || '').trim().toLowerCase();
    const oStat = String(orderStatus || 'all').toLowerCase();
    const pStat = String(paymentStatus || 'all').toLowerCase();

    return [...(Array.isArray(orders) ? orders : [])]
        .sort((a, b) => parseEntityTimestamp(b) - parseEntityTimestamp(a))
        .filter((o) => {
            if (!o) return false;
            const curOrd = String(o.orderStatus || o.status || 'Pending').toLowerCase();
            const curPay = String(o.paymentStatus || 'pending').toLowerCase();
            if (oStat !== 'all' && curOrd !== oStat) return false;
            if (pStat !== 'all' && curPay !== pStat) return false;
            if (q) {
                const oid = String(o.id || o.orderId || '').toLowerCase();
                const cust = String(o.customerName || '').toLowerCase();
                const items = String(o.productName || '').toLowerCase();
                if (!oid.includes(q) && !cust.includes(q) && !items.includes(q)) return false;
            }
            return true;
        });
}

/**
 * Filter normalized reviews strictly to products owned by the authenticated vendor.
 */
export function normalizeAndScopeVendorReviews(rawReviews, vendorProducts = []) {
    const safeProducts = Array.isArray(vendorProducts) ? vendorProducts : [];
    const ownedProductIds = new Set(safeProducts.map((p) => p?.id).filter(Boolean));
    if (ownedProductIds.size === 0) return [];

    const allNormalized = normalizeReviewsTree(rawReviews, safeProducts);
    return allNormalized.filter((r) => Boolean(r.productId) && ownedProductIds.has(r.productId));
}
