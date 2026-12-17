import React, { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useWishlist } from '../context/WishlistContext';
import { useCart } from '../context/CartContext';
import {
    LOCAL_FALLBACK_IMAGE,
    formatShopCurrency,
    getProductAvailableStock,
    isWishlistProductPurchasable,
} from '../utils/shopHelpers';
import Navbar from '../component/Navbar';
import Footer from '../component/Footer';
import '../assets/css/cart-wishlist.css';

const resolveImage = (p) =>
    p.productImage || p.imageUrl || p.imageURL || p.image || LOCAL_FALLBACK_IMAGE;

const getEcoInfo = (score) => {
    const n = parseFloat(score) || 0;
    if (n >= 9) return { color: '#047857', bg: '#E9F5EE', label: 'Excellent' };
    if (n >= 7) return { color: '#059669', bg: '#F0FDF4', label: 'Very Good' };
    if (n >= 5) return { color: '#B45309', bg: '#FFFBEB', label: 'Good' };
    return { color: '#DC2626', bg: '#FEF2F2', label: 'Low' };
};

const WishlistCard = ({ product, onRemove, onAddToCart, cartAdded, isRemoving, isAddingCart }) => {
    const navigate = useNavigate();
    const ecoScore = product.displayEcoRating || product.ecoRating || '8';
    const eco = getEcoInfo(ecoScore);
    const imgSrc = resolveImage(product);
    const stockCount = getProductAvailableStock(product);
    const purchasable = isWishlistProductPurchasable(product);
    const isSoldOut = !purchasable;
    const isLowStock = stockCount !== null && stockCount > 0 && stockCount <= 5;
    const title = product.displayName || product.productName || product.name || 'Eco Product';

    const handleCardOpen = () => navigate(`/product/${product.id}`);

    const handleKeyDown = (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target.tagName !== 'BUTTON') {
            e.preventDefault();
            handleCardOpen();
        }
    };

    return (
        <article
            className={`tm-wl-card ${isSoldOut ? 'tm-wl-card--soldout' : ''}`}
            onClick={handleCardOpen}
            onKeyDown={handleKeyDown}
            tabIndex={0}
            role="button"
            aria-label={`View details for ${title}`}
        >
            <div className="tm-wl-media">
                <img
                    src={imgSrc}
                    alt={title}
                    className="tm-wl-img"
                    loading="lazy"
                    onError={(e) => {
                        e.currentTarget.onerror = null;
                        e.currentTarget.src = LOCAL_FALLBACK_IMAGE;
                    }}
                />

                <div className="tm-wl-eco-badge" style={{ background: eco.bg, color: eco.color }}>
                    <i className="fas fa-leaf" aria-hidden="true"></i>
                    <span>{ecoScore}/10 · {eco.label}</span>
                </div>

                {isSoldOut && (
                    <span className="tm-wl-soldout-badge">
                        <i className="fas fa-ban" aria-hidden="true"></i>
                        Sold Out
                    </span>
                )}

                <button
                    type="button"
                    disabled={isRemoving}
                    className="tm-wl-remove-btn"
                    title="Remove from Wishlist"
                    aria-label={`Remove ${title} from wishlist`}
                    onClick={(e) => {
                        e.stopPropagation();
                        onRemove(product.id);
                    }}
                >
                    <i className={`fas ${isRemoving ? 'fa-spinner fa-spin' : 'fa-heart'}`} aria-hidden="true"></i>
                </button>
            </div>

            <div className="tm-wl-body">
                <div className="tm-wl-meta-row">
                    <span className="tm-wl-cat-pill">
                        {product.displayCategory || product.category || 'Eco Product'}
                    </span>
                    {stockCount !== null && (
                        <span
                            className={`tm-wl-stock-note ${
                                isSoldOut
                                    ? 'tm-wl-stock-note--out'
                                    : isLowStock
                                        ? 'tm-wl-stock-note--low'
                                        : 'tm-wl-stock-note--in'
                            }`}
                        >
                            {isSoldOut ? 'Out of Stock' : isLowStock ? `Only ${stockCount} left` : 'In Stock'}
                        </span>
                    )}
                </div>

                <h3 className="tm-wl-name" title={title}>
                    {title}
                </h3>

                <p className="tm-wl-desc">
                    {product.description
                        ? product.description.slice(0, 96) + (product.description.length > 96 ? '…' : '')
                        : 'Verified sustainable and eco-certified innovation.'}
                </p>

                <div className="tm-wl-footer">
                    <div className="tm-wl-price">
                        <span className="tm-wl-currency">$</span>
                        <span className="tm-wl-amount">
                            {formatShopCurrency(product.displayPrice ?? product.price ?? 0)}
                        </span>
                    </div>

                    <button
                        type="button"
                        disabled={isSoldOut || isAddingCart}
                        className={`tm-wl-cart-btn ${cartAdded ? 'tm-wl-cart-btn--added' : ''}`}
                        title={isSoldOut ? 'Currently sold out' : 'Add to Cart'}
                        aria-label={
                            isSoldOut
                                ? `${title} is sold out`
                                : cartAdded
                                    ? `${title} added to cart`
                                    : `Add ${title} to cart`
                        }
                        onClick={(e) => {
                            e.stopPropagation();
                            onAddToCart(product);
                        }}
                    >
                        <i
                            className={`fas ${
                                isSoldOut
                                    ? 'fa-ban'
                                    : isAddingCart
                                        ? 'fa-spinner fa-spin'
                                        : cartAdded
                                            ? 'fa-check'
                                            : 'fa-shopping-cart'
                            }`}
                            aria-hidden="true"
                        ></i>
                        <span>
                            {isSoldOut ? 'Sold Out' : isAddingCart ? 'Adding…' : cartAdded ? 'Added!' : 'Add to Cart'}
                        </span>
                    </button>
                </div>
            </div>
        </article>
    );
};

