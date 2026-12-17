import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const admin = require('../functions/node_modules/firebase-admin');

const PROJECT_ID = 'test-21190';
const AUTH_EMULATOR_HOST = '127.0.0.1:9099';
const DB_EMULATOR_URL = 'http://127.0.0.1:9000?ns=test-21190-default-rtdb';
const FUNCTIONS_BASE = `http://127.0.0.1:5001/${PROJECT_ID}/us-central1`;

process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_EMULATOR_HOST;
process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000';

if (!admin.apps.length) {
    admin.initializeApp({
        projectId: PROJECT_ID,
        databaseURL: DB_EMULATOR_URL,
    });
}

const db = admin.database();

test.after(async () => {
    try {
        db.goOffline();
        await admin.app().delete();
    } catch {
        // ignore cleanup errors
    }
});

async function createAuthUserAndToken(uid, email, claims = {}) {
    try {
        await admin.auth().deleteUser(uid);
    } catch {
        // ignore if absent
    }
    await admin.auth().createUser({ uid, email, password: 'Password123!' });
    if (Object.keys(claims).length > 0) {
        await admin.auth().setCustomUserClaims(uid, claims);
    }
    // Sign in via Auth Emulator REST API to obtain a real ID token with custom claims
    const res = await fetch(`http://${AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'Password123!', returnSecureToken: true }),
    });
    const json = await res.json();
    assert.ok(json.idToken, `Expected idToken for ${email}, got ${JSON.stringify(json)}`);
    return json.idToken;
}

async function callCallable(fnName, data, idToken = null) {
    const headers = { 'Content-Type': 'application/json' };
    if (idToken) headers.Authorization = `Bearer ${idToken}`;
    const res = await fetch(`${FUNCTIONS_BASE}/${fnName}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ data }),
    });
    const json = await res.json();
    return { status: res.status, body: json };
}

test.beforeEach(async () => {
    await db.ref('/').set({
        users: {
            custA: { uid: 'custA', email: 'ca@test.com', name: 'Cust A', role: 'customer', accountStatus: 'active' },
            custB: { uid: 'custB', email: 'cb@test.com', name: 'Cust B', role: 'customer', accountStatus: 'active' },
            vend1: { uid: 'vend1', email: 'v1@test.com', name: 'Vendor 1', role: 'vendor', accountStatus: 'active' },
            vend2: { uid: 'vend2', email: 'v2@test.com', name: 'Vendor 2', role: 'vendor', accountStatus: 'active' },
            admin1: { uid: 'admin1', email: 'adm@test.com', name: 'Admin 1', role: 'admin', accountStatus: 'active' },
        },
        vendors: {
            vend1: { vendorId: 'vend1', ownerUid: 'vend1', storeName: 'Solar Store', approvalStatus: 'approved' },
            vend2: { vendorId: 'vend2', ownerUid: 'vend2', storeName: 'Wind Store', approvalStatus: 'pending' },
        },
        products: {
            pSingle: { productName: 'Last Solar Unit', price: 200, stock: 1, status: 'approved', userId: 'vend1' },
            pWind: { productName: 'Wind Micro', price: 150, stock: 5, status: 'approved', userId: 'vend2' },
            pMulti: { productName: 'Eco Cable', price: 25, stock: 10, status: 'approved', userId: 'vend1' },
            pEmpty: { productName: 'Sold Out Item', price: 40, stock: 0, status: 'approved', userId: 'vend1' },
        },
        public_products: {
            pSingle: { id: 'pSingle', productName: 'Last Solar Unit', price: 200, stock: 1, status: 'approved', userId: 'vend1' },
            pMulti: { id: 'pMulti', productName: 'Eco Cable', price: 25, stock: 10, status: 'approved', userId: 'vend1' },
        },
    });
});

test('Simultaneous purchases of last stock: one succeeds with pending payment, second is blocked cleanly', async () => {
    const tokenA = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });
    const tokenB = await createAuthUserAndToken('custB', 'cb@test.com', { role: 'customer' });

    const [resA, resB] = await Promise.all([
        callCallable('processCheckout', {
            idempotencyKey: 'idem_race_custA_01',
            customerName: 'Cust A',
            shippingAddress: '101 Green St',
            items: [{ productId: 'pSingle', quantity: 1 }],
        }, tokenA),
        callCallable('processCheckout', {
            idempotencyKey: 'idem_race_custB_01',
            customerName: 'Cust B',
            shippingAddress: '202 Leaf Ave',
            items: [{ productId: 'pSingle', quantity: 1 }],
        }, tokenB),
    ]);

    const successes = [resA, resB].filter((r) => r.status === 200 && r.body.result?.ok);
    const failures = [resA, resB].filter((r) => r.status !== 200);

    assert.equal(successes.length, 1, `Exactly one customer must win; responses=${JSON.stringify([resA, resB])}`);
    assert.equal(failures.length, 1, `Second concurrent buyer must be rejected; responses=${JSON.stringify([resA, resB])}`);
    // Winning order must start as paymentStatus: 'pending' (NOT 'paid')
    assert.equal(successes[0].body.result.paymentStatus, 'pending');
    // Stock must remain 1 until payment verification consumes the reservation, while public stock shows 0
    const prodSnap = await db.ref('products/pSingle').once('value');
    assert.equal(prodSnap.val().stock, 1);
    assert.equal(Object.keys(prodSnap.val().reservations || {}).length, 1);
});

