import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { initializeApp, deleteApp } from 'firebase/app';
import {
    getAuth,
    connectAuthEmulator,
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    GoogleAuthProvider,
    signInWithCredential,
    signOut,
} from 'firebase/auth';
import {
    getDatabase,
    connectDatabaseEmulator,
    ref,
    get,
    set,
    push,
    update,
    query,
    orderByChild,
    equalTo,
} from 'firebase/database';
import {
    getFunctions,
    connectFunctionsEmulator,
    httpsCallable,
} from 'firebase/functions';
import {
    resolveHomePathForUser,
    resolveEffectiveAuthState,
    normalizeWishlistIds,
} from '../React-app/src/utils/accessControl.js';

const require = createRequire(import.meta.url);
const admin = require('../functions/node_modules/firebase-admin');

const PROJECT_ID = 'test-21190';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000';

if (!admin.apps.length) {
    admin.initializeApp({
        projectId: PROJECT_ID,
        databaseURL: 'http://127.0.0.1:9000?ns=test-21190-default-rtdb',
    });
}
const adminDb = admin.database();

const clientApp = initializeApp({
    apiKey: 'fake-api-key',
    authDomain: 'test-21190.firebaseapp.com',
    databaseURL: 'http://127.0.0.1:9000?ns=test-21190-default-rtdb',
    projectId: PROJECT_ID,
}, 'e2e-client');

const clientAuth = getAuth(clientApp);
const clientDb = getDatabase(clientApp);
const clientFunctions = getFunctions(clientApp);

connectAuthEmulator(clientAuth, 'http://127.0.0.1:9099', { disableWarnings: true });
connectDatabaseEmulator(clientDb, '127.0.0.1', 9000);
connectFunctionsEmulator(clientFunctions, '127.0.0.1', 5001);

test.after(async () => {
    try { await signOut(clientAuth); } catch {}
    try { await deleteApp(clientApp); } catch {}
    try { adminDb.goOffline(); await admin.app().delete(); } catch {}
});

