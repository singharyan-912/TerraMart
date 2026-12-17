import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
    resolveHomePathForUser,
    resolveEffectiveAuthState,
    normalizeWishlistIds,
    filterPublicProducts,
    mapAuthErrorMessage,
    shouldUseOnboardingFallback,
} from '../React-app/src/utils/accessControl.js';
import {
    isCallableEndpointUnavailable,
    clearCallableAvailabilityCache,
    formatCallableFailureMessage,
} from '../React-app/src/utils/callableAvailability.js';
import {
    normalizeReviewsTree,
    buildVendorInitializationPayload,
    getAllowedOrderTransitions,
    isTerminalOrderStatus,
    computeAvailableStock,
    buildPublicProductPayload,
    isFunctionUnavailableError,
    isOperationRetryEligible,
    parseEntityTimestamp,
    paginateItems,
    filterAndSortUsers,
    filterAndSortProducts,
    filterAndSortOrders,
    filterAndSortReviews,
    validateDashboardLogoUrl,
} from '../React-app/src/utils/adminHelpers.js';
import {
    computeVendorAnalytics,
    filterVendorOrders,
    filterVendorProducts,
    normalizeAndScopeVendorReviews,
    validateProductImageUrl,
} from '../React-app/src/utils/vendorHelpers.js';
import {
    LOCAL_FALLBACK_IMAGE,
    formatShopCurrency,
    isApprovedPublicProduct,
    getProductAvailableStock,
    isWishlistProductPurchasable,
    reconcileWishlistEntries,
    reconcileCartItemWithLiveCatalog,
    validateCartBeforeCheckout,
} from '../React-app/src/utils/shopHelpers.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const { analyzeAndBuildMigration } = require('../scripts/backup_and_migrate_rtdb.cjs');

test('resolveHomePathForUser routes all roles and vendor states accurately', () => {
    assert.equal(resolveHomePathForUser('customer', null, 'active'), '/customer');
    assert.equal(resolveHomePathForUser('customer', null, 'suspended'), '/account-suspended');
    assert.equal(resolveHomePathForUser('vendor', 'pending', 'active'), '/vendor/pending');
    assert.equal(resolveHomePathForUser('vendor', 'approved', 'active'), '/vendor/dashboard');
    assert.equal(resolveHomePathForUser('vendor', 'rejected', 'active'), '/vendor/rejected');
    assert.equal(resolveHomePathForUser('vendor', 'suspended', 'active'), '/vendor/suspended');
    assert.equal(resolveHomePathForUser('vendor', 'approved', 'suspended'), '/vendor/suspended');
    assert.equal(resolveHomePathForUser('admin', null, 'active'), '/admin/dashboard');
    assert.equal(resolveHomePathForUser(null, null, 'active'), '/complete-profile');
});

test('normalizeWishlistIds handles arrays, keyed maps, and empty values safely', () => {
    assert.deepEqual(normalizeWishlistIds(null), []);
    assert.deepEqual(normalizeWishlistIds(['p1', 'p2', 'p1']), ['p1', 'p2']);
    assert.deepEqual(
        normalizeWishlistIds({
            '-Oc1': { productName: 'Item 1' },
            '-Oc2': { productId: '-Oc2', addedAt: '2026-01-01' },
        }),
        ['-Oc1', '-Oc2']
    );
});

test('filterPublicProducts strictly excludes pending and rejected listings', () => {
    const filtered = filterPublicProducts({
        p1: { productName: 'Approved Solar', status: 'approved' },
        p2: { productName: 'Pending Battery', status: 'pending' },
        p3: { productName: 'Rejected Wind', status: 'rejected' },
    });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].id, 'p1');
});

test('database.rules.json is valid JSON and protects every critical root node', () => {
    const raw = fs.readFileSync(path.join(rootDir, 'database.rules.json'), 'utf8');
    const parsed = JSON.parse(raw);
    assert.ok(parsed.rules, 'rules root missing');
    assert.equal(parsed.rules['.read'], false);
    assert.equal(parsed.rules['.write'], false);
    for (const node of [
        'users',
        'vendors',
        'public_products',
        'products',
        'carts',
        'wishlists',
        'orders',
        'order_groups',
        'checkout_sessions',
        'admin_operations',
        'reviews',
        'settings',
        'about',
        'admin_profile',
    ]) {
        assert.ok(parsed.rules[node], `Missing security rules for root node: ${node}`);
    }
});

test('legacy migration flags plaintext passwords, never copies passwords, and never auto-approves legacy vendors or products', () => {
    const fixture = {
        users: {
            '-legacy1': { email: 'old@test.com', password: 'SecretPassword123!', role: 'vendor', status: 'inactive' },
        },
        vendors: {
            v1: { businessName: 'Old Store', email: 'v1@test.com' },
        },
        products: {
            p1: { productName: 'Legacy Approved', status: 'approved', userId: 'v1', price: 25, stock: 5 },
            p2: { productName: 'Legacy Missing Status', userId: 'v1', price: 15, stock: 3 },
        },
        orders: {
            o1: { customerName: 'Tester', status: 'Fulfilled', total: 25 },
        },
    };

    const { report, updates } = analyzeAndBuildMigration(fixture);

    assert.deepEqual(report.plaintextPasswordUsers, ['-legacy1']);
    assert.equal(updates['users/-legacy1/requiresPasswordReset'], true);
    assert.equal(updates['users/-legacy1/accountStatus'], 'suspended');

    // Verify no password string appears anywhere in planned updates or report
    const serialized = JSON.stringify({ report, updates });
    assert.equal(serialized.includes('SecretPassword123!'), false);

    // Legacy vendor lacking approvalStatus must default to 'pending', NOT 'approved'
    assert.equal(updates['vendors/v1/approvalStatus'], 'pending');
    // Legacy product lacking status must default to 'pending', NOT 'approved'
    assert.equal(updates['products/p2/status'], 'pending');
    // Product p1 under unapproved legacy vendor v1 must NOT be published to public_products
    assert.equal(updates['public_products/p1'], undefined);
    assert.equal(report.approvedProductsBlockedByUnapprovedVendor.length, 1);
});

