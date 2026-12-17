import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    initializeTestEnvironment,
    assertFails,
    assertSucceeds,
} from '@firebase/rules-unit-testing';
import {
    ref,
    get,
    set,
    update,
    remove,
    query,
    orderByChild,
    equalTo,
} from 'firebase/database';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const PROJECT_ID = 'test-21190';
const DB_URL = 'http://127.0.0.1:9000?ns=test-21190-default-rtdb';

let testEnv;

test.before(async () => {
    const rules = fs.readFileSync(path.join(rootDir, 'database.rules.json'), 'utf8');
    testEnv = await initializeTestEnvironment({
        projectId: PROJECT_ID,
        database: {
            host: '127.0.0.1',
            port: 9000,
            rules,
        },
    });
});

test.after(async () => {
    if (testEnv) await testEnv.cleanup();
});

test.beforeEach(async () => {
    await testEnv.clearDatabase();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.database(DB_URL);
        await set(ref(db, '/'), {
            users: {
                custA: { uid: 'custA', email: 'a@test.com', name: 'Customer A', role: 'customer', accountStatus: 'active' },
                custB: { uid: 'custB', email: 'b@test.com', name: 'Customer B', role: 'customer', accountStatus: 'active' },
                vendApproved: { uid: 'vendApproved', email: 'va@test.com', name: 'Vendor A', role: 'vendor', accountStatus: 'active' },
                vendPending: { uid: 'vendPending', email: 'vp@test.com', name: 'Vendor P', role: 'vendor', accountStatus: 'active' },
                admin1: { uid: 'admin1', email: 'admin@test.com', name: 'Admin', role: 'admin', accountStatus: 'active' },
            },
            vendors: {
                vendApproved: { vendorId: 'vendApproved', ownerUid: 'vendApproved', storeName: 'Solar A', approvalStatus: 'approved' },
                vendPending: { vendorId: 'vendPending', ownerUid: 'vendPending', storeName: 'Solar P', approvalStatus: 'pending' },
            },
            products: {
                prodApproved: { productName: 'Solar Panel', price: 100, stock: 5, status: 'approved', userId: 'vendApproved' },
                prodPending: { productName: 'Unverified Cell', price: 50, stock: 3, status: 'pending', userId: 'vendPending' },
            },
            public_products: {
                prodApproved: { id: 'prodApproved', productName: 'Solar Panel', price: 100, stock: 5, status: 'approved', userId: 'vendApproved' },
            },
            carts: {
                custA: { prodApproved: { id: 'prodApproved', quantity: 2 } },
            },
            wishlists: {
                custA: { prodApproved: { productId: 'prodApproved', addedAt: '2026-01-01' } },
            },
            orders: {
                ord1: {
                    orderId: 'ord1',
                    customerId: 'custA',
                    vendorId: 'vendApproved',
                    amount: 100,
                    total: 100,
                    paymentStatus: 'paid',
                    orderStatus: 'Pending',
                    status: 'Pending',
                },
            },
            settings: {
                commission: 5,
                dashboardLogo: 'https://example.com/logo.png',
            },
            about: {
                story: 'TerraMart mission',
            },
            admin_profile: {
                email: 'admin@test.com',
            },
        });
    });
});

test('Users cannot escalate their own role or read other users profiles', async () => {
    const custACtx = testEnv.authenticatedContext('custA', { role: 'customer' });
    const dbA = custACtx.database(DB_URL);

    // Cannot list all users
    await assertFails(get(ref(dbA, 'users')));
    // Cannot read custB
    await assertFails(get(ref(dbA, 'users/custB')));
    // Can read own profile
    await assertSucceeds(get(ref(dbA, 'users/custA')));
    // Can update safe profile field (name)
    await assertSucceeds(update(ref(dbA, 'users/custA'), { name: 'Customer A Updated' }));
    // Cannot self-escalate role to admin
    await assertFails(update(ref(dbA, 'users/custA'), { role: 'admin' }));
    // Cannot create new user directly as admin
    const newCtx = testEnv.authenticatedContext('newHacker');
    await assertFails(set(ref(newCtx.database(DB_URL), 'users/newHacker'), {
        uid: 'newHacker',
        email: 'h@test.com',
        role: 'admin',
        accountStatus: 'active',
    }));
});

