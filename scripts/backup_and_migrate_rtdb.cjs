/**
 * TerraMart RTDB Non-Destructive Backup, Audit & Migration Script
 *
 * Usage:
 *   1. Offline audit on local dump:
 *      node scripts/backup_and_migrate_rtdb.cjs --file React-app/full_db_dump.json
 *   2. Live backup + dry-run audit (requires GOOGLE_APPLICATION_CREDENTIALS or Firebase Admin env):
 *      node scripts/backup_and_migrate_rtdb.cjs --backup-only
 *      node scripts/backup_and_migrate_rtdb.cjs --dry-run
 *   3. Apply non-destructive migration (creates timestamped backup first):
 *      node scripts/backup_and_migrate_rtdb.cjs --apply
 */

const fs = require("fs");
const path = require("path");

const DATABASE_URL = "https://test-21190-default-rtdb.asia-southeast1.firebasedatabase.app";

function parseArgs(argv) {
  const args = {
    apply: argv.includes("--apply"),
    backupOnly: argv.includes("--backup-only"),
    dryRun: argv.includes("--dry-run") || (!argv.includes("--apply") && !argv.includes("--backup-only")),
    file: null,
  };
  const fileIdx = argv.indexOf("--file");
  if (fileIdx !== -1 && argv[fileIdx + 1]) {
    args.file = argv[fileIdx + 1];
  }
  return args;
}