const Wishlist = () => {
    const navigate = useNavigate();
    const { wishlistProducts, loading, toggleWishlist, refreshWishlist } = useWishlist();
    const { addToCart } = useCart();

    const [addedMap, setAddedMap] = useState({});
    const [removingIds, setRemovingIds] = useState({});
    const [addingCartIds, setAddingCartIds] = useState({});
    const [toast, setToast] = useState('');

    const toastTimerRef = useRef(null);
    const addedTimersRef = useRef(new Map());

    useEffect(() => {
        refreshWishlist();
    }, [refreshWishlist]);

    useEffect(() => {
        const addedTimers = addedTimersRef.current;
        return () => {
            if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
            for (const timer of addedTimers.values()) {
                clearTimeout(timer);
            }
            addedTimers.clear();
        };
    }, []);

    const showToast = (msg) => {
        setToast(msg);
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToast(''), 2500);
    };

    const handleRemove = async (productId) => {
        if (!productId || removingIds[productId]) return;
        setRemovingIds((prev) => ({ ...prev, [productId]: true }));
        try {
            await toggleWishlist(productId);
            showToast('Removed from your wishlist');
        } catch (err) {
            console.error('Wishlist remove error:', err);
            showToast(err?.message || 'Unable to remove item from wishlist. Please try again.');
        } finally {
            setRemovingIds((prev) => {
                const next = { ...prev };
                delete next[productId];
                return next;
            });
        }
    };

    const handleAddToCart = async (product) => {
        if (!product?.id || addingCartIds[product.id]) return;
        if (!isWishlistProductPurchasable(product)) {
            showToast('This product is currently unavailable or sold out.');
            return;
        }

        setAddingCartIds((prev) => ({ ...prev, [product.id]: true }));
        try {
            await addToCart(product, 1);
            setAddedMap((prev) => ({ ...prev, [product.id]: true }));
            showToast(`"${product.displayName}" added to cart`);

            const prevTimer = addedTimersRef.current.get(product.id);
            if (prevTimer) clearTimeout(prevTimer);
            const nextTimer = setTimeout(() => {
                setAddedMap((prev) => ({ ...prev, [product.id]: false }));
                addedTimersRef.current.delete(product.id);
            }, 2000);
            addedTimersRef.current.set(product.id, nextTimer);
        } catch (err) {
            console.error('Wishlist addToCart error:', err);
            showToast(err?.message || 'Could not add item to cart. Please try again.');
        } finally {
            setAddingCartIds((prev) => {
                const next = { ...prev };
                delete next[product.id];
                return next;
            });
        }
    };

    return (
        <div className="tm-wishlist-page">
            <Navbar />

            {toast && (
                <div className="tm-cw-toast" role="status" aria-live="polite">
                    {toast}
                </div>
            )}

            <main className="tm-cw-main">
                <nav aria-label="Breadcrumb">
                    <ol className="tm-cw-breadcrumbs">
                        <li>
                            <button type="button" className="tm-cw-crumb-link" onClick={() => navigate('/')}>
                                Home
                            </button>
                        </li>
                        <li>
                            <button type="button" className="tm-cw-crumb-link" onClick={() => navigate('/customer')}>
                                Marketplace
                            </button>
                        </li>
                        <li>
                            <span className="tm-cw-crumb-current">Wishlist</span>
                        </li>
                    </ol>
                </nav>

                <header className="tm-cw-header">
                    <div className="tm-cw-header-left">
                        <div className="tm-cw-header-icon tm-cw-header-icon--wishlist" aria-hidden="true">
                            <i className="fas fa-heart"></i>
                        </div>
                        <div>
                            <div className="tm-cw-title-row">
                                <h1 className="tm-cw-title">Your Wishlist</h1>
                                {!loading && (
                                    <span className="tm-cw-count-pill">
                                        {wishlistProducts.length} {wishlistProducts.length === 1 ? 'item' : 'items'}
                                    </span>
                                )}
                            </div>
                            <p className="tm-cw-subtitle">
                                {wishlistProducts.length > 0
                                    ? 'Curated sustainable hardware and eco-tech saved for later.'
                                    : 'Save sustainable innovations you love in one place.'}
                            </p>
                        </div>
                    </div>

                    <div className="tm-cw-header-actions">
                        <button
                            type="button"
                            className="tm-cw-btn-outline"
                            onClick={() => navigate('/customer')}
                        >
                            <i className="fas fa-arrow-left" aria-hidden="true"></i>
                            <span>Continue Shopping</span>
                        </button>
                    </div>
                </header>

                {loading ? (
                    <div className="tm-cw-state-card" role="status" aria-live="polite">
                        <div className="tm-cw-spinner" aria-hidden="true"></div>
                        <p style={{ marginBottom: 0 }}>Loading your saved wishlist items…</p>
                    </div>
                ) : wishlistProducts.length === 0 ? (
                    <div className="tm-cw-state-card">
                        <div className="tm-cw-empty-illustration" aria-hidden="true">
                            <i className="fas fa-hand-holding-heart"></i>
                        </div>
                        <h2>Your wishlist is empty</h2>
                        <p>
                            Explore verified clean energy and circular technology products and click the heart icon to bookmark your favorites.
                        </p>
                        <button
                            type="button"
                            className="tm-cw-btn-primary"
                            onClick={() => navigate('/customer')}
                        >
                            <i className="fas fa-leaf" aria-hidden="true"></i>
                            <span>Browse Marketplace</span>
                        </button>
                    </div>
                ) : (
                    <section className="tm-wl-grid" aria-label="Saved wishlist items">
                        {wishlistProducts.map((product) => (
                            <WishlistCard
                                key={product.id}
                                product={product}
                                onRemove={handleRemove}
                                onAddToCart={handleAddToCart}
                                cartAdded={!!addedMap[product.id]}
                                isRemoving={!!removingIds[product.id]}
                                isAddingCart={!!addingCartIds[product.id]}
                            />
                        ))}
                    </section>
                )}
            </main>

            <Footer />
        </div>
    );
};

export default Wishlist;