test('normalizeReviewsTree handles nested, legacy flat, unrated, and timestamp variants without group false-positives', () => {
    const rawReviews = {
        // Nested product review group (with legacy group-level adminResponse that must NOT spawn a fake review)
        '-OcPb0VH0KK2OVVCcxtg': {
            '-OhsnOzR_xdtGQxSgSpV': {
                comment: 'Solid solar kit',
                date: '1 Jan 2026',
                productId: '-OcPb0VH0KK2OVVCcxtg',
                rating: 3,
                timestamp: 1767258300991,
                userName: 'Verified Buyer',
                adminResponse: 'Thank you!',
                adminResponded: true,
            },
            adminResponded: true,
            adminResponse: 'Group level legacy note',
        },
        // Nested review missing rating -> must NOT default to 5 stars
        '-OhdQ5gryfZ_01pYcXxK': {
            '-Oin4iJQ6hcVpNCZtnMk': {
                comment: 'Missing rating review',
                date: '12 Jan 2026',
                productId: '-OhdQ5gryfZ_01pYcXxK',
                userName: 'Alice',
            },
        },
        // Legacy flat review using ISO date
        '-Ocd1gCddZR-EVRIhypu': {
            comment: 'Great bamboo brush',
            date: '2025-10-28T04:19:22.636Z',
            productId: '-OcPJpAKx_WZoelSyD9V',
            rating: 4,
            userId: 'customer123',
            adminResponse: 'Thanks for feedback',
            adminResponded: true,
        },
    };

    const products = [
        { id: '-OcPb0VH0KK2OVVCcxtg', productName: 'Solar Kit Pro' },
        { id: '-OcPJpAKx_WZoelSyD9V', productName: 'Bamboo Brush' },
    ];

    const list = normalizeReviewsTree(rawReviews, products);
    assert.equal(list.length, 3, 'Must extract 2 nested + 1 flat review without emitting parent product groups');

    const nestedWithRating = list.find((r) => r.reviewId === '-OhsnOzR_xdtGQxSgSpV');
    assert.ok(nestedWithRating);
    assert.equal(nestedWithRating.rtdbPath, 'reviews/-OcPb0VH0KK2OVVCcxtg/-OhsnOzR_xdtGQxSgSpV');
    assert.equal(nestedWithRating.productName, 'Solar Kit Pro');
    assert.equal(nestedWithRating.rating, 3);
    assert.equal(nestedWithRating.adminResponse, 'Thank you!');
    assert.ok(nestedWithRating.displayDate.length > 0);

    const unrated = list.find((r) => r.reviewId === '-Oin4iJQ6hcVpNCZtnMk');
    assert.ok(unrated);
    assert.equal(unrated.rating, null, 'Missing rating must remain null, never default to 5');
    assert.equal(unrated.rtdbPath, 'reviews/-OhdQ5gryfZ_01pYcXxK/-Oin4iJQ6hcVpNCZtnMk');

    const flat = list.find((r) => r.reviewId === '-Ocd1gCddZR-EVRIhypu');
    assert.ok(flat);
    assert.equal(flat.rtdbPath, 'reviews/-Ocd1gCddZR-EVRIhypu');
    assert.equal(flat.productName, 'Bamboo Brush');
    assert.equal(flat.rating, 4);
    assert.ok(flat.displayDate.length > 0);
});

test('buildVendorInitializationPayload initializes pending vendor profile matching registration schema', () => {
    const payload = buildVendorInitializationPayload('u123', {
        name: 'Eco Owner',
        email: 'eco@test.com',
        phone: '555-0199',
        createdAt: '2026-01-01T00:00:00.000Z',
    }, '2026-02-01T00:00:00.000Z');

    assert.equal(payload.vendorId, 'u123');
    assert.equal(payload.ownerUid, 'u123');
    assert.equal(payload.ownerName, 'Eco Owner');
    assert.equal(payload.approvalStatus, 'pending');
    assert.equal(payload.statusUpdatedAt, '2026-02-01T00:00:00.000Z');
});

test('computeAvailableStock and buildPublicProductPayload account for active non-expired reservations', () => {
    const now = 1_700_000_000_000;
    const product = {
        productName: 'Solar Charger',
        price: 49.5,
        stock: 10,
        userId: 'vend1',
        reservations: {
            rActive1: { status: 'reserved', quantity: 3, expiresAt: now + 60_000 },
            rExpired: { status: 'reserved', quantity: 5, expiresAt: now - 10_000 },
            rOther: { status: 'consumed', quantity: 2, expiresAt: now + 60_000 },
        },
    };
    assert.equal(computeAvailableStock(product, now), 7);
    const pub = buildPublicProductPayload('p1', product, { storeName: 'SunTech' }, now);
    assert.equal(pub.stock, 7);
    assert.equal(pub.vendorName, 'SunTech');
    assert.equal(pub.status, 'approved');
});