test('Checkout failure after reserving item 1 releases reservation cleanly without touching other shoppers', async () => {
    const tokenA = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });
    const tokenB = await createAuthUserAndToken('custB', 'cb@test.com', { role: 'customer' });

    // Customer B reserves 3 units of pMulti first
    const resB = await callCallable('processCheckout', {
        idempotencyKey: 'idem_custB_valid_01',
        customerName: 'Cust B',
        shippingAddress: '202 Leaf Ave',
        items: [{ productId: 'pMulti', quantity: 3 }],
    }, tokenB);
    assert.equal(resB.status, 200);

    // Customer A attempts to buy pMulti (2 units -> reserves) + pEmpty (0 stock -> fails!)
    const resA = await callCallable('processCheckout', {
        idempotencyKey: 'idem_custA_fail_01',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [
            { productId: 'pMulti', quantity: 2 },
            { productId: 'pEmpty', quantity: 1 },
        ],
    }, tokenA);
    assert.notEqual(resA.status, 200);

    // Verify pMulti only retains Customer B's reservation (3 units), Customer A's reservation was cleanly released
    const pMultiSnap = await db.ref('products/pMulti').once('value');
    const resList = Object.values(pMultiSnap.val().reservations || {});
    assert.equal(resList.length, 1);
    assert.equal(resList[0].uid, 'custB');
    assert.equal(resList[0].quantity, 3);
});

test('Payment verification: failure cancels order & releases stock; success consumes reservation & marks paid', async () => {
    const tokenA = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });

    // 1. Checkout creates pending order & reserves pSingle
    const chk = await callCallable('processCheckout', {
        idempotencyKey: 'idem_pay_fail_01',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [{ productId: 'pSingle', quantity: 1 }],
    }, tokenA);
    assert.equal(chk.status, 200, `chk failed: ${JSON.stringify(chk)}`);
    const groupId1 = chk.body.result.groupId;

    // 2. Simulate payment failure -> releases reservation back to available stock
    const failRes = await callCallable('verifyCheckoutPayment', {
        groupId: groupId1,
        simulateOutcome: 'fail',
    }, tokenA);
    assert.equal(failRes.status, 200);
    assert.equal(failRes.body.result.paymentStatus, 'failed');

    const prodAfterFail = await db.ref('products/pSingle').once('value');
    assert.equal(prodAfterFail.val().stock, 1);
    assert.equal(prodAfterFail.val().reservations || null, null);

    // 3. Re-checkout same item and confirm simulated payment -> decrements stock & marks paid
    const chk2 = await callCallable('processCheckout', {
        idempotencyKey: 'idem_pay_ok_02',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [{ productId: 'pSingle', quantity: 1 }],
    }, tokenA);
    assert.equal(chk2.status, 200);
    const groupId2 = chk2.body.result.groupId;

    const okRes = await callCallable('verifyCheckoutPayment', {
        groupId: groupId2,
        simulateOutcome: 'success',
    }, tokenA);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.result.paymentStatus, 'paid');

    const prodAfterPay = await db.ref('products/pSingle').once('value');
    assert.equal(prodAfterPay.val().stock, 0);

    // 4. Retrying same idempotencyKey after completion returns existing order without duplicating
    const retryRes = await callCallable('processCheckout', {
        idempotencyKey: 'idem_pay_ok_02',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [{ productId: 'pSingle', quantity: 1 }],
    }, tokenA);
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.body.result.alreadyProcessed, true);
    assert.equal(retryRes.body.result.groupId, groupId2);
});

test('Multi-vendor basket splits into independent vendor orders and ignores tampered client payload', async () => {
    const adminToken = await createAuthUserAndToken('admin1', 'adm@test.com', { admin: true, role: 'admin' });
    const custToken = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });

    // Approve vend2 via admin function (which also publishes pWind if approved)
    const appVend2 = await callCallable('adminSetVendorStatus', {
        vendorUid: 'vend2',
        newStatus: 'approved',
        operationKey: 'op_approve_vend2',
    }, adminToken);
    assert.equal(appVend2.status, 200);

    const chk = await callCallable('processCheckout', {
        idempotencyKey: 'idem_multivend_01',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        // Attempted client tampering (price: 0.01, paymentStatus: 'paid') must be completely ignored
        price: 0.01,
        paymentStatus: 'paid',
        items: [
            { productId: 'pMulti', quantity: 2 }, // 2 * $25 = $50 (vend1)
            { productId: 'pWind', quantity: 1 },  // 1 * $150 = $150 (vend2)
        ],
    }, custToken);

    assert.equal(chk.status, 200, `chk failed: ${JSON.stringify(chk)}`);
    assert.equal(chk.body.result.orderIds.length, 2, 'Two separate vendor orders should be created');
    assert.equal(chk.body.result.paymentStatus, 'pending');
    // Server total: 50 + 150 + 4.99 + 1.50 = 206.49
    assert.equal(chk.body.result.total, 206.49);
});

test('Admin partial failure recovery & suspension preserves historical products while unpublishing public_products', async () => {
    const adminToken = await createAuthUserAndToken('admin1', 'adm@test.com', { admin: true, role: 'admin' });
    // Note: intentionally test a vendor UID without an Auth user first to verify partial_claims_pending recording
    await db.ref('users/ghostVend').set({ uid: 'ghostVend', email: 'g@test.com', role: 'vendor', accountStatus: 'active' });
    await db.ref('vendors/ghostVend').set({ vendorId: 'ghostVend', ownerUid: 'ghostVend', storeName: 'Ghost', approvalStatus: 'pending' });

    const partialRes = await callCallable('adminSetVendorStatus', {
        vendorUid: 'ghostVend',
        newStatus: 'approved',
        operationKey: 'op_ghost_approve',
    }, adminToken);
    assert.equal(partialRes.status, 200);
    assert.equal(partialRes.body.result.partialFailure, true);
    assert.equal(partialRes.body.result.claimsSynced, false);

    // Now create Auth account for ghostVend and run adminRetryOperation -> recovers cleanly
    await createAuthUserAndToken('ghostVend', 'g@test.com', { role: 'vendor' });
    const retryOp = await callCallable('adminRetryOperation', {
        operationId: 'op_ghost_approve',
    }, adminToken);
    assert.equal(retryOp.status, 200);
    assert.equal(retryOp.body.result.status, 'completed');
    assert.equal(retryOp.body.result.claimsSynced, true);

    // Non-admin caller must be blocked from admin functions
    const custToken = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });
    const blocked = await callCallable('adminSetVendorStatus', {
        vendorUid: 'vend2',
        newStatus: 'approved',
    }, custToken);
    assert.notEqual(blocked.status, 200);

    // Suspend vend1 -> public_products/pMulti removed, products/pMulti preserved
    await createAuthUserAndToken('vend1', 'v1@test.com', { role: 'vendor', vendorStatus: 'approved' });
    const suspRes = await callCallable('adminSetVendorStatus', {
        vendorUid: 'vend1',
        newStatus: 'suspended',
        reason: 'Policy review',
    }, adminToken);
    assert.equal(suspRes.status, 200);

    const pubSnap = await db.ref('public_products/pMulti').once('value');
    const privSnap = await db.ref('products/pMulti').once('value');
    assert.equal(pubSnap.exists(), false, 'Suspended vendor product must be unpublished');
    assert.equal(privSnap.exists(), true, 'Historical product record must be preserved');
});