function analyzeAndBuildMigration(dbData) {
  const report = {
    usersTotal: 0,
    legacyNonUidUsers: [],
    plaintextPasswordUsers: [],
    duplicateEmails: {},
    vendorsTotal: 0,
    vendorsMissingApprovalStatus: [],
    productsTotal: 0,
    productsMissingStatus: [],
    productsMissingUserId: [],
    approvedProductsQualifiedForPublic: [],
    approvedProductsBlockedByUnapprovedVendor: [],
    ordersTotal: 0,
    ordersMissingCustomerId: [],
    ordersMissingPaymentStatus: [],
    wishlistsLegacyObjectFormat: [],
  };

  const updates = {};
  const users = dbData.users || {};
  const vendors = dbData.vendors || {};
  const products = dbData.products || {};
  const orders = dbData.orders || {};
  const wishlists = dbData.wishlists || {};

  const emailToUids = new Map();

  // 1. Inspect users (never log, copy, or migrate plaintext passwords)
  for (const [key, user] of Object.entries(users)) {
    report.usersTotal++;
    if (key.startsWith("-")) {
      report.legacyNonUidUsers.push({ key, email: user?.email || null, role: user?.role || null });
    }
    if (user && typeof user.password === "string") {
      report.plaintextPasswordUsers.push(key);
      // Flag account so password reset is enforced; never copy password field
      if (!user.requiresPasswordReset) {
        updates[`users/${key}/requiresPasswordReset`] = true;
      }
    }
    if (user?.email) {
      const normalizedEmail = String(user.email).trim().toLowerCase();
      if (!emailToUids.has(normalizedEmail)) emailToUids.set(normalizedEmail, []);
      emailToUids.get(normalizedEmail).push(key);
    }
    if (user && !user.accountStatus) {
      updates[`users/${key}/accountStatus`] = user.status === "inactive" ? "suspended" : "active";
    }
  }

  for (const [email, keys] of emailToUids.entries()) {
    if (keys.length > 1) {
      report.duplicateEmails[email] = keys;
    }
  }

  // 2. Inspect vendors (do NOT assume missing approvalStatus means approved)
  const resolvedVendorStatus = {};
  for (const [vUid, vendor] of Object.entries(vendors)) {
    report.vendorsTotal++;
    const validStatuses = new Set(["pending", "approved", "rejected", "suspended"]);
    const currentStatus = vendor?.approvalStatus;

    if (!currentStatus || !validStatuses.has(currentStatus)) {
      report.vendorsMissingApprovalStatus.push(vUid);
      resolvedVendorStatus[vUid] = "pending";
      updates[`vendors/${vUid}/approvalStatus`] = "pending";
      updates[`vendors/${vUid}/ownerUid`] = vendor?.ownerUid || vUid;
      updates[`vendors/${vUid}/vendorId`] = vendor?.vendorId || vUid;
      updates[`vendors/${vUid}/storeName`] = vendor?.storeName || vendor?.businessName || "Legacy Store";
      updates[`vendors/${vUid}/statusUpdatedAt`] = new Date().toISOString();
    } else {
      resolvedVendorStatus[vUid] = currentStatus;
    }
  }

  // 3. Inspect products (do NOT assume missing status means approved)
  for (const [prodId, prod] of Object.entries(products)) {
    report.productsTotal++;
    const validProdStatuses = new Set(["pending", "approved", "rejected"]);
    const status = prod?.status;
    if (!status || !validProdStatuses.has(status)) {
      report.productsMissingStatus.push(prodId);
      updates[`products/${prodId}/status`] = "pending";
    }
    if (!prod?.userId) {
      report.productsMissingUserId.push(prodId);
    }

    const effectiveStatus = validProdStatuses.has(status) ? status : "pending";
    const vendorStatus = prod?.userId ? resolvedVendorStatus[prod.userId] : null;

    if (effectiveStatus === "approved") {
      if (vendorStatus === "approved") {
        report.approvedProductsQualifiedForPublic.push(prodId);
        const vendor = vendors[prod.userId] || {};
        updates[`public_products/${prodId}`] = {
          id: prodId,
          productName: prod.productName || prod.name || "Eco Product",
          price: Number(prod.price) || 0,
          category: prod.category || "Environmental",
          ecoRating: prod.ecoRating || "8",
          productImage: prod.productImage || prod.imageURL || prod.imageUrl || prod.image || "",
          imageURL: prod.imageURL || prod.productImage || "",
          description: prod.description || "",
          stock: Number.isFinite(Number(prod.stock)) ? Number(prod.stock) : 0,
          userId: prod.userId,
          vendorName: vendor.storeName || vendor.businessName || prod.vendorName || "Verified Vendor",
          status: "approved",
          createdAt: prod.createdAt || prod.addedDate || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      } else {
        report.approvedProductsBlockedByUnapprovedVendor.push({
          productId: prodId,
          userId: prod.userId || null,
          vendorApprovalStatus: vendorStatus || "missing_vendor_profile",
        });
      }
    }
  }

  // 4. Inspect orders (non-destructive defaults)
  for (const [orderId, order] of Object.entries(orders)) {
    report.ordersTotal++;
    if (!order?.customerId) {
      report.ordersMissingCustomerId.push(orderId);
    }
    if (!order?.paymentStatus) {
      report.ordersMissingPaymentStatus.push(orderId);
      updates[`orders/${orderId}/paymentStatus`] =
        order?.status === "Fulfilled" || order?.status === "Shipped" ? "paid" : "pending";
    }
    if (!order?.orderStatus && order?.status) {
      updates[`orders/${orderId}/orderStatus`] = order.status;
    }
  }

  // 5. Inspect wishlists format compatibility
  for (const [uid, wVal] of Object.entries(wishlists)) {
    if (wVal && !Array.isArray(wVal) && typeof wVal === "object") {
      report.wishlistsLegacyObjectFormat.push(uid);
    }
  }

  return { report, updates };
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  let dbData = null;
  let admin = null;

  if (args.file) {
    const resolved = path.resolve(args.file);
    const rawBuf = fs.readFileSync(resolved);
    let rawText;
    if (rawBuf[0] === 0xff && rawBuf[1] === 0xfe) {
      rawText = rawBuf.slice(2).toString("utf16le");
    } else if (rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf) {
      rawText = rawBuf.slice(3).toString("utf8");
    } else {
      rawText = rawBuf.toString("utf8");
    }
    dbData = JSON.parse(rawText);
    console.log(`[Offline Mode] Loaded snapshot from: ${resolved}`);
  } else {
    admin = require("firebase-admin");
    if (!admin.apps.length) {
      admin.initializeApp({
        credential: admin.credential.applicationDefault(),
        databaseURL: DATABASE_URL,
      });
    }
    const snap = await admin.database().ref("/").once("value");
    dbData = snap.val() || {};

    const backupDir = path.resolve(__dirname, "..", "backups");
    fs.mkdirSync(backupDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const backupFile = path.join(backupDir, `rtdb-backup-${ts}.json`);
    fs.writeFileSync(backupFile, JSON.stringify(dbData, null, 2), "utf8");
    console.log(`[Backup] Saved live RTDB snapshot to: ${backupFile}`);

    if (args.backupOnly) {
      process.exit(0);
    }
  }

  const { report, updates } = analyzeAndBuildMigration(dbData);
  console.log("\n=== Legacy Data Audit Report ===");
  console.log(JSON.stringify(report, null, 2));
  console.log(`\nPlanned non-destructive path updates: ${Object.keys(updates).length}`);

  if (args.apply) {
    if (args.file || !admin) {
      console.error("[Abort] --apply cannot run in offline --file mode.");
      process.exit(1);
    }
    if (Object.keys(updates).length > 0) {
      await admin.database().ref().update(updates);
      console.log("[Migration Applied] Multi-location updates committed non-destructively.");
    } else {
      console.log("[Migration] No updates required.");
    }
  } else {
    console.log("\n[Dry-Run Complete] No database records were modified. Pass --apply against live RTDB after verifying backup.");
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error("Migration script error:", err);
    process.exit(1);
  });
}

module.exports = { analyzeAndBuildMigration };