test('Vendors cannot self-approve, and pending vendors cannot create products', async () => {
    const vendPendDb = testEnv.authenticatedContext('vendPending', { role: 'vendor' }).database(DB_URL);
    const vendAppDb = testEnv.authenticatedContext('vendApproved', { role: 'vendor', vendorStatus: 'approved' }).database(DB_URL);

    // Pending vendor cannot approve themselves
    await assertFails(update(ref(vendPendDb, 'vendors/vendPending'), { approvalStatus: 'approved' }));
    // Pending vendor cannot create product
    await assertFails(set(ref(vendPendDb, 'products/newProdP'), {
        productName: 'Sneaky Item',
        price: 10,
        stock: 5,
        status: 'pending',
        userId: 'vendPending',
    }));

    // Approved vendor CAN create pending product under own UID
    await assertSucceeds(set(ref(vendAppDb, 'products/newProdA'), {
        productName: 'Approved Vendor New Item',
        price: 80,
        stock: 10,
        status: 'pending',
        userId: 'vendApproved',
    }));
    // Approved vendor CANNOT create directly as approved
    await assertFails(set(ref(vendAppDb, 'products/newProdA2'), {
        productName: 'Self-Approved Item',
        price: 80,
        stock: 10,
        status: 'approved',
        userId: 'vendApproved',
    }));
    // Approved vendor CANNOT modify another vendor's product
    await assertFails(update(ref(vendAppDb, 'products/prodPending'), { price: 1 }));
});

test('Pending products are never exposed to unauthenticated or customer unrestricted reads', async () => {
    const unauthDb = testEnv.unauthenticatedContext().database(DB_URL);
    const custADb = testEnv.authenticatedContext('custA', { role: 'customer' }).database(DB_URL);

    // Public products node is readable
    await assertSucceeds(get(ref(unauthDb, 'public_products')));
    // Unrestricted /products read is DENIED
    await assertFails(get(ref(unauthDb, 'products')));
    await assertFails(get(ref(custADb, 'products')));
    // Direct read of pending product is DENIED
    await assertFails(get(ref(custADb, 'products/prodPending')));
    // Vendor can only query their own products
    const vendAppDb = testEnv.authenticatedContext('vendApproved').database(DB_URL);
    await assertSucceeds(get(query(ref(vendAppDb, 'products'), orderByChild('userId'), equalTo('vendApproved'))));
    await assertFails(get(query(ref(vendAppDb, 'products'), orderByChild('userId'), equalTo('vendPending'))));
});

test('Carts and wishlists are strictly isolated per UID', async () => {
    const custBDb = testEnv.authenticatedContext('custB').database(DB_URL);

    await assertFails(get(ref(custBDb, 'carts/custA')));
    await assertFails(set(ref(custBDb, 'carts/custA/hack'), { quantity: 1 }));
    await assertFails(get(ref(custBDb, 'wishlists/custA')));
    await assertFails(remove(ref(custBDb, 'wishlists/custA')));

    await assertSucceeds(set(ref(custBDb, 'carts/custB/prodApproved'), { id: 'prodApproved', quantity: 1 }));
    await assertSucceeds(set(ref(custBDb, 'wishlists/custB/prodApproved'), { productId: 'prodApproved' }));
});

test('Orders block direct client creation, cross-user reads, and price/payment tampering', async () => {
    const custADb = testEnv.authenticatedContext('custA').database(DB_URL);
    const custBDb = testEnv.authenticatedContext('custB').database(DB_URL);
    const vendAppDb = testEnv.authenticatedContext('vendApproved').database(DB_URL);

    // Unconstrained orders read blocked
    await assertFails(get(ref(custADb, 'orders')));
    // Customer B cannot read Customer A's order
    await assertFails(get(ref(custBDb, 'orders/ord1')));
    await assertFails(get(query(ref(custBDb, 'orders'), orderByChild('customerId'), equalTo('custA'))));
    // Customer A can query their own orders
    await assertSucceeds(get(query(ref(custADb, 'orders'), orderByChild('customerId'), equalTo('custA'))));
    // Customer cannot directly create fake paid order
    await assertFails(set(ref(custADb, 'orders/fakeOrd'), {
        customerId: 'custA',
        vendorId: 'vendApproved',
        amount: 0.01,
        paymentStatus: 'paid',
    }));

    // Vendor cannot tamper with order amount, paymentStatus, or bypass vendorUpdateOrderStatus via direct RTDB write
    await assertFails(update(ref(vendAppDb, 'orders/ord1'), { amount: 9999 }));
    await assertFails(update(ref(vendAppDb, 'orders/ord1'), { paymentStatus: 'refunded' }));
    await assertFails(update(ref(vendAppDb, 'orders/ord1'), {
        orderStatus: 'Shipped',
        status: 'Shipped',
        updatedAt: '2026-12-01T00:00:00Z',
    }));
    await assertFails(update(ref(vendAppDb, 'orders/ord1'), {
        orderStatus: 'Cancelled',
        status: 'Cancelled',
    }));

    // Approved vendor cannot overwrite existing product stock or delete existing product directly in RTDB
    await assertFails(update(ref(vendAppDb, 'products/prodApproved'), { stock: 999 }));
    await assertFails(remove(ref(vendAppDb, 'products/prodApproved')));
});