test('Order state machine locks Fulfilled and Cancelled as terminal states', () => {
    assert.deepEqual(getAllowedOrderTransitions('Pending'), ['Pending', 'Shipped', 'Fulfilled', 'Cancelled']);
    assert.deepEqual(getAllowedOrderTransitions('Shipped'), ['Shipped', 'Fulfilled', 'Cancelled']);
    assert.deepEqual(getAllowedOrderTransitions('Fulfilled'), ['Fulfilled']);
    assert.deepEqual(getAllowedOrderTransitions('Cancelled'), ['Cancelled']);
    assert.equal(isTerminalOrderStatus('Fulfilled'), true);
    assert.equal(isTerminalOrderStatus('Cancelled'), true);
    assert.equal(isTerminalOrderStatus('Pending'), false);
});

test('isFunctionUnavailableError never treats functions/internal or permission errors as fallback triggers', () => {
    assert.equal(isFunctionUnavailableError({ code: 'functions/not-found' }), true);
    assert.equal(isFunctionUnavailableError({ code: 'functions/unimplemented' }), true);
    assert.equal(isFunctionUnavailableError({ code: 'functions/internal' }), false);
    assert.equal(isFunctionUnavailableError({ code: 'functions/permission-denied' }), false);
    assert.equal(isFunctionUnavailableError({ code: 'functions/failed-precondition' }), false);
});

test('isOperationRetryEligible allows partial recovery and excludes failed or completed ops', () => {
    assert.equal(isOperationRetryEligible({ type: 'vendor_status', status: 'partial_claims_pending' }), true);
    assert.equal(isOperationRetryEligible({ type: 'user_delete', status: 'partial_rtdb_pending', authDeleted: true }), true);
    assert.equal(isOperationRetryEligible({ type: 'user_delete', status: 'partial_rtdb_pending', authDeleted: false }), false);
    assert.equal(isOperationRetryEligible({ type: 'user_delete', status: 'failed' }), false);
    assert.equal(isOperationRetryEligible({ type: 'vendor_status', status: 'completed' }), false);
});

test('AdminDashboard.jsx does not use functions/internal fallback and resolves broken image & modal layering safely', () => {
    const adminSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'pages', 'AdminDashboard.jsx'), 'utf8');
    assert.equal(adminSrc.includes('functions/internal'), false);
    assert.equal(adminSrc.includes("style.display = 'none'"), false);
    assert.equal(adminSrc.includes('openReasonModal('), true);
});

test('filterAndSortUsers filters by search/role/status and sorts by date or name', () => {
    const users = [
        { id: 'u1', name: 'Zara Green', email: 'zara@eco.com', role: 'customer', accountStatus: 'active', createdAt: '2026-01-05T00:00:00Z' },
        { id: 'u2', name: 'Alice Solar', email: 'alice@sun.com', role: 'vendor', accountStatus: 'suspended', createdAt: '2026-02-01T00:00:00Z' },
        { id: 'u3', name: 'Bob Admin', email: 'bob@admin.com', role: 'admin', accountStatus: 'active', createdAt: '2026-01-20T00:00:00Z' },
    ];
    assert.deepEqual(filterAndSortUsers(users, { sortBy: 'newest' }).map((u) => u.id), ['u2', 'u3', 'u1']);
    assert.deepEqual(filterAndSortUsers(users, { sortBy: 'name_asc' }).map((u) => u.id), ['u2', 'u3', 'u1']);
    assert.deepEqual(filterAndSortUsers(users, { role: 'vendor', accountStatus: 'suspended' }).map((u) => u.id), ['u2']);
    assert.deepEqual(filterAndSortUsers(users, { search: 'u3' }).map((u) => u.id), ['u3']);
});

test('filterAndSortProducts filters by search/category/status/vendor and sorts by price, date, or available stock', () => {
    const now = Date.now();
    const products = [
        { id: 'p1', productName: 'Wind Micro', category: 'Wind Power', status: 'approved', userId: 'v1', price: 150, stock: 5, createdAt: '2026-01-10T00:00:00Z' },
        { id: 'p2', productName: 'Solar Cell', category: 'Solar Energy', status: 'pending', userId: 'v2', price: 80, stock: 10, reservations: { r1: { status: 'reserved', quantity: 7, expiresAt: now + 60000 } }, createdAt: '2026-02-10T00:00:00Z' },
    ];
    assert.deepEqual(filterAndSortProducts(products, { search: 'solar' }).map((p) => p.id), ['p2']);
    assert.deepEqual(filterAndSortProducts(products, { category: 'Wind Power', status: 'approved', vendorId: 'v1' }).map((p) => p.id), ['p1']);
    assert.deepEqual(filterAndSortProducts(products, { sortBy: 'price_asc' }).map((p) => p.id), ['p2', 'p1']);
    assert.deepEqual(filterAndSortProducts(products, { sortBy: 'stock_desc' }).map((p) => p.id), ['p1', 'p2']);
});

