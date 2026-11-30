import React, { useState, useMemo } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { auth, database, ref, set, get, GoogleAuthProvider, signInWithPopup } from '../firebase/config';
import { createUserWithEmailAndPassword, updateProfile } from 'firebase/auth';
import '../assets/css/auth.css';

const Signup = () => {
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);
    const [role, setRole] = useState('customer'); // 'customer' or 'vendor'
    const [error, setError] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const navigate = useNavigate();

    // ── Password Strength Computation (Visual enhancement only, preserving existing min-6 rule) ──
    const passwordStrength = useMemo(() => {
        if (!password) return { score: 0, label: '', colorClass: '' };
        let score = 0;
        if (password.length >= 6) score += 1;
        if (password.length >= 9) score += 1;
        if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
        if (/[0-9]/.test(password) || /[^A-Za-z0-9]/.test(password)) score += 1;

        switch (score) {
            case 1:
                return { score: 1, label: 'Weak', colorClass: 'strength-weak' };
            case 2:
                return { score: 2, label: 'Fair', colorClass: 'strength-fair' };
            case 3:
                return { score: 3, label: 'Good', colorClass: 'strength-good' };
            case 4:
                return { score: 4, label: 'Strong', colorClass: 'strength-strong' };
            default:
                return { score: 1, label: 'Weak', colorClass: 'strength-weak' };
        }
    }, [password]);

    const isMismatch = confirmPassword.length > 0 && password !== confirmPassword;

    const handleSignup = async (e) => {
        e.preventDefault();
        setError('');

        if (password !== confirmPassword) {
            return setError("Passwords do not match.");
        }
        if (password.length < 6) {
            return setError("Password must be at least 6 characters.");
        }

        setIsLoading(true);

        try {
            const userCredential = await createUserWithEmailAndPassword(auth, email.trim(), password);
            const user = userCredential.user;

            // Set displayName from email prefix so avatar/greeting works
            const displayName = email.split('@')[0];
            await updateProfile(user, { displayName });

            await set(ref(database, `users/${user.uid}`), {
                uid: user.uid,
                email: email.trim(),
                name: displayName,
                role: role,
                createdAt: new Date().toISOString(),
            });

            // Redirect based on role
            switch (role) {
                case 'customer': navigate('/customer'); break;
                case 'vendor': navigate('/vendor/dashboard'); break;
                case 'admin': navigate('/admin/dashboard'); break;
                default: navigate('/');
            }
        } catch (err) {
            const code = err.code || '';
            if (code === 'auth/email-already-in-use') {
                setError('This email is already registered. Please sign in instead.');
            } else if (code === 'auth/weak-password') {
                setError('Password is too weak. Please choose a stronger password.');
            } else if (code === 'auth/invalid-email') {
                setError('Please enter a valid email address.');
            } else if (code === 'auth/network-request-failed') {
                setError('Network error. Please check your internet connection.');
            } else {
                setError('Account creation failed. Please try again.');
            }
        } finally {
            setIsLoading(false);
        }
    };

    // ── Google Sign-up ──────────────────────────────────────────────────────────
    const handleGoogleSignup = async () => {
        setError('');
        setIsLoading(true);
        const provider = new GoogleAuthProvider();
        try {
            const result = await signInWithPopup(auth, provider);
            const user = result.user;

            // Check if user record already exists (returning user)
            const snapshot = await get(ref(database, `users/${user.uid}`));

            if (!snapshot.exists()) {
                // New user – persist with the currently selected Account Type
                await set(ref(database, `users/${user.uid}`), {
                    uid: user.uid,
                    email: user.email,
                    name: user.displayName || user.email.split('@')[0],
                    role: role,
                    createdAt: new Date().toISOString(),
                    photoURL: user.photoURL || '',
                });
            }

            // Determine redirect role (existing record wins)
            const redirectRole = snapshot.exists() ? snapshot.val().role : role;
            switch (redirectRole) {
                case 'vendor': navigate('/vendor/dashboard'); break;
                case 'admin': navigate('/admin/dashboard'); break;
                default: navigate('/customer');
            }
        } catch (err) {
            const code = err.code || '';
            if (code === 'auth/popup-blocked') {
                setError('Pop-up was blocked by your browser. Please allow pop-ups for this site and try again.');
            } else if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
                setError('Google sign-in was cancelled. Please try again.');
            } else if (code === 'auth/network-request-failed') {
                setError('Network error. Please check your internet connection.');
            } else {
                setError('Google sign-in failed. Please try again.');
            }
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
                                <div className="benefit-item-icon">
                                    <i className="fas fa-circle-check"></i>
                                </div>
                                <div className="benefit-item-text">
                                    <span>Discover sustainable technology</span>
                                </div>
                            </div>
                            <div className="auth-benefit-item">
                                <div className="benefit-item-icon">
                                    <i className="fas fa-circle-check"></i>
                                </div>
                                <div className="benefit-item-text">
                                    <span>Explore verified eco-impact information</span>
                                </div>
                            </div>
                            <div className="auth-benefit-item">
                                <div className="benefit-item-icon">
                                    <i className="fas fa-circle-check"></i>
                                </div>
                                <div className="benefit-item-text">
                                    <span>Participate in a greener marketplace</span>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Right Side: Registration Form */}
                <div className="auth-form-side">
                    <div className="auth-form-wrapper">
                        {/* Mobile Brand Header */}
                        <div className="auth-mobile-brand">
                            <span className="mobile-brand-icon">
                                <i className="fas fa-leaf"></i>
                            </span>
                            <span className="mobile-brand-title">TerraMart</span>
                        </div>

                        <div className="auth-form-header">
                            <h2 className="auth-title">Create Your Account</h2>
                            <p className="auth-subtitle">Join TerraMart and discover a smarter way to shop sustainably.</p>
                        </div>

                        {error && (
                            <div className="auth-alert auth-alert-error" role="alert">
                                <i className="fas fa-triangle-exclamation"></i>
                                <span>{error}</span>
                            </div>
                        )}

                        <form onSubmit={handleSignup} className="auth-form-modern" noValidate={false}>
                            {/* Email Address */}
                            <div className="auth-field-group">
                                <label htmlFor="signup-email" className="auth-label">Email Address</label>
                                <div className="auth-input-wrap">
                                    <span className="auth-input-icon" aria-hidden="true">
                                        <i className="fas fa-envelope"></i>
                                    </span>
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

                            {/* Password & Confirm Password (2-column layout on desktop) */}
                            <div className="auth-form-row">
                                <div className="auth-field-group">
                                    <label htmlFor="signup-password" className="auth-label">Password</label>
                                    <div className="auth-input-wrap">
                                        <span className="auth-input-icon" aria-hidden="true">
                                            <i className="fas fa-lock"></i>
                                        </span>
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
                                        <span className="auth-input-icon" aria-hidden="true">
                                            <i className="fas fa-shield-halved"></i>
                                        </span>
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

                            {/* Password Mismatch & Strength Feedback */}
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

                            {/* Redesigned Account Type Selector (segmented accessible cards) */}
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
                                            <span className="role-icon-box">
                                                <i className="fas fa-bag-shopping"></i>
                                            </span>
                                            <span className="role-check-indicator" aria-hidden="true">
                                                <i className="fas fa-check"></i>
                                            </span>
                                        </div>
                                        <div className="role-card-body">
                                            <span className="role-card-title">Customer</span>
                                            <span className="role-card-sub">Shop & explore green technology</span>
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
                                            <span className="role-icon-box">
                                                <i className="fas fa-store"></i>
                                            </span>
                                            <span className="role-check-indicator" aria-hidden="true">
                                                <i className="fas fa-check"></i>
                                            </span>
                                        </div>
                                        <div className="role-card-body">
                                            <span className="role-card-title">Vendor</span>
                                            <span className="role-card-sub">List & sell sustainable innovations</span>
                                        </div>
                                    </button>
                                </div>
                            </div>

                            {/* Submit Button */}
                            <button type="submit" className="auth-btn-primary" disabled={isLoading}>
                                {isLoading ? (
                                    <>
                                        <div className="auth-spinner" aria-hidden="true"></div>
                                        <span>Creating Account...</span>
                                    </>
                                ) : (
                                    <>
                                        <span>Get Started</span>
                                        <i className="fas fa-arrow-right" aria-hidden="true"></i>
                                    </>
                                )}
                            </button>
                        </form>

                        {/* Divider */}
                        <div className="auth-divider" role="separator" aria-label="Alternative sign-in method">
                            <span className="auth-divider-line"></span>
                            <span className="auth-divider-text">OR CONTINUE WITH</span>
                            <span className="auth-divider-line"></span>
                        </div>

                        {/* Google Sign-in */}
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
                            <span>Continue with Google</span>
                        </button>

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