test('Interrupted checkout recovery: retrying same idempotencyKey from reserved state completes without double-reserving', async () => {
    const tokenA = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });
    const idemKey = 'idem_crash_recover_01';
    const resId = `${idemKey}_pSingle`;
    const nowMs = Date.now();

    // Simulate a checkout function that reserved pSingle and crashed before creating orders
    await db.ref(`products/pSingle/reservations/${resId}`).set({
        reservationId: resId,
        uid: 'custA',
        idempotencyKey: idemKey,
        quantity: 1,
        status: 'reserved',
        expiresAt: nowMs + 600000,
        createdAt: nowMs,
    });
    await db.ref(`checkout_sessions/custA/${idemKey}`).set({
        idempotencyKey: idemKey,
        uid: 'custA',
        status: 'reserved',
        expiresAt: nowMs + 600000,
        reservations: [{ productId: 'pSingle', reservationId: resId, quantity: 1, availableAfter: 0 }],
    });

    // Retry with exact same idempotencyKey -> recovers existing reservation and creates order cleanly!
    const recoverRes = await callCallable('processCheckout', {
        idempotencyKey: idemKey,
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [{ productId: 'pSingle', quantity: 1 }],
    }, tokenA);

    assert.equal(recoverRes.status, 200, `Recovery failed: ${JSON.stringify(recoverRes)}`);
    assert.equal(recoverRes.body.result.ok, true);
    assert.equal(recoverRes.body.result.orderIds.length, 1);
    assert.equal(recoverRes.body.result.paymentStatus, 'pending');

    // Only 1 reservation exists on pSingle (not double-reserved!)
    const prodSnap = await db.ref('products/pSingle').once('value');
    assert.equal(Object.keys(prodSnap.val().reservations || {}).length, 1);
});

test('Role transitions: customer->vendor initializes pending vendor; vendor->customer unpublishes products & suspends store; self-demotion blocked', async () => {
    const adminToken = await createAuthUserAndToken('admin1', 'adm@test.com', { admin: true, role: 'admin' });
    await createAuthUserAndToken('custB', 'cb@test.com', { role: 'customer' });
    await createAuthUserAndToken('vend1', 'v1@test.com', { role: 'vendor', vendorStatus: 'approved' });
    const custToken = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });

    // Non-admin blocked
    const nonAdminRes = await callCallable('adminSetUserRole', { targetUid: 'custB', newRole: 'admin' }, custToken);
    assert.notEqual(nonAdminRes.status, 200);

    // Self-demotion blocked
    const selfDemote = await callCallable('adminSetUserRole', { targetUid: 'admin1', newRole: 'customer' }, adminToken);
    assert.notEqual(selfDemote.status, 200);

    // Customer -> Vendor must initialize pending vendor profile (never auto-approved)
    const toVendorRes = await callCallable('adminSetUserRole', { targetUid: 'custB', newRole: 'vendor' }, adminToken);
    assert.equal(toVendorRes.status, 200);
    assert.equal(toVendorRes.body.result.vendorStatus, 'pending');
    const newVendorSnap = await db.ref('vendors/custB').once('value');
    assert.equal(newVendorSnap.exists(), true);
    assert.equal(newVendorSnap.val().approvalStatus, 'pending');
    const custBAuth = await admin.auth().getUser('custB');
    assert.equal(custBAuth.customClaims?.role, 'vendor');
    assert.equal(custBAuth.customClaims?.vendorStatus, 'pending');

    // Add historical order for vend1 before demoting vend1 -> customer
    await db.ref('orders/histOrd1').set({
        orderId: 'histOrd1',
        customerId: 'custA',
        vendorId: 'vend1',
        productId: 'pMulti',
        amount: 25,
        orderStatus: 'Fulfilled',
        paymentStatus: 'paid',
    });

    // Vendor -> Customer must suspend vendor profile, unpublish public_products, and preserve orders + /products
    const toCustRes = await callCallable('adminSetUserRole', { targetUid: 'vend1', newRole: 'customer' }, adminToken);
    assert.equal(toCustRes.status, 200);
    assert.equal((await db.ref('public_products/pMulti').once('value')).exists(), false);
    assert.equal((await db.ref('public_products/pSingle').once('value')).exists(), false);
    assert.equal((await db.ref('products/pMulti').once('value')).exists(), true);
    assert.equal((await db.ref('orders/histOrd1').once('value')).exists(), true);
    assert.equal((await db.ref('vendors/vend1/approvalStatus').once('value')).val(), 'suspended');
    const vend1Auth = await admin.auth().getUser('vend1');
    assert.equal(vend1Auth.customClaims?.role, 'customer');
    assert.equal(vend1Auth.customClaims?.vendorStatus ?? null, null);
});