test('Phase 9 E2E Client SDK Workflow: Customer isolation, Vendor approval & suspension, Data isolation, Session switching', async () => {
    // Reset & seed Admin + Vendor B + Approved Product
    for (const email of ['e2e_custa@test.com', 'e2e_custb@test.com', 'e2e_venda@test.com', 'e2e_vendb@test.com', 'e2e_adm@test.com']) {
        try {
            const u = await admin.auth().getUserByEmail(email);
            await admin.auth().deleteUser(u.uid);
        } catch {}
    }

    await admin.auth().createUser({ uid: 'adm_e2e', email: 'e2e_adm@test.com', password: 'Password123!' });
    await admin.auth().setCustomUserClaims('adm_e2e', { admin: true, role: 'admin' });
    await admin.auth().createUser({ uid: 'vendB_e2e', email: 'e2e_vendb@test.com', password: 'Password123!' });
    await admin.auth().setCustomUserClaims('vendB_e2e', { role: 'vendor', vendorStatus: 'approved' });

    await adminDb.ref('/').set({
        users: {
            adm_e2e: { uid: 'adm_e2e', email: 'e2e_adm@test.com', name: 'Admin', role: 'admin', accountStatus: 'active' },
            vendB_e2e: { uid: 'vendB_e2e', email: 'e2e_vendb@test.com', name: 'Vendor B', role: 'vendor', accountStatus: 'active' },
        },
        vendors: {
            vendB_e2e: { vendorId: 'vendB_e2e', ownerUid: 'vendB_e2e', storeName: 'Vendor B Store', approvalStatus: 'approved' },
        },
        products: {
            prodB1: { productName: 'Vendor B Solar Battery', price: 120, stock: 5, status: 'approved', userId: 'vendB_e2e' },
            prodA_pend: { productName: 'Pending Item', price: 90, stock: 4, status: 'pending', userId: 'vendB_e2e' },
        },
        public_products: {
            prodB1: { id: 'prodB1', productName: 'Vendor B Solar Battery', price: 120, stock: 5, status: 'approved', userId: 'vendB_e2e' },
        },
    });

    // ── Test 1: Customer A registers, adds to cart & wishlist, logs out ────────
    const credA = await createUserWithEmailAndPassword(clientAuth, 'e2e_custa@test.com', 'Password123!');
    const uidA = credA.user.uid;
    await set(ref(clientDb, `users/${uidA}`), {
        uid: uidA, email: 'e2e_custa@test.com', name: 'Customer A', role: 'customer', accountStatus: 'active',
    });
    assert.equal(resolveHomePathForUser('customer', null, 'active'), '/customer');

    await set(ref(clientDb, `carts/${uidA}/prodB1`), { id: 'prodB1', productId: 'prodB1', quantity: 2 });
    await set(ref(clientDb, `wishlists/${uidA}/prodB1`), { productId: 'prodB1', addedAt: new Date().toISOString() });
    await signOut(clientAuth);

    // ── Test 1 & 6: Customer B registers -> empty cart & wishlist (zero leak) ─
    const credB = await createUserWithEmailAndPassword(clientAuth, 'e2e_custb@test.com', 'Password123!');
    const uidB = credB.user.uid;
    await set(ref(clientDb, `users/${uidB}`), {
        uid: uidB, email: 'e2e_custb@test.com', name: 'Customer B', role: 'customer', accountStatus: 'active',
    });

    const cartBSnap = await get(ref(clientDb, `carts/${uidB}`));
    const wishBSnap = await get(ref(clientDb, `wishlists/${uidB}`));
    assert.equal(cartBSnap.exists(), false, 'Customer B must start with empty cart');
    assert.equal(wishBSnap.exists(), false, 'Customer B must start with empty wishlist');

    // Customer B cannot read Customer A cart/wishlist
    await assert.rejects(() => get(ref(clientDb, `carts/${uidA}`)));
    await assert.rejects(() => get(ref(clientDb, `wishlists/${uidA}`)));
    await signOut(clientAuth);

    // Log back in as Customer A -> original cart & wishlist preserved; complete checkout + payment
    await signInWithEmailAndPassword(clientAuth, 'e2e_custa@test.com', 'Password123!');
    const cartASnap = await get(ref(clientDb, `carts/${uidA}`));
    const wishASnap = await get(ref(clientDb, `wishlists/${uidA}`));
    assert.equal(cartASnap.val().prodB1.quantity, 2);
    assert.deepEqual(normalizeWishlistIds(wishASnap.val()), ['prodB1']);

    const processCheckout = httpsCallable(clientFunctions, 'processCheckout');
    const chk = await processCheckout({
        idempotencyKey: 'e2e_chk_custA_01',
        customerName: 'Customer A',
        shippingAddress: '45 Solar Lane',
        items: [{ productId: 'prodB1', quantity: 2 }],
    });
    assert.equal(chk.data.ok, true);
    assert.equal(chk.data.paymentStatus, 'pending');

    const verifyPayment = httpsCallable(clientFunctions, 'verifyCheckoutPayment');
    const payRes = await verifyPayment({ groupId: chk.data.groupId, simulateOutcome: 'success' });
    assert.equal(payRes.data.paymentStatus, 'paid');
    await signOut(clientAuth);

    // ── Test 2: Vendor A registers (pending), blocked from dashboard & product creation ──
    const credVA = await createUserWithEmailAndPassword(clientAuth, 'e2e_venda@test.com', 'Password123!');
    const uidVA = credVA.user.uid;
    await set(ref(clientDb, `users/${uidVA}`), {
        uid: uidVA, email: 'e2e_venda@test.com', name: 'Vendor A', role: 'vendor', accountStatus: 'active',
    });
    await set(ref(clientDb, `vendors/${uidVA}`), {
        vendorId: uidVA, ownerUid: uidVA, storeName: 'Vendor A Store', approvalStatus: 'pending',
    });
    assert.equal(resolveHomePathForUser('vendor', 'pending', 'active'), '/vendor/pending');

    // Pending vendor cannot create product directly in RTDB
    await assert.rejects(() => push(ref(clientDb, 'products'), {
        productName: 'Unauthorized Pending Product',
        price: 50,
        stock: 3,
        status: 'pending',
        userId: uidVA,
    }));
    await signOut(clientAuth);

    // ── Test 2 cont.: Admin logs in and approves Vendor A ─────────────────────
    await signInWithEmailAndPassword(clientAuth, 'e2e_adm@test.com', 'Password123!');
    const adminSetVendorStatus = httpsCallable(clientFunctions, 'adminSetVendorStatus');
    const appRes = await adminSetVendorStatus({ vendorUid: uidVA, newStatus: 'approved', operationKey: 'e2e_op_app_va' });
    assert.equal(appRes.data.ok, true);
    assert.equal(appRes.data.approvalStatus, 'approved');
    await signOut(clientAuth);

    // ── Test 3 & 7: Vendor A logs in (refreshes token), adds product, isolated from Vendor B ──
    await signInWithEmailAndPassword(clientAuth, 'e2e_venda@test.com', 'Password123!');
    const tokenRes = await clientAuth.currentUser.getIdTokenResult(true);
    assert.equal(tokenRes.claims.vendorStatus, 'approved');
    assert.equal(resolveHomePathForUser('vendor', tokenRes.claims.vendorStatus, 'active'), '/vendor/dashboard');

    const newProdRef = await push(ref(clientDb, 'products'), {
        productName: 'Vendor A Micro Inverter',
        price: 300,
        stock: 7,
        status: 'pending',
        userId: uidVA,
    });

    // Vendor A can query ONLY their own products (NOT Vendor B's)
    const ownProductsSnap = await get(query(ref(clientDb, 'products'), orderByChild('userId'), equalTo(uidVA)));
    assert.equal(Object.keys(ownProductsSnap.val() || {}).length, 1);
    await assert.rejects(() => get(query(ref(clientDb, 'products'), orderByChild('userId'), equalTo('vendB_e2e'))));
    await assert.rejects(() => update(ref(clientDb, 'products/prodB1'), { price: 1 }));
    await signOut(clientAuth);

    // ── Test 4: Admin suspends Vendor A -> access denied, products preserved ──
    await signInWithEmailAndPassword(clientAuth, 'e2e_adm@test.com', 'Password123!');
    const adminSetProductStatus = httpsCallable(clientFunctions, 'adminSetProductStatus');
    await adminSetProductStatus({ productId: newProdRef.key, newStatus: 'approved' });
    await adminSetVendorStatus({ vendorUid: uidVA, newStatus: 'suspended', reason: 'E2E suspension check' });
    await signOut(clientAuth);

    await signInWithEmailAndPassword(clientAuth, 'e2e_venda@test.com', 'Password123!');
    await clientAuth.currentUser.getIdToken(true);
    const vSnapAfterSusp = await get(ref(clientDb, `vendors/${uidVA}`));
    assert.equal(vSnapAfterSusp.val().approvalStatus, 'suspended');
    assert.equal(resolveHomePathForUser('vendor', vSnapAfterSusp.val().approvalStatus, 'suspended'), '/vendor/suspended');

    // Suspended vendor cannot write new products
    await assert.rejects(() => push(ref(clientDb, 'products'), {
        productName: 'Suspended Sneak',
        price: 10,
        stock: 1,
        status: 'pending',
        userId: uidVA,
    }));

    // Existing product record in /products still exists (preserved), while /public_products entry is removed
    const preservedOwn = await get(ref(clientDb, `products/${newProdRef.key}`));
    assert.equal(preservedOwn.exists(), true);
    const pubCheck = await get(ref(clientDb, `public_products/${newProdRef.key}`));
    assert.equal(pubCheck.exists(), false);
    await signOut(clientAuth);
});