test('filterAndSortOrders and parseEntityTimestamp sort accurately across timestamp, createdAt, legacy date, and missing values', () => {
    const orders = [
        { id: 'o_key_first', customerName: 'Legacy User', date: '1 Jan 2025', amount: 120, orderStatus: 'Fulfilled', paymentStatus: 'paid' },
        { id: 'o_key_second', customerName: 'Missing Date', amount: 50, orderStatus: 'Pending', paymentStatus: 'pending' },
        { id: 'o_key_third', customerName: 'Recent Buyer', timestamp: 1768236180669, amount: 250, orderStatus: 'Shipped', paymentStatus: 'paid' },
    ];
    assert.equal(parseEntityTimestamp(orders[1]), 0);
    assert.deepEqual(filterAndSortOrders(orders, { sortBy: 'newest' }).map((o) => o.id), ['o_key_third', 'o_key_first', 'o_key_second']);
    assert.deepEqual(filterAndSortOrders(orders, { sortBy: 'total_desc' }).map((o) => o.id), ['o_key_third', 'o_key_first', 'o_key_second']);
    assert.deepEqual(filterAndSortOrders(orders, { search: 'recent', orderStatus: 'Shipped', paymentStatus: 'paid' }).map((o) => o.id), ['o_key_third']);
});

test('filterAndSortReviews filters by reviewer/product/rating and sorts newest/oldest', () => {
    const reviews = [
        { rtdbPath: 'reviews/p1/r1', userName: 'Alice', productName: 'Solar Lamp', productId: 'p1', comment: 'Nice', rating: 5, sortMs: 2000 },
        { rtdbPath: 'reviews/p2/r2', userName: 'Bob', productName: 'Eco Bottle', productId: 'p2', comment: 'Okay', rating: 3, sortMs: 1000 },
        { rtdbPath: 'reviews/r3', userName: 'Carol', productName: 'Solar Kit', productId: 'p3', comment: 'No stars', rating: null, sortMs: 3000 },
    ];
    assert.deepEqual(filterAndSortReviews(reviews, { rating: '5' }).map((r) => r.rtdbPath), ['reviews/p1/r1']);
    assert.deepEqual(filterAndSortReviews(reviews, { rating: 'unrated' }).map((r) => r.rtdbPath), ['reviews/r3']);
    assert.deepEqual(filterAndSortReviews(reviews, { search: 'solar', sortBy: 'oldest' }).map((r) => r.rtdbPath), ['reviews/p1/r1', 'reviews/r3']);
});

test('paginateItems clamps page numbers and slices records accurately', () => {
    const items = Array.from({ length: 23 }, (_, i) => i + 1);
    const p1 = paginateItems(items, 1, 10);
    assert.equal(p1.totalPages, 3);
    assert.equal(p1.items.length, 10);
    assert.equal(p1.startIndex, 0);
    assert.equal(p1.endIndex, 10);

    const pOverflow = paginateItems(items, 99, 10);
    assert.equal(pOverflow.page, 3);
    assert.deepEqual(pOverflow.items, [21, 22, 23]);
});

test('validateDashboardLogoUrl accepts valid URLs, asset paths, and empty resets while blocking unsafe schemes', () => {
    assert.equal(validateDashboardLogoUrl('').valid, true);
    assert.equal(validateDashboardLogoUrl('/asset/admin-logo.png').valid, true);
    assert.equal(validateDashboardLogoUrl('https://cdn.example.com/logo.png').valid, true);
    assert.equal(validateDashboardLogoUrl('javascript:alert(1)').valid, false);
    assert.equal(validateDashboardLogoUrl('not-a-valid-logo').valid, false);
});

test('Unused AdminNavbar.jsx is removed and AdminDashboard supports dirty settings tracking and responsive styles', () => {
    assert.equal(fs.existsSync(path.join(rootDir, 'React-app', 'src', 'component', 'AdminNavbar.jsx')), false);
    const adminSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'pages', 'AdminDashboard.jsx'), 'utf8');
    assert.equal(adminSrc.includes('settingsDirtyRef'), true);
    assert.equal(adminSrc.includes('dashboardLogo'), true);
    assert.equal(adminSrc.includes('stats.newReviews'), true);
    const adminCss = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'assets', 'css', 'admin.css'), 'utf8');
    assert.equal(adminCss.includes('.admin-filter-toolbar'), true);
    assert.equal(adminCss.includes('.admin-pagination-bar'), true);
    assert.equal(adminCss.includes('.admin-modal-dialog'), true);
});

