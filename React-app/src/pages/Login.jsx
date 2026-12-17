import React, { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { auth, database, ref, get, GoogleAuthProvider, signInWithPopup } from '../firebase/config';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { useAuth } from '../context/AuthContext';
import {
    resolveHomePathForUser,
    resolveEffectiveAuthState,
    mapAuthErrorMessage,
    getPendingOnboardingRole,
    clearPendingOnboardingRole,
} from '../utils/accessControl';
import { submitOnboardingProfile } from '../utils/onboarding';
import '../assets/css/auth.css';

const Login = () => {
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [error, setError] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [forgotMsg, setForgotMsg] = useState('');
    const navigate = useNavigate();
    const {
        currentUser,
        userRole,
        vendorStatus,
        accountStatus,
        loading: authLoading,
        refreshAuthSession,
    } = useAuth();

    useEffect(() => {
        if (!authLoading && !isLoading && currentUser && userRole) {
            navigate(resolveHomePathForUser(userRole, vendorStatus, accountStatus), { replace: true });
        }
    }, [authLoading, isLoading, currentUser, userRole, vendorStatus, accountStatus, navigate]);

    const routeAuthenticatedUser = async (user, isGoogleFlow = false) => {
        const tokenResult = await user.getIdTokenResult(true);
        const claims = tokenResult?.claims || {};
        const isAdminClaim = claims.admin === true;

        const userRef = ref(database, `users/${user.uid}`);
        const snapshot = await get(userRef);

        if (!snapshot.exists()) {
            if (isAdminClaim) {
                clearPendingOnboardingRole();
                await refreshAuthSession();
                navigate('/admin/dashboard', { replace: true });
                return;
            }
            if (isGoogleFlow) {
                // Respect pending vendor signup intent if user switched from Signup -> Login before finishing
                if (getPendingOnboardingRole() === 'vendor') {
                    await refreshAuthSession();
                    navigate('/complete-profile', { replace: true });
                    return;
                }

                // First-time Google Sign-In on Login page: provision customer via onboarding service (with RTDB rules-enforced fallback)
                const displayName = user.displayName || (user.email ? user.email.split('@')[0] : 'Customer');
                await submitOnboardingProfile({
                    user,
                    role: 'customer',
                    name: displayName,
                    email: user.email || '',
                    photoURL: user.photoURL || '',
                });

                clearPendingOnboardingRole();
                await refreshAuthSession();
                navigate('/customer', { replace: true });
                return;
            }
            // Missing RTDB profile -> send to safe profile completion (no elevated access granted)
            await refreshAuthSession();
            navigate('/complete-profile', { replace: true });
            return;
        }

        const userData = snapshot.val();
        const preResolved = resolveEffectiveAuthState({ claims, userData, vendorData: null });

        let vendorData = null;
        if (preResolved.userRole === 'vendor') {
            const vendorSnap = await get(ref(database, `vendors/${user.uid}`));
            vendorData = vendorSnap.exists() ? vendorSnap.val() : null;
        }

        const resolved = resolveEffectiveAuthState({ claims, userData, vendorData });
        clearPendingOnboardingRole();
        await refreshAuthSession();
        navigate(resolveHomePathForUser(resolved.userRole, resolved.vendorStatus, resolved.accountStatus), { replace: true });
    };

    const handleLogin = async (e) => {
        e.preventDefault();
        if (isLoading) return;

        const trimmedEmail = email.trim();
        if (!trimmedEmail || !password) {
            setError('Please enter both your email address and password.');
            return;
        }

        setError('');
        setForgotMsg('');
        setIsLoading(true);

        try {
            const userCredential = await signInWithEmailAndPassword(auth, trimmedEmail, password);
            await routeAuthenticatedUser(userCredential.user, false);
        } catch (err) {
            console.error('Email sign-in error:', err);
            setError(mapAuthErrorMessage(err, 'login'));
        } finally {
            setIsLoading(false);
        }
    };

    const handleGoogleLogin = async () => {
        if (isLoading) return;
        setError('');
        setForgotMsg('');
        setIsLoading(true);
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        try {
            const result = await signInWithPopup(auth, provider);
            await routeAuthenticatedUser(result.user, true);
        } catch (err) {
            console.error('Google sign-in error:', err);
            setError(mapAuthErrorMessage(err, 'google'));
        } finally {
            setIsLoading(false);
        }
    };

    const handleForgotPasswordClick = (e) => {
        e.preventDefault();
        setForgotMsg('Password reset instructions will be provided by your administrator or account support.');
    };

    return (
        <div className="auth-container">
            <div className="auth-split">
                {/* Left Side: Visual Branding Panel */}
                <div className="auth-visual-side login-bg" aria-hidden="false">
                    <div className="auth-overlay"></div>
                    <div className="auth-visual-content">
                        <div className="auth-brand-badge">
                            <span className="brand-icon-wrap">
                                <i className="fas fa-leaf"></i>
                            </span>
                            <div className="brand-text-wrap">
                                <span className="brand-name">TerraMart</span>
                                <span className="brand-tagline">Technology for a greener tomorrow</span>
                            </div>
                        </div>

                        <h1 className="visual-heading">Welcome Back.</h1>
                        <p className="visual-subtext">
                            Access your personalized marketplace to explore sustainable technology, manage your purchases, and make a positive environmental impact.
                        </p>

                        <div className="auth-benefit-cards">
                            <div className="benefit-card">
                                <div className="benefit-icon">
                                    <i className="fas fa-certificate"></i>
                                </div>
                                <div className="benefit-info">
                                    <span className="benefit-title">Verified Green Tech</span>
                                    <span className="benefit-desc">Certified eco-efficiency standards</span>
                                </div>
                            </div>
                            <div className="benefit-card">
                                <div className="benefit-icon">
                                    <i className="fas fa-recycle"></i>
                                </div>
                                <div className="benefit-info">
                                    <span className="benefit-title">Circular Lifecycle</span>
                                    <span className="benefit-desc">Low carbon footprint hardware</span>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Right Side: Authentication Form */}
                <div className="auth-form-side">
                    <div className="auth-form-wrapper">
                        <div className="auth-mobile-brand">
                            <span className="mobile-brand-icon">
                                <i className="fas fa-leaf"></i>
                            </span>
                            <span className="mobile-brand-title">TerraMart</span>
                        </div>

                        <div className="auth-form-header">
                            <h2 className="auth-title">Welcome back!</h2>
                            <p className="auth-subtitle">Sign in to continue exploring sustainable technology.</p>
                        </div>

                        {error && (
                            <div className="auth-alert auth-alert-error" role="alert">
                                <i className="fas fa-circle-exclamation"></i>
                                <span>{error}</span>
                            </div>
                        )}

                        {forgotMsg && (
                            <div className="auth-alert auth-alert-info" role="status">
                                <i className="fas fa-circle-info"></i>
                                <span>{forgotMsg}</span>
                            </div>
                        )}

                        <form onSubmit={handleLogin} className="auth-form-modern" noValidate={false}>
                            <div className="auth-field-group">
                                <label htmlFor="login-email" className="auth-label">Email Address</label>
                                <div className="auth-input-wrap">
                                    <span className="auth-input-icon" aria-hidden="true">
                                        <i className="fas fa-envelope"></i>
                                    </span>
                                    <input
                                        id="login-email"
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

                            <div className="auth-field-group">
                                <div className="auth-label-row">
                                    <label htmlFor="login-password" className="auth-label">Password</label>
                                    <button
                                        type="button"
                                        onClick={handleForgotPasswordClick}
                                        className="auth-link-forgot"
                                    >
                                        Forgot password?
                                    </button>
                                </div>
                                <div className="auth-input-wrap">
                                    <span className="auth-input-icon" aria-hidden="true">
                                        <i className="fas fa-lock"></i>
                                    </span>
                                    <input
                                        id="login-password"
                                        type={showPassword ? 'text' : 'password'}
                                        placeholder="••••••••"
                                        value={password}
                                        onChange={(e) => setPassword(e.target.value)}
                                        className="auth-input has-toggle"
                                        autoComplete="current-password"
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

                            <button type="submit" className="auth-btn-primary" disabled={isLoading}>
                                {isLoading ? (
                                    <>
                                        <div className="auth-spinner" aria-hidden="true"></div>
                                        <span>Signing In...</span>
                                    </>
                                ) : (
                                    <>
                                        <span>Sign In</span>
                                        <i className="fas fa-arrow-right-to-bracket" aria-hidden="true"></i>
                                    </>
                                )}
                            </button>
                        </form>

                        <div className="auth-divider" role="separator" aria-label="Alternative sign-in method">
                            <span className="auth-divider-line"></span>
                            <span className="auth-divider-text">OR CONTINUE WITH</span>
                            <span className="auth-divider-line"></span>
                        </div>

                        <button
                            type="button"
                            className="auth-btn-google"
                            onClick={handleGoogleLogin}
                            disabled={isLoading}
                        >
                            <svg className="google-svg-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
                                <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                                <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                                <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                                <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                                <path fill="none" d="M0 0h48v48H0z" />
                            </svg>
                            <span>Continue with Google</span>
                        </button>

                        <p className="auth-footer-prompt">
                            New to TerraMart?{' '}
                            <Link to="/signup" className="auth-accent-link">Create an account</Link>
                        </p>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default Login;