test('Server-only nodes and admin root nodes block unauthorized access', async () => {
    const custADb = testEnv.authenticatedContext('custA').database(DB_URL);
    const adminDb = testEnv.authenticatedContext('admin1', { admin: true, role: 'admin' }).database(DB_URL);

    await assertFails(get(ref(custADb, 'checkout_sessions')));
    await assertFails(get(ref(custADb, 'admin_operations')));
    await assertFails(get(ref(custADb, 'admin_profile')));
    await assertFails(get(ref(custADb, 'settings')));
    await assertFails(set(ref(custADb, 'about/story'), 'Hacked'));

    await assertSucceeds(get(ref(custADb, 'about')));
    await assertSucceeds(get(ref(custADb, 'settings/dashboardLogo')));
    await assertSucceeds(get(ref(adminDb, 'admin_profile')));
    await assertSucceeds(get(ref(adminDb, 'settings')));
});

test('Suspended customers are blocked from writing carts, wishlists, and reviews at RTDB rules layer', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.database(DB_URL);
        await update(ref(db, 'users/custA'), { accountStatus: 'suspended' });
    });

    const custADb = testEnv.authenticatedContext('custA', { role: 'customer', accountStatus: 'suspended' }).database(DB_URL);
    await assertFails(set(ref(custADb, 'carts/custA/prodApproved'), { id: 'prodApproved', quantity: 1 }));
    await assertFails(set(ref(custADb, 'wishlists/custA/prodApproved'), { productId: 'prodApproved' }));
    await assertFails(set(ref(custADb, 'reviews/prodApproved/rev1'), { userId: 'custA', rating: 5, comment: 'Test' }));
});

test('Admin can reply to both nested and legacy flat reviews while customers cannot forge adminResponse', async () => {
    const custADb = testEnv.authenticatedContext('custA', { role: 'customer' }).database(DB_URL);
    const adminDb = testEnv.authenticatedContext('admin1', { admin: true, role: 'admin' }).database(DB_URL);

    await assertSucceeds(set(ref(custADb, 'reviews/prodApproved/revNested'), {
        userId: 'custA',
        rating: 4,
        comment: 'Great eco gear',
    }));
    await assertFails(set(ref(custADb, 'reviews/prodApproved/revSpoof'), {
        userId: 'custA',
        rating: 5,
        comment: 'Spoofed reply',
        adminResponse: 'Fake admin',
    }));

    await assertSucceeds(update(ref(adminDb, 'reviews/prodApproved/revNested'), {
        adminResponse: 'Thanks for your feedback!',
        adminResponded: true,
    }));
    await assertSucceeds(update(ref(adminDb, 'reviews/legacyFlat1'), {
        adminResponse: 'Updated flat reply',
        adminResponded: true,
    }));
});

test('Non-admin users cannot tamper with product restoredOrders reconciliation log', async () => {
    const vendAppDb = testEnv.authenticatedContext('vendApproved', { role: 'vendor', vendorStatus: 'approved' }).database(DB_URL);
    await assertFails(set(ref(vendAppDb, 'products/prodApproved/restoredOrders/ord1'), { quantity: 100 }));
});