test('Customer suspension/reactivation blocks checkout when suspended and keeps vendor suspension isolated', async () => {
    const adminToken = await createAuthUserAndToken('admin1', 'adm@test.com', { admin: true, role: 'admin' });
    const custToken = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });
    await createAuthUserAndToken('vend1', 'v1@test.com', { role: 'vendor', vendorStatus: 'approved' });

    // Self-suspension blocked
    const selfSusp = await callCallable('adminSetUserAccountStatus', { targetUid: 'admin1', newStatus: 'suspended' }, adminToken);
    assert.notEqual(selfSusp.status, 200);

    // Vendor account must be rejected here to keep vendor suspension workflow isolated
    const vendReject = await callCallable('adminSetUserAccountStatus', { targetUid: 'vend1', newStatus: 'suspended' }, adminToken);
    assert.notEqual(vendReject.status, 200);

    // Suspend customer
    const suspRes = await callCallable('adminSetUserAccountStatus', { targetUid: 'custA', newStatus: 'suspended' }, adminToken);
    assert.equal(suspRes.status, 200);
    assert.equal((await db.ref('users/custA/accountStatus').once('value')).val(), 'suspended');
    const custAuth = await admin.auth().getUser('custA');
    assert.equal(custAuth.customClaims?.accountStatus, 'suspended');

    // Suspended customer is blocked from checkout
    const blockedCheckout = await callCallable('processCheckout', {
        idempotencyKey: 'idem_suspended_cust_01',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [{ productId: 'pMulti', quantity: 1 }],
    }, custToken);
    assert.notEqual(blockedCheckout.status, 200);

    // Reactivate customer
    const reactivateRes = await callCallable('adminSetUserAccountStatus', { targetUid: 'custA', newStatus: 'active' }, adminToken);
    assert.equal(reactivateRes.status, 200);
    assert.equal((await db.ref('users/custA/accountStatus').once('value')).val(), 'active');

    const okCheckout = await callCallable('processCheckout', {
        idempotencyKey: 'idem_reactivated_cust_01',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [{ productId: 'pMulti', quantity: 1 }],
    }, custToken);
    assert.equal(okCheckout.status, 200);
});

test('User deletion removes Auth + user/vendor/cart/wishlist/unreferenced products while preserving historical orders', async () => {
    const adminToken = await createAuthUserAndToken('admin1', 'adm@test.com', { admin: true, role: 'admin' });
    await createAuthUserAndToken('vend1', 'v1@test.com', { role: 'vendor', vendorStatus: 'approved' });
    const custToken = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });

    // Non-admin blocked
    const nonAdminDel = await callCallable('adminDeleteUser', { targetUid: 'vend1' }, custToken);
    assert.notEqual(nonAdminDel.status, 200);

    // Self-deletion blocked
    const selfDel = await callCallable('adminDeleteUser', { targetUid: 'admin1' }, adminToken);
    assert.notEqual(selfDel.status, 200);

    // Seed cart/wishlist for vend1 and a historical order referencing pSingle (while pMulti has no orders)
    await db.ref('carts/vend1/item1').set({ id: 'item1', quantity: 1 });
    await db.ref('wishlists/vend1/item1').set({ productId: 'item1' });
    await db.ref('orders/ordHistV1').set({
        orderId: 'ordHistV1',
        customerId: 'custA',
        vendorId: 'vend1',
        items: [{ productId: 'pSingle', quantity: 1, unitPrice: 200 }],
        amount: 200,
        orderStatus: 'Fulfilled',
        paymentStatus: 'paid',
    });

    const delRes = await callCallable('adminDeleteUser', { targetUid: 'vend1' }, adminToken);
    assert.equal(delRes.status, 200, `delRes failed: ${JSON.stringify(delRes)}`);
    assert.equal(delRes.body.result.authDeleted, true);
    assert.equal(delRes.body.result.rtdbCleaned, true);
    assert.equal(delRes.body.result.preservedOrdersCount, 1);

    // Auth account must be deleted
    await assert.rejects(() => admin.auth().getUser('vend1'));
    // User, vendor, cart, wishlist, public products removed
    assert.equal((await db.ref('users/vend1').once('value')).exists(), false);
    assert.equal((await db.ref('vendors/vend1').once('value')).exists(), false);
    assert.equal((await db.ref('carts/vend1').once('value')).exists(), false);
    assert.equal((await db.ref('wishlists/vend1').once('value')).exists(), false);
    assert.equal((await db.ref('public_products/pMulti').once('value')).exists(), false);
    assert.equal((await db.ref('public_products/pSingle').once('value')).exists(), false);
    // Unreferenced product deleted; order-referenced product archived; historical order preserved
    assert.equal((await db.ref('products/pMulti').once('value')).exists(), false);
    const archivedProd = (await db.ref('products/pSingle').once('value')).val();
    assert.equal(archivedProd.archivedOwnerDeleted, true);
    assert.equal(archivedProd.status, 'rejected');
    assert.equal((await db.ref('orders/ordHistV1').once('value')).exists(), true);
});

test('adminRetryOperation completes partial user_delete RTDB cleanup cleanly', async () => {
    const adminToken = await createAuthUserAndToken('admin1', 'adm@test.com', { admin: true, role: 'admin' });
    await db.ref('carts/custB/item1').set({ id: 'item1', quantity: 1 });
    await db.ref('admin_operations/op_partial_del_custB').set({
        operationId: 'op_partial_del_custB',
        type: 'user_delete',
        targetUid: 'custB',
        authDeleted: true,
        rtdbCleaned: false,
        status: 'partial_rtdb_pending',
    });
    const retryRes = await callCallable('adminRetryOperation', { operationId: 'op_partial_del_custB' }, adminToken);
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.body.result.status, 'completed');
    assert.equal((await db.ref('users/custB').once('value')).exists(), false);
    assert.equal((await db.ref('carts/custB').once('value')).exists(), false);
});

