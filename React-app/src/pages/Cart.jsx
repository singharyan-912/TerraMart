import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { database, functions, httpsCallable, ref, query, orderByChild, equalTo, onValue } from '../firebase/config';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { isCallableEndpointUnavailable, formatCallableFailureMessage } from '../utils/callableAvailability';
import {
    LOCAL_FALLBACK_IMAGE,
    formatShopCurrency,
    validateCartBeforeCheckout,
} from '../utils/shopHelpers';
import Navbar from '../component/Navbar';
import Footer from '../component/Footer';
import '../assets/css/cart-wishlist.css';

const resolveImage = (item) =>
    item.productImage || item.imageUrl || item.imageURL || item.image || LOCAL_FALLBACK_IMAGE;

const makeIdempotencyKey = () => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `chk_${crypto.randomUUID()}`;
    }
    return `chk_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
};

const CartItem = ({ item, onRemove, onUpdateQty, busy }) => {
    const navigate = useNavigate();
    const unitPrice = parseFloat(item.displayPrice ?? item.price ?? 0);
    const qty = item.quantity || 1;
    const lineTotal = unitPrice * qty;
    const title = item.displayName || item.productName || item.name || 'Eco Product';
    const hasStock = item.stock !== undefined && item.stock !== null && item.stock !== '';
    const stockNum = hasStock ? Number(item.stock) : null;
    const maxAllowed = Number.isFinite(stockNum) ? Math.min(99, Math.max(0, stockNum)) : 99;
    const isUnavailable = item.isAvailable === false;
    const isSoldOut = isUnavailable || (Number.isFinite(stockNum) && stockNum <= 0);
    const cannotIncrement = busy || isSoldOut || qty >= maxAllowed;

    const openProduct = () => navigate(`/product/${item.id}`);
    const handleKeyNav = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openProduct();
        }
    };

    let stockLabel = 'Stock verified at checkout';
    let stockClass = 'tm-cart-stock-pill--verified';
    if (isUnavailable) {
        stockLabel = 'Unavailable — Remove item';
        stockClass = 'tm-cart-stock-pill--out';
    } else if (Number.isFinite(stockNum)) {
        if (stockNum <= 0) {
            stockLabel = 'Out of Stock';
            stockClass = 'tm-cart-stock-pill--out';
        } else if (qty > stockNum) {
            stockLabel = `Only ${stockNum} available (reduce qty)`;
            stockClass = 'tm-cart-stock-pill--out';
        } else if (stockNum <= 5) {
            stockLabel = `Only ${stockNum} left`;
            stockClass = 'tm-cart-stock-pill--low';
        } else {
            stockLabel = `${stockNum} in stock`;
            stockClass = 'tm-cart-stock-pill--in';
        }
    }

    return (
        <div className="tm-cart-item">
            <div
                className="tm-cart-thumb"
                onClick={openProduct}
                onKeyDown={handleKeyNav}
                role="button"
                tabIndex={0}
                aria-label={`View ${title}`}
            >
                <img
                    src={resolveImage(item)}
                    alt={title}
                    onError={(e) => {
                        e.currentTarget.onerror = null;
                        e.currentTarget.src = LOCAL_FALLBACK_IMAGE;
                    }}
                />
            </div>

            <div className="tm-cart-info">
                <div className="tm-cart-meta-top">
                    <span className="tm-cart-cat">
                        {item.displayCategory || item.category || 'Eco Product'}
                    </span>
                    {item.vendorName && (
                        <span className="tm-cart-vendor">by {item.vendorName}</span>
                    )}
                </div>

                <h3
                    className="tm-cart-name"
                    onClick={openProduct}
                    onKeyDown={handleKeyNav}
                    role="button"
                    tabIndex={0}
                    title={title}
                >
                    {title}
                </h3>

                <div className="tm-cart-badges">
                    {item.displayEcoRating && (
                        <span className="tm-cart-eco-pill">
                            <i className="fas fa-leaf" aria-hidden="true"></i>
                            <span>Eco Score {item.displayEcoRating}/10</span>
                        </span>
                    )}
                    <span className={`tm-cart-stock-pill ${stockClass}`}>
                        <i
                            className={`fas ${
                                isSoldOut || (Number.isFinite(stockNum) && qty > stockNum)
                                    ? 'fa-circle-exclamation'
                                    : 'fa-check-circle'
                            }`}
                            aria-hidden="true"
                        ></i>
                        <span>{stockLabel}</span>
                    </span>
                </div>
            </div>

            <div className="tm-cart-stepper" role="group" aria-label={`Quantity for ${title}`}>
                <button
                    type="button"
                    className="tm-stepper-btn"
                    disabled={busy}
                    onClick={() => onUpdateQty(item.id, -1)}
                    aria-label={`Decrease quantity for ${title}`}
                    title={qty <= 1 ? 'Remove item' : 'Decrease quantity'}
                >
                    <i className="fas fa-minus" aria-hidden="true"></i>
                </button>
                <span className="tm-stepper-value" aria-live="polite">
                    {qty}
                </span>
                <button
                    type="button"
                    className="tm-stepper-btn"
                    disabled={cannotIncrement}
                    onClick={() => onUpdateQty(item.id, 1)}
                    aria-label={`Increase quantity for ${title}`}
                    title={cannotIncrement ? 'Maximum available stock reached' : 'Increase quantity'}
                >
                    <i className="fas fa-plus" aria-hidden="true"></i>
                </button>
            </div>

            <div className="tm-cart-price">
                <span className="tm-cart-line-total">${formatShopCurrency(lineTotal)}</span>
                {qty > 1 && (
                    <span className="tm-cart-unit-price">${formatShopCurrency(unitPrice)} each</span>
                )}
            </div>

            <button
                type="button"
                className="tm-cart-remove-btn"
                disabled={busy}
                onClick={() => onRemove(item.id)}
                title="Remove item"
                aria-label={`Remove ${title} from cart`}
            >
                <i className={`fas ${busy ? 'fa-spinner fa-spin' : 'fa-trash-alt'}`} aria-hidden="true"></i>
            </button>
        </div>
    );
};

const Cart = () => {
    const navigate = useNavigate();
    const { currentUser, userProfile } = useAuth();
    const {
        cart,
        cartLoading,
        removeFromCart,
        updateQuantity,
        clearCart,
        refreshCartCatalog,
        getCartTotal,
    } = useCart();

    const [customerName, setCustomerName] = useState('');
    const [customerPhone, setCustomerPhone] = useState('');
    const [shippingAddress, setShippingAddress] = useState('');
    const [toast, setToast] = useState('');
    const [checkoutError, setCheckoutError] = useState('');
    const [checkingOut, setCheckingOut] = useState(false);
    const [confirmClear, setConfirmClear] = useState(false);
    const [clearingCart, setClearingCart] = useState(false);
    const [busyItemIds, setBusyItemIds] = useState({});
    const [pendingPaymentGroup, setPendingPaymentGroup] = useState(null);
    const [recoverablePendingGroups, setRecoverablePendingGroups] = useState([]);
    const [verifyingPayment, setVerifyingPayment] = useState(false);
    const [redirectingNotice, setRedirectingNotice] = useState('');

    const toastTimerRef = useRef(null);
    const clearTimerRef = useRef(null);
    const redirectTimerRef = useRef(null);

    useEffect(() => {
        refreshCartCatalog();
    }, [refreshCartCatalog]);

    useEffect(() => {
        return () => {
            if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
            if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
            if (redirectTimerRef.current) clearTimeout(redirectTimerRef.current);
        };
    }, []);

    // Pre-fill shipping details from customer's authenticated RTDB profile
    useEffect(() => {
        if (userProfile) {
            setCustomerName((prev) => prev || userProfile.name || currentUser?.displayName || '');
            setCustomerPhone((prev) => prev || userProfile.phone || '');
            setShippingAddress((prev) => prev || userProfile.address || '');
        }
    }, [userProfile, currentUser]);

    // Subscribe to recoverable pending payment order groups for the authenticated customer
    useEffect(() => {
        if (!currentUser?.uid) {
            setRecoverablePendingGroups([]);
            return;
        }
        const groupsQuery = query(
            ref(database, 'order_groups'),
            orderByChild('customerId'),
            equalTo(currentUser.uid)
        );
        const unsubscribe = onValue(
            groupsQuery,
            (snapshot) => {
                if (!snapshot.exists()) {
                    setRecoverablePendingGroups([]);
                    return;
                }
                const list = Object.entries(snapshot.val() || {})
                    .map(([id, g]) => ({ groupId: id, ...g }))
                    .filter((g) => g && g.paymentStatus === 'pending')
                    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
                setRecoverablePendingGroups(list);
            },
            () => setRecoverablePendingGroups([])
        );
        return () => unsubscribe();
    }, [currentUser?.uid]);

    // Stable idempotency key per distinct non-empty cart composition (keep same key across retries/timeouts)
    const cartSignature = useMemo(
        () => cart.map((i) => `${i.id}:${i.quantity || 1}`).sort().join('|'),
        [cart]
    );
    const [idempotencyKey, setIdempotencyKey] = useState(makeIdempotencyKey);
    const prevSignatureRef = useRef(cartSignature);

    useEffect(() => {
        // Rotate key only when shopper actively changes a non-empty cart; preserve key if cart just cleared by checkout
        if (cartSignature && cartSignature !== prevSignatureRef.current) {
            setIdempotencyKey(makeIdempotencyKey());
        }
        prevSignatureRef.current = cartSignature;
    }, [cartSignature]);

    const showToast = (msg) => {
        setToast(msg);
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToast(''), 2800);
    };

    const scheduleOrdersRedirect = (noticeText) => {
        setRedirectingNotice(noticeText);
        setPendingPaymentGroup(null);
        if (redirectTimerRef.current) clearTimeout(redirectTimerRef.current);
        redirectTimerRef.current = setTimeout(() => {
            navigate('/customer/orders', { replace: true });
        }, 1000);
    };

    const handleUpdateQty = async (productId, delta) => {
        if (!productId || busyItemIds[productId] || checkingOut || clearingCart) return;
        setBusyItemIds((prev) => ({ ...prev, [productId]: true }));
        setCheckoutError('');
        try {
            await updateQuantity(productId, delta);
        } catch (err) {
            console.error('Cart quantity update failed:', err);
            showToast(err?.message || 'Unable to update quantity.');
        } finally {
            setBusyItemIds((prev) => {
                const next = { ...prev };
                delete next[productId];
                return next;
            });
        }
    };

    const handleRemove = async (id) => {
        if (!id || busyItemIds[id] || checkingOut || clearingCart) return;
        setBusyItemIds((prev) => ({ ...prev, [id]: true }));
        setCheckoutError('');
        try {
            await removeFromCart(id);
            showToast('Item removed from cart');
        } catch (err) {
            console.error('Cart item removal failed:', err);
            showToast(err?.message || 'Could not remove item from cart. Please try again.');
        } finally {
            setBusyItemIds((prev) => {
                const next = { ...prev };
                delete next[id];
                return next;
            });
        }
    };

    const handleClearCart = async () => {
        if (clearingCart || checkingOut) return;
        if (!confirmClear) {
            setConfirmClear(true);
            if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
            clearTimerRef.current = setTimeout(() => setConfirmClear(false), 3500);
            return;
        }

        if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
        setClearingCart(true);
        try {
            await clearCart();
            setConfirmClear(false);
            showToast('Shopping cart cleared');
        } catch (err) {
            console.error('Clear cart failed:', err);
            showToast(err?.message || 'Unable to clear cart. Please try again.');
        } finally {
            setClearingCart(false);
        }
    };

    const handleCheckout = async (e) => {
        e.preventDefault();
        if (checkingOut || clearingCart) return;
        setCheckoutError('');

        if (!currentUser) {
            navigate('/login');
            return;
        }
        if (!customerName.trim()) {
            setCheckoutError('Please enter recipient full name.');
            return;
        }
        if (!shippingAddress.trim() || shippingAddress.trim().length < 5) {
            setCheckoutError('Please enter a valid shipping address (at least 5 characters).');
            return;
        }

        // Refresh latest live stock & prices from public_products before placing order
        const latestMap = await refreshCartCatalog();
        if (latestMap) {
            const refreshedCheck = validateCartBeforeCheckout(
                cart.map((item) => {
                    const liveProd = latestMap[item.id];
                    if (!liveProd || (liveProd.status && liveProd.status !== 'approved')) {
                        return { ...item, isAvailable: false, isOutOfStock: true };
                    }
                    const liveStock = liveProd.stock !== undefined && liveProd.stock !== null ? Number(liveProd.stock) : null;
                    return {
                        ...item,
                        isAvailable: true,
                        stock: liveStock,
                        isOutOfStock: liveStock !== null && liveStock <= 0,
                    };
                })
            );
            if (!refreshedCheck.valid) {
                setCheckoutError(refreshedCheck.message);
                return;
            }
        } else {
            const localCheck = validateCartBeforeCheckout(cart);
            if (!localCheck.valid) {
                setCheckoutError(localCheck.message);
                return;
            }
        }

        setCheckingOut(true);
        const subtotalSnap = getCartTotal();
        const totalItemsSnap = cart.reduce((s, i) => s + (i.quantity || 1), 0);

        try {
            const processCheckout = httpsCallable(functions, 'processCheckout');
            const payload = {
                idempotencyKey,
                customerName: customerName.trim(),
                customerPhone: customerPhone.trim(),
                shippingAddress: shippingAddress.trim(),
                // Send ONLY product IDs and quantities — backend strictly computes prices, stock & totals
                items: cart.map((item) => ({
                    productId: item.id,
                    quantity: Math.max(1, parseInt(item.quantity, 10) || 1),
                })),
            };

            const response = await processCheckout(payload);
            const resData = response?.data || {};
            if (!resData.ok) {
                throw new Error('Checkout did not complete cleanly.');
            }

            if (resData.paymentStatus === 'paid') {
                showToast('Order already confirmed and paid!');
                scheduleOrdersRedirect('Your order is paid and confirmed. Redirecting to My Orders…');
                return;
            }

            // Order created with paymentStatus: 'pending' — hold order context so empty cart is NOT shown behind modal
            setPendingPaymentGroup({
                groupId: resData.groupId,
                orderIds: resData.orderIds || [],
                total: resData.total,
                subtotal: subtotalSnap,
                itemCount: totalItemsSnap,
            });
            showToast(
                resData.alreadyProcessed
                    ? 'Recovered your pending checkout! Complete payment verification below.'
                    : 'Inventory reserved! Complete payment verification below.'
            );
        } catch (err) {
            console.error('Checkout error:', err);
            const unavailable = await isCallableEndpointUnavailable(err, functions, 'processCheckout');
            if (unavailable) {
                setCheckoutError(
                    formatCallableFailureMessage(
                        err,
                        true,
                        'process verified server-side checkout',
                        'processCheckout'
                    )
                );
            } else {
                setCheckoutError(err?.message || 'Unable to process checkout right now.');
            }
        } finally {
            setCheckingOut(false);
        }
    };

    const handleSimulatedPayment = async (simulateOutcome) => {
        if (!pendingPaymentGroup?.groupId || verifyingPayment) return;
        setVerifyingPayment(true);
        setCheckoutError('');
        try {
            const verifyPayment = httpsCallable(functions, 'verifyCheckoutPayment');
            const res = await verifyPayment({
                groupId: pendingPaymentGroup.groupId,
                simulateOutcome,
            });
            const pStatus = res?.data?.paymentStatus;
            if (pStatus === 'paid') {
                showToast('Test payment verified! Orders confirmed.');
                scheduleOrdersRedirect('Payment verified! Redirecting you to My Orders…');
            } else {
                showToast('Payment failed — inventory reservations released.');
                scheduleOrdersRedirect('Payment cancelled & reserved stock released. Redirecting to My Orders…');
            }
        } catch (err) {
            console.error('Payment verification error:', err);
            const unavailable = await isCallableEndpointUnavailable(err, functions, 'verifyCheckoutPayment');
            setCheckoutError(
                unavailable
                    ? formatCallableFailureMessage(err, true, 'verify payment', 'verifyCheckoutPayment')
                    : err?.message || 'Payment verification failed.'
            );
        } finally {
            setVerifyingPayment(false);
        }
    };

    const handlePayLater = () => {
        if (verifyingPayment) return;
        setPendingPaymentGroup(null);
        setRedirectingNotice('Your order remains pending in My Orders. Redirecting…');
        navigate('/customer/orders', { replace: true });
    };

    const subtotal = getCartTotal();
    const shipping = subtotal > 0 ? 4.99 : 0;
    const carbonOffset = subtotal > 0 ? 1.50 : 0;
    const total = subtotal + shipping + carbonOffset;
    const totalItems = cart.reduce((s, i) => s + (i.quantity || 1), 0);
    const activeRecoverableOrder = !pendingPaymentGroup && recoverablePendingGroups.length > 0
        ? recoverablePendingGroups[0]
        : null;

    return (
        <div className="tm-cart-page">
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
                            <span className="tm-cw-crumb-current">Shopping Cart</span>
                        </li>
                    </ol>
                </nav>

                <header className="tm-cw-header">
                    <div className="tm-cw-header-left">
                        <div className="tm-cw-header-icon tm-cw-header-icon--cart" aria-hidden="true">
                            <i className="fas fa-shopping-bag"></i>
                        </div>
                        <div>
                            <div className="tm-cw-title-row">
                                <h1 className="tm-cw-title">Shopping Cart</h1>
                                {!cartLoading && !pendingPaymentGroup && !redirectingNotice && (
                                    <span className="tm-cw-count-pill">
                                        {totalItems} {totalItems === 1 ? 'item' : 'items'}
                                    </span>
                                )}
                            </div>
                            <p className="tm-cw-subtitle">
                                {cartLoading
                                    ? 'Syncing your personal shopping cart…'
                                    : pendingPaymentGroup
                                        ? `Order Group ${pendingPaymentGroup.groupId} reserved — awaiting payment verification`
                                        : cart.length > 0
                                            ? `Estimated subtotal $${formatShopCurrency(subtotal)} · Ready for verified checkout`
                                            : 'Review items and proceed to verified eco-checkout.'}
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
                        {cart.length > 0 && !pendingPaymentGroup && !redirectingNotice && (
                            <button
                                type="button"
                                disabled={clearingCart || checkingOut}
                                className={`tm-cw-btn-clear ${confirmClear ? 'tm-cw-btn-clear--confirm' : ''}`}
                                onClick={handleClearCart}
                            >
                                <i className={`fas ${clearingCart ? 'fa-spinner fa-spin' : 'fa-trash-alt'}`} aria-hidden="true"></i>
                                <span>{clearingCart ? 'Clearing…' : confirmClear ? 'Tap again to confirm' : 'Clear Cart'}</span>
                            </button>
                        )}
                    </div>
                </header>

                {activeRecoverableOrder && !redirectingNotice && (
                    <div
                        className="tm-eco-guarantee"
                        role="region"
                        aria-label="Pending order payment reminder"
                        style={{
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            gap: 12,
                            marginBottom: 22,
                            background: '#FFFBEB',
                            borderColor: '#FDE68A',
                            color: '#92400E',
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <i className="fas fa-clock" style={{ color: '#D97706', marginTop: 0 }} aria-hidden="true"></i>
                            <span>
                                You have a pending order (<strong>${formatShopCurrency(activeRecoverableOrder.total)}</strong>) awaiting payment verification.
                            </span>
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button
                                type="button"
                                className="tm-cw-btn-primary"
                                style={{ height: 36, padding: '0 14px', fontSize: '0.82rem' }}
                                onClick={() => setPendingPaymentGroup({
                                    groupId: activeRecoverableOrder.groupId,
                                    orderIds: activeRecoverableOrder.orderIds || [],
                                    total: activeRecoverableOrder.total,
                                })}
                            >
                                Verify &amp; Pay Now
                            </button>
                            <button
                                type="button"
                                className="tm-cw-btn-outline"
                                style={{ height: 36, padding: '0 14px', fontSize: '0.82rem' }}
                                onClick={() => navigate('/customer/orders')}
                            >
                                View in My Orders
                            </button>
                        </div>
                    </div>
                )}

                {redirectingNotice ? (
                    <div className="tm-cw-state-card" role="status" aria-live="polite">
                        <div className="tm-cw-spinner" aria-hidden="true"></div>
                        <h2>Updating Your Orders</h2>
                        <p style={{ marginBottom: 0 }}>{redirectingNotice}</p>
                    </div>
                ) : pendingPaymentGroup ? (
                    <div className="tm-cw-state-card">
                        <div className="tm-cw-empty-illustration" aria-hidden="true">
                            <i className="fas fa-shield-halved"></i>
                        </div>
                        <h2>Inventory Reserved — Awaiting Payment</h2>
                        <p>
                            {pendingPaymentGroup.orderIds.length} vendor order(s) created under group{' '}
                            <code>{pendingPaymentGroup.groupId}</code> (Server Total:{' '}
                            <strong>${formatShopCurrency(pendingPaymentGroup.total)}</strong>).
                        </p>
                        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', justifyContent: 'center' }}>
                            <button
                                type="button"
                                className="tm-cw-btn-primary"
                                onClick={() => setPendingPaymentGroup({ ...pendingPaymentGroup })}
                            >
                                Complete Payment Verification
                            </button>
                            <button
                                type="button"
                                className="tm-cw-btn-outline"
                                onClick={handlePayLater}
                            >
                                Go to My Orders
                            </button>
                        </div>
                    </div>
                ) : cartLoading ? (
                    <div className="tm-cw-state-card" role="status" aria-live="polite">
                        <div className="tm-cw-spinner" aria-hidden="true"></div>
                        <p style={{ marginBottom: 0 }}>Syncing your personal cart…</p>
                    </div>
                ) : cart.length === 0 ? (
                    <div className="tm-cw-state-card">
                        <div className="tm-cw-empty-illustration" aria-hidden="true">
                            <i className="fas fa-shopping-basket"></i>
                        </div>
                        <h2>Your shopping cart is empty</h2>
                        <p>
                            Discover certified clean energy systems, circular hardware, and low-footprint gear across the TerraMart marketplace.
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
                    <div className="tm-cart-layout">
                        <section className="tm-cart-items-panel" aria-label="Cart items">
                            <div className="tm-cart-table-head" aria-hidden="true">
                                <span></span>
                                <span>Product</span>
                                <span className="tm-cart-head-qty">Quantity</span>
                                <span className="tm-cart-head-total">Total</span>
                                <span></span>
                            </div>

                            <div className="tm-cart-list">
                                {cart.map((item) => (
                                    <CartItem
                                        key={item.id}
                                        item={item}
                                        busy={Boolean(busyItemIds[item.id]) || checkingOut || clearingCart}
                                        onRemove={handleRemove}
                                        onUpdateQty={handleUpdateQty}
                                    />
                                ))}
                            </div>

                            <div className="tm-cart-panel-footer">
                                <button
                                    type="button"
                                    className="tm-cart-continue-btn"
                                    onClick={() => navigate('/customer')}
                                >
                                    <i className="fas fa-arrow-left" aria-hidden="true"></i>
                                    <span>Continue Shopping</span>
                                </button>
                                <span style={{ fontSize: '0.8rem', color: 'var(--tm-cw-text-secondary)', fontWeight: 600 }}>
                                    Multi-vendor orders split automatically at checkout
                                </span>
                            </div>
                        </section>

                        <aside className="tm-cart-summary-col" aria-label="Order summary and shipping">
                            <form className="tm-cart-summary-card" onSubmit={handleCheckout}>
                                <h2 className="tm-summary-heading">
                                    <span>Order Summary</span>
                                    <span className="tm-cw-count-pill">{totalItems} {totalItems === 1 ? 'unit' : 'units'}</span>
                                </h2>

                                <div className="tm-summary-rows">
                                    <div className="tm-summary-row">
                                        <span>Subtotal ({totalItems} item{totalItems !== 1 ? 's' : ''})</span>
                                        <span>${formatShopCurrency(subtotal)}</span>
                                    </div>
                                    <div className="tm-summary-row">
                                        <span>Standard Eco Shipping</span>
                                        <span>{shipping === 0 ? 'Free' : `$${formatShopCurrency(shipping)}`}</span>
                                    </div>
                                    <div className="tm-summary-row tm-summary-row--eco">
                                        <span>
                                            <i className="fas fa-leaf" style={{ marginRight: 6 }} aria-hidden="true"></i>
                                            Carbon Offset Contribution
                                        </span>
                                        <span>${formatShopCurrency(carbonOffset)}</span>
                                    </div>
                                    <div className="tm-summary-divider"></div>
                                    <div className="tm-summary-row tm-summary-row--total">
                                        <span>Estimated Total</span>
                                        <span>${formatShopCurrency(total)}</span>
                                    </div>
                                </div>

                                <div className="tm-shipping-box">
                                    <h3 className="tm-shipping-title">Shipping Details</h3>
                                    <div className="tm-form-field">
                                        <label htmlFor="chk-name">Recipient Name *</label>
                                        <input
                                            id="chk-name"
                                            type="text"
                                            required
                                            className="tm-form-input"
                                            value={customerName}
                                            onChange={(e) => setCustomerName(e.target.value)}
                                            placeholder="Full name"
                                            autoComplete="name"
                                        />
                                    </div>
                                    <div className="tm-form-field">
                                        <label htmlFor="chk-phone">Contact Phone</label>
                                        <input
                                            id="chk-phone"
                                            type="tel"
                                            className="tm-form-input"
                                            value={customerPhone}
                                            onChange={(e) => setCustomerPhone(e.target.value)}
                                            placeholder="+1 555 0100"
                                            autoComplete="tel"
                                        />
                                    </div>
                                    <div className="tm-form-field">
                                        <label htmlFor="chk-addr">Shipping Address *</label>
                                        <textarea
                                            id="chk-addr"
                                            required
                                            rows={2}
                                            className="tm-form-textarea"
                                            value={shippingAddress}
                                            onChange={(e) => setShippingAddress(e.target.value)}
                                            placeholder="Street address, City, Postal Code"
                                            autoComplete="street-address"
                                        />
                                    </div>
                                </div>

                                {checkoutError && (
                                    <div className="tm-checkout-alert" role="alert">
                                        <i className="fas fa-triangle-exclamation" style={{ marginTop: 2 }} aria-hidden="true"></i>
                                        <span>{checkoutError}</span>
                                    </div>
                                )}

                                <div className="tm-eco-guarantee">
                                    <i className="fas fa-seedling" aria-hidden="true"></i>
                                    <span>
                                        Final pricing, taxes, and available vendor stock are verified securely on the server when placing your order.
                                    </span>
                                </div>

                                <button
                                    type="submit"
                                    className="tm-checkout-submit-btn"
                                    disabled={checkingOut || clearingCart}
                                >
                                    {checkingOut ? (
                                        <>
                                            <div className="tm-btn-spinner" aria-hidden="true"></div>
                                            <span>Verifying &amp; Placing Order…</span>
                                        </>
                                    ) : (
                                        <>
                                            <i className="fas fa-lock" aria-hidden="true"></i>
                                            <span>Place Verified Order · ${formatShopCurrency(total)}</span>
                                        </>
                                    )}
                                </button>

                                <div className="tm-trust-strip">
                                    <span><i className="fas fa-shield-alt" aria-hidden="true"></i> Server-Verified</span>
                                    <span><i className="fas fa-undo" aria-hidden="true"></i> 30-Day Returns</span>
                                    <span><i className="fas fa-leaf" aria-hidden="true"></i> Eco-Certified</span>
                                </div>
                            </form>

                            <button
                                type="button"
                                className="tm-wishlist-shortcut"
                                onClick={() => navigate('/wishlist')}
                            >
                                <i className="fas fa-heart" aria-hidden="true"></i>
                                <span>View Saved Wishlist</span>
                            </button>
                        </aside>
                    </div>
                )}
            </main>

            {pendingPaymentGroup && (
                <div className="tm-pay-backdrop">
                    <div className="tm-pay-modal" role="dialog" aria-modal="true" aria-labelledby="pay-modal-title">
                        <span className="tm-pay-mode-pill">
                            <i className="fas fa-flask" aria-hidden="true"></i>
                            SIMULATED / TEST PAYMENT MODE
                        </span>
                        <h2 id="pay-modal-title">Verify Payment to Finalize Order</h2>
                        <p className="tm-pay-desc">
                            Inventory has been reserved for 15 minutes and {pendingPaymentGroup.orderIds.length} vendor order(s) were created with <strong>paymentStatus: pending</strong>. Complete test verification below.
                        </p>

                        <div className="tm-pay-details-box">
                            <div className="tm-pay-detail-row">
                                <span>Order Group</span>
                                <code>{pendingPaymentGroup.groupId}</code>
                            </div>
                            <div className="tm-pay-detail-row">
                                <span>Vendor Orders</span>
                                <strong>{pendingPaymentGroup.orderIds.length}</strong>
                            </div>
                            <div className="tm-pay-detail-row">
                                <span>Server Verified Total</span>
                                <strong>${formatShopCurrency(pendingPaymentGroup.total)}</strong>
                            </div>
                        </div>

                        {checkoutError && (
                            <div className="tm-checkout-alert" role="alert">
                                <i className="fas fa-triangle-exclamation" style={{ marginTop: 2 }} aria-hidden="true"></i>
                                <span>{checkoutError}</span>
                            </div>
                        )}

                        <div className="tm-pay-actions">
                            <button
                                type="button"
                                className="tm-pay-btn-confirm"
                                disabled={verifyingPayment}
                                onClick={() => handleSimulatedPayment('success')}
                            >
                                <i className={`fas ${verifyingPayment ? 'fa-spinner fa-spin' : 'fa-check-circle'}`} aria-hidden="true"></i>
                                <span>{verifyingPayment ? 'Processing…' : 'Confirm Simulated Payment (Paid)'}</span>
                            </button>
                            <button
                                type="button"
                                className="tm-pay-btn-fail"
                                disabled={verifyingPayment}
                                onClick={() => handleSimulatedPayment('fail')}
                            >
                                <i className="fas fa-times-circle" aria-hidden="true"></i>
                                <span>Simulate Payment Failure (Release Stock)</span>
                            </button>
                            <button
                                type="button"
                                className="tm-pay-btn-later"
                                disabled={verifyingPayment}
                                onClick={handlePayLater}
                            >
                                Pay Later in My Orders
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <Footer />
        </div>
    );
};

export default Cart;
