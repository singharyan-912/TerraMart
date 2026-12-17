import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { database, ref, get, set, update, remove, onValue } from '../firebase/config';
import { useAuth } from './AuthContext';
import {
    LOCAL_FALLBACK_IMAGE,
    getProductAvailableStock,
    isApprovedPublicProduct,
    reconcileCartItemWithLiveCatalog,
} from '../utils/shopHelpers';

const CartContext = createContext();

// eslint-disable-next-line react-refresh/only-export-components
export const useCart = () => useContext(CartContext);

const GUEST_CART_KEY = 'tm_guest_cart';

function sanitizeCartProduct(product, quantity) {
    const numPrice = Number(product.price ?? product.displayPrice ?? 0);
    const safePrice = Number.isFinite(numPrice) && numPrice >= 0 ? numPrice : 0;
    return {
        id: product.id,
        productId: product.id,
        productName: product.productName || product.name || product.displayName || 'Eco Product',
        displayName: product.displayName || product.productName || product.name || 'Eco Product',
        price: safePrice,
        displayPrice: safePrice,
        category: product.category || product.displayCategory || 'Environmental',
        displayCategory: product.displayCategory || product.category || 'Environmental',
        ecoRating: product.ecoRating || product.displayEcoRating || '8',
        displayEcoRating: product.displayEcoRating || product.ecoRating || '8',
        productImage: product.productImage || product.imageURL || product.imageUrl || product.image || LOCAL_FALLBACK_IMAGE,
        userId: product.userId || '',
        vendorName: product.vendorName || product.storeName || '',
        quantity,
        addedAt: product.addedAt || new Date().toISOString(),
    };
}