test('Order cancellation: paid order restores stock once, preserves paymentStatus=paid with pending_manual_refund, blocks duplicate & concurrent cancels', async () => {
    const adminToken = await createAuthUserAndToken('admin1', 'adm@test.com', { admin: true, role: 'admin' });
    const custToken = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });

    // 1. Purchase 3 units of pMulti (initial stock = 10) and verify payment
    const chk = await callCallable('processCheckout', {
        idempotencyKey: 'idem_cancel_paid_01',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [{ productId: 'pMulti', quantity: 3 }],
    }, custToken);
    assert.equal(chk.status, 200);
    const groupId = chk.body.result.groupId;
    const orderId = chk.body.result.orderIds[0];

    const pay = await callCallable('verifyCheckoutPayment', { groupId, simulateOutcome: 'success' }, custToken);
    assert.equal(pay.status, 200);
    assert.equal((await db.ref('products/pMulti/stock').once('value')).val(), 7);
    assert.equal((await db.ref('public_products/pMulti/stock').once('value')).val(), 7);

    // 2. Concurrent cancellation race: fire two cancel requests simultaneously
    const [c1, c2] = await Promise.all([
        callCallable('adminUpdateOrderStatus', { orderId, nextStatus: 'Cancelled', reason: 'Customer request' }, adminToken),
        callCallable('adminUpdateOrderStatus', { orderId, nextStatus: 'Cancelled', reason: 'Duplicate click' }, adminToken),
    ]);
    assert.equal(c1.status, 200);
    assert.equal(c2.status, 200);

    const restoredCounts = [c1.body.result.inventoryRestoredCount || 0, c2.body.result.inventoryRestoredCount || 0];
    assert.equal(restoredCounts.reduce((a, b) => a + b, 0), 1, `Must restore exactly once across concurrent requests: ${JSON.stringify(restoredCounts)}`);

    // Stock must be back to 10 (NOT 13!), public stock back to 10
    assert.equal((await db.ref('products/pMulti/stock').once('value')).val(), 10);
    assert.equal((await db.ref('public_products/pMulti/stock').once('value')).val(), 10);

    // Payment status must remain 'paid' with refundStatus: 'pending_manual_refund' (never fake 'refunded')
    const ordSnap = (await db.ref(`orders/${orderId}`).once('value')).val();
    assert.equal(ordSnap.orderStatus, 'Cancelled');
    assert.equal(ordSnap.paymentStatus, 'paid');
    assert.equal(ordSnap.refundStatus, 'pending_manual_refund');

    // 3. Reopening Cancelled order to Pending/Shipped/Fulfilled must be rejected
    const reopen = await callCallable('adminUpdateOrderStatus', { orderId, nextStatus: 'Pending' }, adminToken);
    assert.notEqual(reopen.status, 200);

    // 4. Duplicate sequential cancel returns idempotently with 0 restored stock
    const dupCancel = await callCallable('adminUpdateOrderStatus', { orderId, nextStatus: 'Cancelled' }, adminToken);
    assert.equal(dupCancel.status, 200);
    assert.equal(dupCancel.body.result.alreadyCancelled, true);
    assert.equal(dupCancel.body.result.inventoryRestoredCount, 0);
    assert.equal((await db.ref('products/pMulti/stock').once('value')).val(), 10);
});

test('Order cancellation: unpaid pending order releases reservation without inflating base stock; Fulfilled order cannot revert', async () => {
    const adminToken = await createAuthUserAndToken('admin1', 'adm@test.com', { admin: true, role: 'admin' });
    const custToken = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });

    // Order A: unpaid pending checkout reserving 2 units of pMulti (stock stays 10, public stock drops to 8)
    const chkUnpaid = await callCallable('processCheckout', {
        idempotencyKey: 'idem_cancel_unpaid_01',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [{ productId: 'pMulti', quantity: 2 }],
    }, custToken);
    assert.equal(chkUnpaid.status, 200);
    const unpaidOrderId = chkUnpaid.body.result.orderIds[0];
    assert.equal((await db.ref('public_products/pMulti/stock').once('value')).val(), 8);

    const cancelUnpaid = await callCallable('adminUpdateOrderStatus', { orderId: unpaidOrderId, nextStatus: 'Cancelled' }, adminToken);
    assert.equal(cancelUnpaid.status, 200);
    assert.equal(cancelUnpaid.body.result.reservationsReleasedCount, 1);
    assert.equal(cancelUnpaid.body.result.inventoryRestoredCount, 0);
    // Base stock must STILL be 10 (not 12!), public stock restored to 10
    assert.equal((await db.ref('products/pMulti/stock').once('value')).val(), 10);
    assert.equal((await db.ref('public_products/pMulti/stock').once('value')).val(), 10);
    const unpaidSnap = (await db.ref(`orders/${unpaidOrderId}`).once('value')).val();
    assert.equal(unpaidSnap.paymentStatus, 'cancelled');
    assert.equal(unpaidSnap.refundStatus, 'not_required');

    // Order B: Pending -> Shipped -> Fulfilled locks Fulfilled from moving back
    const chkFulfill = await callCallable('processCheckout', {
        idempotencyKey: 'idem_fulfill_lock_01',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [{ productId: 'pMulti', quantity: 1 }],
    }, custToken);
    const ordFulfill = chkFulfill.body.result.orderIds[0];
    assert.equal((await callCallable('adminUpdateOrderStatus', { orderId: ordFulfill, nextStatus: 'Shipped' }, adminToken)).status, 200);
    assert.equal((await callCallable('adminUpdateOrderStatus', { orderId: ordFulfill, nextStatus: 'Fulfilled' }, adminToken)).status, 200);
    assert.notEqual((await callCallable('adminUpdateOrderStatus', { orderId: ordFulfill, nextStatus: 'Pending' }, adminToken)).status, 200);
    assert.notEqual((await callCallable('adminUpdateOrderStatus', { orderId: ordFulfill, nextStatus: 'Cancelled' }, adminToken)).status, 200);
});