test('Phase 1 Admin visual foundation: confirmation modal replaces window.confirm, scoped TerraMart tokens, and overview UI structure', () => {
    const adminSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'pages', 'AdminDashboard.jsx'), 'utf8');
    const adminCss = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'assets', 'css', 'admin.css'), 'utf8');

    assert.equal(adminSrc.includes('window.confirm('), false);
    assert.equal(adminSrc.includes('confirm-modal-title'), true);
    assert.equal(adminSrc.includes('overview-reviews-grid'), true);
    assert.equal(adminSrc.includes('admin-topbar-inner'), true);
    assert.equal(adminSrc.includes('sidebar-close-btn'), true);
    assert.equal(adminSrc.includes('admin-alert'), true);

    assert.equal(/#123d2c/i.test(adminCss), true);
    assert.equal(/#0caf78/i.test(adminCss), true);
    assert.equal(/#f7f9f7/i.test(adminCss), true);
    assert.equal(/Plus Jakarta Sans/i.test(adminCss), true);
    assert.equal(adminCss.includes('.admin-layout .admin-topbar-inner'), true);
    assert.equal(adminCss.includes('.admin-layout .overview-reviews-grid'), true);
    assert.equal(adminCss.includes('.admin-layout .admin-alert'), true);
});

test('Phase 2 Admin section redesign: vendor details/recovery, user vendor link, stock indicators, order status dots, numeric reviews, and logo swatches', () => {
    const adminSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'pages', 'AdminDashboard.jsx'), 'utf8');
    const adminCss = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'assets', 'css', 'admin.css'), 'utf8');

    assert.equal(adminSrc.includes('Managed in Vendors'), true);
    assert.equal(adminSrc.includes('Copy UID'), true);
    assert.equal(adminSrc.includes('Admin Operation Recovery Queue'), true);
    assert.equal(adminSrc.includes('stock-indicator'), true);
    assert.equal(adminSrc.includes('order-status-control'), true);
    assert.equal(adminSrc.includes('showNumeric'), true);
    assert.equal(adminSrc.includes('admin-logo-swatches'), true);

    assert.equal(adminCss.includes('prefers-reduced-motion'), true);
    assert.equal(adminCss.includes('.admin-layout .settings-sections-grid'), true);
    assert.equal(adminCss.includes('.admin-layout .admin-detail-grid--2col'), true);
    assert.equal(adminCss.includes('.admin-layout .admin-logo-swatches'), true);
});

test('Phase 1 Vendor workflow: resolveEffectiveAuthState handles stale claims, untrusted RTDB admin, and suspended status; dead AddProduct removed', () => {
    // Stale claim (customer) must not override newer RTDB role (vendor)
    const staleClaimVendor = resolveEffectiveAuthState({
        claims: { role: 'customer' },
        userData: { role: 'vendor', accountStatus: 'active' },
        vendorData: { approvalStatus: 'approved' },
    });
    assert.equal(staleClaimVendor.userRole, 'vendor');
    assert.equal(staleClaimVendor.vendorStatus, 'approved');
    assert.equal(staleClaimVendor.isAdminVerified, false);

    // Untrusted RTDB role='admin' without admin=true token claim must NEVER grant admin
    const untrustedAdmin = resolveEffectiveAuthState({
        claims: { role: 'customer' },
        userData: { role: 'admin', accountStatus: 'active' },
    });
    assert.notEqual(untrustedAdmin.userRole, 'admin');
    assert.equal(untrustedAdmin.isAdminVerified, false);

    // Verified admin claim grants admin
    const verifiedAdmin = resolveEffectiveAuthState({
        claims: { admin: true, role: 'admin' },
        userData: { role: 'admin', accountStatus: 'active' },
    });
    assert.equal(verifiedAdmin.userRole, 'admin');
    assert.equal(verifiedAdmin.isAdminVerified, true);

    // Suspended user forces vendorStatus='suspended'
    const suspendedVendor = resolveEffectiveAuthState({
        claims: { role: 'vendor', vendorStatus: 'approved' },
        userData: { role: 'vendor', accountStatus: 'suspended' },
        vendorData: { approvalStatus: 'approved' },
    });
    assert.equal(suspendedVendor.vendorStatus, 'suspended');

    // Missing profile safely flags profileMissing=true and null role
    const missing = resolveEffectiveAuthState({ claims: {}, userData: null, vendorData: null });
    assert.equal(missing.profileMissing, true);
    assert.equal(missing.userRole, null);

    // Dead legacy AddProduct.jsx must be deleted and VendorDashboard must call trusted Cloud Functions
    assert.equal(fs.existsSync(path.join(rootDir, 'React-app', 'src', 'pages', 'AddProduct.jsx')), false);
    const vendorSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'pages', 'VendorDashboard.jsx'), 'utf8');
    assert.equal(vendorSrc.includes('vendorUpdateOrderStatus'), true);
    assert.equal(vendorSrc.includes('vendorDeleteProduct'), true);
    assert.equal(vendorSrc.includes('vendorUpsertProduct'), true);
    assert.equal(vendorSrc.includes('vendorUpdateStoreProfile'), true);
    assert.equal(vendorSrc.includes('window.confirm('), false);
    assert.equal(vendorSrc.includes('alert('), false);

    const vendorStatusSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'pages', 'VendorStatus.jsx'), 'utf8');
    const onboardingUtilSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'utils', 'onboarding.js'), 'utf8');
    assert.equal(vendorStatusSrc.includes('submitOnboardingProfile') && onboardingUtilSrc.includes('completeUserOnboarding'), true);
    assert.equal(vendorStatusSrc.includes('vendorResubmitApplication'), true);
    assert.equal(vendorStatusSrc.includes('<Navigate to="/login" replace />'), true);
});

