import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { database, functions, httpsCallable, ref, query, orderByChild, equalTo, onValue } from '../firebase/config';
import { useAuth } from '../context/AuthContext';
import Navbar from '../component/Navbar';
import Footer from '../component/Footer';

const ORDER_STEPS = ['Pending', 'Shipped', 'Fulfilled'];

const CustomerOrders = () => {
    const { currentUser } = useAuth();
    const navigate = useNavigate();
    const [orders, setOrders] = useState([]);
    const [loading, setLoading] = useState(true);
    const [busyGroupId, setBusyGroupId] = useState('');
    const [paymentBanner, setPaymentBanner] = useState('');

    useEffect(() => {
        if (!currentUser?.uid) {
            setOrders([]);
            setLoading(false);
            return;
        }

        setLoading(true);
        const ordersQuery = query(
            ref(database, 'orders'),
            orderByChild('customerId'),
            equalTo(currentUser.uid)
        );

        const unsubscribe = onValue(
            ordersQuery,
            (snapshot) => {
                if (snapshot.exists()) {
                    const data = snapshot.val();
                    const list = Object.entries(data)
                        .map(([id, val]) => ({ id, ...val }))
                        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
                    setOrders(list);
                } else {
                    setOrders([]);
                }
                setLoading(false);
            },
            (err) => {
                console.error('Customer orders listener error:', err);
                setOrders([]);
                setLoading(false);
            }
        );

        return () => unsubscribe();
    }, [currentUser?.uid]);

    const getStepIndex = (status) => {
        const s = (status || 'Pending').toLowerCase();
        if (s === 'fulfilled') return 2;
        if (s === 'shipped') return 1;
        return 0;
    };

    const handleVerifyPayment = async (groupId, simulateOutcome) => {
        if (!groupId) return;
        setBusyGroupId(groupId);
        setPaymentBanner('');
        try {
            const verifyPayment = httpsCallable(functions, 'verifyCheckoutPayment');
            const res = await verifyPayment({ groupId, simulateOutcome });
            const pStatus = res?.data?.paymentStatus;
            setPaymentBanner(
                pStatus === 'paid'
                    ? '✅ Simulated payment verified! Order(s) marked paid.'
                    : '❌ Payment failed — order cancelled and inventory reservation released.'
            );
        } catch (err) {
            setPaymentBanner(`❌ ${err?.message || 'Unable to verify payment.'}`);
        } finally {
            setBusyGroupId('');
        }
    };

    return (
        <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: '#F7F9F7' }}>
            <Navbar />
            <main className="container" style={{ flex: 1, paddingTop: 112, paddingBottom: 72, maxWidth: 1120 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16, marginBottom: 28 }}>
                    <div>
                        <h1 style={{ fontSize: '1.85rem', fontWeight: 800, color: '#123D2C', margin: '0 0 6px' }}>
                            My Orders
                        </h1>
                        <p style={{ color: '#64748B', margin: 0, fontSize: '0.95rem' }}>
                            Track verified purchases and fulfillment progress across sustainable vendors.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={() => navigate('/customer')}
                        style={{
                            padding: '10px 18px',
                            borderRadius: 10,
                            background: '#0CAF78',
                            color: '#fff',
                            fontWeight: 700,
                            fontSize: '0.88rem',
                            border: 'none',
                            cursor: 'pointer',
                        }}
                    >
                        <i className="fas fa-store" style={{ marginRight: 8 }}></i>
                        Continue Shopping
                    </button>
                </div>

                {paymentBanner && (
                    <div role="status" style={{
                        marginBottom: 18,
                        padding: '12px 16px',
                        borderRadius: 12,
                        background: paymentBanner.startsWith('❌') ? '#FEF2F2' : '#F0FDF4',
                        border: `1px solid ${paymentBanner.startsWith('❌') ? '#FECACA' : '#BBF7D0'}`,
                        color: paymentBanner.startsWith('❌') ? '#DC2626' : '#166534',
                        fontWeight: 600,
                        fontSize: '0.9rem',
                    }}>
                        {paymentBanner}
                    </div>
                )}

                {loading ? (
                    <div style={{ textAlign: 'center', padding: '72px 20px', color: '#64748B' }}>
                        Loading your orders...
                    </div>
                ) : orders.length === 0 ? (
                    <div style={{
                        background: '#fff',
                        borderRadius: 20,
                        border: '1px solid #E2E8F0',
                        padding: '64px 24px',
                        textAlign: 'center',
                    }}>
                        <div style={{ fontSize: '3rem', marginBottom: 12 }}>📦</div>
                        <h2 style={{ color: '#123D2C', marginBottom: 8 }}>No orders yet</h2>
                        <p style={{ color: '#64748B', maxWidth: 420, margin: '0 auto 24px' }}>
                            Once you complete checkout, each vendor fulfillment order will appear here with real-time tracking.
                        </p>
                        <button
                            type="button"
                            onClick={() => navigate('/customer')}
                            style={{
                                padding: '12px 24px',
                                borderRadius: 10,
                                background: '#0CAF78',
                                color: '#fff',
                                fontWeight: 700,
                                border: 'none',
                                cursor: 'pointer',
                            }}
                        >
                            Explore Marketplace
                        </button>
                    </div>
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                        {orders.map((order) => {
                            const status = order.orderStatus || order.status || 'Pending';
                            const cancelled = status.toLowerCase() === 'cancelled';
                            const stepIdx = getStepIndex(status);
                            const amount = Number(order.amount ?? order.total ?? 0).toFixed(2);
                            const payment = (order.paymentStatus || 'paid').toUpperCase();

                            return (
                                <article
                                    key={order.id}
                                    style={{
                                        background: '#fff',
                                        border: '1px solid #E2E8F0',
                                        borderRadius: 18,
                                        padding: 24,
                                        boxShadow: '0 2px 8px rgba(18,61,44,0.05)',
                                    }}
                                >
                                    <div style={{
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        flexWrap: 'wrap',
                                        gap: 12,
                                        paddingBottom: 16,
                                        borderBottom: '1px solid #F1F5F9',
                                        marginBottom: 16,
                                    }}>
                                        <div>
                                            <div style={{ fontSize: '0.78rem', color: '#64748B', fontWeight: 700 }}>
                                                ORDER #{order.id.slice(-8).toUpperCase()}
                                            </div>
                                            <div style={{ fontSize: '0.95rem', fontWeight: 700, color: '#123D2C', marginTop: 2 }}>
                                                {order.vendorName || 'Verified Eco Store'}
                                            </div>
                                            <div style={{ fontSize: '0.8rem', color: '#64748B', marginTop: 2 }}>
                                                Placed {order.createdAt ? new Date(order.createdAt).toLocaleString() : order.date}
                                            </div>
                                        </div>

                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                            <span style={{
                                                padding: '5px 12px',
                                                borderRadius: 9999,
                                                fontSize: '0.75rem',
                                                fontWeight: 700,
                                                background: payment === 'PAID' ? '#E9F5EE' : payment === 'FAILED' ? '#FEE2E2' : '#FFFBEB',
                                                color: payment === 'PAID' ? '#059669' : payment === 'FAILED' ? '#DC2626' : '#D97706',
                                            }}>
                                                Payment: {payment}
                                            </span>
                                            <span style={{
                                                padding: '5px 12px',
                                                borderRadius: 9999,
                                                fontSize: '0.75rem',
                                                fontWeight: 700,
                                                background: cancelled ? '#FEE2E2' : status === 'Fulfilled' ? '#DCFCE7' : '#FEF3C7',
                                                color: cancelled ? '#DC2626' : status === 'Fulfilled' ? '#166534' : '#92400E',
                                            }}>
                                                Status: {status}
                                            </span>
                                            <strong style={{ fontSize: '1.15rem', color: '#123D2C', marginLeft: 8 }}>
                                                ${amount}
                                            </strong>
                                        </div>
                                    </div>

                                    {payment === 'PENDING' && !cancelled && order.groupId && (
                                        <div style={{
                                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
                                            gap: 10, padding: '10px 14px', borderRadius: 12, background: '#FFFBEB', border: '1px solid #FDE68A',
                                            marginBottom: 14, fontSize: '0.84rem',
                                        }}>
                                            <span style={{ color: '#92400E', fontWeight: 600 }}>
                                                Simulated/Test Payment pending verification:
                                            </span>
                                            <div style={{ display: 'flex', gap: 8 }}>
                                                <button
                                                    type="button"
                                                    disabled={busyGroupId === order.groupId}
                                                    onClick={() => handleVerifyPayment(order.groupId, 'success')}
                                                    style={{
                                                        padding: '6px 12px', borderRadius: 8, border: 'none',
                                                        background: '#0CAF78', color: '#fff', fontWeight: 700, cursor: 'pointer',
                                                    }}
                                                >
                                                    Complete Test Payment
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={busyGroupId === order.groupId}
                                                    onClick={() => handleVerifyPayment(order.groupId, 'fail')}
                                                    style={{
                                                        padding: '6px 12px', borderRadius: 8, border: '1px solid #FECACA',
                                                        background: '#FEF2F2', color: '#DC2626', fontWeight: 700, cursor: 'pointer',
                                                    }}
                                                >
                                                    Cancel / Fail Payment
                                                </button>
                                            </div>
                                        </div>
                                    )}

                                    {/* Items list */}
                                    {Array.isArray(order.items) ? (
                                        <div style={{ display: 'grid', gap: 10, marginBottom: 16 }}>
                                            {order.items.map((item, idx) => (
                                                <div key={item.productId || idx} style={{
                                                    display: 'flex',
                                                    justifyContent: 'space-between',
                                                    alignItems: 'center',
                                                    fontSize: '0.9rem',
                                                    color: '#1F2937',
                                                }}>
                                                    <span>
                                                        <strong>{item.productName}</strong> × {item.quantity}
                                                    </span>
                                                    <span style={{ fontWeight: 700 }}>
                                                        ${Number(item.lineTotal ?? ((Number(item.unitPrice) || 0) * (Number(item.quantity) || 1))).toFixed(2)}
                                                    </span>
                                                </div>
                                            ))}
                                        </div>
                                    ) : (
                                        <p style={{ margin: '0 0 16px', fontSize: '0.92rem' }}>
                                            {order.productName} (x{order.quantity || 1})
                                        </p>
                                    )}

                                    {/* Tracking Steps */}
                                    {!cancelled && (
                                        <div style={{
                                            display: 'grid',
                                            gridTemplateColumns: 'repeat(3, 1fr)',
                                            gap: 8,
                                            paddingTop: 12,
                                            borderTop: '1px solid #F1F5F9',
                                        }}>
                                            {ORDER_STEPS.map((step, i) => {
                                                const active = i <= stepIdx;
                                                return (
                                                    <div key={step} style={{ textAlign: 'center' }}>
                                                        <div style={{
                                                            height: 6,
                                                            borderRadius: 9999,
                                                            background: active ? '#0CAF78' : '#E2E8F0',
                                                            marginBottom: 6,
                                                        }} />
                                                        <span style={{
                                                            fontSize: '0.76rem',
                                                            fontWeight: active ? 700 : 500,
                                                            color: active ? '#123D2C' : '#94A3B8',
                                                        }}>
                                                            {step}
                                                        </span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}

                                    {order.shippingAddress && (
                                        <div style={{ marginTop: 12, fontSize: '0.8rem', color: '#64748B' }}>
                                            <i className="fas fa-location-dot" style={{ marginRight: 6 }}></i>
                                            Ship to: {order.customerName} — {order.shippingAddress}
                                        </div>
                                    )}
                                </article>
                            );
                        })}
                    </div>
                )}
            </main>
            <Footer />
        </div>
    );
};

export default CustomerOrders;
