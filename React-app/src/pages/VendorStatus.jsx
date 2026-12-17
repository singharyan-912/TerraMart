import React, { useState, useEffect } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { functions, httpsCallable } from '../firebase/config';
import { useAuth } from '../context/AuthContext';
import {
    resolveHomePathForUser,
    getPendingOnboardingRole,
    clearPendingOnboardingRole,
    mapAuthErrorMessage,
} from '../utils/accessControl';
import { submitOnboardingProfile } from '../utils/onboarding';
import {
    isCallableEndpointUnavailable,
    formatCallableFailureMessage,
} from '../utils/callableAvailability';
import '../assets/css/auth.css';

const VENDOR_CATEGORIES = [
    'Solar Energy',
    'Wind Power',
    'Energy Storage',
    'Eco Appliances',
    'Home Goods',
    'Electronics',
    'Personal Care',
];

const VendorStatus = ({ mode = 'pending' }) => {
    const {
        currentUser,
        userProfile,
        userRole,
        vendorProfile,
        vendorStatus,
        accountStatus,
        loading: authLoading,
        refreshAuthSession,
        logout,
    } = useAuth();
    const navigate = useNavigate();

    const [checking, setChecking] = useState(false);
    const [statusNote, setStatusNote] = useState('');

    // Complete-profile state (for orphaned auth accounts with missing RTDB profile)
    const [selectedRole, setSelectedRole] = useState(getPendingOnboardingRole);
    const [fullName, setFullName] = useState(currentUser?.displayName || '');
    const [storeName, setStoreName] = useState('');
    const [storeCategory, setStoreCategory] = useState('Solar Energy');
    const [phone, setPhone] = useState('');
    const [storeDescription, setStoreDescription] = useState('');
    const [businessAddress, setBusinessAddress] = useState('');
    const [savingProfile, setSavingProfile] = useState(false);
    const [profileError, setProfileError] = useState('');

    // Reapply state for rejected vendors
    const [showReapplyForm, setShowReapplyForm] = useState(false);
    const [reapplyForm, setReapplyForm] = useState({
        storeName: '',
        phone: '',
        category: 'Solar Energy',
        businessAddress: '',
        description: '',
    });
    const [reapplying, setReapplying] = useState(false);

    useEffect(() => {
        if (currentUser?.displayName) {
            setFullName((prev) => prev || currentUser.displayName);
        }
    }, [currentUser]);

    useEffect(() => {
        if (vendorProfile) {
            setReapplyForm({
                storeName: vendorProfile.storeName || vendorProfile.businessName || '',
                phone: vendorProfile.phone || '',
                category: vendorProfile.category || 'Solar Energy',
                businessAddress: vendorProfile.businessAddress || '',
                description: vendorProfile.description || '',
            });
        }
    }, [vendorProfile]);

    const handleCheckStatus = async () => {
        if (checking) return;
        setChecking(true);
        setStatusNote('');
        try {
            const refreshed = await refreshAuthSession();
            if (refreshed) {
                const target = resolveHomePathForUser(
                    refreshed.role,
                    refreshed.vendorStatus,
                    refreshed.accountStatus
                );
                if (target !== `/vendor/${mode}`) {
                    navigate(target, { replace: true });
                    return;
                }
            }
            if (mode === 'suspended') {
                setStatusNote('Your vendor account remains suspended. Please review the administrator note below or contact support.');
            } else if (mode === 'rejected') {
                setStatusNote('Your vendor application is still rejected. You can update your store details below and resubmit for review.');
            } else {
                setStatusNote('Your application is still under administrator review. Please check back shortly.');
            }
        } catch (err) {
            console.error('Status refresh error:', err);
            setStatusNote('Unable to refresh status right now. Please try again.');
        } finally {
            setChecking(false);
        }
    };

    const handleLogout = async () => {
        await logout();
        navigate('/login', { replace: true });
    };

    const handleCompleteProfile = async (e) => {
        e.preventDefault();
        if (!currentUser || savingProfile) return;
        setProfileError('');

        if (!fullName.trim() || fullName.trim().length > 120) {
            setProfileError('Full name must be between 1 and 120 characters.');
            return;
        }
        if (selectedRole === 'vendor') {
            if (!storeName.trim() || storeName.trim().length > 140) {
                setProfileError('Please provide a valid store name (1–140 characters).');
                return;
            }
            if (!phone.trim() || phone.trim().length < 3 || phone.trim().length > 40) {
                setProfileError('Contact phone number must be between 3 and 40 characters.');
                return;
            }
            if (businessAddress.trim().length > 300) {
                setProfileError('Business location must be 300 characters or fewer.');
                return;
            }
            if (!storeDescription.trim() || storeDescription.trim().length < 10 || storeDescription.trim().length > 1000) {
                setProfileError('Store description must be between 10 and 1000 characters.');
                return;
            }
        }

        setSavingProfile(true);
        try {
            const res = await submitOnboardingProfile({
                user: currentUser,
                role: selectedRole,
                name: fullName.trim(),
                email: currentUser.email || '',
                photoURL: currentUser.photoURL || '',
                storeName: selectedRole === 'vendor' ? storeName.trim() : '',
                phone: selectedRole === 'vendor' ? phone.trim() : '',
                category: selectedRole === 'vendor' ? storeCategory : 'Solar Energy',
                businessAddress: selectedRole === 'vendor' ? businessAddress.trim() : '',
                description: selectedRole === 'vendor' ? storeDescription.trim() : '',
            });

            clearPendingOnboardingRole();

            const refreshed = await refreshAuthSession();
            const targetRole = res?.role || refreshed?.role || selectedRole;
            const targetVendorStatus = res?.vendorStatus || refreshed?.vendorStatus || (targetRole === 'vendor' ? 'pending' : null);
            navigate(resolveHomePathForUser(targetRole, targetVendorStatus, refreshed?.accountStatus || 'active'), { replace: true });
        } catch (err) {
            console.error('Profile completion error:', err);
            setProfileError(mapAuthErrorMessage(err, 'signup'));
        } finally {
            setSavingProfile(false);
        }
    };

    const handleResubmitApplication = async (e) => {
        e.preventDefault();
        if (reapplying) return;
        setStatusNote('');
        const cleanStore = reapplyForm.storeName.trim();
        const cleanPhone = reapplyForm.phone.trim();
        const cleanDesc = reapplyForm.description.trim();
        if (!cleanStore || cleanStore.length > 140) {
            setStatusNote('Please enter a valid store name (1–140 characters).');
            return;
        }
        if (!cleanPhone || cleanPhone.length < 3 || cleanPhone.length > 40) {
            setStatusNote('Contact phone number must be between 3 and 40 characters.');
            return;
        }
        if (cleanDesc.length < 10 || cleanDesc.length > 1000) {
            setStatusNote('Store description must be between 10 and 1000 characters.');
            return;
        }

        setReapplying(true);
        try {
            const resubmitFn = httpsCallable(functions, 'vendorResubmitApplication');
            await resubmitFn({
                storeName: cleanStore,
                phone: cleanPhone,
                category: reapplyForm.category,
                businessAddress: reapplyForm.businessAddress.trim(),
                description: cleanDesc,
            });
            await refreshAuthSession();
            navigate('/vendor/pending', { replace: true });
        } catch (err) {
            const unavailable = await isCallableEndpointUnavailable(err, functions, 'vendorResubmitApplication');
            setStatusNote(formatCallableFailureMessage(err, unavailable, 'resubmit vendor applications', 'vendorResubmitApplication'));
        } finally {
            setReapplying(false);
        }
    };

    if (mode === 'complete-profile') {
        if (authLoading) {
            return (
                <div className="auth-container" style={{ justifyContent: 'center', alignItems: 'center', gap: 16, flexDirection: 'column' }}>
                    <div className="spinner"></div>
                    <span style={{ color: '#123D2C', fontWeight: 600 }}>Verifying session…</span>
                </div>
            );
        }
        if (!currentUser) {
            return <Navigate to="/login" replace />;
        }
        if (userRole) {
            return <Navigate to={resolveHomePathForUser(userRole, vendorStatus, accountStatus)} replace />;
        }

        return (
            <div className="auth-container" style={{ justifyContent: 'center', alignItems: 'center', padding: '32px 16px' }}>
                <div className="auth-form-wrapper" style={{
                    background: '#fff',
                    borderRadius: 20,
                    padding: '36px 32px',
                    border: '1px solid var(--tm-border)',
                    boxShadow: 'var(--tm-shadow-lg)',
                    maxWidth: 520,
                }}>
                    <div className="auth-form-header" style={{ marginBottom: 22 }}>
                        <div className="auth-mobile-brand" style={{ display: 'flex', marginBottom: 16 }}>
                            <span className="mobile-brand-icon"><i className="fas fa-leaf"></i></span>
                            <span className="mobile-brand-title">TerraMart</span>
                        </div>
                        <h2 className="auth-title" style={{ fontSize: '1.65rem' }}>Complete Your Profile</h2>
                        <p className="auth-subtitle">
                            Signed in as <strong>{currentUser.email}</strong>. Select your account type to finish setting up your TerraMart profile.
                        </p>
                    </div>

                    {profileError && (
                        <div className="auth-alert auth-alert-error" role="alert">
                            <i className="fas fa-triangle-exclamation"></i>
                            <span>{profileError}</span>
                        </div>
                    )}

                    <form onSubmit={handleCompleteProfile} className="auth-form-modern">
                        <div className="auth-field-group">
                            <label className="auth-label">Account Type</label>
                            <div className="auth-role-grid" role="radiogroup" aria-label="Account Type">
                                <button
                                    type="button"
                                    role="radio"
                                    aria-checked={selectedRole === 'customer'}
                                    onClick={() => setSelectedRole('customer')}
                                    className={`auth-role-card ${selectedRole === 'customer' ? 'active' : ''}`}
                                >
                                    <div className="role-card-header">
                                        <span className="role-icon-box"><i className="fas fa-bag-shopping"></i></span>
                                        <span className="role-check-indicator"><i className="fas fa-check"></i></span>
                                    </div>
                                    <div className="role-card-body">
                                        <span className="role-card-title">Customer</span>
                                        <span className="role-card-sub">Shop verified green tech</span>
                                    </div>
                                </button>
                                <button
                                    type="button"
                                    role="radio"
                                    aria-checked={selectedRole === 'vendor'}
                                    onClick={() => setSelectedRole('vendor')}
                                    className={`auth-role-card ${selectedRole === 'vendor' ? 'active' : ''}`}
                                >
                                    <div className="role-card-header">
                                        <span className="role-icon-box"><i className="fas fa-store"></i></span>
                                        <span className="role-check-indicator"><i className="fas fa-check"></i></span>
                                    </div>
                                    <div className="role-card-body">
                                        <span className="role-card-title">Vendor</span>
                                        <span className="role-card-sub">Requires admin approval</span>
                                    </div>
                                </button>
                            </div>
                        </div>

                        <div className="auth-field-group">
                            <label htmlFor="cp-name" className="auth-label">Full Name</label>
                            <div className="auth-input-wrap">
                                <span className="auth-input-icon"><i className="fas fa-user"></i></span>
                                <input
                                    id="cp-name"
                                    className="auth-input"
                                    value={fullName}
                                    onChange={(e) => setFullName(e.target.value)}
                                    placeholder="Your full name"
                                    required
                                />
                            </div>
                        </div>

                        {selectedRole === 'vendor' && (
                            <>
                                <div className="auth-form-row">
                                    <div className="auth-field-group">
                                        <label htmlFor="cp-store" className="auth-label">Store Name</label>
                                        <div className="auth-input-wrap">
                                            <span className="auth-input-icon"><i className="fas fa-store"></i></span>
                                            <input
                                                id="cp-store"
                                                className="auth-input"
                                                value={storeName}
                                                onChange={(e) => setStoreName(e.target.value)}
                                                placeholder="EcoTech Store"
                                                required
                                            />
                                        </div>
                                    </div>
                                    <div className="auth-field-group">
                                        <label htmlFor="cp-phone" className="auth-label">Contact Phone</label>
                                        <div className="auth-input-wrap">
                                            <span className="auth-input-icon"><i className="fas fa-phone"></i></span>
                                            <input
                                                id="cp-phone"
                                                className="auth-input"
                                                value={phone}
                                                onChange={(e) => setPhone(e.target.value)}
                                                placeholder="+1 555 0100"
                                                required
                                            />
                                        </div>
                                    </div>
                                </div>
                                <div className="auth-form-row">
                                    <div className="auth-field-group">
                                        <label htmlFor="cp-cat" className="auth-label">Primary Category</label>
                                        <select
                                            id="cp-cat"
                                            className="auth-input"
                                            style={{ paddingLeft: 16 }}
                                            value={storeCategory}
                                            onChange={(e) => setStoreCategory(e.target.value)}
                                        >
                                            {VENDOR_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                                        </select>
                                    </div>
                                    <div className="auth-field-group">
                                        <label htmlFor="cp-addr" className="auth-label">Business Location</label>
                                        <div className="auth-input-wrap">
                                            <span className="auth-input-icon"><i className="fas fa-location-dot"></i></span>
                                            <input
                                                id="cp-addr"
                                                className="auth-input"
                                                value={businessAddress}
                                                onChange={(e) => setBusinessAddress(e.target.value)}
                                                placeholder="City, Country"
                                            />
                                        </div>
                                    </div>
                                </div>
                                <div className="auth-field-group">
                                    <label htmlFor="cp-desc" className="auth-label">Store Description</label>
                                    <textarea
                                        id="cp-desc"
                                        className="auth-input"
                                        style={{ height: 'auto', minHeight: 84, paddingLeft: 16 }}
                                        value={storeDescription}
                                        onChange={(e) => setStoreDescription(e.target.value)}
                                        placeholder="Describe your sustainable products and certifications..."
                                        required
                                    />
                                </div>
                            </>
                        )}

                        <button type="submit" className="auth-btn-primary" disabled={savingProfile}>
                            {savingProfile ? 'Saving Profile...' : 'Complete Setup'}
                        </button>
                        <button type="button" onClick={handleLogout} className="auth-btn-google">
                            Sign Out
                        </button>
                    </form>
                </div>
            </div>
        );
    }

    const statusConfigs = {
        pending: {
            icon: 'fa-hourglass-half',
            iconBg: '#FFFBEB',
            iconColor: '#D97706',
            badge: 'Pending Admin Approval',
            badgeBg: '#FEF3C7',
            badgeColor: '#92400E',
            title: 'Your Vendor Application is Under Review',
            message:
                'Thank you for registering as a TerraMart vendor. Our moderation team reviews every store application to verify sustainability standards before granting dashboard access.',
            showRefresh: true,
        },
        rejected: {
            icon: 'fa-circle-xmark',
            iconBg: '#FEF2F2',
            iconColor: '#DC2626',
            badge: 'Application Rejected',
            badgeBg: '#FEE2E2',
            badgeColor: '#991B1B',
            title: 'Vendor Application Not Approved',
            message:
                'Your vendor registration was not approved at this time. Review the feedback below and update your store application to reapply for administrator review.',
            showRefresh: true,
        },
        suspended: {
            icon: 'fa-ban',
            iconBg: '#FEF2F2',
            iconColor: '#B91C1C',
            badge: 'Account Suspended',
            badgeBg: '#FEE2E2',
            badgeColor: '#991B1B',
            title: 'Vendor Dashboard Access Restricted',
            message:
                'Your vendor privileges have been suspended by an administrator. Your existing product catalog and historical orders remain preserved while access is restricted.',
            showRefresh: true,
        },
        'account-suspended': {
            icon: 'fa-user-lock',
            iconBg: '#FEF2F2',
            iconColor: '#B91C1C',
            badge: 'Account Suspended',
            badgeBg: '#FEE2E2',
            badgeColor: '#991B1B',
            title: 'Account Access Restricted',
            message:
                'This TerraMart account has been suspended by an administrator. Please contact support if you believe this is an error.',
            showRefresh: false,
        },
    };

    if (mode === 'account-suspended') {
        if (authLoading) {
            return (
                <div className="auth-container" style={{ justifyContent: 'center', alignItems: 'center', gap: 16, flexDirection: 'column' }}>
                    <div className="spinner"></div>
                    <span style={{ color: '#123D2C', fontWeight: 600 }}>Verifying session…</span>
                </div>
            );
        }
        if (!currentUser) {
            return <Navigate to="/login" replace />;
        }
        if (accountStatus !== 'suspended' || userRole === 'vendor') {
            return <Navigate to={resolveHomePathForUser(userRole, vendorStatus, accountStatus)} replace />;
        }
    }

    const cfg = statusConfigs[mode] || statusConfigs.pending;

    return (
        <div className="auth-container" style={{ justifyContent: 'center', alignItems: 'center', padding: '32px 16px' }}>
            <div style={{
                width: '100%',
                maxWidth: 560,
                background: '#FFFFFF',
                borderRadius: 24,
                padding: '40px 36px',
                border: '1px solid var(--tm-border)',
                boxShadow: 'var(--tm-shadow-lg)',
                textAlign: 'center',
            }}>
                <div style={{
                    width: 68,
                    height: 68,
                    borderRadius: 18,
                    background: cfg.iconBg,
                    color: cfg.iconColor,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '1.75rem',
                    marginBottom: 20,
                }}>
                    <i className={`fas ${cfg.icon}`} aria-hidden="true"></i>
                </div>

                <div style={{ marginBottom: 14 }}>
                    <span style={{
                        display: 'inline-block',
                        padding: '5px 14px',
                        borderRadius: 9999,
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        background: cfg.badgeBg,
                        color: cfg.badgeColor,
                        letterSpacing: '0.02em',
                    }}>
                        {cfg.badge}
                    </span>
                </div>

                <h1 style={{
                    fontSize: '1.65rem',
                    fontWeight: 800,
                    color: 'var(--tm-forest-green)',
                    marginBottom: 12,
                    lineHeight: 1.25,
                }}>
                    {cfg.title}
                </h1>

                <p style={{
                    fontSize: '0.95rem',
                    color: 'var(--tm-text-secondary)',
                    lineHeight: 1.65,
                    marginBottom: 24,
                }}>
                    {cfg.message}
                </p>

                {mode === 'rejected' && vendorProfile?.rejectionReason && (
                    <div className="auth-alert auth-alert-error" style={{ textAlign: 'left', marginBottom: 20 }}>
                        <i className="fas fa-comment-dots"></i>
                        <div>
                            <strong>Reason: </strong>
                            <span>{vendorProfile.rejectionReason}</span>
                        </div>
                    </div>
                )}

                {mode === 'suspended' && vendorProfile?.suspensionReason && (
                    <div className="auth-alert auth-alert-error" style={{ textAlign: 'left', marginBottom: 20 }}>
                        <i className="fas fa-circle-info"></i>
                        <div>
                            <strong>Note: </strong>
                            <span>{vendorProfile.suspensionReason}</span>
                        </div>
                    </div>
                )}

                {vendorProfile && (
                    <div style={{
                        textAlign: 'left',
                        background: 'var(--tm-bg-light)',
                        border: '1px solid var(--tm-border)',
                        borderRadius: 14,
                        padding: '16px 20px',
                        marginBottom: 24,
                        fontSize: '0.88rem',
                        display: 'grid',
                        gap: 8,
                    }}>
                        <div><strong>Store Name:</strong> {vendorProfile.storeName || vendorProfile.businessName || '—'}</div>
                        <div><strong>Owner:</strong> {vendorProfile.ownerName || userProfile?.name || currentUser?.email}</div>
                        <div><strong>Email:</strong> {vendorProfile.email || currentUser?.email}</div>
                        {vendorProfile.category && <div><strong>Category:</strong> {vendorProfile.category}</div>}
                        {vendorProfile.createdAt && (
                            <div><strong>Submitted:</strong> {new Date(vendorProfile.createdAt).toLocaleDateString()}</div>
                        )}
                    </div>
                )}

                {statusNote && (
                    <div className="auth-alert auth-alert-info" style={{ textAlign: 'left', marginBottom: 18 }}>
                        <i className="fas fa-circle-info"></i>
                        <span>{statusNote}</span>
                    </div>
                )}

                {mode === 'rejected' && vendorProfile && (
                    <div style={{ textAlign: 'left', marginBottom: 20 }}>
                        <button
                            type="button"
                            className="auth-btn-google"
                            style={{ width: '100%', marginBottom: showReapplyForm ? 14 : 0 }}
                            onClick={() => setShowReapplyForm((prev) => !prev)}
                        >
                            <i className={`fas fa-${showReapplyForm ? 'chevron-up' : 'pen-to-square'}`} aria-hidden="true"></i>
                            <span>{showReapplyForm ? 'Hide Reapplication Form' : 'Update Store Details & Reapply'}</span>
                        </button>

                        {showReapplyForm && (
                            <form
                                onSubmit={handleResubmitApplication}
                                style={{
                                    background: 'var(--tm-bg-light)',
                                    border: '1px solid var(--tm-border)',
                                    borderRadius: 14,
                                    padding: 16,
                                    display: 'grid',
                                    gap: 12,
                                }}
                            >
                                <div className="auth-field-group">
                                    <label htmlFor="reapply-store" className="auth-label">Store Name *</label>
                                    <input
                                        id="reapply-store"
                                        className="auth-input"
                                        style={{ paddingLeft: 14 }}
                                        value={reapplyForm.storeName}
                                        onChange={(e) => setReapplyForm((f) => ({ ...f, storeName: e.target.value }))}
                                        required
                                    />
                                </div>
                                <div className="auth-form-row">
                                    <div className="auth-field-group">
                                        <label htmlFor="reapply-phone" className="auth-label">Contact Phone *</label>
                                        <input
                                            id="reapply-phone"
                                            className="auth-input"
                                            style={{ paddingLeft: 14 }}
                                            value={reapplyForm.phone}
                                            onChange={(e) => setReapplyForm((f) => ({ ...f, phone: e.target.value }))}
                                            required
                                        />
                                    </div>
                                    <div className="auth-field-group">
                                        <label htmlFor="reapply-cat" className="auth-label">Primary Category</label>
                                        <select
                                            id="reapply-cat"
                                            className="auth-input"
                                            style={{ paddingLeft: 14 }}
                                            value={reapplyForm.category}
                                            onChange={(e) => setReapplyForm((f) => ({ ...f, category: e.target.value }))}
                                        >
                                            {VENDOR_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                                        </select>
                                    </div>
                                </div>
                                <div className="auth-field-group">
                                    <label htmlFor="reapply-addr" className="auth-label">Business Location</label>
                                    <input
                                        id="reapply-addr"
                                        className="auth-input"
                                        style={{ paddingLeft: 14 }}
                                        value={reapplyForm.businessAddress}
                                        onChange={(e) => setReapplyForm((f) => ({ ...f, businessAddress: e.target.value }))}
                                    />
                                </div>
                                <div className="auth-field-group">
                                    <label htmlFor="reapply-desc" className="auth-label">Store Description *</label>
                                    <textarea
                                        id="reapply-desc"
                                        className="auth-input"
                                        style={{ height: 'auto', minHeight: 78, paddingLeft: 14 }}
                                        value={reapplyForm.description}
                                        onChange={(e) => setReapplyForm((f) => ({ ...f, description: e.target.value }))}
                                        required
                                    />
                                </div>
                                <button type="submit" className="auth-btn-primary" disabled={reapplying}>
                                    {reapplying ? 'Submitting…' : 'Resubmit Application for Review'}
                                </button>
                            </form>
                        )}
                    </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    {cfg.showRefresh && (
                        <button
                            type="button"
                            className="auth-btn-primary"
                            onClick={handleCheckStatus}
                            disabled={checking}
                        >
                            <i className={`fas ${checking ? 'fa-spinner fa-spin' : 'fa-rotate-right'}`} aria-hidden="true"></i>
                            <span>{checking ? 'Checking Status...' : 'Check Approval Status'}</span>
                        </button>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                        <button type="button" className="auth-btn-google" onClick={() => navigate('/')}>
                            <i className="fas fa-house" aria-hidden="true"></i>
                            <span>Home</span>
                        </button>
                        <button type="button" className="auth-btn-google" onClick={handleLogout}>
                            <i className="fas fa-arrow-right-from-bracket" aria-hidden="true"></i>
                            <span>Sign Out</span>
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default VendorStatus;