test('Phase 2 Vendor analytics excludes unpaid/cancelled orders, sorts revenue chronologically, and respects reservations', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const products = [
        { id: 'p1', productName: 'Solar Hub', stock: 3, reservations: { r1: { status: 'reserved', quantity: 3, expiresAt: now.getTime() + 60000 } } },
        { id: 'p2', productName: 'Eco Fan', stock: 10 },
    ];
    const orders = [
        // Paid order (uses subtotal 200, NOT amount 206.49 with shipping/carbon)
        {
            id: 'o1',
            orderStatus: 'Shipped',
            paymentStatus: 'paid',
            subtotal: 200,
            amount: 206.49,
            timestamp: Date.parse('2026-12-08T10:00:00Z'),
            items: [{ productId: 'p1', productName: 'Solar Hub', quantity: 2 }],
        },
        // Unpaid online order even if shipped must NOT count toward Store Revenue
        {
            id: 'o2',
            orderStatus: 'Pending',
            paymentStatus: 'pending',
            subtotal: 999,
            amount: 999,
            timestamp: Date.parse('2026-12-09T10:00:00Z'),
            items: [{ productId: 'p2', productName: 'Eco Fan', quantity: 5 }],
        },
        // Cancelled paid order must NOT count toward Store Revenue
        {
            id: 'o3',
            orderStatus: 'Cancelled',
            paymentStatus: 'paid',
            subtotal: 500,
            amount: 500,
            timestamp: Date.parse('2026-12-07T10:00:00Z'),
            items: [{ productId: 'p2', productName: 'Eco Fan', quantity: 1 }],
        },
        // Manual fulfilled order counts toward revenue
        {
            id: 'o4',
            orderStatus: 'Fulfilled',
            paymentStatus: 'pending',
            manualEntry: true,
            amount: 50,
            timestamp: Date.parse('2026-12-05T10:00:00Z'),
            productName: 'Eco Fan (x1)',
            quantity: 1,
        },
    ];

    const analytics = computeVendorAnalytics(products, orders, now);
    assert.equal(analytics.totalProducts, 2);
    assert.equal(analytics.outOfStock, 1); // p1 has 3 base stock - 3 reserved = 0 available
    assert.equal(analytics.pendingOrders, 1);
    assert.equal(analytics.totalRevenue, 250);
    assert.equal(analytics.monthlyRevenue, 250);
    assert.equal(analytics.unitsSold, 3);
    assert.equal(analytics.topProduct, 'Solar Hub');
    assert.equal(analytics.avgOrderValue, 125);
    assert.deepEqual(analytics.revenueSeries.map((pt) => pt.isoDay), ['2026-12-05', '2026-12-08']);
});

test('Phase 2 Vendor helpers: product/order filters, image validation, and strict review scoping', () => {
    const ownedProducts = [
        { id: 'own1', productName: 'Solar Panel X', category: 'Solar Energy', status: 'approved' },
        { id: 'own2', productName: 'Eco Battery', category: 'Energy Storage', status: 'rejected' },
    ];
    assert.equal(filterVendorProducts(ownedProducts, { status: 'rejected' }).length, 1);
    assert.equal(filterVendorProducts(ownedProducts, { category: 'Solar Energy', search: 'panel' }).length, 1);

    const sortedOrders = filterVendorOrders([
        { id: 'old', timestamp: 1000, orderStatus: 'Fulfilled', paymentStatus: 'paid' },
        { id: 'new', timestamp: 5000, orderStatus: 'Pending', paymentStatus: 'pending' },
    ]);
    assert.deepEqual(sortedOrders.map((o) => o.id), ['new', 'old']);

    assert.equal(validateProductImageUrl('https://cdn.example.com/p.png').valid, true);
    assert.equal(validateProductImageUrl('').valid, true);
    assert.equal(validateProductImageUrl('javascript:alert(1)').valid, false);

    const rawReviews = {
        own1: {
            r1: { userName: 'Alice', rating: 5, comment: 'Awesome', createdAt: '2026-12-02T00:00:00Z', adminResponse: 'Thank you!' },
        },
        otherVendorProd: {
            r2: { userName: 'Bob', rating: 1, comment: 'Leak test', createdAt: '2026-12-03T00:00:00Z' },
        },
        flatLegacy1: {
            productId: 'own2',
            userName: 'Cara',
            rating: 4,
            comment: 'Solid build',
            timestamp: 1700000000000,
        },
    };
    const scoped = normalizeAndScopeVendorReviews(rawReviews, ownedProducts);
    assert.equal(scoped.length, 2);
    assert.equal(scoped.some((r) => r.productId === 'otherVendorProd'), false);
    assert.equal(scoped.find((r) => r.reviewId === 'r1')?.adminResponse, 'Thank you!');
});