test('Legacy vendor reconciliation creates pending profile, suspension persists suspensionReason, and permanently failed ops refuse retry', async () => {
    const adminToken = await createAuthUserAndToken('admin1', 'adm@test.com', { admin: true, role: 'admin' });
    await createAuthUserAndToken('legacyV', 'lv@test.com', { role: 'vendor' });
    await db.ref('users/legacyV').set({
        uid: 'legacyV',
        email: 'lv@test.com',
        name: 'Legacy Vendor',
        role: 'vendor',
        accountStatus: 'active',
    });

    // Reconcile missing /vendors/legacyV -> must initialize as 'pending', never 'approved'
    const rec = await callCallable('adminReconcileLegacyVendor', { targetUid: 'legacyV' }, adminToken);
    assert.equal(rec.status, 200);
    assert.equal(rec.body.result.approvalStatus, 'pending');
    const lvSnap = (await db.ref('vendors/legacyV').once('value')).val();
    assert.equal(lvSnap.approvalStatus, 'pending');
    assert.equal(lvSnap.reconciledLegacy, true);

    // Suspending a vendor persists suspensionReason and re-approving clears it
    await createAuthUserAndToken('vend1', 'v1@test.com', { role: 'vendor', vendorStatus: 'approved' });
    const susp = await callCallable('adminSetVendorStatus', {
        vendorUid: 'vend1',
        newStatus: 'suspended',
        reason: 'Policy review audit',
    }, adminToken);
    assert.equal(susp.status, 200);
    assert.equal((await db.ref('vendors/vend1/suspensionReason').once('value')).val(), 'Policy review audit');

    const reapp = await callCallable('adminSetVendorStatus', { vendorUid: 'vend1', newStatus: 'approved' }, adminToken);
    assert.equal(reapp.status, 200);
    assert.equal((await db.ref('vendors/vend1/suspensionReason').once('value')).exists(), false);

    // Permanently failed operation refuses retry
    await db.ref('admin_operations/op_perm_fail').set({
        operationId: 'op_perm_fail',
        type: 'user_delete',
        targetUid: 'custB',
        authDeleted: false,
        status: 'failed',
        lastError: 'Auth deletion failed',
    });
    const permRetry = await callCallable('adminRetryOperation', { operationId: 'op_perm_fail' }, adminToken);
    assert.notEqual(permRetry.status, 200);

    // Concurrent retry lock test: retryInProgress=true blocks overlapping retry
    await db.ref('admin_operations/op_busy_retry').set({
        operationId: 'op_busy_retry',
        type: 'vendor_status',
        targetUid: 'vend1',
        status: 'partial_claims_pending',
        retryInProgress: true,
        retryStartedAtMs: Date.now(),
    });
    const busyRetry = await callCallable('adminRetryOperation', { operationId: 'op_busy_retry' }, adminToken);
    assert.notEqual(busyRetry.status, 200);
});

test('Vendor Phase 1: atomic onboarding, rejected reapplication, and store profile propagation', async () => {
    const adminToken = await createAuthUserAndToken('admin1', 'adm@test.com', { admin: true, role: 'admin' });
    const onboardToken = await createAuthUserAndToken('newVend1', 'nv1@test.com', {});

    // Atomic vendor onboarding always starts pending
    const onb = await callCallable('completeUserOnboarding', {
        role: 'vendor',
        name: 'New Vendor',
        email: 'nv1@test.com',
        storeName: 'GreenWind Co',
        phone: '+15550101',
        category: 'Wind Power',
        businessAddress: 'Austin, TX',
        description: 'Certified residential micro-wind hardware provider.',
    }, onboardToken);
    assert.equal(onb.status, 200);
    assert.equal(onb.body.result.role, 'vendor');
    assert.equal(onb.body.result.vendorStatus, 'pending');
    assert.equal((await db.ref('users/newVend1/role').once('value')).val(), 'vendor');
    assert.equal((await db.ref('vendors/newVend1/approvalStatus').once('value')).val(), 'pending');

    // Idempotent retry cannot duplicate or change role
    const roleMismatch = await callCallable('completeUserOnboarding', { role: 'customer', name: 'New Vendor' }, onboardToken);
    assert.notEqual(roleMismatch.status, 200);

    // Admin rejects vendor -> vendor updates & reapplies -> returns to pending (never approved)
    await callCallable('adminSetVendorStatus', { vendorUid: 'newVend1', newStatus: 'rejected', reason: 'Add more specs' }, adminToken);
    assert.equal((await db.ref('vendors/newVend1/approvalStatus').once('value')).val(), 'rejected');

    const reapply = await callCallable('vendorResubmitApplication', {
        storeName: 'GreenWind Pro',
        phone: '+15550102',
        category: 'Wind Power',
        description: 'Updated certified residential wind hardware with ISO-14001 docs.',
    }, onboardToken);
    assert.equal(reapply.status, 200);
    assert.equal(reapply.body.result.vendorStatus, 'pending');
    assert.equal((await db.ref('vendors/newVend1/lastRejectionReason').once('value')).val(), 'Add more specs');

    // Approved vendor storeName change propagates atomically to products & public_products
    const vend1Token = await createAuthUserAndToken('vend1', 'v1@test.com', { role: 'vendor', vendorStatus: 'approved' });
    const storeUpd = await callCallable('vendorUpdateStoreProfile', {
        storeName: 'SolarCraft Renamed',
        phone: '+15559999',
        category: 'Solar Energy',
        businessAddress: 'Denver, CO',
        description: 'Clean solar innovation store.',
    }, vend1Token);
    assert.equal(storeUpd.status, 200);
    assert.equal((await db.ref('vendors/vend1/storeName').once('value')).val(), 'SolarCraft Renamed');
    assert.equal((await db.ref('products/pMulti/vendorName').once('value')).val(), 'SolarCraft Renamed');
    assert.equal((await db.ref('public_products/pMulti/vendorName').once('value')).val(), 'SolarCraft Renamed');
});

