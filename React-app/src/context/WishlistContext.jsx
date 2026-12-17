import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { database, ref, get, set, remove, onValue } from '../firebase/config';
import { useAuth } from './AuthContext';
import { normalizeWishlistIds } from '../utils/accessControl';
import { reconcileWishlistEntries } from '../utils/shopHelpers';

const WishlistContext = createContext();

// eslint-disable-next-line react-refresh/only-export-components
export const useWishlist = () => useContext(WishlistContext);

const GUEST_WISHLIST_KEY = 'tm_guest_wishlist';

function loadGuestWishlistSync() {
    try {
        const raw = localStorage.getItem(GUEST_WISHLIST_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return normalizeWishlistIds(parsed);
    } catch {
        return [];
    }
}

export const WishlistProvider = ({ children }) => {
    const { currentUser, loading: authLoading } = useAuth();
    const [rtdbState, setRtdbState] = useState({ ownerUid: null, ids: [] });
    const [guestIds, setGuestIds] = useState(loadGuestWishlistSync);
    const [syncState, setSyncState] = useState({ signature: '', validIds: [], products: [] });
    const syncSeqRef = useRef(0);

    const activeUid = currentUser?.uid || null;

    useEffect(() => {
        if (authLoading || !activeUid) return;

        const wishlistRef = ref(database, `wishlists/${activeUid}`);
        const unsubscribe = onValue(
            wishlistRef,
            (snapshot) => {
                const ids = snapshot.exists() ? normalizeWishlistIds(snapshot.val()) : [];
                setRtdbState({ ownerUid: activeUid, ids });
            },
            (err) => {
                console.error('Wishlist RTDB listener error:', err);
                setRtdbState({ ownerUid: activeUid, ids: [] });
            }
        );

        return () => unsubscribe();
    }, [activeUid, authLoading]);

    const rawWishlistIds = useMemo(() => {
        if (authLoading) return [];
        if (!activeUid) return guestIds;
        return rtdbState.ownerUid === activeUid ? rtdbState.ids : [];
    }, [authLoading, activeUid, guestIds, rtdbState]);

    const rawReady = !authLoading && (!activeUid || rtdbState.ownerUid === activeUid);
    const rawSignature = useMemo(
        () => `${activeUid || 'guest'}::${rawWishlistIds.join('|')}`,
        [activeUid, rawWishlistIds]
    );

    const syncWishlistWithCatalog = useCallback(async (idsSnapshot, uidSnapshot, sigSnapshot) => {
        const runSeq = ++syncSeqRef.current;

        if (!idsSnapshot || idsSnapshot.length === 0) {
            return;
        }

        try {
            const entries = await Promise.all(
                idsSnapshot.map(async (id) => {
                    const snap = await get(ref(database, `public_products/${id}`));
                    return [id, snap.exists() ? snap.val() : null];
                })
            );

            if (syncSeqRef.current !== runSeq) return;

            const catalogMap = Object.fromEntries(entries);
            const { validIds, validProducts, staleIds } = reconcileWishlistEntries(idsSnapshot, catalogMap);

            setSyncState({
                signature: sigSnapshot,
                validIds,
                products: validProducts,
            });

            // Safely prune orphaned / unapproved wishlist IDs so counts stay accurate
            if (staleIds.length > 0) {
                if (uidSnapshot) {
                    await Promise.allSettled(
                        staleIds.map((staleId) => remove(ref(database, `wishlists/${uidSnapshot}/${staleId}`)))
                    );
                } else {
                    try {
                        localStorage.setItem(GUEST_WISHLIST_KEY, JSON.stringify(validIds));
                        setGuestIds(validIds);
                    } catch {
                        // ignore localStorage errors
                    }
                }
            }
        } catch (err) {
            console.error('Wishlist catalog sync error:', err);
            if (syncSeqRef.current === runSeq) {
                setSyncState((prev) => ({
                    ...prev,
                    signature: sigSnapshot,
                    validIds: idsSnapshot,
                }));
            }
        }
    }, []);

    useEffect(() => {
        if (!rawReady || rawWishlistIds.length === 0) return;
        let cancelled = false;
        Promise.resolve().then(() => {
            if (!cancelled) {
                syncWishlistWithCatalog(rawWishlistIds, activeUid, rawSignature);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [rawReady, rawWishlistIds, activeUid, rawSignature, syncWishlistWithCatalog]);

    const refreshWishlist = useCallback(() => {
        if (!rawReady || rawWishlistIds.length === 0) return Promise.resolve();
        return syncWishlistWithCatalog(rawWishlistIds, activeUid, rawSignature);
    }, [rawReady, rawWishlistIds, activeUid, rawSignature, syncWishlistWithCatalog]);

    const wishlist = useMemo(() => {
        if (!rawReady || rawWishlistIds.length === 0) return [];
        if (syncState.signature === rawSignature) {
            return syncState.validIds;
        }
        return rawWishlistIds;
    }, [rawReady, syncState.signature, syncState.validIds, rawSignature, rawWishlistIds]);

    const wishlistProducts = useMemo(() => {
        if (!rawReady || rawWishlistIds.length === 0 || syncState.signature !== rawSignature) return [];
        return syncState.products;
    }, [rawReady, rawWishlistIds.length, syncState.signature, syncState.products, rawSignature]);

    const loading = authLoading || !rawReady || (rawWishlistIds.length > 0 && syncState.signature !== rawSignature);

    const toggleWishlist = useCallback(async (productId) => {
        if (!productId) return;
        const exists = rawWishlistIds.includes(productId);

        if (activeUid) {
            const itemRef = ref(database, `wishlists/${activeUid}/${productId}`);
            if (exists) {
                await remove(itemRef);
            } else {
                await set(itemRef, {
                    productId,
                    addedAt: new Date().toISOString(),
                });
            }
        } else {
            const nextIds = exists
                ? rawWishlistIds.filter((id) => id !== productId)
                : [...rawWishlistIds, productId];
            localStorage.setItem(GUEST_WISHLIST_KEY, JSON.stringify(nextIds));
            setGuestIds(nextIds);
        }
    }, [activeUid, rawWishlistIds]);

    const isInWishlist = useCallback(
        (productId) => wishlist.includes(productId),
        [wishlist]
    );

    const getWishlistCount = useCallback(() => wishlist.length, [wishlist]);

    return (
        <WishlistContext.Provider
            value={{
                wishlist,
                wishlistProducts,
                toggleWishlist,
                isInWishlist,
                getWishlistCount,
                refreshWishlist,
                loading,
            }}
        >
            {children}
        </WishlistContext.Provider>
    );
};