test('Phase 2 Vendor CSS isolation, /vendor/reviews route, and UI safeguards', () => {
    const appSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'App.jsx'), 'utf8');
    const navSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'component', 'VendorNavbar.jsx'), 'utf8');
    const vendorCss = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'assets', 'css', 'vendor.css'), 'utf8');
    const vendorSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'pages', 'VendorDashboard.jsx'), 'utf8');

    assert.equal(appSrc.includes('path="/vendor/reviews"'), true);
    assert.equal(navSrc.includes('/vendor/reviews'), true);
    assert.equal(navSrc.includes('sidebar-close-btn'), true);
    assert.equal(vendorSrc.includes('vendor-layout'), true);
    assert.equal(vendorSrc.includes('Manual Refund Pending'), true);

    // Verify no unscoped global selectors like :root, body, or bare * exist in vendor.css
    assert.equal(/(^|\n)\s*:root\s*\{/m.test(vendorCss), false);
    assert.equal(/(^|\n)\s*body\s*\{/m.test(vendorCss), false);
    assert.equal(/(^|\n)\s*\*\s*\{/m.test(vendorCss), false);
    assert.equal(vendorCss.includes('.vendor-layout .sidebar'), true);
    assert.equal(vendorCss.includes('prefers-reduced-motion'), true);
});

test('Auth regression audit: mapAuthErrorMessage and auth lifecycle guards', () => {
    assert.match(mapAuthErrorMessage({ code: 'auth/unauthorized-domain' }, 'google'), /Authorized domains/i);
    assert.match(mapAuthErrorMessage({ code: 'auth/operation-not-allowed' }, 'google'), /disabled/i);
    assert.match(mapAuthErrorMessage({ code: 'auth/popup-blocked' }, 'google'), /Pop-up was blocked/i);
    assert.match(mapAuthErrorMessage({ code: 'auth/account-exists-with-different-credential' }, 'google'), /another sign-in method/i);
    assert.match(mapAuthErrorMessage({ code: 'auth/invalid-credential' }, 'login'), /Invalid email or password/i);
    assert.match(mapAuthErrorMessage({ code: 'auth/email-already-in-use' }, 'signup'), /already registered/i);
    assert.match(mapAuthErrorMessage({ code: 'functions/internal', message: 'internal' }, 'signup'), /Onboarding service is temporarily unavailable/i);
    assert.doesNotMatch(mapAuthErrorMessage({ code: 'functions/internal', message: 'internal' }, 'signup'), /^internal$/i);

    assert.equal(shouldUseOnboardingFallback({ code: 'functions/not-found' }), true);
    assert.equal(shouldUseOnboardingFallback({ code: 'functions/internal' }), true);
    assert.equal(shouldUseOnboardingFallback({ code: 'functions/invalid-argument' }), false);
    assert.equal(shouldUseOnboardingFallback({ code: 'functions/failed-precondition' }), false);
    assert.equal(shouldUseOnboardingFallback({ code: 'functions/permission-denied' }), false);

    const authCtxSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'context', 'AuthContext.jsx'), 'utf8');
    const loginSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'pages', 'Login.jsx'), 'utf8');
    const signupSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'pages', 'Signup.jsx'), 'utf8');
    const statusSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'pages', 'VendorStatus.jsx'), 'utf8');
    const onboardingSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'utils', 'onboarding.js'), 'utf8');

    // AuthContext must gate initial mount on authBootstrapping (not re-unmount Login/Signup during active login/signup)
    assert.equal(authCtxSrc.includes('authBootstrapping ?'), true);
    assert.equal(authCtxSrc.includes('authSequenceRef'), true);

    // Login uses submitOnboardingProfile + refreshAuthSession + select_account prompt + preserves vendor intent
    assert.equal(loginSrc.includes('submitOnboardingProfile('), true);
    assert.equal(onboardingSrc.includes("httpsCallable(functions, 'completeUserOnboarding')"), true);
    assert.equal(onboardingSrc.includes('shouldUseOnboardingFallback('), true);
    assert.equal(statusSrc.includes('submitOnboardingProfile('), true);
    assert.equal(loginSrc.includes("prompt: 'select_account'"), true);
    assert.equal(loginSrc.includes("getPendingOnboardingRole() === 'vendor'"), true);

    // Signup persists vendor role BEFORE signInWithPopup and avoids conflating email recovery with Google copy
    const setRoleIdx = signupSrc.indexOf('setPendingOnboardingRole(role)');
    const popupIdx = signupSrc.indexOf('signInWithPopup(auth, provider)');
    assert.ok(setRoleIdx > -1 && popupIdx > -1 && setRoleIdx < popupIdx, 'Vendor intent must be saved before Google popup');
    assert.equal(signupSrc.includes('handleCancelPendingSetup'), true);

    // VendorStatus waits on authLoading in complete-profile & account-suspended modes
    assert.equal(statusSrc.includes("if (mode === 'account-suspended')"), true);
    assert.equal(statusSrc.includes('if (authLoading)'), true);
});

test('callableAvailability distinguishes undeployed CORS 404 endpoints from real server HTTP 500 errors', async () => {
    clearCallableAvailabilityCache();
    const mockFunctions = {
        app: { options: { projectId: 'test-21190' } },
        region: 'us-central1',
    };

    // 1. Synchronous not-found / unimplemented are always unavailable
    assert.equal(await isCallableEndpointUnavailable({ code: 'functions/not-found' }, mockFunctions, 'adminSetVendorStatus'), true);
    assert.equal(await isCallableEndpointUnavailable({ code: 'functions/unimplemented' }, mockFunctions, 'adminSetVendorStatus'), true);

    // 2. Permission/validation errors must NEVER trigger fallback
    assert.equal(await isCallableEndpointUnavailable({ code: 'functions/permission-denied', message: 'Denied' }, mockFunctions, 'adminSetVendorStatus'), false);
    assert.equal(await isCallableEndpointUnavailable({ code: 'functions/failed-precondition', message: 'Bad state' }, mockFunctions, 'adminSetVendorStatus'), false);

    // 3. Explicit server INTERNAL crash (uppercase "INTERNAL" or custom server message) must NOT fall back even if endpoint exists
    assert.equal(await isCallableEndpointUnavailable({ code: 'functions/internal', message: 'INTERNAL' }, mockFunctions, 'adminSetVendorStatus'), false);
    assert.equal(await isCallableEndpointUnavailable({ code: 'functions/internal', message: 'Custom server crash' }, mockFunctions, 'adminSetVendorStatus'), false);

    // 4. Lowercase 'internal' with OPTIONS CORS rejection => undeployed endpoint => true
    clearCallableAvailabilityCache();
    assert.equal(
        await isCallableEndpointUnavailable(
            { code: 'functions/internal', message: 'internal' },
            mockFunctions,
            'adminSetVendorStatus',
            async () => { throw new TypeError('Failed to fetch'); }
        ),
        true
    );

    // 5. Lowercase 'internal' with OPTIONS 204 OK (deployed endpoint) => real failure => false
    clearCallableAvailabilityCache();
    assert.equal(
        await isCallableEndpointUnavailable(
            { code: 'functions/internal', message: 'internal' },
            mockFunctions,
            'adminSetVendorStatus',
            async () => ({ status: 204 })
        ),
        false
    );

    assert.match(formatCallableFailureMessage(new Error('internal'), true, 'resubmit', 'vendorResubmitApplication'), /not deployed or unreachable/i);
});

