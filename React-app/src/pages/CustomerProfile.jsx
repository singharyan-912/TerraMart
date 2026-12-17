import React, { useState, useEffect } from 'react';
import { database, ref, update } from '../firebase/config';
import { updateProfile } from 'firebase/auth';
import { useAuth } from '../context/AuthContext';
import Navbar from '../component/Navbar';
import Footer from '../component/Footer';

const CustomerProfile = () => {
    const { currentUser, userProfile, userRole, refreshAuthSession } = useAuth();

    const [name, setName] = useState('');
    const [phone, setPhone] = useState('');
    const [address, setAddress] = useState('');
    const [saving, setSaving] = useState(false);
    const [feedback, setFeedback] = useState({ type: '', text: '' });

    useEffect(() => {
        if (userProfile) {
            setName(userProfile.name || currentUser?.displayName || '');
            setPhone(userProfile.phone || '');
            setAddress(userProfile.address || '');
        }
    }, [userProfile, currentUser]);

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!currentUser) return;
        setFeedback({ type: '', text: '' });

        if (!name.trim()) {
            setFeedback({ type: 'error', text: 'Full name cannot be empty.' });
            return;
        }

        setSaving(true);
        try {
            // Strictly update only safe customer profile fields (never role or accountStatus)
            await update(ref(database, `users/${currentUser.uid}`), {
                name: name.trim(),
                phone: phone.trim(),
                address: address.trim(),
                updatedAt: new Date().toISOString(),
            });

            await updateProfile(currentUser, { displayName: name.trim() });
            await refreshAuthSession();
            setFeedback({ type: 'success', text: 'Profile updated successfully.' });
        } catch (err) {
            console.error('Profile update failed:', err);
            setFeedback({ type: 'error', text: err.message || 'Unable to save profile.' });
        } finally {
            setSaving(false);
        }
    };

    return (
        <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: '#F7F9F7' }}>
            <Navbar />
            <main className="container" style={{ flex: 1, paddingTop: 112, paddingBottom: 72, maxWidth: 680 }}>
                <div style={{
                    background: '#fff',
                    borderRadius: 20,
                    border: '1px solid #E2E8F0',
                    padding: '32px 28px',
                    boxShadow: '0 4px 16px rgba(18,61,44,0.06)',
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 24 }}>
                        <div style={{
                            width: 56,
                            height: 56,
                            borderRadius: '50%',
                            background: '#0CAF78',
                            color: '#fff',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: '1.4rem',
                            fontWeight: 800,
                        }}>
                            {(name || currentUser?.email || 'C').charAt(0).toUpperCase()}
                        </div>
                        <div>
                            <h1 style={{ fontSize: '1.5rem', fontWeight: 800, color: '#123D2C', margin: 0 }}>
                                Customer Profile
                            </h1>
                            <p style={{ color: '#64748B', fontSize: '0.88rem', margin: '4px 0 0' }}>
                                Role: <strong style={{ textTransform: 'capitalize' }}>{userRole || 'customer'}</strong> · Account ID: <code>{currentUser?.uid?.slice(0, 10)}…</code>
                            </p>
                        </div>
                    </div>

                    {feedback.text && (
                        <div
                            role={feedback.type === 'error' ? 'alert' : 'status'}
                            style={{
                                padding: '12px 14px',
                                borderRadius: 10,
                                marginBottom: 18,
                                fontSize: '0.88rem',
                                fontWeight: 600,
                                background: feedback.type === 'error' ? '#FEF2F2' : '#F0FDF4',
                                border: `1px solid ${feedback.type === 'error' ? '#FECACA' : '#BBF7D0'}`,
                                color: feedback.type === 'error' ? '#DC2626' : '#166534',
                            }}
                        >
                            {feedback.text}
                        </div>
                    )}

                    <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 16 }}>
                        <div>
                            <label htmlFor="prof-email" style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#1F2937', marginBottom: 6 }}>
                                Email Address (read-only)
                            </label>
                            <input
                                id="prof-email"
                                type="email"
                                value={currentUser?.email || ''}
                                disabled
                                style={{ width: '100%', padding: '12px 14px', borderRadius: 10, border: '1px solid #E2E8F0', background: '#F8FAFC', color: '#64748B' }}
                            />
                        </div>

                        <div>
                            <label htmlFor="prof-name" style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#1F2937', marginBottom: 6 }}>
                                Full Name *
                            </label>
                            <input
                                id="prof-name"
                                type="text"
                                required
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                style={{ width: '100%', padding: '12px 14px', borderRadius: 10, border: '1px solid #E2E8F0' }}
                            />
                        </div>

                        <div>
                            <label htmlFor="prof-phone" style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#1F2937', marginBottom: 6 }}>
                                Phone Number
                            </label>
                            <input
                                id="prof-phone"
                                type="tel"
                                value={phone}
                                onChange={(e) => setPhone(e.target.value)}
                                placeholder="+1 555 0100"
                                style={{ width: '100%', padding: '12px 14px', borderRadius: 10, border: '1px solid #E2E8F0' }}
                            />
                        </div>

                        <div>
                            <label htmlFor="prof-addr" style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: '#1F2937', marginBottom: 6 }}>
                                Default Shipping Address
                            </label>
                            <textarea
                                id="prof-addr"
                                rows={3}
                                value={address}
                                onChange={(e) => setAddress(e.target.value)}
                                placeholder="Street, City, State, Postal Code"
                                style={{ width: '100%', padding: '12px 14px', borderRadius: 10, border: '1px solid #E2E8F0', resize: 'vertical' }}
                            />
                        </div>

                        <button
                            type="submit"
                            disabled={saving}
                            style={{
                                height: 48,
                                borderRadius: 12,
                                border: 'none',
                                background: '#0CAF78',
                                color: '#fff',
                                fontWeight: 700,
                                fontSize: '0.96rem',
                                cursor: saving ? 'not-allowed' : 'pointer',
                                opacity: saving ? 0.7 : 1,
                            }}
                        >
                            {saving ? 'Saving Changes...' : 'Save Profile'}
                        </button>
                    </form>
                </div>
            </main>
            <Footer />
        </div>
    );
};

export default CustomerProfile;
