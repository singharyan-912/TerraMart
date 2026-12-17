import { auth, database, functions, httpsCallable, ref, get, set } from '../firebase/config';
import { shouldUseOnboardingFallback } from './accessControl';

function createClientValidationError(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
}

/**
 * Provision user & optional pending vendor profile via trusted `completeUserOnboarding`
 * Cloud Function first. If the callable endpoint is undeployed/unreachable
 * (`functions/not-found`, `functions/unimplemented`, `functions/unavailable`, or
 * browser CORS 404 reported as `functions/internal`), safely perform sequential
 * RTDB self-onboarding enforced by `database.rules.json` (customer/pending vendor only).
 */
export async function submitOnboardingProfile({
    user = null,
    role = 'customer',
    name = '',
    email = '',
    photoURL = '',
    storeName = '',
    phone = '',
    category = 'Solar Energy',
    businessAddress = '',
    description = '',
} = {}) {
    const activeUser = user || auth.currentUser;
    if (!activeUser?.uid) {
        throw createClientValidationError('functions/unauthenticated', 'Authentication required.');
    }

    const safeRole = role === 'vendor' ? 'vendor' : 'customer';
    const trimmedName = String(
        name || activeUser.displayName || (activeUser.email ? activeUser.email.split('@')[0] : 'User')
    ).trim();
    if (trimmedName.length < 1 || trimmedName.length > 120) {
        throw createClientValidationError('functions/invalid-argument', 'Full name must be between 1 and 120 characters.');
    }

    const trimmedEmail = String(email || activeUser.email || '').trim().slice(0, 200);
    const safePhotoUrl = String(photoURL || activeUser.photoURL || '').trim().slice(0, 500);

    const payload = {
        role: safeRole,
        name: trimmedName,
        email: trimmedEmail,
        photoURL: safePhotoUrl,
        storeName: '',
        phone: '',
        description: '',
        category: 'Solar Energy',
        businessAddress: '',
    };

    if (safeRole === 'vendor') {
        const cleanStore = String(storeName || '').trim();
        const cleanPhone = String(phone || '').trim();
        const cleanDesc = String(description || '').trim();
        const cleanCat = String(category || 'Solar Energy').trim() || 'Solar Energy';
        const cleanAddr = String(businessAddress || '').trim();

        if (cleanStore.length < 1 || cleanStore.length > 140) {
            throw createClientValidationError('functions/invalid-argument', 'Store name must be between 1 and 140 characters.');
        }
        if (cleanPhone.length < 3 || cleanPhone.length > 40) {
            throw createClientValidationError('functions/invalid-argument', 'Contact phone number must be between 3 and 40 characters.');
        }
        if (cleanDesc.length < 10 || cleanDesc.length > 1000) {
            throw createClientValidationError('functions/invalid-argument', 'Store description must be between 10 and 1000 characters.');
        }
        if (cleanCat.length < 1 || cleanCat.length > 80) {
            throw createClientValidationError('functions/invalid-argument', 'Primary category must be between 1 and 80 characters.');
        }
        if (cleanAddr.length > 300) {
            throw createClientValidationError('functions/invalid-argument', 'Business location must be 300 characters or fewer.');
        }

        payload.storeName = cleanStore;
        payload.phone = cleanPhone;
        payload.description = cleanDesc;
        payload.category = cleanCat;
        payload.businessAddress = cleanAddr;
    }

    try {
        const completeOnboarding = httpsCallable(functions, 'completeUserOnboarding');
        const res = await completeOnboarding(payload);
        return {
            ...(res?.data || {}),
            ok: true,
            role: res?.data?.role || safeRole,
            vendorStatus: res?.data?.vendorStatus ?? (safeRole === 'vendor' ? 'pending' : null),
            fallbackUsed: false,
        };
    } catch (fnErr) {
        if (!shouldUseOnboardingFallback(fnErr)) {
            throw fnErr;
        }

        console.warn('completeUserOnboarding unavailable; applying RTDB rules-enforced fallback:', fnErr?.code || fnErr?.message);

        const uid = activeUser.uid;
        const userRef = ref(database, `users/${uid}`);
        const vendorRef = ref(database, `vendors/${uid}`);
        const nowIso = new Date().toISOString();

        const existingUserSnap = await get(userRef);
        const existingUser = existingUserSnap.exists() ? existingUserSnap.val() : null;

        if (existingUser) {
            const existingRole = existingUser.role || 'customer';
            if (existingRole !== safeRole) {
                throw createClientValidationError(
                    'functions/failed-precondition',
                    'Account profile already exists with a different role.'
                );
            }
        } else {
            await set(userRef, {
                uid,
                email: trimmedEmail,
                name: trimmedName,
                phone: safeRole === 'vendor' ? payload.phone : '',
                role: safeRole,
                accountStatus: 'active',
                createdAt: nowIso,
                updatedAt: nowIso,
                photoURL: safePhotoUrl,
            });
        }

        if (safeRole === 'vendor') {
            const existingVendorSnap = await get(vendorRef);
            const existingVendor = existingVendorSnap.exists() ? existingVendorSnap.val() : null;

            if (!existingVendor) {
                await set(vendorRef, {
                    vendorId: uid,
                    ownerUid: uid,
                    ownerName: trimmedName,
                    email: existingUser?.email || trimmedEmail,
                    storeName: payload.storeName,
                    description: payload.description,
                    category: payload.category,
                    phone: payload.phone,
                    businessAddress: payload.businessAddress,
                    approvalStatus: 'pending',
                    statusUpdatedAt: nowIso,
                    createdAt: existingUser?.createdAt || nowIso,
                });
                return {
                    ok: true,
                    alreadyProvisioned: false,
                    role: 'vendor',
                    vendorStatus: 'pending',
                    fallbackUsed: true,
                };
            }

            return {
                ok: true,
                alreadyProvisioned: true,
                role: 'vendor',
                vendorStatus: existingVendor.approvalStatus || 'pending',
                fallbackUsed: true,
            };
        }

        return {
            ok: true,
            alreadyProvisioned: Boolean(existingUser),
            role: 'customer',
            vendorStatus: null,
            fallbackUsed: true,
        };
    }
}