test('Wishlist & Cart helpers: currency formatting, stale/out-of-stock reconciliation, live catalog sync, and source safeguards', () => {
    // 1. Price formatting handles zero & decimals
    assert.equal(formatShopCurrency(0), '0.00');
    assert.equal(formatShopCurrency('49.5'), '49.50');
    assert.equal(formatShopCurrency(undefined), '0.00');

    // 2. Approval & stock checks
    assert.equal(isApprovedPublicProduct({ status: 'approved', stock: 3 }), true);
    assert.equal(isApprovedPublicProduct({ status: 'pending', stock: 3 }), false);
    assert.equal(isApprovedPublicProduct({ status: 'approved', archivedByVendor: true }), false);
    assert.equal(getProductAvailableStock({ stock: 0 }), 0);
    assert.equal(isWishlistProductPurchasable({ status: 'approved', stock: 0 }), false);
    assert.equal(isWishlistProductPurchasable({ status: 'approved', stock: 2 }), true);

    // 3. Reconcile wishlist drops missing, pending, and archived items cleanly
    const recWl = reconcileWishlistEntries(['pValid', 'pSoldOut', 'pMissing', 'pRejected'], {
        pValid: { productName: 'Solar Kit', price: 0, stock: 5, status: 'approved' },
        pSoldOut: { productName: 'Battery Box', price: 120, stock: 0, status: 'approved' },
        pMissing: null,
        pRejected: { productName: 'Rejected Wind', price: 80, stock: 2, status: 'rejected' },
    });
    assert.deepEqual(recWl.validIds, ['pValid', 'pSoldOut']);
    assert.deepEqual(recWl.staleIds, ['pMissing', 'pRejected']);
    assert.equal(recWl.validProducts[0].displayPrice, 0);
    assert.equal(recWl.validProducts[0].productImage, LOCAL_FALLBACK_IMAGE);

    // 4. Reconcile cart item with live price & stock updates and pre-checkout validation
    const syncedOverLimit = reconcileCartItemWithLiveCatalog(
        { id: 'p1', price: 50, quantity: 4 },
        { productName: 'Solar Kit v2', price: 65, stock: 2, status: 'approved' },
        true
    );
    assert.equal(syncedOverLimit.displayPrice, 65);
    assert.equal(syncedOverLimit.exceedsStock, true);

    const chkOver = validateCartBeforeCheckout([syncedOverLimit]);
    assert.equal(chkOver.valid, false);
    assert.match(chkOver.message, /Reduce quantity/i);

    const syncedUnavailable = reconcileCartItemWithLiveCatalog(
        { id: 'p2', productName: 'Old Item', price: 20, quantity: 1 },
        null,
        true
    );
    assert.equal(syncedUnavailable.isAvailable, false);
    assert.match(validateCartBeforeCheckout([syncedUnavailable]).message, /unavailable/i);

    const syncedOk = reconcileCartItemWithLiveCatalog(
        { id: 'p3', price: 20, quantity: 2 },
        { productName: 'Eco Bottle', price: 25, stock: 5, status: 'approved' },
        true
    );
    assert.deepEqual(validateCartBeforeCheckout([syncedOk]), { valid: true, message: null });

    // 5. Verify Wishlist & Cart implementation safeguards (no external Unsplash fallback, awaits, pending-payment & redirect states)
    const wishlistSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'pages', 'Wishlist.jsx'), 'utf8');
    const wishlistCtxSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'context', 'WishlistContext.jsx'), 'utf8');
    const cartSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'pages', 'Cart.jsx'), 'utf8');
    const cartCtxSrc = fs.readFileSync(path.join(rootDir, 'React-app', 'src', 'context', 'CartContext.jsx'), 'utf8');

    assert.equal(wishlistSrc.includes('unsplash.com'), false);
    assert.equal(wishlistSrc.includes('await toggleWishlist('), true);
    assert.equal(wishlistSrc.includes('await addToCart('), true);
    assert.equal(wishlistSrc.includes('onKeyDown={handleKeyDown}'), true);
    assert.equal(wishlistCtxSrc.includes('reconcileWishlistEntries('), true);

    assert.equal(cartSrc.includes('isCallableEndpointUnavailable('), true);
    assert.equal(cartSrc.includes('validateCartBeforeCheckout('), true);
    assert.equal(cartSrc.includes('await removeFromCart('), true);
    assert.equal(cartSrc.includes('await updateQuantity('), true);
    assert.equal(cartSrc.includes('await clearCart('), true);
    assert.equal(cartSrc.includes('redirectingNotice'), true);
    assert.equal(cartSrc.includes('recoverablePendingGroups'), true);
    assert.equal(cartCtxSrc.includes('reconcileCartItemWithLiveCatalog('), true);
    assert.equal(cartCtxSrc.includes('Maximum available stock'), true);
});