function loadGuestCartSync() {
    try {
        const raw = localStorage.getItem(GUEST_CART_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

export const CartProvider = ({ children }) => {
    const { currentUser, userRole, loading: authLoading } = useAuth();
    const [rtdbState, setRtdbState] = useState({ ownerUid: null, items: [], loading: false });
    const [guestItems, setGuestItems] = useState(loadGuestCartSync);
    const [liveCatalogMap, setLiveCatalogMap] = useState({}); // { productId: rawPublicProduct | null }
    const [fetchedIdsMap, setFetchedIdsMap] = useState({}); // { productId: true }
    const syncSeqRef = useRef(0);

    const activeUid = currentUser?.uid || null;

    useEffect(() => {
        if (authLoading || !activeUid) return;

        const cartRef = ref(database, `carts/${activeUid}`);
        const unsubscribe = onValue(
            cartRef,
            (snapshot) => {
                if (!snapshot.exists()) {
                    setRtdbState({ ownerUid: activeUid, items: [], loading: false });
                    return;
                }
                const val = snapshot.val();
                const normalized = Array.isArray(val)
                    ? val.filter(Boolean)
                    : Object.entries(val || {}).map(([key, item]) => ({
                        ...item,
                        id: item?.id || item?.productId || key,
                        productId: item?.productId || item?.id || key,
                    }));
                setRtdbState({ ownerUid: activeUid, items: normalized, loading: false });
            },
            (err) => {
                console.error('Cart RTDB listener error:', err);
                setRtdbState({ ownerUid: activeUid, items: [], loading: false });
            }
        );

        return () => unsubscribe();
    }, [activeUid, authLoading, userRole]);

    const rawItems = useMemo(() => {
        if (authLoading) return [];
        if (!activeUid) return guestItems;
        return rtdbState.ownerUid === activeUid ? rtdbState.items : [];
    }, [authLoading, activeUid, guestItems, rtdbState]);

    const rawIdList = useMemo(
        () => [...new Set(rawItems.map((i) => i?.id || i?.productId).filter(Boolean))],
        [rawItems]
    );
    const rawIdsSignature = rawIdList.join('|');

    const refreshCartCatalog = useCallback(async (idsToLoad = rawIdList) => {
        const seq = ++syncSeqRef.current;
        if (!idsToLoad || idsToLoad.length === 0) return {};

        try {
            const entries = await Promise.all(
                idsToLoad.map(async (id) => {
                    const snap = await get(ref(database, `public_products/${id}`));
                    return [id, snap.exists() ? snap.val() : null];
                })
            );

            if (syncSeqRef.current !== seq) return null;

            const nextMap = {};
            const nextFetched = {};
            for (const [id, data] of entries) {
                nextMap[id] = data;
                nextFetched[id] = true;
            }
            setLiveCatalogMap((prev) => ({ ...prev, ...nextMap }));
            setFetchedIdsMap((prev) => ({ ...prev, ...nextFetched }));
            return nextMap;
        } catch (err) {
            console.error('Cart catalog sync error:', err);
            return null;
        }
    }, [rawIdList]);

    useEffect(() => {
        if (authLoading) return;
        if (activeUid && rtdbState.ownerUid !== activeUid) return;
        if (rawIdList.length === 0) return;
        refreshCartCatalog(rawIdList);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [authLoading, activeUid, rtdbState.ownerUid, rawIdsSignature]);

    // Strictly isolate exposed cart items by active UID & enrich with live catalog stock/pricing
    const cart = useMemo(() => {
        return rawItems.map((item) => {
            const id = item?.id || item?.productId;
            const liveFetched = Boolean(id && fetchedIdsMap[id]);
            const liveProd = id ? liveCatalogMap[id] : null;
            return reconcileCartItemWithLiveCatalog(item, liveProd, liveFetched);
        });
    }, [rawItems, fetchedIdsMap, liveCatalogMap]);

    const cartLoading = authLoading || (Boolean(activeUid) && rtdbState.ownerUid !== activeUid);

    const persistGuestCart = useCallback((nextItems) => {
        localStorage.setItem(GUEST_CART_KEY, JSON.stringify(nextItems));
        setGuestItems(nextItems);
    }, []);

    const addToCart = useCallback(async (product, qty = 1) => {
        if (!product?.id) return;
        const addedQty = Math.max(1, parseInt(qty, 10) || 1);

        // Prefer live public_products stock & approval when available
        let liveProduct = liveCatalogMap[product.id] ?? null;
        if (liveProduct === undefined || liveProduct === null) {
            try {
                const liveSnap = await get(ref(database, `public_products/${product.id}`));
                liveProduct = liveSnap.exists() ? liveSnap.val() : product;
                if (liveSnap.exists()) {
                    setLiveCatalogMap((prev) => ({ ...prev, [product.id]: liveSnap.val() }));
                    setFetchedIdsMap((prev) => ({ ...prev, [product.id]: true }));
                }
            } catch {
                liveProduct = product;
            }
        }

        if (!isApprovedPublicProduct(liveProduct)) {
            throw new Error('This product is no longer available for purchase.');
        }

        const liveStock = getProductAvailableStock(liveProduct);
        if (liveStock !== null && liveStock <= 0) {
            throw new Error('This product is currently out of stock.');
        }

        const existing = rawItems.find((item) => (item.id || item.productId) === product.id);
        const currentQty = existing?.quantity || 0;
        const maxAllowed = liveStock !== null ? Math.min(99, liveStock) : 99;

        if (currentQty >= maxAllowed) {
            throw new Error(
                liveStock !== null
                    ? `Maximum available stock (${liveStock}) is already in your cart.`
                    : 'Maximum quantity limit reached for this item.'
            );
        }

        const nextQty = Math.min(maxAllowed, currentQty + addedQty);
        const authoritativeProduct = { ...product, ...liveProduct, id: product.id };

        if (activeUid) {
            const payload = sanitizeCartProduct(authoritativeProduct, nextQty);
            await set(ref(database, `carts/${activeUid}/${product.id}`), payload);
        } else {
            const nextItems = existing
                ? rawItems.map((item) =>
                    (item.id || item.productId) === product.id
                        ? sanitizeCartProduct(authoritativeProduct, nextQty)
                        : item
                )
                : [...rawItems, sanitizeCartProduct(authoritativeProduct, nextQty)];
            persistGuestCart(nextItems);
        }
    }, [activeUid, liveCatalogMap, rawItems, persistGuestCart]);

    const removeFromCart = useCallback(async (productId) => {
        if (!productId) return;
        if (activeUid) {
            await remove(ref(database, `carts/${activeUid}/${productId}`));
        } else {
            const nextItems = rawItems.filter((item) => (item.id || item.productId) !== productId);
            persistGuestCart(nextItems);
        }
    }, [activeUid, rawItems, persistGuestCart]);

    const updateQuantity = useCallback(async (productId, delta) => {
        const existing = cart.find((item) => item.id === productId);
        if (!existing) return;
        const nextQty = (existing.quantity || 1) + delta;

        if (delta > 0) {
            if (existing.isAvailable === false) {
                throw new Error('This product is no longer available.');
            }
            const maxStock = existing.stock !== null && existing.stock !== undefined
                ? Math.min(99, Math.max(0, Number(existing.stock)))
                : 99;
            if (maxStock <= 0) {
                throw new Error('This product is currently out of stock.');
            }
            if (nextQty > maxStock) {
                throw new Error(`Only ${maxStock} unit(s) available in stock.`);
            }
        }

        if (activeUid) {
            if (nextQty <= 0) {
                await remove(ref(database, `carts/${activeUid}/${productId}`));
            } else {
                await update(ref(database, `carts/${activeUid}/${productId}`), {
                    quantity: Math.min(99, nextQty),
                });
            }
        } else {
            const nextItems = rawItems
                .map((item) =>
                    (item.id || item.productId) === productId
                        ? { ...item, quantity: Math.min(99, Math.max(0, nextQty)) }
                        : item
                )
                .filter((item) => item.quantity > 0);
            persistGuestCart(nextItems);
        }
    }, [activeUid, cart, rawItems, persistGuestCart]);

    const clearCart = useCallback(async () => {
        if (activeUid) {
            await remove(ref(database, `carts/${activeUid}`));
        } else {
            persistGuestCart([]);
        }
    }, [activeUid, persistGuestCart]);

    const getCartCount = useCallback(
        () => cart.reduce((total, item) => total + (item.quantity || 1), 0),
        [cart]
    );

    const getCartTotal = useCallback(
        () =>
            cart.reduce(
                (total, item) => total + parseFloat(item.displayPrice ?? item.price ?? 0) * (item.quantity || 1),
                0
            ),
        [cart]
    );

    return (
        <CartContext.Provider
            value={{
                cart,
                cartLoading,
                cartOwnerUid: activeUid || 'guest',
                addToCart,
                removeFromCart,
                updateQuantity,
                clearCart,
                refreshCartCatalog,
                getCartCount,
                getCartTotal,
            }}
        >
            {children}
        </CartContext.Provider>
    );
};
