/**
 * Pure access-control, routing, and data-normalization helpers for TerraMart.
 * Safe to import from React components and Node.js unit tests.
 */

export const VALID_VENDOR_STATUSES = ['pending', 'approved', 'rejected', 'suspended'];
export const PENDING_ONBOARDING_ROLE_KEY = 'terramart_pending_onboarding_role';

export function getPendingOnboardingRole() {
    try {
        return sessionStorage.getItem(PENDING_ONBOARDING_ROLE_KEY) === 'vendor' ? 'vendor' : 'customer';
    } catch {
        return 'customer';
    }
}

export function setPendingOnboardingRole(role) {
    try {
        sessionStorage.setItem(PENDING_ONBOARDING_ROLE_KEY, role === 'vendor' ? 'vendor' : 'customer');
    } catch {
        // ignore storage access issues
    }
}

export function clearPendingOnboardingRole() {
    try {
        sessionStorage.removeItem(PENDING_ONBOARDING_ROLE_KEY);
    } catch {
        // ignore storage access issues
    }
}

export function mapAuthErrorMessage(err, context = 'login') {
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || '').trim();

    switch (code) {
        case 'auth/popup-blocked':
            return 'Pop-up was blocked by your browser. Please allow pop-ups for this site and try again.';
        case 'auth/popup-closed-by-user':
        case 'auth/cancelled-popup-request':
            return 'Google sign-in was cancelled. Please try again.';
        case 'auth/unauthorized-domain':
            return 'This domain is not authorized for Google Sign-In in Firebase Console (Authentication → Settings → Authorized domains).';
        case 'auth/operation-not-allowed':
            return 'This sign-in method is currently disabled in Firebase Authentication for this project.';
        case 'auth/account-exists-with-different-credential':
            return 'An account already exists with this email using another sign-in method. Please sign in with your email and password.';
        case 'auth/user-disabled':
            return 'This account has been disabled in Firebase Authentication. Contact support for assistance.';
        case 'auth/web-storage-unsupported':
            return 'Browser storage or third-party cookies are blocked. Enable storage access and retry Google Sign-In.';
        case 'auth/invalid-credential':
        case 'auth/user-not-found':
        case 'auth/wrong-password':
            return 'Invalid email or password. Please try again.';
        case 'auth/invalid-email':
            return 'Please enter a valid email address.';
        case 'auth/email-already-in-use':
            return 'This email is already registered. Please sign in instead.';
        case 'auth/weak-password':
            return 'Password is too weak. Please choose a stronger password.';
        case 'auth/too-many-requests':
            return 'Too many failed attempts. Please wait a moment and try again.';
        case 'auth/network-request-failed':
            return 'Network error. Please check your internet connection and try again.';
        case 'functions/failed-precondition':
            return msg || 'Account setup precondition failed. Please verify your details and try again.';
        case 'functions/invalid-argument':
            return msg || 'Please check the submitted details and try again.';
        case 'functions/unauthenticated':
            return 'Authentication session expired. Please sign in again.';
        case 'functions/permission-denied':
            return msg || 'Permission denied while completing account setup.';
        case 'functions/internal':
            return 'Onboarding service is temporarily unavailable. Please retry in a moment.';
        case 'functions/unavailable':
        case 'functions/deadline-exceeded':
            return 'Authentication service is temporarily unreachable. Please try again.';
        case 'auth/internal-error':
            return 'Authentication service encountered an internal error. Please try again.';
        case 'permission_denied':
        case 'permission-denied':
            return 'Database permission denied while loading or initializing your profile.';
        default:
            if (context === 'google') {
                return msg && msg.length < 180
                    ? `Google sign-in failed: ${msg}`
                    : 'Google sign-in failed. Please try again.';
            }
            if (context === 'signup') {
                return msg && msg.length < 180 ? msg : 'Account creation failed. Please try again.';
            }
            return 'Sign in failed. Please check your credentials and try again.';
    }
}

/**
 * Onboarding fallback is strictly for non-deployed / unreachable callable endpoints
 * (Firebase Web SDK reports HTTP 404/CORS preflight failures on callable URLs as functions/internal).
 * Never swallow validation, permission, precondition, or auth errors.
 */
export function shouldUseOnboardingFallback(err) {
    const code = String(err?.code || '').toLowerCase();
    return (
        code === 'functions/not-found' ||
        code === 'functions/unimplemented' ||
        code === 'functions/internal' ||
        code === 'functions/unavailable'
    );
}

/**
 * Resolve effective role, vendorStatus, and accountStatus without letting stale custom claims
 * override newer RTDB state, while strictly requiring verified token claim `admin === true`
 * before ever granting admin privileges.
 */
export function resolveEffectiveAuthState({ claims = {}, userData = null, vendorData = null } = {}) {
    const isAdminVerified = claims?.admin === true;
    const claimSafeRole =
        claims?.role === 'vendor'
            ? 'vendor'
            : claims?.role === 'customer'
                ? 'customer'
                : null;
    const rtdbSafeRole =
        userData?.role === 'vendor'
            ? 'vendor'
            : userData?.role === 'customer'
                ? 'customer'
                : null;

    let userRole = null;
    if (isAdminVerified) {
        userRole = 'admin';
    } else if (userData) {
        userRole = rtdbSafeRole || claimSafeRole;
    } else {
        userRole = claimSafeRole;
    }

    const accountStatus = userData?.accountStatus || (userData?.status === 'inactive' ? 'suspended' : 'active');

    let vendorStatus = null;
    if (userRole === 'vendor') {
        if (accountStatus === 'suspended') {
            vendorStatus = 'suspended';
        } else if (vendorData && VALID_VENDOR_STATUSES.includes(vendorData.approvalStatus)) {
            vendorStatus = vendorData.approvalStatus;
        } else if (!vendorData && VALID_VENDOR_STATUSES.includes(claims?.vendorStatus)) {
            vendorStatus = claims.vendorStatus;
        } else {
            vendorStatus = 'pending';
        }
    }

    return {
        isAdminVerified,
        userRole,
        accountStatus,
        vendorStatus,
        profileMissing: !userData,
    };
}

export function resolveHomePathForUser(role, vendorStatus, accountStatus) {
    if (accountStatus === 'suspended' && role !== 'vendor') {
        return '/account-suspended';
    }
    switch (role) {
        case 'admin':
            return '/admin/dashboard';
        case 'vendor':
            if (vendorStatus === 'approved' && accountStatus !== 'suspended') return '/vendor/dashboard';
            if (vendorStatus === 'rejected') return '/vendor/rejected';
            if (vendorStatus === 'suspended' || accountStatus === 'suspended') return '/vendor/suspended';
            return '/vendor/pending';
        case 'customer':
            return '/customer';
        default:
            return '/complete-profile';
    }
}

export function normalizeWishlistIds(rawVal) {
    if (!rawVal) return [];
    if (Array.isArray(rawVal)) {
        return [...new Set(rawVal.filter((v) => typeof v === 'string' && v.trim().length > 0))];
    }
    if (typeof rawVal === 'object') {
        const ids = [];
        for (const [key, entry] of Object.entries(rawVal)) {
            if (typeof entry === 'string') {
                ids.push(entry);
            } else if (entry && typeof entry === 'object') {
                ids.push(entry.productId || key);
            }
        }
        return [...new Set(ids.filter(Boolean))];
    }
    return [];
}

export function filterPublicProducts(productsMap) {
    if (!productsMap || typeof productsMap !== 'object') return [];
    return Object.entries(productsMap)
        .filter(([, p]) => p && p.status === 'approved')
        .map(([id, p]) => ({ id, ...p }));
}
