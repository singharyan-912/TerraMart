import React, { useState, useMemo, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { auth, database, ref, get, GoogleAuthProvider, signInWithPopup } from '../firebase/config';
import { createUserWithEmailAndPassword, updateProfile } from 'firebase/auth';
import { useAuth } from '../context/AuthContext';
import {
    resolveHomePathForUser,
    resolveEffectiveAuthState,
    mapAuthErrorMessage,
    getPendingOnboardingRole,
    setPendingOnboardingRole,
    clearPendingOnboardingRole,
} from '../utils/accessControl';
import { submitOnboardingProfile } from '../utils/onboarding';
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

const Signup = () => {
    const [fullName, setFullName] = useState('');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);
    const [role, setRole] = useState('customer'); // Strictly 'customer' or 'vendor'

    // Vendor application details
    const [storeName, setStoreName] = useState('');
    const [storeDescription, setStoreDescription] = useState('');
    const [storePhone, setStorePhone] = useState('');
    const [storeCategory, setStoreCategory] = useState('Solar Energy');
    const [businessAddress, setBusinessAddress] = useState('');

    // Deferred onboarding when Google/Auth succeeded before RTDB provisioning finished
    const [pendingGoogleUser, setPendingGoogleUser] = useState(null);
    const [pendingAuthType, setPendingAuthType] = useState(null); // 'google' | 'email' | null

    const [error, setError] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const navigate = useNavigate();
    const {
        currentUser,
        userRole,
        vendorStatus,
        accountStatus,
        profileMissing,
        loading: authLoading,
        refreshAuthSession,
        logout,
    } = useAuth();

    useEffect(() => {
        if (!authLoading && !isLoading && !pendingGoogleUser && currentUser && userRole) {
            navigate(resolveHomePathForUser(userRole, vendorStatus, accountStatus), { replace: true });
        }
    }, [authLoading, isLoading, pendingGoogleUser, currentUser, userRole, vendorStatus, accountStatus, navigate]);

    useEffect(() => {
        if (!currentUser || !profileMissing || pendingGoogleUser) return;
        if (getPendingOnboardingRole() === 'vendor') {
            setPendingGoogleUser(currentUser);
            setPendingAuthType('google');
            setRole('vendor');
            setFullName((prev) => prev || currentUser.displayName || '');
            setEmail((prev) => prev || currentUser.email || '');
        }
    }, [currentUser, profileMissing, pendingGoogleUser]);

    const passwordStrength = useMemo(() => {
        if (!password) return { score: 0, label: '', colorClass: '' };
        let score = 0;
        if (password.length >= 6) score += 1;
        if (password.length >= 9) score += 1;
        if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
        if (/[0-9]/.test(password) || /[^A-Za-z0-9]/.test(password)) score += 1;

        switch (score) {
            case 1: return { score: 1, label: 'Weak', colorClass: 'strength-weak' };
            case 2: return { score: 2, label: 'Fair', colorClass: 'strength-fair' };
            case 3: return { score: 3, label: 'Good', colorClass: 'strength-good' };
            case 4: return { score: 4, label: 'Strong', colorClass: 'strength-strong' };
            default: return { score: 1, label: 'Weak', colorClass: 'strength-weak' };
        }
    }, [password]);

    const isMismatch = confirmPassword.length > 0 && password !== confirmPassword;

    const validateVendorFields = () => {
        const cleanStore = storeName.trim();
        const cleanPhone = storePhone.trim();
        const cleanDesc = storeDescription.trim();
        if (!cleanStore) return 'Store name is required for vendor registration.';
        if (cleanStore.length > 140) return 'Store name must be 140 characters or fewer.';
        if (!cleanPhone || cleanPhone.length < 3 || cleanPhone.length > 40) {
            return 'Contact phone number must be between 3 and 40 characters.';
        }
        if (!cleanDesc || cleanDesc.length < 10 || cleanDesc.length > 1000) {
            return 'Store description must be between 10 and 1000 characters.';
        }
        return null;
    };

    const provisionNewAccount = async ({ authUser = null, userEmail, ownerName, selectedRole, photoURL = '' }) => {
        // Strictly disallow self-assigning admin role; atomic server provisioning + claims (with rules-enforced fallback)
        const safeRole = selectedRole === 'vendor' ? 'vendor' : 'customer';
        setPendingOnboardingRole(safeRole);

        const res = await submitOnboardingProfile({
            user: authUser,
            role: safeRole,
            name: ownerName,
            email: userEmail,
            photoURL,
            storeName: safeRole === 'vendor' ? storeName.trim() : '',
            phone: safeRole === 'vendor' ? storePhone.trim() : '',
            description: safeRole === 'vendor' ? storeDescription.trim() : '',
            category: safeRole === 'vendor' ? storeCategory : 'Solar Energy',
            businessAddress: safeRole === 'vendor' ? businessAddress.trim() : '',
        });

        clearPendingOnboardingRole();

        const refreshed = await refreshAuthSession();
        const targetRole = res?.role || refreshed?.role || safeRole;
        const targetVendorStatus = res?.vendorStatus || refreshed?.vendorStatus || (targetRole === 'vendor' ? 'pending' : null);
        navigate(resolveHomePathForUser(targetRole, targetVendorStatus, refreshed?.accountStatus || 'active'), { replace: true });
    };

    const handleCancelPendingSetup = async () => {
        if (isLoading) return;
        setIsLoading(true);
        try {
            await logout();
            setPendingGoogleUser(null);
            setPendingAuthType(null);
            setError('');
        } catch (err) {
            console.error('Cancel setup sign-out failed:', err);
            setError('Unable to switch accounts cleanly. Please refresh and try again.');
        } finally {
            setIsLoading(false);
        }
    };

    const handleSignup = async (e) => {
        e.preventDefault();
        if (isLoading) return;
        setError('');

        if (pendingGoogleUser) {
            if (!fullName.trim()) {
                return setError('Please enter your full name.');
            }
            if (role === 'vendor') {
                const vendorErr = validateVendorFields();
                if (vendorErr) return setError(vendorErr);
            }
            setIsLoading(true);
            try {
                await provisionNewAccount({
                    authUser: pendingGoogleUser,
                    userEmail: pendingGoogleUser.email || '',
                    ownerName: fullName.trim() || pendingGoogleUser.displayName || 'Vendor',
                    selectedRole: role,
                    photoURL: pendingGoogleUser.photoURL || '',
                });
            } catch (err) {
                console.error('Pending account provisioning retry failed:', err);
                setError(mapAuthErrorMessage(err, 'signup'));
            } finally {
                setIsLoading(false);
            }
            return;
        }

        const trimmedName = fullName.trim();
        const trimmedEmail = email.trim();
        if (!trimmedName) {
            return setError('Please enter your full name.');
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
            return setError('Please enter a valid email address.');
        }
        if (password !== confirmPassword) {
            return setError('Passwords do not match.');
        }
        if (password.length < 6) {
            return setError('Password must be at least 6 characters.');
        }
        if (role === 'vendor') {
            const vendorErr = validateVendorFields();
            if (vendorErr) return setError(vendorErr);
        }

        setIsLoading(true);
        let createdUser = null;

        try {
            const userCredential = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
            createdUser = userCredential.user;
            const resolvedName = trimmedName || trimmedEmail.split('@')[0];

            await updateProfile(createdUser, { displayName: resolvedName });

            await provisionNewAccount({
                authUser: createdUser,
                userEmail: trimmedEmail,
                ownerName: resolvedName,
                selectedRole: role,
            });
        } catch (err) {
            console.error('Signup failed:', err);
            if (createdUser) {
                // Auth succeeded but RTDB onboarding failed -> recover safely without duplicating Auth signup
                setPendingAuthType('email');
                setPendingGoogleUser(createdUser);
                setError((mapAuthErrorMessage(err, 'signup') || 'Profile provisioning failed.') + ' Your login is active — click submit below to retry setup.');
                return;
            }
            setError(mapAuthErrorMessage(err, 'signup'));
        } finally {
            setIsLoading(false);
        }
    };

    const handleGoogleSignup = async () => {
        if (isLoading) return;
        setError('');
        setIsLoading(true);
        // Persist intended role BEFORE popup so vendor intent survives popup roundtrips/refreshes
        setPendingOnboardingRole(role);
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        try {
            const result = await signInWithPopup(auth, provider);
            const user = result.user;

            const [tokenResult, snapshot] = await Promise.all([
                user.getIdTokenResult(true),
                get(ref(database, `users/${user.uid}`)),
            ]);
            const claims = tokenResult?.claims || {};

            if (snapshot.exists() || claims.admin === true) {
                // Existing user (or verified admin) — NEVER silently alter their role
                const userData = snapshot.exists() ? snapshot.val() : null;
                const preResolved = resolveEffectiveAuthState({ claims, userData, vendorData: null });
                let vendorData = null;
                if (preResolved.userRole === 'vendor') {
                    const vSnap = await get(ref(database, `vendors/${user.uid}`));
                    vendorData = vSnap.exists() ? vSnap.val() : null;
                }
                const resolved = resolveEffectiveAuthState({ claims, userData, vendorData });
                clearPendingOnboardingRole();
                await refreshAuthSession();
                navigate(resolveHomePathForUser(resolved.userRole, resolved.vendorStatus, resolved.accountStatus), { replace: true });
                return;
            }

            const ownerName = fullName.trim() || user.displayName || (user.email ? user.email.split('@')[0] : 'User');

            if (role === 'vendor') {
                const vendorErr = validateVendorFields();
                if (vendorErr) {
                    setPendingOnboardingRole('vendor');
                    setPendingAuthType('google');
                    setPendingGoogleUser(user);
                    setFullName(ownerName);
                    setEmail(user.email || '');
                    setError('Please complete your store details below to submit your vendor application.');
                    return;
                }
            }

            await provisionNewAccount({
                authUser: user,
                userEmail: user.email || '',
                ownerName,
                selectedRole: role,
                photoURL: user.photoURL || '',
            });
        } catch (err) {
            console.error('Google sign-up error:', err);
            if (!auth.currentUser) {
                clearPendingOnboardingRole();
            } else {
                // Auth succeeded via Google, provisioning/network failed -> hold account for safe retry
                setPendingAuthType('google');
                setPendingGoogleUser(auth.currentUser);
                setFullName((prev) => prev || auth.currentUser.displayName || '');
                setEmail((prev) => prev || auth.currentUser.email || '');
            }
            setError(mapAuthErrorMessage(err, 'google'));
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="auth-container">
            <div className="auth-split">
                {/* Left Side: Visual Branding Panel */}
                <div className="auth-visual-side signup-bg" aria-hidden="false">
                    <div className="auth-overlay"></div>
                    <div className="auth-visual-content">
                        <div className="auth-brand-badge">
                            <span className="brand-icon-wrap">
                                <i className="fas fa-leaf"></i>
                            </span>
                            <div className="brand-text-wrap">
                                <span className="brand-name">TerraMart</span>
                                <span className="brand-tagline">Join the Movement</span>
                            </div>
                        </div>

                        <h1 className="visual-heading">Start Your Journey Today.</h1>
                        <p className="visual-subtext">
                            Join a growing community of conscious consumers and sustainable technology innovators building a greener future.
                        </p>

                        <div className="auth-benefit-list">
                            <div className="auth-benefit-item">
                                <div className="benefit-item-icon"><i className="fas fa-circle-check"></i></div>
                                <div className="benefit-item-text"><span>Discover sustainable technology</span></div>
                            </div>
                            <div className="auth-benefit-item">
                                <div className="benefit-item-icon"><i className="fas fa-circle-check"></i></div>
                                <div className="benefit-item-text"><span>Explore verified eco-impact information</span></div>
                            </div>
                            <div className="auth-benefit-item">
                                <div className="benefit-item-icon"><i className="fas fa-circle-check"></i></div>
                                <div className="benefit-item-text"><span>Admin-vetted vendor ecosystem</span></div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Right Side: Registration Form */}
                <div className="auth-form-side">
                    <div className="auth-form-wrapper">
                        <div className="auth-mobile-brand">
                            <span className="mobile-brand-icon"><i className="fas fa-leaf"></i></span>
                            <span className="mobile-brand-title">TerraMart</span>
                        </div>

                        <div className="auth-form-header">
                            <h2 className="auth-title">
                                {pendingGoogleUser
                                    ? (role === 'vendor' ? 'Complete Vendor Store Details' : 'Complete Account Setup')
                                    : 'Create Your Account'}
                            </h2>
                            <p className="auth-subtitle">
                                {pendingGoogleUser
                                    ? (pendingAuthType === 'email'
                                        ? `Account created for ${pendingGoogleUser.email}. Click submit below to finish setup.`
                                        : `Authenticated via Google as ${pendingGoogleUser.email}. ${role === 'vendor' ? 'Submit your store info for admin review.' : 'Click submit to finish setup.'}`)
                                    : 'Join TerraMart and discover a smarter way to shop sustainably.'}
                            </p>
                        </div>

                        {error && (
                            <div className="auth-alert auth-alert-error" role="alert">
                                <i className="fas fa-triangle-exclamation"></i>
                                <span>{error}</span>
                            </div>
                        )}

                        <form onSubmit={handleSignup} className="auth-form-modern" noValidate={false}>
                            {/* Account Type Selector (hidden once deferred Google vendor onboarding starts) */}
                            {!pendingGoogleUser && (
                                <div className="auth-field-group">
                                    <label className="auth-label">I want to join as</label>
                                    <div className="auth-role-grid" role="radiogroup" aria-label="Account Type">
                                        <button
                                            type="button"
                                            role="radio"
                                            aria-checked={role === 'customer'}
                                            onClick={() => setRole('customer')}
                                            className={`auth-role-card ${role === 'customer' ? 'active' : ''}`}
                                        >
                                            <div className="role-card-header">
                                                <span className="role-icon-box"><i className="fas fa-bag-shopping"></i></span>
                                                <span className="role-check-indicator" aria-hidden="true"><i className="fas fa-check"></i></span>
                                            </div>
                                            <div className="role-card-body">
                                                <span className="role-card-title">Customer</span>
                                                <span className="role-card-sub">Shop &amp; explore green technology</span>
                                            </div>
                                        </button>

                                        <button
                                            type="button"
                                            role="radio"
                                            aria-checked={role === 'vendor'}
                                            onClick={() => setRole('vendor')}
                                            className={`auth-role-card ${role === 'vendor' ? 'active' : ''}`}
                                        >
                                            <div className="role-card-header">
                                                <span className="role-icon-box"><i className="fas fa-store"></i></span>
                                                <span className="role-check-indicator" aria-hidden="true"><i className="fas fa-check"></i></span>
                                            </div>
                                            <div className="role-card-body">
                                                <span className="role-card-title">Vendor</span>
                                                <span className="role-card-sub">Sell sustainable gear (Admin review)</span>
                                            </div>
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* Full Name */}
                            <div className="auth-field-group">
                                <label htmlFor="signup-name" className="auth-label">Full Name</label>
                                <div className="auth-input-wrap">
                                    <span className="auth-input-icon" aria-hidden="true"><i className="fas fa-user"></i></span>
                                    <input
                                        id="signup-name"
                                        type="text"
                                        placeholder="Alex Green"
                                        value={fullName}
                                        onChange={(e) => setFullName(e.target.value)}
                                        className="auth-input"
                                        autoComplete="name"
                                        required
                                    />
                                </div>
                            </div>

                            {/* Email & Passwords (only for email/password signup) */}
                            {!pendingGoogleUser && (
                                <>
                                    <div className="auth-field-group">
                                        <label htmlFor="signup-email" className="auth-label">Email Address</label>
                                        <div className="auth-input-wrap">
                                            <span className="auth-input-icon" aria-hidden="true"><i className="fas fa-envelope"></i></span>
                                            <input
                                                id="signup-email"
                                                type="email"
                                                placeholder="name@company.com"
                                                value={email}
                                                onChange={(e) => setEmail(e.target.value)}
                                                className="auth-input"
                                                autoComplete="email"
                                                required
                                            />
                                        </div>
                                    </div>

                                    <div className="auth-form-row">
                                        <div className="auth-field-group">
                                            <label htmlFor="signup-password" className="auth-label">Password</label>
                                            <div className="auth-input-wrap">
                                                <span className="auth-input-icon" aria-hidden="true"><i className="fas fa-lock"></i></span>
                                                <input
                                                    id="signup-password"
                                                    type={showPassword ? 'text' : 'password'}
                                                    placeholder="Min. 6 chars"
                                                    value={password}
                                                    onChange={(e) => setPassword(e.target.value)}
                                                    className="auth-input has-toggle"
                                                    autoComplete="new-password"
                                                    required
                                                />
                                                <button
                                                    type="button"
                                                    className="auth-password-toggle"
                                                    onClick={() => setShowPassword(p => !p)}
                                                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                                                >
                                                    <i className={`fas ${showPassword ? 'fa-eye-slash' : 'fa-eye'}`} aria-hidden="true"></i>
                                                </button>
                                            </div>
                                        </div>

                                        <div className="auth-field-group">
                                            <label htmlFor="signup-confirm-password" className="auth-label">Confirm Password</label>
                                            <div className={`auth-input-wrap ${isMismatch ? 'has-error' : ''}`}>
                                                <span className="auth-input-icon" aria-hidden="true"><i className="fas fa-shield-halved"></i></span>
                                                <input
                                                    id="signup-confirm-password"
                                                    type={showConfirmPassword ? 'text' : 'password'}
                                                    placeholder="Re-enter password"
                                                    value={confirmPassword}
                                                    onChange={(e) => setConfirmPassword(e.target.value)}
                                                    className="auth-input has-toggle"
                                                    autoComplete="new-password"
                                                    required
                                                />
                                                <button
                                                    type="button"
                                                    className="auth-password-toggle"
                                                    onClick={() => setShowConfirmPassword(p => !p)}
                                                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                                                >
                                                    <i className={`fas ${showConfirmPassword ? 'fa-eye-slash' : 'fa-eye'}`} aria-hidden="true"></i>
                                                </button>
                                            </div>
                                        </div>
                                    </div>

                                    {password && (
                                        <div className="auth-password-meta">
                                            <div className="strength-meter-wrap">
                                                <div className="strength-bars" aria-hidden="true">
                                                    <span className={`strength-bar ${passwordStrength.score >= 1 ? passwordStrength.colorClass : ''}`}></span>
                                                    <span className={`strength-bar ${passwordStrength.score >= 2 ? passwordStrength.colorClass : ''}`}></span>
                                                    <span className={`strength-bar ${passwordStrength.score >= 3 ? passwordStrength.colorClass : ''}`}></span>
                                                    <span className={`strength-bar ${passwordStrength.score >= 4 ? passwordStrength.colorClass : ''}`}></span>
                                                </div>
                                                <span className={`strength-text ${passwordStrength.colorClass}`}>
                                                    Strength: {passwordStrength.label}
                                                </span>
                                            </div>

                                            {isMismatch && (
                                                <span className="auth-inline-error" role="alert">
                                                    <i className="fas fa-circle-xmark"></i> Passwords do not match
                                                </span>
                                            )}
                                        </div>
                                    )}
                                </>
                            )}

                            {/* Vendor Store Application Fields */}
                            {role === 'vendor' && (
                                <div style={{
                                    background: 'var(--tm-mint-light)',
                                    border: '1px solid #C6E6D4',
                                    borderRadius: 14,
                                    padding: 16,
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 14,
                                }}>
                                    <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--tm-forest-green)', display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <i className="fas fa-circle-info" aria-hidden="true"></i>
                                        <span>Vendor applications require administrator approval before listing products.</span>
                                    </div>

                                    <div className="auth-form-row">
                                        <div className="auth-field-group">
                                            <label htmlFor="signup-store-name" className="auth-label">Store Name *</label>
                                            <div className="auth-input-wrap">
                                                <span className="auth-input-icon" aria-hidden="true"><i className="fas fa-store"></i></span>
                                                <input
                                                    id="signup-store-name"
                                                    type="text"
                                                    placeholder="SolarCraft Solutions"
                                                    value={storeName}
                                                    onChange={(e) => setStoreName(e.target.value)}
                                                    className="auth-input"
                                                    required
                                                />
                                            </div>
                                        </div>

                                        <div className="auth-field-group">
                                            <label htmlFor="signup-store-phone" className="auth-label">Contact Phone *</label>
                                            <div className="auth-input-wrap">
                                                <span className="auth-input-icon" aria-hidden="true"><i className="fas fa-phone"></i></span>
                                                <input
                                                    id="signup-store-phone"
                                                    type="tel"
                                                    placeholder="+1 555 0199"
                                                    value={storePhone}
                                                    onChange={(e) => setStorePhone(e.target.value)}
                                                    className="auth-input"
                                                    required
                                                />
                                            </div>
                                        </div>
                                    </div>

                                    <div className="auth-form-row">
                                        <div className="auth-field-group">
                                            <label htmlFor="signup-store-cat" className="auth-label">Primary Category</label>
                                            <select
                                                id="signup-store-cat"
                                                value={storeCategory}
                                                onChange={(e) => setStoreCategory(e.target.value)}
                                                className="auth-input"
                                                style={{ paddingLeft: 14 }}
                                            >
                                                {VENDOR_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                                            </select>
                                        </div>
                                        <div className="auth-field-group">
                                            <label htmlFor="signup-store-addr" className="auth-label">Business Location</label>
                                            <div className="auth-input-wrap">
                                                <span className="auth-input-icon" aria-hidden="true"><i className="fas fa-location-dot"></i></span>
                                                <input
                                                    id="signup-store-addr"
                                                    type="text"
                                                    placeholder="City, Country"
                                                    value={businessAddress}
                                                    onChange={(e) => setBusinessAddress(e.target.value)}
                                                    className="auth-input"
                                                />
                                            </div>
                                        </div>
                                    </div>

                                    <div className="auth-field-group">
                                        <label htmlFor="signup-store-desc" className="auth-label">Store Description *</label>
                                        <textarea
                                            id="signup-store-desc"
                                            placeholder="Tell us about your sustainable hardware, eco-certifications, and mission..."
                                            value={storeDescription}
                                            onChange={(e) => setStoreDescription(e.target.value)}
                                            className="auth-input"
                                            style={{ height: 'auto', minHeight: 82, paddingLeft: 14 }}
                                            required
                                        />
                                    </div>
                                </div>
                            )}

                            <button type="submit" className="auth-btn-primary" disabled={isLoading}>
                                {isLoading ? (
                                    <>
                                        <div className="auth-spinner" aria-hidden="true"></div>
                                        <span>{role === 'vendor' ? 'Submitting Application...' : 'Creating Account...'}</span>
                                    </>
                                ) : (
                                    <>
                                        <span>
                                            {pendingGoogleUser
                                                ? (role === 'vendor' ? 'Submit Vendor Application' : 'Complete Account Setup')
                                                : role === 'vendor'
                                                    ? 'Apply as Vendor'
                                                    : 'Get Started'}
                                        </span>
                                        <i className="fas fa-arrow-right" aria-hidden="true"></i>
                                    </>
                                )}
                            </button>
                        </form>

                        {pendingGoogleUser && (
                            <button
                                type="button"
                                className="auth-btn-google"
                                style={{ marginTop: 12 }}
                                onClick={handleCancelPendingSetup}
                                disabled={isLoading}
                            >
                                <i className="fas fa-arrow-right-from-bracket" aria-hidden="true"></i>
                                <span>Cancel &amp; Use a Different Account</span>
                            </button>
                        )}

                        {!pendingGoogleUser && (
                            <>
                                <div className="auth-divider" role="separator" aria-label="Alternative sign-in method">
                                    <span className="auth-divider-line"></span>
                                    <span className="auth-divider-text">OR CONTINUE WITH</span>
                                    <span className="auth-divider-line"></span>
                                </div>

                                <button
                                    type="button"
                                    className="auth-btn-google"
                                    onClick={handleGoogleSignup}
                                    disabled={isLoading}
                                >
                                    <svg className="google-svg-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
                                        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
                                        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
                                        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
                                        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
                                        <path fill="none" d="M0 0h48v48H0z"/>
                                    </svg>
                                    <span>Continue with Google ({role === 'vendor' ? 'Vendor' : 'Customer'})</span>
                                </button>
                            </>
                        )}

                        <p className="auth-footer-prompt">
                            Already have an account?{' '}
                            <Link to="/login" className="auth-accent-link">Sign In</Link>
                        </p>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default Signup;