test('Vendor Phase 1: vendorUpdateOrderStatus enforces ownership, unpaid shipping guard, cancellation reconciliation, and blocks late payment', async () => {
    const custToken = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });
    const vend1Token = await createAuthUserAndToken('vend1', 'v1@test.com', { role: 'vendor', vendorStatus: 'approved' });
    const vend2Token = await createAuthUserAndToken('vend2', 'v2@test.com', { role: 'vendor', vendorStatus: 'pending' });

    // Checkout creates unpaid pending order reserving 2 units of pMulti (stock=10 -> public=8)
    const chk = await callCallable('processCheckout', {
        idempotencyKey: 'idem_vend_ord_01',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [{ productId: 'pMulti', quantity: 2 }],
    }, custToken);
    assert.equal(chk.status, 200);
    const groupId = chk.body.result.groupId;
    const orderId = chk.body.result.orderIds[0];

    // Unapproved or unrelated vendor cannot update order
    const unauthUpd = await callCallable('vendorUpdateOrderStatus', { orderId, nextStatus: 'Cancelled' }, vend2Token);
    assert.notEqual(unauthUpd.status, 200);

    // Unpaid non-manual order CANNOT be shipped or fulfilled
    const shipUnpaid = await callCallable('vendorUpdateOrderStatus', { orderId, nextStatus: 'Shipped' }, vend1Token);
    assert.notEqual(shipUnpaid.status, 200);

    // Vendor cancels unpaid order -> releases reservation without inflating base stock
    const vendCancelUnpaid = await callCallable('vendorUpdateOrderStatus', { orderId, nextStatus: 'Cancelled' }, vend1Token);
    assert.equal(vendCancelUnpaid.status, 200);
    assert.equal(vendCancelUnpaid.body.result.reservationsReleasedCount, 1);
    assert.equal(vendCancelUnpaid.body.result.inventoryRestoredCount, 0);
    assert.equal((await db.ref('products/pMulti/stock').once('value')).val(), 10);
    assert.equal((await db.ref('public_products/pMulti/stock').once('value')).val(), 10);

    // Customer CANNOT complete verifyCheckoutPayment after vendor cancelled the order
    const latePay = await callCallable('verifyCheckoutPayment', { groupId, simulateOutcome: 'success' }, custToken);
    assert.notEqual(latePay.status, 200);
    assert.equal((await db.ref('products/pMulti/stock').once('value')).val(), 10);

    // Now test paid checkout + vendor fulfillment & paid cancellation
    const chk2 = await callCallable('processCheckout', {
        idempotencyKey: 'idem_vend_ord_02',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [{ productId: 'pMulti', quantity: 3 }],
    }, custToken);
    const pay2 = await callCallable('verifyCheckoutPayment', { groupId: chk2.body.result.groupId, simulateOutcome: 'success' }, custToken);
    assert.equal(pay2.status, 200);
    const paidOrderId = chk2.body.result.orderIds[0];
    assert.equal((await db.ref('products/pMulti/stock').once('value')).val(), 7);

    // Paid order CAN be marked Shipped, and concurrent vendor cancellation restores stock exactly once
    const shipPaid = await callCallable('vendorUpdateOrderStatus', { orderId: paidOrderId, nextStatus: 'Shipped' }, vend1Token);
    assert.equal(shipPaid.status, 200);

    const [vc1, vc2] = await Promise.all([
        callCallable('vendorUpdateOrderStatus', { orderId: paidOrderId, nextStatus: 'Cancelled' }, vend1Token),
        callCallable('vendorUpdateOrderStatus', { orderId: paidOrderId, nextStatus: 'Cancelled' }, vend1Token),
    ]);
    assert.equal(vc1.status, 200);
    assert.equal(vc2.status, 200);
    assert.equal((vc1.body.result.inventoryRestoredCount || 0) + (vc2.body.result.inventoryRestoredCount || 0), 1);
    assert.equal((await db.ref('products/pMulti/stock').once('value')).val(), 10);
    assert.equal((await db.ref(`orders/${paidOrderId}/refundStatus`).once('value')).val(), 'pending_manual_refund');
});