test('Vendor fallback onboarding writes /users/{uid} then pending /vendors/{uid} strictly under rules without self-approval', async () => {
    const googleVendDb = testEnv.authenticatedContext('googleVendNew', { email: 'steve@gmail.com' }).database(DB_URL);

    // Cannot create /vendors/{uid} as approved directly
    await assertSucceeds(set(ref(googleVendDb, 'users/googleVendNew'), {
        uid: 'googleVendNew',
        email: 'steve@gmail.com',
        name: 'Prakhar',
        phone: '9120385678',
        role: 'vendor',
        accountStatus: 'active',
        createdAt: '2026-12-17T00:00:00.000Z',
        updatedAt: '2026-12-17T00:00:00.000Z',
        photoURL: '',
    }));

    await assertFails(set(ref(googleVendDb, 'vendors/googleVendNew'), {
        vendorId: 'googleVendNew',
        ownerUid: 'googleVendNew',
        storeName: 'T&M',
        approvalStatus: 'approved',
    }));

    await assertSucceeds(set(ref(googleVendDb, 'vendors/googleVendNew'), {
        vendorId: 'googleVendNew',
        ownerUid: 'googleVendNew',
        ownerName: 'Prakhar',
        email: 'steve@gmail.com',
        storeName: 'T&M',
        description: 'this is a solar energy store.',
        category: 'Solar Energy',
        phone: '9120385678',
        businessAddress: 'Delhi',
        approvalStatus: 'pending',
        statusUpdatedAt: '2026-12-17T00:00:00.000Z',
        createdAt: '2026-12-17T00:00:00.000Z',
    }));

    // Cannot switch role to customer after user record exists
    await assertFails(update(ref(googleVendDb, 'users/googleVendNew'), { role: 'customer' }));
});

test('Admin RTDB fallback approves/suspends/reactivates vendor and approved vendor can add pending products & edit store metadata', async () => {
    const adminDb = testEnv.authenticatedContext('admin1', { admin: true, role: 'admin' }).database(DB_URL);
    const vendPendDb = testEnv.authenticatedContext('vendPending', { role: 'vendor' }).database(DB_URL);

    // Admin approves pending vendor in RTDB
    await assertSucceeds(update(ref(adminDb, '/'), {
        'vendors/vendPending/approvalStatus': 'approved',
        'vendors/vendPending/approvedBy': 'admin1',
        'users/vendPending/accountStatus': 'active',
    }));

    // Newly approved vendor can immediately add a pending product (cannot self-approve status: 'approved')
    await assertFails(set(ref(vendPendDb, 'products/badSelfApp'), {
        productName: 'Self Approved',
        price: 25,
        stock: 3,
        status: 'approved',
        userId: 'vendPending',
    }));
    await assertSucceeds(set(ref(vendPendDb, 'products/newValidProd'), {
        productName: 'Clean Inverter',
        price: 120,
        stock: 4,
        status: 'pending',
        userId: 'vendPending',
    }));

    // Approved vendor can update store profile metadata without altering approvalStatus
    await assertSucceeds(update(ref(vendPendDb, 'vendors/vendPending'), {
        storeName: 'Solar P Pro',
        phone: '9998887777',
    }));
    await assertFails(update(ref(vendPendDb, 'vendors/vendPending'), {
        approvalStatus: 'rejected',
    }));

    // Admin suspends vendor -> vendor loses ability to add new products
    await assertSucceeds(update(ref(adminDb, '/'), {
        'vendors/vendPending/approvalStatus': 'suspended',
        'users/vendPending/accountStatus': 'suspended',
    }));
    await assertFails(set(ref(vendPendDb, 'products/afterSusp'), {
        productName: 'Sneak Product',
        price: 10,
        stock: 1,
        status: 'pending',
        userId: 'vendPending',
    }));

    // Admin reactivates vendor -> vendor regains ability to add pending product
    await assertSucceeds(update(ref(adminDb, '/'), {
        'vendors/vendPending/approvalStatus': 'approved',
        'vendors/vendPending/suspensionReason': null,
        'vendors/vendPending/suspendedAt': null,
        'vendors/vendPending/suspendedBy': null,
        'users/vendPending/accountStatus': 'active',
    }));
    await assertSucceeds(set(ref(vendPendDb, 'products/afterReactivate'), {
        productName: 'Reactivated Charger',
        price: 55,
        stock: 6,
        status: 'pending',
        userId: 'vendPending',
    }));
});
