/**
 * Pure Wishlist & Cart normalization, formatting, stock validation, and
 * catalog reconciliation helpers for TerraMart.
 */

export const LOCAL_FALLBACK_IMAGE = '/asset/green.jpg';

export function formatShopCurrency(value) {
    const num = Number(value);
    const safe = Number.isFinite(num) && num >= 0 ? num : 0;
    return safe.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
}

export function isApprovedPublicProduct(rawProduct) {
    if (!rawProduct || typeof rawProduct !== 'object') return false;
    if (rawProduct.archivedByVendor || rawProduct.archivedOwnerDeleted) return false;
    if (rawProduct.status && rawProduct.status !== 'approved') return false;
    return true;
}

export function getProductAvailableStock(rawProduct) {
    if (!rawProduct || rawProduct.stock === undefined || rawProduct.stock === null || rawProduct.stock === '') {
        return null;
    }
    const n = Number(rawProduct.stock);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.floor(n));
}

export function isWishlistProductPurchasable(product) {
    if (!isApprovedPublicProduct(product)) return false;
    const stock = getProductAvailableStock(product);
    if (stock !== null && stock <= 0) return false;
    return true;
}

export function reconcileWishlistEntries(ids = [], publicProductMap = {}) {
    const validProducts = [];
    const validIds = [];
    const staleIds = [];

    for (const id of ids) {
        if (!id) continue;
        const raw = publicProductMap[id];
        if (!isApprovedPublicProduct(raw)) {
            staleIds.push(id);
            continue;
        }
        const priceVal = raw.price !== undefined && raw.price !== null && Number.isFinite(Number(raw.price))
            ? Number(raw.price)
            : 0;
        const stock = getProductAvailableStock(raw);

        validIds.push(id);
        validProducts.push({
            id,
            ...raw,
            stock,
            displayName: raw.productName || raw.name || 'Eco Product',
            displayPrice: priceVal,
            displayCategory: raw.category || 'Environmental',
            displayEcoRating: raw.ecoRating || '8',
            productImage: raw.productImage || raw.imageURL || raw.imageUrl || raw.image || LOCAL_FALLBACK_IMAGE,
        });
    }

    return { validIds, validProducts, staleIds };
}

export function reconcileCartItemWithLiveCatalog(cartItem, liveProduct, liveFetched = false) {
    const qty = Math.max(1, parseInt(cartItem?.quantity, 10) || 1);
    const id = cartItem?.id || cartItem?.productId;

    if (!liveFetched) {
        const snapshotPrice = Number(cartItem?.displayPrice ?? cartItem?.price ?? 0);
        return {
            ...cartItem,
            id,
            productId: id,
            quantity: qty,
            price: Number.isFinite(snapshotPrice) && snapshotPrice >= 0 ? snapshotPrice : 0,
            displayPrice: Number.isFinite(snapshotPrice) && snapshotPrice >= 0 ? snapshotPrice : 0,
            isAvailable: true,
            isOutOfStock: false,
            exceedsStock: false,
            liveSynced: false,
        };
    }

    if (!isApprovedPublicProduct(liveProduct)) {
        return {
            ...cartItem,
            id,
            productId: id,
            quantity: qty,
            stock: 0,
            isAvailable: false,
            isOutOfStock: true,
            exceedsStock: true,
            liveSynced: true,
        };
    }

    const livePrice = liveProduct.price !== undefined && liveProduct.price !== null && Number.isFinite(Number(liveProduct.price))
        ? Number(liveProduct.price)
        : 0;
    const liveStock = getProductAvailableStock(liveProduct);
    const isOutOfStock = liveStock !== null && liveStock <= 0;
    const exceedsStock = liveStock !== null && liveStock > 0 && qty > liveStock;

    return {
        ...cartItem,
        id,
        productId: id,
        productName: liveProduct.productName || liveProduct.name || cartItem.productName || 'Eco Product',
        displayName: liveProduct.productName || liveProduct.name || cartItem.displayName || 'Eco Product',
        price: livePrice,
        displayPrice: livePrice,
        category: liveProduct.category || cartItem.category || 'Environmental',
        displayCategory: liveProduct.category || cartItem.displayCategory || 'Environmental',
        ecoRating: liveProduct.ecoRating || cartItem.ecoRating || '8',
        displayEcoRating: liveProduct.ecoRating || cartItem.displayEcoRating || '8',
        productImage: liveProduct.productImage || liveProduct.imageURL || liveProduct.imageUrl || liveProduct.image || cartItem.productImage || LOCAL_FALLBACK_IMAGE,
        vendorName: liveProduct.vendorName || cartItem.vendorName || '',
        userId: liveProduct.userId || cartItem.userId || '',
        stock: liveStock,
        quantity: qty,
        isAvailable: true,
        isOutOfStock,
        exceedsStock,
        liveSynced: true,
    };
}

export function validateCartBeforeCheckout(cartItems = []) {
    if (!Array.isArray(cartItems) || cartItems.length === 0) {
        return { valid: false, message: 'Your cart is empty.' };
    }

    const unavailable = [];
    const outOfStock = [];
    const overLimit = [];

    for (const item of cartItems) {
        const label = item?.displayName || item?.productName || item?.id || 'Product';
        if (item?.isAvailable === false) {
            unavailable.push(label);
            continue;
        }
        if (item?.isOutOfStock || (item?.stock !== null && item?.stock !== undefined && Number(item.stock) <= 0)) {
            outOfStock.push(label);
            continue;
        }
        if (item?.stock !== null && item?.stock !== undefined && Number(item.quantity || 1) > Number(item.stock)) {
            overLimit.push(`${label} (only ${Number(item.stock)} available)`);
        }
    }

    if (unavailable.length > 0) {
        return {
            valid: false,
            message: `Remove unavailable product(s) before checkout: ${unavailable.join(', ')}.`,
        };
    }
    if (outOfStock.length > 0) {
        return {
            valid: false,
            message: `Out-of-stock item(s) cannot be purchased: ${outOfStock.join(', ')}.`,
        };
    }
    if (overLimit.length > 0) {
        return {
            valid: false,
            message: `Reduce quantity to match available stock: ${overLimit.join(', ')}.`,
        };
    }

    return { valid: true, message: null };
}