test('Vendor Phase 1: product stock guard, moderation policy, deletion with restoredOrders, manual orders, and expired reservation cleanup', async () => {
    const adminToken = await createAuthUserAndToken('admin1', 'adm@test.com', { admin: true, role: 'admin' });
    const custToken = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });
    const vend1Token = await createAuthUserAndToken('vend1', 'v1@test.com', { role: 'vendor', vendorStatus: 'approved' });

    // Reserve 2 units of pMulti -> cannot lower stock below 2, and cannot delete while reservation active
    const chk = await callCallable('processCheckout', {
        idempotencyKey: 'idem_prod_sec_01',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [{ productId: 'pMulti', quantity: 2 }],
    }, custToken);
    assert.equal(chk.status, 200);

    const lowStockEdit = await callCallable('vendorUpsertProduct', {
        productId: 'pMulti',
        productName: 'Eco Cable',
        category: 'Environmental',
        price: 25,
        stock: 1,
    }, vend1Token);
    assert.notEqual(lowStockEdit.status, 200);

    const delBlocked = await callCallable('vendorDeleteProduct', { productId: 'pMulti' }, vend1Token);
    assert.notEqual(delBlocked.status, 200);

    // Stock-only edit keeps approved & updates public stock cleanly (6 - 2 reserved = 4)
    const stockEdit = await callCallable('vendorUpsertProduct', {
        productId: 'pMulti',
        productName: 'Eco Cable',
        category: 'Environmental',
        price: 25,
        stock: 6,
    }, vend1Token);
    assert.equal(stockEdit.status, 200);
    assert.equal(stockEdit.body.result.status, 'approved');
    assert.equal((await db.ref('public_products/pMulti/stock').once('value')).val(), 4);

    // Content edit on approved product moves back to pending and unpublishes public_products
    const contentEdit = await callCallable('vendorUpsertProduct', {
        productId: 'pMulti',
        productName: 'Eco Cable Pro v2',
        category: 'Solar Energy',
        price: 39,
        stock: 6,
    }, vend1Token);
    assert.equal(contentEdit.status, 200);
    assert.equal(contentEdit.body.result.status, 'pending');
    assert.equal((await db.ref('public_products/pMulti').once('value')).exists(), false);

    // Expired reservation cleanup releases ONLY expired reservations and recalculates public stock
    await callCallable('adminSetProductStatus', { productId: 'pMulti', newStatus: 'approved' }, adminToken);
    const nowMs = Date.now();
    await db.ref('products/pMulti/reservations/expired_res_01').set({
        reservationId: 'expired_res_01',
        uid: 'custB',
        idempotencyKey: 'expired_idem_01',
        quantity: 1,
        status: 'reserved',
        expiresAt: nowMs - 60000,
    });
    const cleanRes = await callCallable('adminCleanupExpiredReservations', {}, adminToken);
    assert.equal(cleanRes.status, 200);
    assert.equal(cleanRes.body.result.releasedCount, 1);
    assert.equal((await db.ref('products/pMulti/reservations/expired_res_01').once('value')).exists(), false);
    // Valid reservation (2 units) must STILL exist and base stock remains 6 (public=4)
    assert.equal(Object.keys((await db.ref('products/pMulti/reservations').once('value')).val() || {}).length, 1);
    assert.equal((await db.ref('products/pMulti/stock').once('value')).val(), 6);
    assert.equal((await db.ref('public_products/pMulti/stock').once('value')).val(), 4);

    // Manual order: rejects pending & out-of-stock products, enforces idempotency on approved product
    const pendProd = await callCallable('vendorUpsertProduct', {
        productName: 'Pending Manual Test',
        category: 'Solar Energy',
        price: 50,
        stock: 5,
    }, vend1Token);
    const manualPend = await callCallable('vendorCreateManualOrder', {
        customerName: 'Walk-in Buyer',
        productId: pendProd.body.result.productId,
        quantity: 1,
    }, vend1Token);
    assert.notEqual(manualPend.status, 200);

    const manual1 = await callCallable('vendorCreateManualOrder', {
        customerName: 'Walk-in Buyer',
        productId: 'pMulti',
        quantity: 1,
        idempotencyKey: 'manual_idem_01',
    }, vend1Token);
    const manualDup = await callCallable('vendorCreateManualOrder', {
        customerName: 'Walk-in Buyer',
        productId: 'pMulti',
        quantity: 1,
        idempotencyKey: 'manual_idem_01',
    }, vend1Token);
    assert.equal(manual1.status, 200);
    assert.equal(manualDup.status, 200);
    assert.equal(manualDup.body.result.alreadyProcessed, true);
    assert.equal((await db.ref('products/pMulti/stock').once('value')).val(), 5);

    // Product with restoredOrders marker (without active reservations) can be safely archived/deleted via vendorDeleteProduct
    await db.ref('products/pEmpty/restoredOrders/histOrdX').set({ quantity: 1, restoredAt: new Date().toISOString() });
    const delWithRestored = await callCallable('vendorDeleteProduct', { productId: 'pEmpty' }, vend1Token);
    assert.equal(delWithRestored.status, 200);
    assert.equal(delWithRestored.body.result.archived, true);
    assert.equal((await db.ref('public_products/pEmpty').once('value')).exists(), false);
    assert.equal((await db.ref('products/pEmpty/restoredOrders/histOrdX').once('value')).exists(), true);
});

test('Pending payment verification: fails cleanly if expired reservation stock was sold, and prevents duplicate orders on retry', async () => {
    const tokenA = await createAuthUserAndToken('custA', 'ca@test.com', { role: 'customer' });
    const tokenB = await createAuthUserAndToken('custB', 'cb@test.com', { role: 'customer' });
    const adminToken = await createAuthUserAndToken('admin1', 'adm@test.com', { admin: true, role: 'admin' });

    // Customer A checks out the last unit of pSingle + 1 unit of pMulti -> pending payment
    const chkA = await callCallable('processCheckout', {
        idempotencyKey: 'idem_exp_pay_01',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [
            { productId: 'pSingle', quantity: 1 },
            { productId: 'pMulti', quantity: 1 },
        ],
    }, tokenA);
    assert.equal(chkA.status, 200);
    const groupA = chkA.body.result.groupId;

    // Retrying processCheckout with the same idempotencyKey returns existing pending group without creating duplicates
    const chkARetry = await callCallable('processCheckout', {
        idempotencyKey: 'idem_exp_pay_01',
        customerName: 'Cust A',
        shippingAddress: '101 Green St',
        items: [
            { productId: 'pSingle', quantity: 1 },
            { productId: 'pMulti', quantity: 1 },
        ],
    }, tokenA);
    assert.equal(chkARetry.status, 200);
    assert.equal(chkARetry.body.result.alreadyProcessed, true);
    assert.equal(chkARetry.body.result.groupId, groupA);

    // Simulate Cust A's reservation expiring, cleanup freeing it, and Cust B buying pSingle before Cust A confirms payment
    const nowPast = Date.now() - 120000;
    const resKeyA = 'idem_exp_pay_01_pSingle';
    await db.ref(`products/pSingle/reservations/${resKeyA}/expiresAt`).set(nowPast);
    await db.ref(`products/pMulti/reservations/idem_exp_pay_01_pMulti/expiresAt`).set(nowPast);
    const clean = await callCallable('adminCleanupExpiredReservations', {}, adminToken);
    assert.equal(clean.status, 200);
    assert.equal(clean.body.result.releasedCount, 2);

    const chkB = await callCallable('processCheckout', {
        idempotencyKey: 'idem_custB_snag_01',
        customerName: 'Cust B',
        shippingAddress: '202 Leaf Ave',
        items: [{ productId: 'pSingle', quantity: 1 }],
    }, tokenB);
    assert.equal(chkB.status, 200);
    const payB = await callCallable('verifyCheckoutPayment', { groupId: chkB.body.result.groupId, simulateOutcome: 'success' }, tokenB);
    assert.equal(payB.status, 200);
    assert.equal((await db.ref('products/pSingle/stock').once('value')).val(), 0);

    // Cust A now attempts to pay -> MUST fail precondition & roll back pMulti stock (not mark paid on 0 stock!)
    const payA = await callCallable('verifyCheckoutPayment', { groupId: groupA, simulateOutcome: 'success' }, tokenA);
    assert.notEqual(payA.status, 200);
    assert.equal((await db.ref('products/pSingle/stock').once('value')).val(), 0);
    assert.equal((await db.ref('products/pMulti/stock').once('value')).val(), 10);
    assert.equal((await db.ref(`order_groups/${groupA}/paymentStatus`).once('value')).val(), 'pending');
});