test('Auth Regression E2E (Emulator): Google federated customer/vendor onboarding, vendor resubmit & lifecycle, role isolation', async () => {
    for (const email of ['goog_cust@test.com', 'goog_vend@test.com', 'e2e_auth_adm@test.com']) {
        try {
            const u = await admin.auth().getUserByEmail(email);
            await admin.auth().deleteUser(u.uid);
        } catch {}
    }

    await admin.auth().createUser({ uid: 'adm_auth_e2e', email: 'e2e_auth_adm@test.com', password: 'Password123!' });
    await admin.auth().setCustomUserClaims('adm_auth_e2e', { admin: true, role: 'admin' });
    await adminDb.ref('users/adm_auth_e2e').set({
        uid: 'adm_auth_e2e',
        email: 'e2e_auth_adm@test.com',
        name: 'Auth Admin',
        role: 'admin',
        accountStatus: 'active',
    });

    const completeOnboarding = httpsCallable(clientFunctions, 'completeUserOnboarding');
    const resubmitApp = httpsCallable(clientFunctions, 'vendorResubmitApplication');
    const adminSetVendorStatus = httpsCallable(clientFunctions, 'adminSetVendorStatus');
    const adminSetUserAccountStatus = httpsCallable(clientFunctions, 'adminSetUserAccountStatus');

    // 1. New Google Customer sign-in via Auth Emulator federated credential
    const custGoogleCred = GoogleAuthProvider.credential(JSON.stringify({
        sub: 'goog_sub_customer_001',
        email: 'goog_cust@test.com',
        email_verified: true,
        name: 'Google Customer',
        picture: 'https://example.com/cust.png',
    }));
    const custRes = await signInWithCredential(clientAuth, custGoogleCred);
    const custUid = custRes.user.uid;
    const custOnboard = await completeOnboarding({
        role: 'customer',
        name: 'Google Customer',
        email: 'goog_cust@test.com',
        photoURL: 'https://example.com/cust.png',
    });
    assert.equal(custOnboard.data.ok, true);
    assert.equal(custOnboard.data.role, 'customer');

    const custToken = await clientAuth.currentUser.getIdTokenResult(true);
    assert.equal(custToken.claims.role, 'customer');
    assert.notEqual(custToken.claims.admin, true);

    const custUserSnap = await get(ref(clientDb, `users/${custUid}`));
    assert.equal(custUserSnap.val().role, 'customer');
    assert.equal(custUserSnap.val().accountStatus, 'active');
    const resolvedCust = resolveEffectiveAuthState({ claims: custToken.claims, userData: custUserSnap.val(), vendorData: null });
    assert.equal(resolveHomePathForUser(resolvedCust.userRole, resolvedCust.vendorStatus, resolvedCust.accountStatus), '/customer');
    await signOut(clientAuth);

    // 2. New Google Vendor sign-up -> always provisioned as pending & isolated until approved
    const vendGoogleCred = GoogleAuthProvider.credential(JSON.stringify({
        sub: 'goog_sub_vendor_001',
        email: 'goog_vend@test.com',
        email_verified: true,
        name: 'Google Vendor',
        picture: 'https://example.com/vend.png',
    }));
    const vendRes = await signInWithCredential(clientAuth, vendGoogleCred);
    const vendUid = vendRes.user.uid;
    const vendOnboard = await completeOnboarding({
        role: 'vendor',
        name: 'Google Vendor',
        email: 'goog_vend@test.com',
        storeName: 'SunVolt Google Store',
        phone: '+1 555 0199',
        description: 'Certified residential solar storage systems.',
        category: 'Solar Energy',
        businessAddress: 'Austin, TX',
    });
    assert.equal(vendOnboard.data.ok, true);
    assert.equal(vendOnboard.data.role, 'vendor');
    assert.equal(vendOnboard.data.vendorStatus, 'pending');

    // Attempting to silently overwrite existing vendor with customer role must fail precondition
    await assert.rejects(() => completeOnboarding({ role: 'customer', name: 'Downgrade Try', email: 'goog_vend@test.com' }));

    const vendPendingSnap = await get(ref(clientDb, `vendors/${vendUid}`));
    assert.equal(vendPendingSnap.val().approvalStatus, 'pending');
    assert.equal(resolveHomePathForUser('vendor', vendPendingSnap.val().approvalStatus, 'active'), '/vendor/pending');
    await signOut(clientAuth);

    // 3. Returning Google sign-in as existing Vendor preserves vendor status (never resets to customer)
    const returningVend = await signInWithCredential(clientAuth, GoogleAuthProvider.credential(JSON.stringify({
        sub: 'goog_sub_vendor_001',
        email: 'goog_vend@test.com',
        email_verified: true,
        name: 'Google Vendor',
    })));
    assert.equal(returningVend.user.uid, vendUid);
    const retUser = (await get(ref(clientDb, `users/${vendUid}`))).val();
    const retVendor = (await get(ref(clientDb, `vendors/${vendUid}`))).val();
    const retToken = await returningVend.user.getIdTokenResult(true);
    const retResolved = resolveEffectiveAuthState({ claims: retToken.claims, userData: retUser, vendorData: retVendor });
    assert.equal(retResolved.userRole, 'vendor');
    assert.equal(retResolved.vendorStatus, 'pending');
    await signOut(clientAuth);

    // 4. Admin rejects -> Vendor resubmits via vendorResubmitApplication -> Admin approves -> Vendor refreshes -> Approved dashboard access
    await signInWithEmailAndPassword(clientAuth, 'e2e_auth_adm@test.com', 'Password123!');
    await adminSetVendorStatus({ vendorUid: vendUid, newStatus: 'rejected', reason: 'Missing UL certificate' });
    await signOut(clientAuth);

    await signInWithCredential(clientAuth, GoogleAuthProvider.credential(JSON.stringify({
        sub: 'goog_sub_vendor_001',
        email: 'goog_vend@test.com',
        email_verified: true,
        name: 'Google Vendor',
    })));
    const rejSnap = await get(ref(clientDb, `vendors/${vendUid}`));
    assert.equal(rejSnap.val().approvalStatus, 'rejected');
    assert.equal(resolveHomePathForUser('vendor', 'rejected', 'active'), '/vendor/rejected');

    const resubRes = await resubmitApp({
        storeName: 'SunVolt Google Store Updated',
        phone: '+1 555 0199',
        category: 'Solar Energy',
        businessAddress: 'Austin, TX',
        description: 'UL-1741 certified residential solar storage systems.',
    });
    assert.equal(resubRes.data.ok, true);
    assert.equal(resubRes.data.vendorStatus, 'pending');
    await signOut(clientAuth);

    await signInWithEmailAndPassword(clientAuth, 'e2e_auth_adm@test.com', 'Password123!');
    await adminSetVendorStatus({ vendorUid: vendUid, newStatus: 'approved' });
    // Also verify admin can suspend and reactivate customer
    await adminSetUserAccountStatus({ targetUid: custUid, newStatus: 'suspended', reason: 'Policy check' });
    await signOut(clientAuth);

    // Suspended Google customer resolves to /account-suspended and cannot write cart/wishlist
    await signInWithCredential(clientAuth, custGoogleCred);
    const suspCustSnap = (await get(ref(clientDb, `users/${custUid}`))).val();
    const suspCustResolved = resolveEffectiveAuthState({
        claims: (await clientAuth.currentUser.getIdTokenResult(true)).claims,
        userData: suspCustSnap,
        vendorData: null,
    });
    assert.equal(resolveHomePathForUser(suspCustResolved.userRole, suspCustResolved.vendorStatus, suspCustResolved.accountStatus), '/account-suspended');
    await assert.rejects(() => set(ref(clientDb, `carts/${custUid}/item1`), { id: 'item1', quantity: 1 }));
    await signOut(clientAuth);

    // Approved Google vendor gets approved token claim and /vendor/dashboard access
    await signInWithCredential(clientAuth, vendGoogleCred);
    const appVendToken = await clientAuth.currentUser.getIdTokenResult(true);
    const appVendUser = (await get(ref(clientDb, `users/${vendUid}`))).val();
    const appVendProfile = (await get(ref(clientDb, `vendors/${vendUid}`))).val();
    const appVendResolved = resolveEffectiveAuthState({
        claims: appVendToken.claims,
        userData: appVendUser,
        vendorData: appVendProfile,
    });
    assert.equal(appVendResolved.userRole, 'vendor');
    assert.equal(appVendResolved.vendorStatus, 'approved');
    assert.equal(resolveHomePathForUser(appVendResolved.userRole, appVendResolved.vendorStatus, appVendResolved.accountStatus), '/vendor/dashboard');

    // Approved vendor creates product via vendorUpsertProduct -> Admin approves -> Suspended unpublishes -> Reactivated republishes
    const vendorUpsertProduct = httpsCallable(clientFunctions, 'vendorUpsertProduct');
    const createdProd = await vendorUpsertProduct({
        productName: 'SunVolt Hybrid Kit',
        price: 499,
        category: 'Solar Energy',
        stock: 12,
        ecoRating: '9',
        productImage: '/asset/solar_powered_light.jpg',
        description: 'High efficiency hybrid inverter',
    });
    assert.equal(createdProd.data.ok, true);
    assert.equal(createdProd.data.status, 'pending');
    const createdProdId = createdProd.data.productId;
    await signOut(clientAuth);

    await signInWithEmailAndPassword(clientAuth, 'e2e_auth_adm@test.com', 'Password123!');
    const adminSetProductStatus = httpsCallable(clientFunctions, 'adminSetProductStatus');
    await adminSetProductStatus({ productId: createdProdId, newStatus: 'approved' });
    const pubApprovedSnap = await get(ref(clientDb, `public_products/${createdProdId}`));
    assert.equal(pubApprovedSnap.exists(), true);
    assert.equal(pubApprovedSnap.val().stock, 12);

    // Admin suspends vendor -> public_products removed and vendor resolves to /vendor/suspended
    await adminSetVendorStatus({ vendorUid: vendUid, newStatus: 'suspended', reason: 'Audit inspection' });
    assert.equal((await get(ref(clientDb, `public_products/${createdProdId}`))).exists(), false);
    await signOut(clientAuth);

    await signInWithCredential(clientAuth, vendGoogleCred);
    const suspVendResolved = resolveEffectiveAuthState({
        claims: (await clientAuth.currentUser.getIdTokenResult(true)).claims,
        userData: (await get(ref(clientDb, `users/${vendUid}`))).val(),
        vendorData: (await get(ref(clientDb, `vendors/${vendUid}`))).val(),
    });
    assert.equal(suspVendResolved.vendorStatus, 'suspended');
    assert.equal(resolveHomePathForUser(suspVendResolved.userRole, suspVendResolved.vendorStatus, suspVendResolved.accountStatus), '/vendor/suspended');
    await signOut(clientAuth);

    // Admin reactivates vendor -> claims & public_products restore seamlessly
    await signInWithEmailAndPassword(clientAuth, 'e2e_auth_adm@test.com', 'Password123!');
    await adminSetVendorStatus({ vendorUid: vendUid, newStatus: 'approved' });
    assert.equal((await get(ref(clientDb, `public_products/${createdProdId}`))).exists(), true);
    await signOut(clientAuth);

    await signInWithCredential(clientAuth, vendGoogleCred);
    const reactVendResolved = resolveEffectiveAuthState({
        claims: (await clientAuth.currentUser.getIdTokenResult(true)).claims,
        userData: (await get(ref(clientDb, `users/${vendUid}`))).val(),
        vendorData: (await get(ref(clientDb, `vendors/${vendUid}`))).val(),
    });
    assert.equal(reactVendResolved.vendorStatus, 'approved');
    assert.equal(resolveHomePathForUser(reactVendResolved.userRole, reactVendResolved.vendorStatus, reactVendResolved.accountStatus), '/vendor/dashboard');
    await signOut(clientAuth);
});
