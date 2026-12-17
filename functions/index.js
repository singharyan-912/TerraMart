/**
 * TerraMart Backend Services — Firebase Cloud Functions v1
 *
 * Standardized consistently on firebase-functions/v1 callable and RTDB triggers.
 */
const functions = require("firebase-functions/v1");
const admin = require("firebase-admin");

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.database();

const ALLOWED_VENDOR_STATUSES = new Set(["pending", "approved", "rejected", "suspended"]);
const ALLOWED_PRODUCT_STATUSES = new Set(["pending", "approved", "rejected"]);
const ALLOWED_ROLES = new Set(["customer", "vendor", "admin"]);
const ALLOWED_ACCOUNT_STATUSES = new Set(["active", "suspended"]);
const ALLOWED_ORDER_TRANSITIONS = {
  Pending: new Set(["Pending", "Shipped", "Fulfilled", "Cancelled"]),
  Shipped: new Set(["Shipped", "Fulfilled", "Cancelled"]),
  Fulfilled: new Set(["Fulfilled"]),
  Cancelled: new Set(["Cancelled"]),
};

const RESERVATION_TTL_MS = 15 * 60 * 1000; // 15 minutes
const STALE_LOCK_MS = 45 * 1000; // 45s recovery threshold for crashed function invocations
const MAX_CART_ITEMS = 50;

// ─── Validation Helpers ──────────────────────────────────────────────────────

function assertAdmin(context) {
  if (!context || !context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
  }
  if (context.auth.token?.admin !== true) {
    throw new functions.https.HttpsError("permission-denied", "Verified administrator privileges required.");
  }
}

function assertBoundedString(value, fieldName, { min = 1, max = 300, required = true } = {}) {
  if (value === undefined || value === null || value === "") {
    if (required) {
      throw new functions.https.HttpsError("invalid-argument", `${fieldName} is required.`);
    }
    return "";
  }
  if (typeof value !== "string") {
    throw new functions.https.HttpsError("invalid-argument", `${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new functions.https.HttpsError(
      "invalid-argument",
      `${fieldName} must be between ${min} and ${max} characters.`
    );
  }
  return trimmed;
}

function toCents(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

function fromCents(cents) {
  return Number((cents / 100).toFixed(2));
}

function computeAvailableStock(product, nowMs = Date.now()) {
  const baseStock = Number(product?.stock);
  if (!Number.isFinite(baseStock) || baseStock <= 0) return 0;
  const reservations = product?.reservations || {};
  let reservedTotal = 0;
  for (const res of Object.values(reservations)) {
    if (res && res.status === "reserved" && Number(res.expiresAt) > nowMs) {
      reservedTotal += Math.max(0, Number(res.quantity) || 0);
    }
  }
  return Math.max(0, baseStock - reservedTotal);
}

function buildPublicProductPayload(id, product, vendor, nowMs = Date.now()) {
  const availableStock = computeAvailableStock(product, nowMs);
  return {
    id,
    productName: product.productName || product.name || "Eco Product",
    price: Number(product.price) || 0,
    category: product.category || "Environmental",
    ecoRating: product.ecoRating || "8",
    productImage: product.productImage || product.imageURL || product.imageUrl || product.image || "",
    imageURL: product.imageURL || product.productImage || "",
    description: product.description || "",
    stock: availableStock,
    userId: product.userId || "",
    vendorName: (vendor && (vendor.storeName || vendor.businessName)) || product.vendorName || product.storeName || "Verified Vendor",
    material: product.material || null,
    certifications: product.certifications || null,
    carbonImpact: product.carbonImpact || null,
    sustainability: product.sustainability || null,
    status: "approved",
    createdAt: product.createdAt || product.addedDate || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Concurrency-safe reservation helpers on /products/{productId}/reservations/{reservationId}.
 * Using explicit reservation records ensures releasing a failed checkout never alters
 * unrelated customer stock or concurrent reservations.
 */
async function reserveProductStock({ productId, reservationId, uid, idempotencyKey, quantity, nowMs }) {
  const prodRef = db.ref(`products/${productId}`);
  const expiresAt = nowMs + RESERVATION_TTL_MS;
  let failureReason = null;

  const tx = await prodRef.transaction((current) => {
    // RTDB transactions invoke updateFn(null) on first pass when uncached;
    // return null (not undefined) so RTDB checks server state and retries with live data.
    if (current === null) {
      return null;
    }

    const existingReservations = current.reservations && typeof current.reservations === "object"
      ? { ...current.reservations }
      : {};

    // Purge expired reservations inside the same product transaction
    for (const [key, res] of Object.entries(existingReservations)) {
      if (!res || res.status !== "reserved" || Number(res.expiresAt) <= nowMs) {
        delete existingReservations[key];
      }
    }

    // If this exact reservationId was already recorded (recovery/retry), keep idempotently
    if (existingReservations[reservationId]) {
      current.reservations = existingReservations;
      return current;
    }

    const baseStock = Number(current.stock);
    if (!Number.isFinite(baseStock) || baseStock < 0) {
      failureReason = "Invalid product stock state.";
      return;
    }

    let activeReserved = 0;
    for (const res of Object.values(existingReservations)) {
      activeReserved += Math.max(0, Number(res.quantity) || 0);
    }

    const available = baseStock - activeReserved;
    if (available < quantity) {
      failureReason = `Insufficient available stock for "${current.productName || productId}" (available: ${Math.max(0, available)}).`;
      return;
    }

    existingReservations[reservationId] = {
      reservationId,
      uid,
      idempotencyKey,
      quantity,
      status: "reserved",
      expiresAt,
      createdAt: nowMs,
    };

    current.reservations = existingReservations;
    return current;
  });

  if (!tx.committed || !tx.snapshot.exists()) {
    throw new functions.https.HttpsError("failed-precondition", failureReason || "Product is unavailable or out of stock.");
  }

  return {
    productId,
    reservationId,
    quantity,
    expiresAt,
    availableAfter: computeAvailableStock(tx.snapshot.val(), nowMs),
  };
}

async function releaseReservationIdempotent(productId, reservationId) {
  if (!productId || !reservationId) return;
  await db.ref(`products/${productId}/reservations/${reservationId}`).remove();
}

async function consumeReservationIdempotent(productId, reservationId, nowMs, fallbackQty = 0) {
  const prodRef = db.ref(`products/${productId}`);
  const resultInfo = {
    consumed: false,
    alreadyConsumed: false,
    insufficientStock: false,
    usedReservation: false,
    consumedQty: 0,
    priorReservation: null,
    newAvailableStock: null,
  };

  const tx = await prodRef.transaction((current) => {
    if (current === null) {
      return null;
    }
    const reservations = current.reservations && typeof current.reservations === "object"
      ? { ...current.reservations }
      : {};
    const target = reservations[reservationId];
    if (target && target.status === "reserved") {
      const qty = Math.max(0, Number(target.quantity) || 0);
      const currentStock = Number(current.stock) || 0;
      if (currentStock < qty) {
        resultInfo.insufficientStock = true;
        return;
      }

      resultInfo.usedReservation = true;
      resultInfo.consumedQty = qty;
      resultInfo.priorReservation = { ...target };
      current.stock = currentStock - qty;
      delete reservations[reservationId];
      current.reservations = Object.keys(reservations).length > 0 ? reservations : null;
      current.updatedAt = new Date(nowMs).toISOString();
      return current;
    }

    // Reservation may have expired & been purged by cleanupExpiredReservations.
    // Deduct strictly against live available stock if approved & available; never mark paid on empty stock.
    const qtyFallback = Math.max(0, Number(fallbackQty) || 0);
    if (qtyFallback <= 0) {
      resultInfo.alreadyConsumed = true;
      return;
    }
    const available = computeAvailableStock(current, nowMs);
    if (current.status !== "approved" || available < qtyFallback) {
      resultInfo.insufficientStock = true;
      return;
    }

    resultInfo.usedReservation = false;
    resultInfo.consumedQty = qtyFallback;
    current.stock = (Number(current.stock) || 0) - qtyFallback;
    current.updatedAt = new Date(nowMs).toISOString();
    return current;
  });

  if (tx.committed && tx.snapshot.exists()) {
    resultInfo.consumed = true;
    resultInfo.newAvailableStock = computeAvailableStock(tx.snapshot.val(), nowMs);
  }
  return resultInfo;
}

async function rollbackConsumedPaymentItem(productId, reservationId, consumedInfo, nowMs) {
  if (!productId || !consumedInfo?.consumed) return;
  const prodRef = db.ref(`products/${productId}`);
  const tx = await prodRef.transaction((current) => {
    if (current === null) return null;
    current.stock = (Number(current.stock) || 0) + (Number(consumedInfo.consumedQty) || 0);
    if (consumedInfo.usedReservation && reservationId && consumedInfo.priorReservation) {
      const reservations = current.reservations && typeof current.reservations === "object"
        ? { ...current.reservations }
        : {};
      reservations[reservationId] = consumedInfo.priorReservation;
      current.reservations = reservations;
    }
    current.updatedAt = new Date(nowMs).toISOString();
    return current;
  });
  if (tx.committed && tx.snapshot.exists()) {
    const pubSnap = await db.ref(`public_products/${productId}`).once("value");
    if (pubSnap.exists()) {
      await db.ref(`public_products/${productId}/stock`).set(computeAvailableStock(tx.snapshot.val(), nowMs));
    }
  }
}

// ─── Shared Auth / Profile Claims Helper ────────────────────────────────────

async function syncUserRoleClaimsSafe(uid, role, vendorStatus = null) {
  try {
    const authUser = await admin.auth().getUser(uid);
    const existingClaims = authUser.customClaims || {};
    await admin.auth().setCustomUserClaims(uid, {
      ...existingClaims,
      role,
      vendorStatus: role === "vendor" ? (vendorStatus || "pending") : null,
      admin: existingClaims.admin === true || role === "admin",
    });
    return { ok: true, error: null };
  } catch (err) {
    functions.logger.warn("Custom claims sync deferred:", uid, err.message);
    return { ok: false, error: "Custom claims sync pending; retry via adminRetryOperation." };
  }
}

async function assertApprovedActiveVendor(vendorUid) {
  const [userSnap, vendorSnap] = await Promise.all([
    db.ref(`users/${vendorUid}`).once("value"),
    db.ref(`vendors/${vendorUid}`).once("value"),
  ]);
  const user = userSnap.val();
  const vendor = vendorSnap.val();

  if (!user || user.role !== "vendor" || user.accountStatus === "suspended") {
    throw new functions.https.HttpsError("permission-denied", "Active vendor role required.");
  }
  if (!vendor || vendor.approvalStatus !== "approved") {
    throw new functions.https.HttpsError("permission-denied", "Vendor account must be approved.");
  }
  return { user, vendor };
}

/**
 * Atomic user & vendor onboarding callable.
 * Ensures /users/{uid} and /vendors/{uid} (always pending) are provisioned atomically
 * without exposing partially-created vendor accounts or self-escalation.
 */
exports.completeUserOnboarding = functions.https.onCall(async (data, context) => {
  if (!context || !context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
  }

  const uid = context.auth.uid;
  const requestedRole = data?.role === "vendor" ? "vendor" : data?.role === "customer" ? "customer" : null;
  if (!requestedRole) {
    throw new functions.https.HttpsError("invalid-argument", "Account role must be customer or vendor.");
  }

  const fullName = assertBoundedString(
    data?.name || context.auth.token?.name || (context.auth.token?.email ? context.auth.token.email.split("@")[0] : "User"),
    "name",
    { min: 1, max: 120 }
  );
  const rawEmail = String(data?.email || context.auth.token?.email || "").slice(0, 200);
  const rawPhoto = String(data?.photoURL || context.auth.token?.picture || "").slice(0, 500);
  const userEmail = assertBoundedString(rawEmail, "email", { min: 0, max: 200, required: false });
  const photoURL = assertBoundedString(rawPhoto, "photoURL", { min: 0, max: 500, required: false });

  let storeName = "";
  let storePhone = "";
  let storeCategory = "Solar Energy";
  let storeDescription = "";
  let businessAddress = "";

  if (requestedRole === "vendor") {
    storeName = assertBoundedString(data?.storeName, "storeName", { min: 1, max: 140 });
    storePhone = assertBoundedString(data?.phone, "phone", { min: 3, max: 40 });
    storeDescription = assertBoundedString(data?.description, "description", { min: 10, max: 1000 });
    storeCategory = assertBoundedString(data?.category || "Solar Energy", "category", { min: 1, max: 80 });
    businessAddress = assertBoundedString(data?.businessAddress || "", "businessAddress", { min: 0, max: 300, required: false });
  }

  try {
    const [existingUserSnap, existingVendorSnap] = await Promise.all([
      db.ref(`users/${uid}`).once("value"),
      db.ref(`vendors/${uid}`).once("value"),
    ]);

    const nowIso = new Date().toISOString();
    const existingUser = existingUserSnap.exists() ? existingUserSnap.val() : null;
    const existingVendor = existingVendorSnap.exists() ? existingVendorSnap.val() : null;

    if (existingUser) {
      const existingRole = existingUser.role || "customer";
      if (existingRole !== requestedRole) {
        throw new functions.https.HttpsError(
          "failed-precondition",
          "Account profile already exists with a different role."
        );
      }

      // Recover incomplete vendor onboarding idempotently without auto-approving
      if (existingRole === "vendor" && !existingVendor) {
        await db.ref(`vendors/${uid}`).set({
          vendorId: uid,
          ownerUid: uid,
          ownerName: fullName,
          email: existingUser.email || userEmail,
          storeName,
          description: storeDescription,
          category: storeCategory,
          phone: storePhone,
          businessAddress,
          approvalStatus: "pending",
          statusUpdatedAt: nowIso,
          createdAt: existingUser.createdAt || nowIso,
        });
        await syncUserRoleClaimsSafe(uid, "vendor", "pending");
        return {
          ok: true,
          alreadyProvisioned: false,
          recoveredVendorProfile: true,
          role: "vendor",
          vendorStatus: "pending",
        };
      }

      const currVendorStatus = existingRole === "vendor"
        ? (ALLOWED_VENDOR_STATUSES.has(existingVendor?.approvalStatus) ? existingVendor.approvalStatus : "pending")
        : null;
      return {
        ok: true,
        alreadyProvisioned: true,
        role: existingRole,
        vendorStatus: currVendorStatus,
      };
    }

    const updates = {
      [`users/${uid}`]: {
        uid,
        email: userEmail,
        name: fullName,
        phone: requestedRole === "vendor" ? storePhone : "",
        role: requestedRole,
        accountStatus: "active",
        createdAt: nowIso,
        updatedAt: nowIso,
        photoURL,
      },
    };

    if (requestedRole === "vendor") {
      updates[`vendors/${uid}`] = {
        vendorId: uid,
        ownerUid: uid,
        ownerName: fullName,
        email: userEmail,
        storeName,
        description: storeDescription,
        category: storeCategory,
        phone: storePhone,
        businessAddress,
        approvalStatus: "pending",
        statusUpdatedAt: nowIso,
        createdAt: nowIso,
      };
    } else {
      updates[`carts/${uid}`] = null;
      updates[`wishlists/${uid}`] = null;
    }

    await db.ref().update(updates);
    await syncUserRoleClaimsSafe(uid, requestedRole, requestedRole === "vendor" ? "pending" : null);

    return {
      ok: true,
      alreadyProvisioned: false,
      role: requestedRole,
      vendorStatus: requestedRole === "vendor" ? "pending" : null,
    };
  } catch (err) {
    if (err instanceof functions.https.HttpsError) {
      throw err;
    }
    functions.logger.error("completeUserOnboarding unexpected error for uid:", uid, err?.message || err);
    throw new functions.https.HttpsError("internal", "Unable to initialize user profile. Please try again.");
  }
});

/**
 * Rejected Vendor: Update store details and resubmit application for admin review.
 * Never allows self-approval; always transitions rejected -> pending.
 */
exports.vendorResubmitApplication = functions.https.onCall(async (data, context) => {
  if (!context || !context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
  }

  const uid = context.auth.uid;
  const [userSnap, vendorSnap] = await Promise.all([
    db.ref(`users/${uid}`).once("value"),
    db.ref(`vendors/${uid}`).once("value"),
  ]);

  const user = userSnap.val();
  const vendor = vendorSnap.val();
  if (!user || user.role !== "vendor" || user.accountStatus === "suspended") {
    throw new functions.https.HttpsError("permission-denied", "Active vendor account required.");
  }
  if (!vendor || vendor.approvalStatus !== "rejected") {
    throw new functions.https.HttpsError("failed-precondition", "Only rejected vendor applications can be resubmitted.");
  }

  const storeName = assertBoundedString(data?.storeName ?? vendor.storeName, "storeName", { min: 1, max: 140 });
  const phone = assertBoundedString(data?.phone ?? vendor.phone, "phone", { min: 3, max: 40 });
  const category = assertBoundedString(data?.category ?? vendor.category ?? "Solar Energy", "category", { min: 1, max: 80 });
  const businessAddress = assertBoundedString(data?.businessAddress ?? vendor.businessAddress ?? "", "businessAddress", { min: 0, max: 300, required: false });
  const description = assertBoundedString(data?.description ?? vendor.description, "description", { min: 10, max: 1000 });

  const nowIso = new Date().toISOString();
  await db.ref(`vendors/${uid}`).update({
    storeName,
    phone,
    category,
    businessAddress,
    description,
    approvalStatus: "pending",
    lastRejectionReason: vendor.rejectionReason || null,
    rejectionReason: null,
    resubmittedAt: nowIso,
    statusUpdatedAt: nowIso,
    updatedAt: nowIso,
  });

  await syncUserRoleClaimsSafe(uid, "vendor", "pending");
  return { ok: true, vendorStatus: "pending" };
});

/**
 * Vendor: Update permitted store profile metadata and propagate storeName
 * atomically to all owned products and approved public marketplace entries.
 */
exports.vendorUpdateStoreProfile = functions.https.onCall(async (data, context) => {
  if (!context || !context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
  }

  const vendorUid = context.auth.uid;
  const [userSnap, vendorSnap] = await Promise.all([
    db.ref(`users/${vendorUid}`).once("value"),
    db.ref(`vendors/${vendorUid}`).once("value"),
  ]);

  const user = userSnap.val();
  const vendor = vendorSnap.val();
  if (!user || user.role !== "vendor" || user.accountStatus === "suspended") {
    throw new functions.https.HttpsError("permission-denied", "Active vendor role required.");
  }
  if (!vendor) {
    throw new functions.https.HttpsError("not-found", "Vendor profile not found.");
  }
  if (vendor.approvalStatus !== "approved") {
    throw new functions.https.HttpsError("permission-denied", "Only approved vendors can update live store profile metadata.");
  }

  const storeName = assertBoundedString(data?.storeName, "storeName", { min: 1, max: 140 });
  const phone = assertBoundedString(data?.phone ?? "", "phone", { min: 0, max: 40, required: false });
  const category = assertBoundedString(data?.category || vendor.category || "Solar Energy", "category", { min: 1, max: 80 });
  const businessAddress = assertBoundedString(data?.businessAddress ?? "", "businessAddress", { min: 0, max: 300, required: false });
  const description = assertBoundedString(data?.description ?? "", "description", { min: 0, max: 1000, required: false });

  const nowIso = new Date().toISOString();
  const updates = {
    [`vendors/${vendorUid}/storeName`]: storeName,
    [`vendors/${vendorUid}/phone`]: phone,
    [`vendors/${vendorUid}/category`]: category,
    [`vendors/${vendorUid}/businessAddress`]: businessAddress,
    [`vendors/${vendorUid}/description`]: description,
    [`vendors/${vendorUid}/updatedAt`]: nowIso,
  };

  let syncedProductsCount = 0;
  let syncedPublicProductsCount = 0;
  const vendorProductsSnap = await db.ref("products").orderByChild("userId").equalTo(vendorUid).once("value");
  if (vendorProductsSnap.exists()) {
    const prodMap = vendorProductsSnap.val() || {};
    for (const [prodId, prod] of Object.entries(prodMap)) {
      if (!prod || prod.userId !== vendorUid) continue;
      updates[`products/${prodId}/vendorName`] = storeName;
      updates[`products/${prodId}/updatedAt`] = nowIso;
      syncedProductsCount++;

      if (prod.status === "approved" && !prod.archivedByVendor && !prod.archivedOwnerDeleted) {
        updates[`public_products/${prodId}/vendorName`] = storeName;
        updates[`public_products/${prodId}/updatedAt`] = nowIso;
        syncedPublicProductsCount++;
      }
    }
  }

  await db.ref().update(updates);
  return {
    ok: true,
    storeName,
    syncedProductsCount,
    syncedPublicProductsCount,
  };
});

/**
 * Approved Vendor: Create, edit, or resubmit a product safely.
 * - Preserves active reservations & restoredOrders history.
 * - Blocks reducing stock below active non-expired reservations.
 * - Requires admin re-approval when content/pricing changes on approved products,
 *   while allowing stock-only inventory updates to sync live.
 */
exports.vendorUpsertProduct = functions.https.onCall(async (data, context) => {
  if (!context || !context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
  }

  const vendorUid = context.auth.uid;
  const { user, vendor } = await assertApprovedActiveVendor(vendorUid);

  const productId = data?.productId
    ? assertBoundedString(data.productId, "productId", { min: 2, max: 128 })
    : null;
  const resubmit = data?.resubmit === true;

  const productName = assertBoundedString(data?.productName, "productName", { min: 1, max: 180 });
  const category = assertBoundedString(data?.category || "Solar Energy", "category", { min: 1, max: 80 });
  const priceCents = toCents(data?.price);
  if (priceCents === null) {
    throw new functions.https.HttpsError("invalid-argument", "Price must be a valid non-negative number.");
  }
  const price = fromCents(priceCents);
  const stockNum = Number(data?.stock);
  if (!Number.isInteger(stockNum) || stockNum < 0 || stockNum > 1000000) {
    throw new functions.https.HttpsError("invalid-argument", "Stock must be a non-negative integer.");
  }
  const rawEco = Number(data?.ecoRating ?? 8);
  const ecoRating = String(Number.isFinite(rawEco) ? Math.min(Math.max(Math.round(rawEco), 1), 10) : 8);
  const productImage = assertBoundedString(data?.productImage ?? "", "productImage", { min: 0, max: 1000, required: false });
  const description = assertBoundedString(data?.description ?? "", "description", { min: 0, max: 4000, required: false });

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const resolvedVendorName = vendor.storeName || vendor.businessName || user.name || "Verified Vendor";

  if (!productId) {
    const newRef = db.ref("products").push();
    const newId = newRef.key;
    await newRef.set({
      productName,
      price,
      category,
      stock: stockNum,
      ecoRating,
      productImage,
      imageURL: productImage,
      description,
      userId: vendorUid,
      vendorName: resolvedVendorName,
      status: "pending",
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return {
      ok: true,
      created: true,
      productId: newId,
      status: "pending",
      availableStock: stockNum,
      moderationRequired: true,
    };
  }

  const prodRef = db.ref(`products/${productId}`);
  let errCode = null;
  let errMessage = null;
  let finalStatus = "pending";
  let moderationRequired = false;

  const tx = await prodRef.transaction((curr) => {
    if (curr === null) return null;

    if (curr.userId !== vendorUid) {
      errCode = "permission-denied";
      errMessage = "You can only edit products owned by your store.";
      return;
    }
    if (curr.archivedByVendor || curr.archivedOwnerDeleted) {
      errCode = "failed-precondition";
      errMessage = "Archived products cannot be edited.";
      return;
    }

    const reservations = curr.reservations && typeof curr.reservations === "object" ? curr.reservations : {};
    let activeReserved = 0;
    for (const res of Object.values(reservations)) {
      if (res && res.status === "reserved" && Number(res.expiresAt) > nowMs) {
        activeReserved += Math.max(0, Number(res.quantity) || 0);
      }
    }

    if (stockNum < activeReserved) {
      errCode = "failed-precondition";
      errMessage = `Stock (${stockNum}) cannot be lowered below ${activeReserved} active reserved unit(s).`;
      return;
    }

    const currStatus = curr.status || "pending";
    if (currStatus === "rejected") {
      if (!resubmit) {
        errCode = "failed-precondition";
        errMessage = "Rejected products require resubmission to re-enter admin review.";
        return;
      }
      finalStatus = "pending";
      moderationRequired = true;
      curr.lastRejectionReason = curr.rejectionReason || curr.lastRejectionReason || null;
      curr.rejectionReason = null;
      curr.resubmittedAt = nowIso;
    } else if (currStatus === "approved") {
      const currPriceCents = toCents(curr.price);
      const currImage = String(curr.productImage || curr.imageURL || "").trim();
      const currCategory = curr.category ? String(curr.category).trim() : "";
      const categoryChanged = currCategory
        ? currCategory !== category
        : !["Solar Energy", "Environmental"].includes(category);
      const contentChanged =
        String(curr.productName || curr.name || "").trim() !== productName ||
        categoryChanged ||
        currPriceCents !== priceCents ||
        String(curr.ecoRating || "8") !== ecoRating ||
        currImage !== productImage ||
        String(curr.description || "").trim() !== description;

      if (contentChanged) {
        finalStatus = "pending";
        moderationRequired = true;
        curr.editedAfterApprovalAt = nowIso;
      } else {
        finalStatus = "approved";
        moderationRequired = false;
      }
    } else {
      finalStatus = "pending";
      moderationRequired = true;
    }

    curr.productName = productName;
    curr.category = category;
    curr.price = price;
    curr.stock = stockNum;
    curr.ecoRating = ecoRating;
    curr.productImage = productImage;
    curr.imageURL = productImage;
    curr.description = description;
    curr.vendorName = resolvedVendorName;
    curr.status = finalStatus;
    curr.updatedAt = nowIso;
    return curr;
  });

  if (errCode) {
    throw new functions.https.HttpsError(errCode, errMessage);
  }
  if (!tx.committed || !tx.snapshot.exists()) {
    throw new functions.https.HttpsError("not-found", "Product not found.");
  }

  const updatedProd = tx.snapshot.val();
  const availStock = computeAvailableStock(updatedProd, nowMs);
  if (finalStatus === "approved") {
    await db.ref(`public_products/${productId}`).set(buildPublicProductPayload(productId, updatedProd, vendor, nowMs));
  } else {
    await db.ref(`public_products/${productId}`).remove();
  }

  return {
    ok: true,
    created: false,
    productId,
    status: finalStatus,
    availableStock: availStock,
    moderationRequired,
  };
});

/**
 * Approved Vendor: Safely delete or archive an owned product.
 * - Blocks deletion when active non-expired reservations exist.
 * - Archives non-destructively when referenced by historical orders or restoredOrders,
 *   removing it from /public_products while preserving historical integrity.
 * - Allows deletion when restoredOrders exist without remaining active reservations.
 */
exports.vendorDeleteProduct = functions.https.onCall(async (data, context) => {
  if (!context || !context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
  }

  const vendorUid = context.auth.uid;
  await assertApprovedActiveVendor(vendorUid);
  const productId = assertBoundedString(data?.productId, "productId", { min: 2, max: 128 });

  const [prodSnap, vendorOrdersSnap] = await Promise.all([
    db.ref(`products/${productId}`).once("value"),
    db.ref("orders").orderByChild("vendorId").equalTo(vendorUid).once("value"),
  ]);

  if (!prodSnap.exists()) {
    await db.ref(`public_products/${productId}`).remove();
    return { ok: true, productId, alreadyDeleted: true, archived: false };
  }

  const prod = prodSnap.val();
  if (prod.userId !== vendorUid) {
    throw new functions.https.HttpsError("permission-denied", "You can only delete products owned by your store.");
  }
  if (prod.archivedByVendor === true) {
    await db.ref(`public_products/${productId}`).remove();
    return { ok: true, productId, alreadyDeleted: true, archived: true };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const hasActiveReservations =
    prod.reservations &&
    typeof prod.reservations === "object" &&
    Object.values(prod.reservations).some((r) => r && r.status === "reserved" && Number(r.expiresAt) > nowMs);

  if (hasActiveReservations) {
    throw new functions.https.HttpsError(
      "failed-precondition",
      "Cannot delete product while customers have active checkout reservations."
    );
  }

  const vendorOrders = vendorOrdersSnap.val() || {};
  const referencedByOrder = Object.values(vendorOrders).some((order) => {
    if (!order || typeof order !== "object") return false;
    if (order.productId === productId) return true;
    return Array.isArray(order.items) && order.items.some((item) => item?.productId === productId);
  });
  const hasRestorationHistory = Boolean(prod.restoredOrders && typeof prod.restoredOrders === "object" && Object.keys(prod.restoredOrders).length > 0);

  if (referencedByOrder || hasRestorationHistory) {
    await db.ref().update({
      [`products/${productId}/status`]: "rejected",
      [`products/${productId}/archivedByVendor`]: true,
      [`products/${productId}/archivedAt`]: nowIso,
      [`products/${productId}/updatedAt`]: nowIso,
      [`public_products/${productId}`]: null,
    });
    return { ok: true, productId, archived: true, deleted: false };
  }

  await db.ref().update({
    [`products/${productId}`]: null,
    [`public_products/${productId}`]: null,
  });
  return { ok: true, productId, archived: false, deleted: true };
});

// ─── RTDB Trigger: Mirror Approved Products ──────────────────────────────────

exports.syncPublicProductOnWrite = functions.database
  .ref("/products/{productId}")
  .onWrite(async (change, context) => {
    const productId = context.params.productId;
    const publicRef = db.ref(`public_products/${productId}`);

    if (!change.after.exists()) {
      await publicRef.remove();
      return null;
    }

    const product = change.after.val();
    if (!product || product.status !== "approved" || !product.userId) {
      await publicRef.remove();
      return null;
    }

    const vendorSnap = await db.ref(`vendors/${product.userId}`).once("value");
    const vendor = vendorSnap.val();
    if (!vendor || vendor.approvalStatus !== "approved") {
      await publicRef.remove();
      return null;
    }

    await publicRef.set(buildPublicProductPayload(productId, product, vendor));
    return null;
  });

// ─── Admin Operations (Idempotent + Partial Failure Recovery) ────────────────

async function syncVendorClaimsSafe(vendorUid, approvalStatus) {
  try {
    const authUser = await admin.auth().getUser(vendorUid);
    const existingClaims = authUser.customClaims || {};
    await admin.auth().setCustomUserClaims(vendorUid, {
      ...existingClaims,
      role: "vendor",
      vendorStatus: approvalStatus,
      admin: existingClaims.admin === true,
    });
    return { ok: true, error: null };
  } catch (err) {
    functions.logger.warn("Vendor custom claims sync deferred:", vendorUid, err.message);
    return { ok: false, error: "Custom claims sync pending; retry via adminRetryOperation." };
  }
}

/**
 * Admin: Approve, reject, suspend, or reactivate a vendor.
 * Explicitly separates RTDB multi-location updates from Firebase Auth custom claims,
 * recording operation state under /admin_operations/{operationId} for recovery.
 */
exports.adminSetVendorStatus = functions.https.onCall(async (data, context) => {
  assertAdmin(context);

  const vendorUid = assertBoundedString(data?.vendorUid, "vendorUid", { min: 3, max: 128 });
  const newStatus = assertBoundedString(data?.newStatus, "newStatus", { min: 4, max: 20 });
  const reason = assertBoundedString(data?.reason, "reason", { min: 0, max: 500, required: false });
  const operationKey = assertBoundedString(data?.operationKey, "operationKey", { min: 0, max: 128, required: false })
    .replace(/[^a-zA-Z0-9_-]/g, "");

  if (!ALLOWED_VENDOR_STATUSES.has(newStatus)) {
    throw new functions.https.HttpsError("invalid-argument", "Invalid vendor status.");
  }

  const opId = operationKey || `vendor_${vendorUid}_${newStatus}_${Date.now()}`;
  const opRef = db.ref(`admin_operations/${opId}`);

  // Idempotency check if operationKey provided
  if (operationKey) {
    const existingOp = await opRef.once("value");
    if (existingOp.exists() && existingOp.val()?.status === "completed") {
      return { ok: true, operationId: opId, vendorUid, approvalStatus: newStatus, alreadyCompleted: true };
    }
  }

  const vendorSnap = await db.ref(`vendors/${vendorUid}`).once("value");
  if (!vendorSnap.exists()) {
    throw new functions.https.HttpsError("not-found", "Vendor profile not found.");
  }
  const vendor = vendorSnap.val();
  const nowIso = new Date().toISOString();

  // Step 1: RTDB Multi-Location Update (atomic within RTDB)
  const updates = {
    [`vendors/${vendorUid}/approvalStatus`]: newStatus,
    [`vendors/${vendorUid}/statusUpdatedAt`]: nowIso,
    [`users/${vendorUid}/accountStatus`]: newStatus === "suspended" ? "suspended" : "active",
    [`users/${vendorUid}/updatedAt`]: nowIso,
  };

  if (newStatus === "approved") {
    updates[`vendors/${vendorUid}/approvedBy`] = context.auth.uid;
    updates[`vendors/${vendorUid}/approvedAt`] = nowIso;
    updates[`vendors/${vendorUid}/rejectionReason`] = null;
    updates[`vendors/${vendorUid}/suspendedBy`] = null;
    updates[`vendors/${vendorUid}/suspensionReason`] = null;
  } else if (newStatus === "rejected") {
    updates[`vendors/${vendorUid}/rejectionReason`] = reason || "Application did not meet marketplace verification standards.";
    updates[`vendors/${vendorUid}/reviewedBy`] = context.auth.uid;
    updates[`vendors/${vendorUid}/reviewedAt`] = nowIso;
  } else if (newStatus === "suspended") {
    updates[`vendors/${vendorUid}/suspendedBy`] = context.auth.uid;
    updates[`vendors/${vendorUid}/suspendedAt`] = nowIso;
    updates[`vendors/${vendorUid}/suspensionReason`] = reason || "Suspended by administrator.";
  }

  const vendorProductsSnap = await db.ref("products").orderByChild("userId").equalTo(vendorUid).once("value");
  if (vendorProductsSnap.exists()) {
    const vendorProducts = vendorProductsSnap.val();
    for (const [prodId, prod] of Object.entries(vendorProducts)) {
      if (newStatus === "approved" && prod && prod.status === "approved") {
        updates[`public_products/${prodId}`] = buildPublicProductPayload(prodId, prod, vendor);
      } else {
        updates[`public_products/${prodId}`] = null;
      }
    }
  }

  await opRef.set({
    operationId: opId,
    type: "vendor_status",
    targetUid: vendorUid,
    targetStatus: newStatus,
    actorUid: context.auth.uid,
    rtdbUpdated: false,
    claimsUpdated: false,
    publicProductsSynced: false,
    retryCount: 0,
    status: "in_progress",
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await db.ref().update(updates);
  await opRef.update({ rtdbUpdated: true, publicProductsSynced: true, updatedAt: new Date().toISOString() });

  // Step 2: Separate Auth Custom Claims Update (non-atomic with RTDB; track partial state)
  const claimsResult = await syncVendorClaimsSafe(vendorUid, newStatus);
  await opRef.update({
    claimsUpdated: claimsResult.ok,
    status: claimsResult.ok ? "completed" : "partial_claims_pending",
    lastError: claimsResult.error,
    originalError: claimsResult.error || null,
    updatedAt: new Date().toISOString(),
  });

  return {
    ok: true,
    operationId: opId,
    vendorUid,
    approvalStatus: newStatus,
    claimsSynced: claimsResult.ok,
    partialFailure: !claimsResult.ok,
  };
});

/**
 * Admin: Retry/recover an eligible partial-failure admin_operations entry.
 * Uses an RTDB transaction lock to prevent concurrent retries and refuses permanently failed ops.
 */
exports.adminRetryOperation = functions.https.onCall(async (data, context) => {
  assertAdmin(context);
  const operationId = assertBoundedString(data?.operationId, "operationId", { min: 3, max: 160 });
  const opRef = db.ref(`admin_operations/${operationId}`);

  let notFound = false;
  let alreadyCompleted = false;
  let permanentFailure = false;
  let concurrentRetry = false;
  let ineligibleReason = null;
  const nowMs = Date.now();

  const lockTx = await opRef.transaction((curr) => {
    if (curr === null) {
      return null;
    }
    if (curr.status === "completed") {
      alreadyCompleted = true;
      return;
    }
    if (curr.status === "failed" || curr.permanentFailure === true) {
      permanentFailure = true;
      return;
    }
    if (curr.retryInProgress === true && nowMs - (Number(curr.retryStartedAtMs) || 0) < 30000) {
      concurrentRetry = true;
      return;
    }

    const isClaimsRetry =
      curr.status === "partial_claims_pending" &&
      ["vendor_status", "user_role", "user_account_status", "vendor_reconcile"].includes(curr.type);
    const isDeleteRtdbRetry =
      curr.status === "partial_rtdb_pending" &&
      curr.type === "user_delete" &&
      curr.authDeleted === true;

    if (!isClaimsRetry && !isDeleteRtdbRetry) {
      ineligibleReason = `Operation status "${curr.status}" is not eligible for retry.`;
      return;
    }

    curr.retryInProgress = true;
    curr.retryStartedAtMs = nowMs;
    curr.lastRetryAt = new Date(nowMs).toISOString();
    curr.lastRetryBy = context.auth.uid;
    curr.retryCount = (Number(curr.retryCount) || 0) + 1;
    curr.originalError = curr.originalError || curr.lastError || null;
    return curr;
  });

  if (!lockTx.snapshot.exists()) {
    notFound = true;
  }
  if (notFound) {
    throw new functions.https.HttpsError("not-found", "Operation record not found.");
  }
  if (alreadyCompleted) {
    return { ok: true, operationId, status: "completed", alreadyCompleted: true };
  }
  if (permanentFailure) {
    throw new functions.https.HttpsError(
      "failed-precondition",
      "Permanently failed operations cannot be automatically retried."
    );
  }
  if (concurrentRetry) {
    throw new functions.https.HttpsError(
      "aborted",
      "A retry for this operation is already in progress."
    );
  }
  if (ineligibleReason || !lockTx.committed) {
    throw new functions.https.HttpsError(
      "failed-precondition",
      ineligibleReason || "Operation is not eligible for retry."
    );
  }

  const op = lockTx.snapshot.val();

  if ((op.type === "vendor_status" || op.type === "vendor_reconcile") && op.targetUid) {
    const vSnap = await db.ref(`vendors/${op.targetUid}`).once("value");
    const vStatus = vSnap.val()?.approvalStatus || op.targetStatus || "pending";
    const claimsResult = await syncVendorClaimsSafe(op.targetUid, vStatus);
    const nextStatus = claimsResult.ok ? "completed" : "partial_claims_pending";
    await opRef.update({
      retryInProgress: false,
      claimsUpdated: claimsResult.ok,
      status: nextStatus,
      lastError: claimsResult.error,
      updatedAt: new Date().toISOString(),
    });
    return {
      ok: claimsResult.ok,
      operationId,
      status: nextStatus,
      claimsSynced: claimsResult.ok,
      retryCount: op.retryCount,
    };
  }

  if (op.type === "user_role" && op.targetUid) {
    const uSnap = await db.ref(`users/${op.targetUid}`).once("value");
    const role = uSnap.val()?.role || op.targetRole || "customer";
    let vendorStatus = null;
    if (role === "vendor") {
      const vSnap = await db.ref(`vendors/${op.targetUid}`).once("value");
      vendorStatus = vSnap.val()?.approvalStatus || "pending";
    }
    try {
      const authUser = await admin.auth().getUser(op.targetUid);
      const existingClaims = authUser.customClaims || {};
      await admin.auth().setCustomUserClaims(op.targetUid, {
        ...existingClaims,
        role,
        admin: role === "admin",
        vendorStatus,
      });
      await opRef.update({
        retryInProgress: false,
        claimsUpdated: true,
        status: "completed",
        lastError: null,
        updatedAt: new Date().toISOString(),
      });
      return { ok: true, operationId, status: "completed", claimsSynced: true, retryCount: op.retryCount };
    } catch (err) {
      await opRef.update({
        retryInProgress: false,
        claimsUpdated: false,
        status: "partial_claims_pending",
        lastError: "Retry failed.",
        updatedAt: new Date().toISOString(),
      });
      return { ok: false, operationId, status: "partial_claims_pending", claimsSynced: false, retryCount: op.retryCount };
    }
  }

  if (op.type === "user_account_status" && op.targetUid) {
    const uSnap = await db.ref(`users/${op.targetUid}`).once("value");
    const accStatus = uSnap.val()?.accountStatus || op.targetStatus || "active";
    try {
      const authUser = await admin.auth().getUser(op.targetUid);
      const existingClaims = authUser.customClaims || {};
      await admin.auth().setCustomUserClaims(op.targetUid, {
        ...existingClaims,
        accountStatus: accStatus,
      });
      await opRef.update({
        retryInProgress: false,
        claimsUpdated: true,
        status: "completed",
        lastError: null,
        updatedAt: new Date().toISOString(),
      });
      return { ok: true, operationId, status: "completed", claimsSynced: true, retryCount: op.retryCount };
    } catch (err) {
      await opRef.update({
        retryInProgress: false,
        claimsUpdated: false,
        status: "partial_claims_pending",
        lastError: "Retry failed.",
        updatedAt: new Date().toISOString(),
      });
      return { ok: false, operationId, status: "partial_claims_pending", claimsSynced: false, retryCount: op.retryCount };
    }
  }

  if (op.type === "user_delete" && op.targetUid) {
    try {
      const cleanup = await buildUserDeleteRtdbCleanup(op.targetUid, Date.now());
      await db.ref().update(cleanup.rtdbCleanupUpdates);
      await opRef.update({
        retryInProgress: false,
        rtdbCleaned: true,
        status: "completed",
        lastError: null,
        updatedAt: new Date().toISOString(),
      });
      return { ok: true, operationId, status: "completed", rtdbCleaned: true, retryCount: op.retryCount };
    } catch (err) {
      await opRef.update({
        retryInProgress: false,
        rtdbCleaned: false,
        status: "partial_rtdb_pending",
        lastError: "RTDB cleanup retry failed.",
        updatedAt: new Date().toISOString(),
      });
      return { ok: false, operationId, status: "partial_rtdb_pending", rtdbCleaned: false, retryCount: op.retryCount };
    }
  }

  await opRef.update({ retryInProgress: false });
  throw new functions.https.HttpsError("failed-precondition", "Unsupported operation recovery type.");
});

/**
 * Admin: Approve or reject a product listing.
 * Strictly requires vendor approvalStatus === 'approved' before publishing.
 */
exports.adminSetProductStatus = functions.https.onCall(async (data, context) => {
  assertAdmin(context);

  const productId = assertBoundedString(data?.productId, "productId", { min: 2, max: 128 });
  const newStatus = assertBoundedString(data?.newStatus, "newStatus", { min: 4, max: 20 });
  if (!ALLOWED_PRODUCT_STATUSES.has(newStatus)) {
    throw new functions.https.HttpsError("invalid-argument", "Invalid product status.");
  }

  const productSnap = await db.ref(`products/${productId}`).once("value");
  if (!productSnap.exists()) {
    throw new functions.https.HttpsError("not-found", "Product not found.");
  }
  const product = productSnap.val();
  const vendorUid = product.userId || "";
  let vendor = null;

  if (newStatus === "approved") {
    if (!vendorUid) {
      throw new functions.https.HttpsError("failed-precondition", "Cannot approve product without a verified vendor owner.");
    }
    const vendorSnap = await db.ref(`vendors/${vendorUid}`).once("value");
    vendor = vendorSnap.val();
    if (!vendor || vendor.approvalStatus !== "approved") {
      throw new functions.https.HttpsError("failed-precondition", "Cannot approve product while its vendor is not approved.");
    }
  }

  const nowIso = new Date().toISOString();
  const updates = {
    [`products/${productId}/status`]: newStatus,
    [`products/${productId}/reviewedBy`]: context.auth.uid,
    [`products/${productId}/reviewedAt`]: nowIso,
    [`products/${productId}/updatedAt`]: nowIso,
    [`public_products/${productId}`]:
      newStatus === "approved" ? buildPublicProductPayload(productId, product, vendor) : null,
  };

  await db.ref().update(updates);
  return { ok: true, productId, status: newStatus };
});

/**
 * Admin: Assign a user role safely (handling vendor profile initialization,
 * vendor demotion product unpublishing, and Auth custom claims sync).
 */
exports.adminSetUserRole = functions.https.onCall(async (data, context) => {
  assertAdmin(context);

  const targetUid = assertBoundedString(data?.targetUid, "targetUid", { min: 2, max: 128 });
  const newRole = assertBoundedString(data?.newRole, "newRole", { min: 4, max: 20 });

  if (!ALLOWED_ROLES.has(newRole)) {
    throw new functions.https.HttpsError("invalid-argument", "Invalid target role.");
  }
  if (targetUid === context.auth.uid && newRole !== "admin") {
    throw new functions.https.HttpsError("failed-precondition", "Administrators cannot demote their own active account.");
  }

  const [userSnap, vendorSnap] = await Promise.all([
    db.ref(`users/${targetUid}`).once("value"),
    db.ref(`vendors/${targetUid}`).once("value"),
  ]);
  if (!userSnap.exists()) {
    throw new functions.https.HttpsError("not-found", "Target user profile not found.");
  }

  const existingUser = userSnap.val() || {};
  const previousRole = existingUser.role || "customer";
  const existingVendor = vendorSnap.exists() ? vendorSnap.val() : null;
  const nowIso = new Date().toISOString();
  const opId = `role_${targetUid}_${Date.now()}`;
  const opRef = db.ref(`admin_operations/${opId}`);

  const updates = {
    [`users/${targetUid}/role`]: newRole,
    [`users/${targetUid}/updatedAt`]: nowIso,
    [`users/${targetUid}/roleUpdatedBy`]: context.auth.uid,
  };

  let claimVendorStatus = null;
  let unpublishedProductsCount = 0;

  // Transition INTO vendor: initialize pending vendor profile & never auto-approve
  if (newRole === "vendor") {
    if (!existingVendor) {
      const ownerName =
        existingUser.name ||
        [existingUser.firstName, existingUser.lastName].filter(Boolean).join(" ").trim() ||
        existingUser.email ||
        "Vendor";
      updates[`vendors/${targetUid}`] = {
        vendorId: targetUid,
        ownerUid: targetUid,
        ownerName,
        email: existingUser.email || "",
        storeName: existingUser.storeName || (ownerName ? `${ownerName}'s Store` : "Vendor Store"),
        description: existingUser.description || "Pending vendor verification.",
        category: existingUser.category || "Environmental",
        phone: existingUser.phone || "",
        businessAddress: existingUser.businessAddress || "",
        approvalStatus: "pending",
        statusUpdatedAt: nowIso,
        createdAt: existingUser.createdAt || nowIso,
      };
      claimVendorStatus = "pending";
    } else if (previousRole !== "vendor") {
      // Switching back to vendor from another role requires re-approval unless already rejected/suspended
      const safeVendorStatus =
        existingVendor.approvalStatus === "rejected" || existingVendor.approvalStatus === "suspended"
          ? existingVendor.approvalStatus
          : "pending";
      updates[`vendors/${targetUid}/approvalStatus`] = safeVendorStatus;
      updates[`vendors/${targetUid}/statusUpdatedAt`] = nowIso;
      updates[`vendors/${targetUid}/ownerUid`] = existingVendor.ownerUid || targetUid;
      updates[`vendors/${targetUid}/vendorId`] = existingVendor.vendorId || targetUid;
      claimVendorStatus = safeVendorStatus;

      // Ensure no stale public listings remain active while vendor awaits approval
      const vendorProductsSnap = await db.ref("products").orderByChild("userId").equalTo(targetUid).once("value");
      if (vendorProductsSnap.exists()) {
        for (const prodId of Object.keys(vendorProductsSnap.val())) {
          updates[`public_products/${prodId}`] = null;
          unpublishedProductsCount++;
        }
      }
    } else {
      claimVendorStatus = ALLOWED_VENDOR_STATUSES.has(existingVendor.approvalStatus)
        ? existingVendor.approvalStatus
        : "pending";
    }
  } else if (previousRole === "vendor") {
    // Leaving vendor role: suspend vendor profile & unpublish public products while preserving historical /products and /orders
    if (existingVendor) {
      updates[`vendors/${targetUid}/approvalStatus`] = "suspended";
      updates[`vendors/${targetUid}/statusUpdatedAt`] = nowIso;
      updates[`vendors/${targetUid}/suspendedBy`] = context.auth.uid;
      updates[`vendors/${targetUid}/suspendedAt`] = nowIso;
      updates[`vendors/${targetUid}/suspensionReason`] = "Account role changed by administrator.";
    }
    const vendorProductsSnap = await db.ref("products").orderByChild("userId").equalTo(targetUid).once("value");
    if (vendorProductsSnap.exists()) {
      for (const prodId of Object.keys(vendorProductsSnap.val())) {
        updates[`public_products/${prodId}`] = null;
        unpublishedProductsCount++;
      }
    }
  }

  await opRef.set({
    operationId: opId,
    type: "user_role",
    targetUid,
    previousRole,
    targetRole: newRole,
    actorUid: context.auth.uid,
    rtdbUpdated: false,
    claimsUpdated: false,
    unpublishedProductsCount,
    status: "in_progress",
    updatedAt: nowIso,
  });

  await db.ref().update(updates);

  let claimsOk = false;
  let lastError = null;
  try {
    const authUser = await admin.auth().getUser(targetUid);
    const existingClaims = authUser.customClaims || {};
    await admin.auth().setCustomUserClaims(targetUid, {
      ...existingClaims,
      role: newRole,
      admin: newRole === "admin",
      vendorStatus: claimVendorStatus,
    });
    claimsOk = true;
  } catch (err) {
    lastError = "Custom claims sync pending; retry via adminRetryOperation.";
  }

  await opRef.update({
    rtdbUpdated: true,
    claimsUpdated: claimsOk,
    status: claimsOk ? "completed" : "partial_claims_pending",
    lastError,
    updatedAt: new Date().toISOString(),
  });

  return {
    ok: true,
    operationId: opId,
    targetUid,
    previousRole,
    role: newRole,
    vendorStatus: claimVendorStatus,
    unpublishedProductsCount,
    claimsSynced: claimsOk,
    partialFailure: !claimsOk,
  };
});

/**
 * Admin: Suspend or reactivate a non-vendor user account (e.g. customer).
 * Vendor accounts remain governed strictly by adminSetVendorStatus.
 */
exports.adminSetUserAccountStatus = functions.https.onCall(async (data, context) => {
  assertAdmin(context);

  const targetUid = assertBoundedString(data?.targetUid, "targetUid", { min: 2, max: 128 });
  const newStatus = assertBoundedString(data?.newStatus, "newStatus", { min: 4, max: 20 });
  const reason = assertBoundedString(data?.reason, "reason", { min: 0, max: 500, required: false });
  const operationKey = assertBoundedString(data?.operationKey, "operationKey", { min: 0, max: 128, required: false })
    .replace(/[^a-zA-Z0-9_-]/g, "");

  if (!ALLOWED_ACCOUNT_STATUSES.has(newStatus)) {
    throw new functions.https.HttpsError("invalid-argument", "Invalid account status.");
  }
  if (targetUid === context.auth.uid && newStatus === "suspended") {
    throw new functions.https.HttpsError("failed-precondition", "Administrators cannot suspend their own active account.");
  }

  const userSnap = await db.ref(`users/${targetUid}`).once("value");
  if (!userSnap.exists()) {
    throw new functions.https.HttpsError("not-found", "Target user profile not found.");
  }

  const user = userSnap.val() || {};
  if (user.role === "vendor") {
    throw new functions.https.HttpsError(
      "failed-precondition",
      "Use Vendor Approvals to suspend or reactivate vendor accounts."
    );
  }

  const opId = operationKey || `acct_${targetUid}_${newStatus}_${Date.now()}`;
  const opRef = db.ref(`admin_operations/${opId}`);
  const nowIso = new Date().toISOString();

  await opRef.set({
    operationId: opId,
    type: "user_account_status",
    targetUid,
    targetStatus: newStatus,
    actorUid: context.auth.uid,
    rtdbUpdated: false,
    claimsUpdated: false,
    status: "in_progress",
    updatedAt: nowIso,
  });

  await db.ref(`users/${targetUid}`).update({
    accountStatus: newStatus,
    statusUpdatedAt: nowIso,
    statusUpdatedBy: context.auth.uid,
    suspensionReason: newStatus === "suspended" ? (reason || "Account suspended by administrator.") : null,
    updatedAt: nowIso,
  });

  let claimsOk = false;
  let lastError = null;
  try {
    const authUser = await admin.auth().getUser(targetUid);
    const existingClaims = authUser.customClaims || {};
    await admin.auth().setCustomUserClaims(targetUid, {
      ...existingClaims,
      accountStatus: newStatus,
    });
    claimsOk = true;
  } catch (err) {
    lastError = "Custom claims sync pending; retry via adminRetryOperation.";
  }

  await opRef.update({
    rtdbUpdated: true,
    claimsUpdated: claimsOk,
    status: claimsOk ? "completed" : "partial_claims_pending",
    lastError,
    updatedAt: new Date().toISOString(),
  });

  return {
    ok: true,
    operationId: opId,
    targetUid,
    accountStatus: newStatus,
    claimsSynced: claimsOk,
    partialFailure: !claimsOk,
  };
});

async function buildUserDeleteRtdbCleanup(targetUid, nowMs = Date.now()) {
  const [userSnap, vendorSnap, vendorProductsSnap, customerOrdersSnap, vendorOrdersSnap] = await Promise.all([
    db.ref(`users/${targetUid}`).once("value"),
    db.ref(`vendors/${targetUid}`).once("value"),
    db.ref("products").orderByChild("userId").equalTo(targetUid).once("value"),
    db.ref("orders").orderByChild("customerId").equalTo(targetUid).once("value"),
    db.ref("orders").orderByChild("vendorId").equalTo(targetUid).once("value"),
  ]);

  const customerOrders = customerOrdersSnap.val() || {};
  const vendorOrders = vendorOrdersSnap.val() || {};
  const distinctOrderIds = new Set([...Object.keys(customerOrders), ...Object.keys(vendorOrders)]);
  const preservedOrdersCount = distinctOrderIds.size;

  const referencedProductIds = new Set();
  for (const order of [...Object.values(customerOrders), ...Object.values(vendorOrders)]) {
    if (!order || typeof order !== "object") continue;
    if (order.productId) referencedProductIds.add(order.productId);
    if (Array.isArray(order.items)) {
      for (const item of order.items) {
        if (item?.productId) referencedProductIds.add(item.productId);
      }
    }
  }

  const nowIso = new Date(nowMs).toISOString();
  const rtdbCleanupUpdates = {
    [`users/${targetUid}`]: null,
    [`vendors/${targetUid}`]: null,
    [`carts/${targetUid}`]: null,
    [`wishlists/${targetUid}`]: null,
    [`checkout_sessions/${targetUid}`]: null,
  };

  let deletedProductsCount = 0;
  let archivedProductsCount = 0;
  const vendorProducts = vendorProductsSnap.val() || {};
  for (const [prodId, prod] of Object.entries(vendorProducts)) {
    rtdbCleanupUpdates[`public_products/${prodId}`] = null;
    const hasActiveReservations =
      prod?.reservations &&
      typeof prod.reservations === "object" &&
      Object.values(prod.reservations).some((r) => r && r.status === "reserved" && Number(r.expiresAt) > nowMs);

    if (referencedProductIds.has(prodId) || hasActiveReservations) {
      rtdbCleanupUpdates[`products/${prodId}/status`] = "rejected";
      rtdbCleanupUpdates[`products/${prodId}/archivedOwnerDeleted`] = true;
      rtdbCleanupUpdates[`products/${prodId}/updatedAt`] = nowIso;
      archivedProductsCount++;
    } else {
      rtdbCleanupUpdates[`products/${prodId}`] = null;
      deletedProductsCount++;
    }
  }

  return {
    userExists: userSnap.exists(),
    vendorExists: vendorSnap.exists(),
    rtdbCleanupUpdates,
    deletedProductsCount,
    archivedProductsCount,
    preservedOrdersCount,
    nowIso,
  };
}

/**
 * Admin: Securely delete a user account (Auth + associated RTDB user/vendor/cart/wishlist/unreferenced products),
 * while preserving historical order and financial records.
 */
exports.adminDeleteUser = functions.https.onCall(async (data, context) => {
  assertAdmin(context);

  const targetUid = assertBoundedString(data?.targetUid, "targetUid", { min: 2, max: 128 });
  const operationKey = assertBoundedString(data?.operationKey, "operationKey", { min: 0, max: 128, required: false })
    .replace(/[^a-zA-Z0-9_-]/g, "");

  if (targetUid === context.auth.uid) {
    throw new functions.https.HttpsError("failed-precondition", "You cannot delete your own active administrator account.");
  }

  let authExists = false;
  try {
    await admin.auth().getUser(targetUid);
    authExists = true;
  } catch (err) {
    if (err?.code !== "auth/user-not-found") {
      functions.logger.error("Failed checking target auth user:", targetUid, err.message);
      throw new functions.https.HttpsError("internal", "Unable to verify target authentication account.");
    }
  }

  const nowMs = Date.now();
  const {
    userExists,
    vendorExists,
    rtdbCleanupUpdates,
    deletedProductsCount,
    archivedProductsCount,
    preservedOrdersCount,
    nowIso,
  } = await buildUserDeleteRtdbCleanup(targetUid, nowMs);

  if (!userExists && !vendorExists && !authExists) {
    throw new functions.https.HttpsError("not-found", "Target user account not found.");
  }

  const opId = operationKey || `del_${targetUid}_${nowMs}`;
  const opRef = db.ref(`admin_operations/${opId}`);

  await opRef.set({
    operationId: opId,
    type: "user_delete",
    targetUid,
    actorUid: context.auth.uid,
    authDeleted: false,
    rtdbCleaned: false,
    deletedProductsCount,
    archivedProductsCount,
    preservedOrdersCount,
    status: "in_progress",
    updatedAt: nowIso,
  });

  // Step 1: Delete Firebase Auth user BEFORE removing RTDB records so a failed Auth deletion
  // never leaves an active login account orphaned from its profile.
  if (authExists) {
    try {
      await admin.auth().deleteUser(targetUid);
    } catch (authErr) {
      if (authErr?.code !== "auth/user-not-found") {
        functions.logger.error("Auth deletion failed for user:", targetUid, authErr.message);
        await opRef.update({
          status: "failed",
          lastError: "Firebase Auth account deletion failed; database records preserved.",
          updatedAt: new Date().toISOString(),
        });
        throw new functions.https.HttpsError(
          "internal",
          "Failed to delete Firebase Authentication account. No database records were removed."
        );
      }
    }
  }

  await opRef.update({ authDeleted: true, updatedAt: new Date().toISOString() });

  // Step 2: Atomic RTDB cleanup (recoverable via adminRetryOperation if transient error occurs)
  try {
    await db.ref().update(rtdbCleanupUpdates);
    await opRef.update({
      rtdbCleaned: true,
      status: "completed",
      lastError: null,
      updatedAt: new Date().toISOString(),
    });
  } catch (dbErr) {
    functions.logger.error("RTDB cleanup failed after Auth deletion:", targetUid, dbErr.message);
    await opRef.update({
      rtdbCleaned: false,
      status: "partial_rtdb_pending",
      lastError: "Auth deleted; RTDB cleanup pending retry via adminRetryOperation.",
      updatedAt: new Date().toISOString(),
    });
    return {
      ok: true,
      operationId: opId,
      targetUid,
      authDeleted: true,
      rtdbCleaned: false,
      partialFailure: true,
      deletedProductsCount,
      archivedProductsCount,
      preservedOrdersCount,
    };
  }

  return {
    ok: true,
    operationId: opId,
    targetUid,
    authDeleted: true,
    rtdbCleaned: true,
    partialFailure: false,
    deletedProductsCount,
    archivedProductsCount,
    preservedOrdersCount,
  };
});

// ─── Secure Reservation Checkout & Server-Side Payment Verification ───────────

/**
 * Step 1 of Checkout:
 * - Validates input types, payload bounds, auth & customer status
 * - Persists /checkout_sessions/{uid}/{idempotencyKey} for crash/timeout recovery
 * - Atomically reserves stock per product under /products/{id}/reservations/{reservationId}
 * - Recalculates prices & totals strictly from RTDB /products/{id}
 * - Creates multi-vendor split orders with paymentStatus: 'pending' (never 'paid'!)
 */
exports.processCheckout = functions.https.onCall(async (data, context) => {
  if (!context || !context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Please sign in to complete checkout.");
  }

  const uid = context.auth.uid;
  const rawKey = assertBoundedString(data?.idempotencyKey, "idempotencyKey", { min: 8, max: 120 });
  const idempotencyKey = rawKey.replace(/[^a-zA-Z0-9_-]/g, "");
  if (idempotencyKey.length < 8) {
    throw new functions.https.HttpsError("invalid-argument", "Invalid idempotencyKey format.");
  }

  const customerName = assertBoundedString(data?.customerName, "customerName", { min: 1, max: 120 });
  const customerPhone = assertBoundedString(data?.customerPhone, "customerPhone", { min: 0, max: 40, required: false });
  const shippingAddress = assertBoundedString(data?.shippingAddress, "shippingAddress", { min: 5, max: 500 });

  if (!Array.isArray(data?.items) || data.items.length === 0) {
    throw new functions.https.HttpsError("invalid-argument", "Cart items must be a non-empty list.");
  }
  if (data.items.length > MAX_CART_ITEMS) {
    throw new functions.https.HttpsError("invalid-argument", `Checkout is limited to ${MAX_CART_ITEMS} line items.`);
  }

  // Merge duplicate productIds and strictly validate integer quantities
  const requestedMap = new Map();
  for (const entry of data.items) {
    const productId = assertBoundedString(entry?.productId, "productId", { min: 2, max: 128 });
    const qty = Number(entry?.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
      throw new functions.https.HttpsError("invalid-argument", "Item quantity must be an integer between 1 and 99.");
    }
    requestedMap.set(productId, (requestedMap.get(productId) || 0) + qty);
  }

  const userSnap = await db.ref(`users/${uid}`).once("value");
  const userProfile = userSnap.val() || {};
  if (userProfile.accountStatus === "suspended") {
    throw new functions.https.HttpsError("permission-denied", "Your account is currently suspended.");
  }

  const sessionRef = db.ref(`checkout_sessions/${uid}/${idempotencyKey}`);
  const nowMs = Date.now();
  let existingSession = null;

  // Transactionally acquire or inspect checkout session for idempotency & crash recovery
  const lockTx = await sessionRef.transaction((current) => {
    if (current) {
      if (current.status === "orders_created" || current.status === "payment_settled") {
        existingSession = current;
        return; // already created — return idempotently
      }
      if (current.status === "reserving" && nowMs - (current.updatedAt || 0) < STALE_LOCK_MS) {
        existingSession = current;
        return; // active in-flight execution
      }
      if (current.status === "reserved" && Array.isArray(current.reservations) && Number(current.expiresAt) > nowMs) {
        existingSession = current;
        return current; // recover existing valid reservations without double-reserving
      }
    }
    return {
      idempotencyKey,
      uid,
      status: "reserving",
      startedAt: nowMs,
      updatedAt: nowMs,
      reservations: [],
    };
  });

  if (existingSession && (existingSession.status === "orders_created" || existingSession.status === "payment_settled")) {
    return {
      ok: true,
      alreadyProcessed: true,
      checkoutState: existingSession.status,
      orderIds: existingSession.orderIds || [],
      groupId: existingSession.groupId || null,
      total: existingSession.total || 0,
      paymentStatus: existingSession.paymentStatus || "pending",
    };
  }

  if (existingSession && existingSession.status === "reserving") {
    throw new functions.https.HttpsError("aborted", "Checkout is already processing for this request.");
  }

  if (!lockTx.committed) {
    throw new functions.https.HttpsError("aborted", "Unable to start checkout session. Please retry.");
  }

  const recoveredReserved = existingSession && existingSession.status === "reserved" ? existingSession : null;
  const reservedRecords = [];

  try {
    // Load authoritative product & vendor state
    const validatedItems = [];
    const vendorCache = new Map();

    for (const [productId, qty] of requestedMap.entries()) {
      const prodSnap = await db.ref(`products/${productId}`).once("value");
      if (!prodSnap.exists()) {
        throw new functions.https.HttpsError("not-found", "One or more products in your cart are no longer available.");
      }
      const product = prodSnap.val();
      if (product.status !== "approved" || product.archivedByVendor || product.archivedOwnerDeleted) {
        throw new functions.https.HttpsError("failed-precondition", `"${product.productName || "Item"}" is not available for purchase.`);
      }
      const vendorUid = product.userId || "";
      if (!vendorUid) {
        throw new functions.https.HttpsError("failed-precondition", `"${product.productName || "Item"}" lacks a verified vendor.`);
      }

      let vendor = vendorCache.get(vendorUid);
      if (!vendor) {
        const [vSnap, vUserSnap] = await Promise.all([
          db.ref(`vendors/${vendorUid}`).once("value"),
          db.ref(`users/${vendorUid}`).once("value"),
        ]);
        const vData = vSnap.exists() ? vSnap.val() : null;
        const vUser = vUserSnap.exists() ? vUserSnap.val() : null;
        vendor = vData && vUser?.accountStatus !== "suspended" ? vData : null;
        vendorCache.set(vendorUid, vendor);
      }
      if (!vendor || vendor.approvalStatus !== "approved") {
        throw new functions.https.HttpsError("failed-precondition", `Store for "${product.productName || "Item"}" is currently unavailable.`);
      }

      const unitPriceCents = toCents(product.price);
      if (unitPriceCents === null) {
        throw new functions.https.HttpsError("failed-precondition", "Product pricing is invalid.");
      }

      validatedItems.push({
        productId,
        productName: product.productName || product.name || "Eco Product",
        productImage: product.productImage || product.imageURL || "",
        category: product.category || "Environmental",
        vendorId: vendorUid,
        vendorName: vendor.storeName || vendor.businessName || product.vendorName || "Verified Vendor",
        unitPriceCents,
        quantity: qty,
        lineTotalCents: unitPriceCents * qty,
      });
    }

    if (recoveredReserved) {
      // Reuse persisted reservations from interrupted previous execution
      for (const r of recoveredReserved.reservations) {
        reservedRecords.push(r);
      }
    } else {
      // Reserve each product sequentially using per-product atomic reservation records
      for (const item of validatedItems) {
        const reservationId = `${idempotencyKey}_${item.productId}`.replace(/[^a-zA-Z0-9_-]/g, "");
        const resRecord = await reserveProductStock({
          productId: item.productId,
          reservationId,
          uid,
          idempotencyKey,
          quantity: item.quantity,
          nowMs,
        });
        reservedRecords.push(resRecord);
      }

      // Persist reserved state before order creation for crash recovery
      await sessionRef.update({
        status: "reserved",
        reservations: reservedRecords,
        expiresAt: nowMs + RESERVATION_TTL_MS,
        updatedAt: Date.now(),
      });
    }

    // Group validated items by vendorId into separate vendor orders
    const itemsByVendor = new Map();
    for (const item of validatedItems) {
      if (!itemsByVendor.has(item.vendorId)) itemsByVendor.set(item.vendorId, []);
      itemsByVendor.get(item.vendorId).push(item);
    }

    const SHIPPING_CENTS = 499;
    const CARBON_CENTS = 150;
    const nowIso = new Date().toISOString();
    const dateLabel = new Date(nowMs).toLocaleDateString();
    const groupId = db.ref("order_groups").push().key;

    const multiUpdates = {};
    const orderIds = [];
    let grandSubtotalCents = 0;

    // Update public available stock display
    for (const r of reservedRecords) {
      if (typeof r.availableAfter === "number") {
        multiUpdates[`public_products/${r.productId}/stock`] = r.availableAfter;
      }
    }

    let vendorIndex = 0;
    for (const [vendorId, vItems] of itemsByVendor.entries()) {
      const orderId = db.ref("orders").push().key;
      orderIds.push(orderId);

      const vendorSubtotalCents = vItems.reduce((sum, i) => sum + i.lineTotalCents, 0);
      grandSubtotalCents += vendorSubtotalCents;

      const orderShippingCents = vendorIndex === 0 ? SHIPPING_CENTS : 0;
      const orderCarbonCents = vendorIndex === 0 ? CARBON_CENTS : 0;
      const orderTotalCents = vendorSubtotalCents + orderShippingCents + orderCarbonCents;
      vendorIndex++;

      const vendorReservations = vItems.map((vi) => {
        const match = reservedRecords.find((r) => r.productId === vi.productId);
        return { productId: vi.productId, reservationId: match?.reservationId, quantity: vi.quantity };
      });

      multiUpdates[`orders/${orderId}`] = {
        orderId,
        groupId,
        customerId: uid,
        customerName,
        customerEmail: context.auth.token?.email || userProfile.email || "",
        customerPhone,
        shippingAddress,
        vendorId,
        vendorName: vItems[0].vendorName,
        items: vItems.map((i) => ({
          productId: i.productId,
          productName: i.productName,
          productImage: i.productImage,
          category: i.category,
          unitPrice: fromCents(i.unitPriceCents),
          quantity: i.quantity,
          lineTotal: fromCents(i.lineTotalCents),
        })),
        reservations: vendorReservations,
        productName: vItems.map((i) => `${i.productName} (x${i.quantity})`).join(", "),
        quantity: vItems.reduce((sum, i) => sum + i.quantity, 0),
        subtotal: fromCents(vendorSubtotalCents),
        shipping: fromCents(orderShippingCents),
        carbonOffset: fromCents(orderCarbonCents),
        amount: fromCents(orderTotalCents),
        total: fromCents(orderTotalCents),
        currency: "USD",
        orderStatus: "Pending",
        status: "Pending",
        // Payment starts strictly as 'pending' until verifyCheckoutPayment settles it
        paymentStatus: "pending",
        paymentMode: "simulated_test",
        paymentVerifiedServerSide: false,
        idempotencyKey,
        date: dateLabel,
        createdAt: nowIso,
        timestamp: nowMs,
      };
    }

    const grandTotal = fromCents(grandSubtotalCents + SHIPPING_CENTS + CARBON_CENTS);

    multiUpdates[`order_groups/${groupId}`] = {
      groupId,
      customerId: uid,
      customerName,
      orderIds,
      reservations: reservedRecords.map((r) => ({
        productId: r.productId,
        reservationId: r.reservationId,
        quantity: r.quantity,
      })),
      subtotal: fromCents(grandSubtotalCents),
      shipping: fromCents(SHIPPING_CENTS),
      carbonOffset: fromCents(CARBON_CENTS),
      total: grandTotal,
      paymentStatus: "pending",
      paymentMode: "simulated_test",
      idempotencyKey,
      createdAt: nowIso,
      timestamp: nowMs,
    };

    multiUpdates[`carts/${uid}`] = null;
    multiUpdates[`checkout_sessions/${uid}/${idempotencyKey}`] = {
      idempotencyKey,
      uid,
      status: "orders_created",
      orderIds,
      groupId,
      total: grandTotal,
      paymentStatus: "pending",
      reservations: reservedRecords,
      updatedAt: Date.now(),
    };

    await db.ref().update(multiUpdates);

    return {
      ok: true,
      alreadyProcessed: false,
      checkoutState: "orders_created",
      orderIds,
      groupId,
      total: grandTotal,
      paymentStatus: "pending",
      paymentMode: "simulated_test",
    };
  } catch (err) {
    // Release ONLY this checkout's reservations safely without overwriting other shoppers' stock
    for (const res of reservedRecords) {
      try {
        await releaseReservationIdempotent(res.productId, res.reservationId);
      } catch (releaseErr) {
        functions.logger.error("Failed releasing reservation", res.reservationId, releaseErr.message);
      }
    }

    await sessionRef.update({
      status: "failed",
      error: "Checkout did not complete.",
      updatedAt: Date.now(),
    });

    if (err instanceof functions.https.HttpsError) throw err;
    throw new functions.https.HttpsError("internal", "Checkout processing failed. Please try again.");
  }
});

/**
 * Step 2 of Checkout: Trusted Server-Side Payment Verification (Simulated/Test Mode).
 * Transitions orders from paymentStatus: 'pending' -> 'paid' (consuming reservations)
 * OR paymentStatus: 'failed' + orderStatus: 'Cancelled' (releasing reservations).
 */
exports.verifyCheckoutPayment = functions.https.onCall(async (data, context) => {
  if (!context || !context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
  }

  const uid = context.auth.uid;
  const groupId = assertBoundedString(data?.groupId, "groupId", { min: 3, max: 128 });
  const outcome = assertBoundedString(data?.simulateOutcome || "success", "simulateOutcome", { min: 4, max: 16 });
  if (!["success", "fail"].includes(outcome)) {
    throw new functions.https.HttpsError("invalid-argument", "Invalid simulateOutcome value.");
  }

  const groupRef = db.ref(`order_groups/${groupId}`);
  const groupSnap = await groupRef.once("value");
  if (!groupSnap.exists()) {
    throw new functions.https.HttpsError("not-found", "Order group not found.");
  }
  const initialGroup = groupSnap.val();
  if (initialGroup.customerId !== uid && context.auth.token?.admin !== true) {
    throw new functions.https.HttpsError("permission-denied", "You are not authorized to verify payment for this order.");
  }

  if (context.auth.token?.admin !== true && outcome === "success") {
    const uSnap = await db.ref(`users/${uid}`).once("value");
    if (uSnap.val()?.accountStatus === "suspended") {
      throw new functions.https.HttpsError("permission-denied", "Your account is currently suspended.");
    }
  }

  // Idempotent return if already settled
  if (initialGroup.paymentStatus === "paid" || initialGroup.paymentStatus === "failed") {
    return {
      ok: true,
      alreadySettled: true,
      groupId,
      orderIds: initialGroup.orderIds || [],
      paymentStatus: initialGroup.paymentStatus,
      paymentMode: "simulated_test",
    };
  }
  if (initialGroup.paymentStatus === "cancelled") {
    throw new functions.https.HttpsError("failed-precondition", "Cannot verify payment for a cancelled order.");
  }

  // Acquire concurrency lock on order_group
  const nowMs = Date.now();
  let alreadySettledState = null;
  let cancelledGroupState = false;
  let concurrentVerifyState = false;

  const groupLockTx = await groupRef.transaction((curr) => {
    if (curr === null) return null;
    if (curr.paymentStatus === "paid" || curr.paymentStatus === "failed") {
      alreadySettledState = curr;
      return;
    }
    if (curr.paymentStatus === "cancelled") {
      cancelledGroupState = true;
      return;
    }
    if (curr.paymentLock === true && nowMs - (Number(curr.paymentLockAtMs) || 0) < STALE_LOCK_MS) {
      concurrentVerifyState = true;
      return;
    }
    curr.paymentLock = true;
    curr.paymentLockAtMs = nowMs;
    return curr;
  });

  if (alreadySettledState) {
    return {
      ok: true,
      alreadySettled: true,
      groupId,
      orderIds: alreadySettledState.orderIds || [],
      paymentStatus: alreadySettledState.paymentStatus,
      paymentMode: "simulated_test",
    };
  }
  if (cancelledGroupState) {
    throw new functions.https.HttpsError("failed-precondition", "Cannot verify payment for a cancelled order.");
  }
  if (concurrentVerifyState || !groupLockTx.committed || !groupLockTx.snapshot.exists()) {
    throw new functions.https.HttpsError("aborted", "Payment verification is already in progress. Please wait.");
  }

  const group = groupLockTx.snapshot.val();
  const orderIds = Array.isArray(group.orderIds) ? group.orderIds : [];
  const lockedOrderIds = [];

  const releaseLocks = async () => {
    const unlockUpdates = {
      [`order_groups/${groupId}/paymentLock`]: null,
      [`order_groups/${groupId}/paymentLockAtMs`]: null,
    };
    for (const oid of lockedOrderIds) {
      unlockUpdates[`orders/${oid}/paymentLock`] = null;
    }
    try {
      await db.ref().update(unlockUpdates);
    } catch {
      // ignore unlock cleanup failures
    }
  };

  try {
    // Transactionally verify no order in the group has been cancelled and lock them during payment settlement
    for (const orderId of orderIds) {
      let orderCancelled = false;
      const oLockTx = await db.ref(`orders/${orderId}`).transaction((curr) => {
        if (curr === null) return null;
        const st = String(curr.orderStatus || curr.status || "Pending").trim().toLowerCase();
        if (st === "cancelled" || String(curr.paymentStatus || "").toLowerCase() === "cancelled") {
          orderCancelled = true;
          return;
        }
        curr.paymentLock = true;
        return curr;
      });
      if (orderCancelled) {
        throw new functions.https.HttpsError("failed-precondition", "Cannot complete payment because an order in this checkout was cancelled.");
      }
      if (!oLockTx.committed) {
        throw new functions.https.HttpsError("aborted", "Concurrent order update prevented payment verification. Please retry.");
      }
      lockedOrderIds.push(orderId);
    }

    const nowIso = new Date(nowMs).toISOString();
    const reservations = Array.isArray(group.reservations) ? group.reservations : [];
    const multiUpdates = {
      [`order_groups/${groupId}/paymentLock`]: null,
      [`order_groups/${groupId}/paymentLockAtMs`]: null,
    };

    if (outcome === "fail") {
      for (const res of reservations) {
        await releaseReservationIdempotent(res.productId, res.reservationId);
        const updatedProd = await db.ref(`products/${res.productId}`).once("value");
        if (updatedProd.exists()) {
          multiUpdates[`public_products/${res.productId}/stock`] = computeAvailableStock(updatedProd.val(), nowMs);
        }
      }

      multiUpdates[`order_groups/${groupId}/paymentStatus`] = "failed";
      multiUpdates[`order_groups/${groupId}/paymentMode`] = "simulated_test";
      multiUpdates[`order_groups/${groupId}/updatedAt`] = nowIso;

      for (const orderId of orderIds) {
        multiUpdates[`orders/${orderId}/paymentLock`] = null;
        multiUpdates[`orders/${orderId}/paymentStatus`] = "failed";
        multiUpdates[`orders/${orderId}/orderStatus`] = "Cancelled";
        multiUpdates[`orders/${orderId}/status`] = "Cancelled";
        multiUpdates[`orders/${orderId}/refundStatus`] = "not_required";
        multiUpdates[`orders/${orderId}/paymentMode`] = "simulated_test";
        multiUpdates[`orders/${orderId}/updatedAt`] = nowIso;
      }

      if (group.idempotencyKey) {
        multiUpdates[`checkout_sessions/${group.customerId}/${group.idempotencyKey}/paymentStatus`] = "failed";
        multiUpdates[`checkout_sessions/${group.customerId}/${group.idempotencyKey}/status`] = "payment_failed";
      }

      await db.ref().update(multiUpdates);
      return {
        ok: true,
        groupId,
        orderIds,
        paymentStatus: "failed",
        paymentMode: "simulated_test",
      };
    }

    // Payment success: atomically consume reservations and decrement stock
    const consumedEntries = [];
    for (const res of reservations) {
      const consumeRes = await consumeReservationIdempotent(
        res.productId,
        res.reservationId,
        nowMs,
        res.quantity
      );
      if (!consumeRes.consumed || consumeRes.insufficientStock) {
        for (const prev of consumedEntries) {
          await rollbackConsumedPaymentItem(prev.res.productId, prev.res.reservationId, prev.consumeRes, nowMs);
        }
        throw new functions.https.HttpsError(
          "failed-precondition",
          "Your 15-minute reservation expired and one or more items are no longer in stock. Please cancel this pending order or place a new order."
        );
      }
      consumedEntries.push({ res, consumeRes });
      if (typeof consumeRes.newAvailableStock === "number") {
        multiUpdates[`public_products/${res.productId}/stock`] = consumeRes.newAvailableStock;
      }
    }

    multiUpdates[`order_groups/${groupId}/paymentStatus`] = "paid";
    multiUpdates[`order_groups/${groupId}/paymentMode`] = "simulated_test";
    multiUpdates[`order_groups/${groupId}/paidAt`] = nowIso;

    for (const orderId of orderIds) {
      multiUpdates[`orders/${orderId}/paymentLock`] = null;
      multiUpdates[`orders/${orderId}/paymentStatus`] = "paid";
      multiUpdates[`orders/${orderId}/paymentVerifiedServerSide`] = true;
      multiUpdates[`orders/${orderId}/paymentMode`] = "simulated_test";
      multiUpdates[`orders/${orderId}/paidAt`] = nowIso;
      multiUpdates[`orders/${orderId}/updatedAt`] = nowIso;
    }

    if (group.idempotencyKey) {
      multiUpdates[`checkout_sessions/${group.customerId}/${group.idempotencyKey}/paymentStatus`] = "paid";
      multiUpdates[`checkout_sessions/${group.customerId}/${group.idempotencyKey}/status`] = "payment_settled";
    }

    await db.ref().update(multiUpdates);
    return {
      ok: true,
      groupId,
      orderIds,
      paymentStatus: "paid",
      paymentMode: "simulated_test",
    };
  } catch (err) {
    await releaseLocks();
    throw err;
  }
});

/**
 * Approved Vendor: Create a manual order securely without opening client writes to /orders.
 */
exports.vendorCreateManualOrder = functions.https.onCall(async (data, context) => {
  if (!context || !context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
  }

  const vendorUid = context.auth.uid;
  const customerName = assertBoundedString(data?.customerName, "customerName", { min: 1, max: 120 });
  const productId = assertBoundedString(data?.productId, "productId", { min: 2, max: 128 });
  const quantity = Number(data?.quantity);
  const initialStatus = ["Pending", "Shipped", "Fulfilled"].includes(data?.status) ? data.status : "Pending";
  const rawIdemKey = assertBoundedString(data?.idempotencyKey || "", "idempotencyKey", { min: 0, max: 120, required: false })
    .replace(/[^a-zA-Z0-9_-]/g, "");

  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
    throw new functions.https.HttpsError("invalid-argument", "Quantity must be an integer between 1 and 999.");
  }

  const [userSnap, vendorSnap, productSnap] = await Promise.all([
    db.ref(`users/${vendorUid}`).once("value"),
    db.ref(`vendors/${vendorUid}`).once("value"),
    db.ref(`products/${productId}`).once("value"),
  ]);

  const user = userSnap.val();
  const vendor = vendorSnap.val();
  const product = productSnap.val();

  if (!user || user.role !== "vendor" || user.accountStatus === "suspended") {
    throw new functions.https.HttpsError("permission-denied", "Active vendor role required.");
  }
  if (!vendor || vendor.approvalStatus !== "approved") {
    throw new functions.https.HttpsError("permission-denied", "Vendor account must be approved.");
  }
  if (!product || product.userId !== vendorUid) {
    throw new functions.https.HttpsError("permission-denied", "Product does not belong to your store.");
  }
  if (product.status !== "approved" || product.archivedByVendor || product.archivedOwnerDeleted) {
    throw new functions.https.HttpsError("failed-precondition", "Only approved active products can be used for manual orders.");
  }

  const unitPriceCents = toCents(product.price);
  if (unitPriceCents === null) {
    throw new functions.https.HttpsError("failed-precondition", "Product has invalid price.");
  }

  const nowMs = Date.now();
  let idemRef = null;
  let existingManual = null;
  if (rawIdemKey.length >= 8) {
    idemRef = db.ref(`checkout_idempotency/manual_${vendorUid}_${rawIdemKey}`);
    const lockTx = await idemRef.transaction((curr) => {
      if (curr) {
        existingManual = curr;
        return;
      }
      return { status: "in_progress", createdAtMs: nowMs };
    });
    if (existingManual && existingManual.status === "completed") {
      return { ok: true, alreadyProcessed: true, orderId: existingManual.orderId, amount: existingManual.amount };
    }
    if (existingManual && existingManual.status === "in_progress" && nowMs - (Number(existingManual.createdAtMs) || 0) < STALE_LOCK_MS) {
      throw new functions.https.HttpsError("aborted", "Manual order submission already in progress.");
    }
    if (!lockTx.committed && !existingManual) {
      throw new functions.https.HttpsError("aborted", "Unable to start manual order request. Please retry.");
    }
  }

  try {
    const txResult = await db.ref(`products/${productId}`).transaction((curr) => {
      if (curr === null) return null;
      if (curr.status !== "approved") return;
      const avail = computeAvailableStock(curr, nowMs);
      if (avail < quantity) return;
      curr.stock = Number(curr.stock) - quantity;
      curr.updatedAt = new Date(nowMs).toISOString();
      return curr;
    });

    if (!txResult.committed || !txResult.snapshot.exists()) {
      throw new functions.https.HttpsError("failed-precondition", "Insufficient available stock for manual order.");
    }

    const nowIso = new Date(nowMs).toISOString();
    const amount = fromCents(unitPriceCents * quantity);
    const orderId = db.ref("orders").push().key;

    const updates = {
      [`orders/${orderId}`]: {
        orderId,
        customerName,
        vendorId: vendorUid,
        vendorName: vendor.storeName || "Vendor Store",
        productId,
        productName: `${product.productName || "Product"} (x${quantity})`,
        quantity,
        items: [
          {
            productId,
            productName: product.productName || "Product",
            unitPrice: fromCents(unitPriceCents),
            quantity,
            lineTotal: amount,
          },
        ],
        amount,
        total: amount,
        currency: "USD",
        orderStatus: initialStatus,
        status: initialStatus,
        paymentStatus: "pending",
        manualEntry: true,
        date: new Date(nowMs).toLocaleDateString(),
        createdAt: nowIso,
        timestamp: nowMs,
      },
      [`public_products/${productId}/stock`]: computeAvailableStock(txResult.snapshot.val(), nowMs),
    };

    if (idemRef) {
      updates[`checkout_idempotency/manual_${vendorUid}_${rawIdemKey}`] = {
        status: "completed",
        orderId,
        amount,
        completedAt: nowIso,
      };
    }

    await db.ref().update(updates);
    return { ok: true, orderId, amount };
  } catch (err) {
    if (idemRef) {
      await idemRef.remove().catch(() => { });
    }
    throw err;
  }
});

/**
 * Admin: Reconcile a legacy vendor user (/users/{uid}.role === 'vendor') that lacks /vendors/{uid}.
 * Always initializes approvalStatus to 'pending' (never auto-approves legacy vendors).
 */
exports.adminReconcileLegacyVendor = functions.https.onCall(async (data, context) => {
  assertAdmin(context);
  const targetUid = assertBoundedString(data?.targetUid, "targetUid", { min: 2, max: 128 });
  const operationKey = assertBoundedString(data?.operationKey, "operationKey", { min: 0, max: 128, required: false })
    .replace(/[^a-zA-Z0-9_-]/g, "");

  const [userSnap, vendorSnap] = await Promise.all([
    db.ref(`users/${targetUid}`).once("value"),
    db.ref(`vendors/${targetUid}`).once("value"),
  ]);

  if (!userSnap.exists()) {
    throw new functions.https.HttpsError("not-found", "Target user profile not found.");
  }
  const user = userSnap.val() || {};
  if (user.role !== "vendor") {
    throw new functions.https.HttpsError("failed-precondition", "User does not have the vendor role.");
  }

  if (vendorSnap.exists()) {
    const existing = vendorSnap.val();
    return {
      ok: true,
      alreadyExists: true,
      targetUid,
      approvalStatus: existing?.approvalStatus || "pending",
    };
  }

  const nowIso = new Date().toISOString();
  const opId = operationKey || `reconcile_${targetUid}_${Date.now()}`;
  const opRef = db.ref(`admin_operations/${opId}`);

  const ownerName =
    user.name ||
    [user.firstName, user.lastName].filter(Boolean).join(" ").trim() ||
    user.email ||
    "Vendor";

  await opRef.set({
    operationId: opId,
    type: "vendor_reconcile",
    targetUid,
    targetStatus: "pending",
    actorUid: context.auth.uid,
    rtdbUpdated: false,
    claimsUpdated: false,
    retryCount: 0,
    status: "in_progress",
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await db.ref(`vendors/${targetUid}`).set({
    vendorId: targetUid,
    ownerUid: targetUid,
    ownerName,
    email: user.email || "",
    storeName: user.storeName || (ownerName ? `${ownerName}'s Store` : "Legacy Vendor Store"),
    description: user.description || "Legacy vendor account reconciled for administrator review.",
    category: user.category || "Environmental",
    phone: user.phone || "",
    businessAddress: user.businessAddress || "",
    approvalStatus: "pending",
    reconciledLegacy: true,
    reconciledBy: context.auth.uid,
    statusUpdatedAt: nowIso,
    createdAt: user.createdAt || nowIso,
  });

  const claimsResult = await syncVendorClaimsSafe(targetUid, "pending");
  await opRef.update({
    rtdbUpdated: true,
    claimsUpdated: claimsResult.ok,
    status: claimsResult.ok ? "completed" : "partial_claims_pending",
    lastError: claimsResult.error,
    originalError: claimsResult.error || null,
    updatedAt: new Date().toISOString(),
  });

  return {
    ok: true,
    alreadyExists: false,
    operationId: opId,
    targetUid,
    approvalStatus: "pending",
    claimsSynced: claimsResult.ok,
    partialFailure: !claimsResult.ok,
  };
});

/**
 * Helper: Restore product stock exactly once per (productId, orderId) using an RTDB transaction.
 */
async function restoreProductStockOnce(productId, quantity, orderId, nowMs) {
  if (!productId || !orderId || !Number.isFinite(quantity) || quantity <= 0) {
    return { restored: false, newAvailableStock: null };
  }
  const prodRef = db.ref(`products/${productId}`);
  const nowIso = new Date(nowMs).toISOString();
  let restored = false;

  const tx = await prodRef.transaction((current) => {
    if (current === null) return null;
    const restoredOrders = current.restoredOrders && typeof current.restoredOrders === "object"
      ? { ...current.restoredOrders }
      : {};
    if (restoredOrders[orderId]) {
      return; // Idempotent: already restored for this orderId
    }
    current.stock = (Number(current.stock) || 0) + quantity;
    restoredOrders[orderId] = {
      quantity,
      restoredAt: nowIso,
    };
    current.restoredOrders = restoredOrders;
    current.updatedAt = nowIso;
    restored = true;
    return current;
  });

  if (tx.committed && tx.snapshot.exists()) {
    return {
      restored,
      newAvailableStock: computeAvailableStock(tx.snapshot.val(), nowMs),
    };
  }
  return { restored: false, newAvailableStock: null };
}

/**
 * Shared Order Status Transition & Inventory Reconciliation Helper
 * Used by both adminUpdateOrderStatus and vendorUpdateOrderStatus so cancellation,
 * reservation release, stock restoration, and payment/refund rules stay identical.
 */
async function executeOrderStatusTransition({ orderId, nextStatus, actorUid, reason = "", isAdmin = false, requireVendorUid = null }) {
  if (!ALLOWED_ORDER_TRANSITIONS[nextStatus]) {
    throw new functions.https.HttpsError("invalid-argument", "Invalid order status.");
  }

  const orderRef = db.ref(`orders/${orderId}`);
  const preSnap = await orderRef.once("value");
  if (!preSnap.exists()) {
    throw new functions.https.HttpsError("not-found", "Order not found.");
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  let alreadyCancelled = false;
  let alreadySameStatus = false;
  let invalidCode = null;
  let invalidTransitionMsg = null;
  let previousPaymentStatus = "pending";

  const tx = await orderRef.transaction((curr) => {
    if (curr === null) return null;
    if (!isAdmin && curr.vendorId !== requireVendorUid) {
      invalidCode = "permission-denied";
      invalidTransitionMsg = "You are not authorized to update this order.";
      return;
    }
    if (curr.paymentLock === true) {
      invalidCode = "aborted";
      invalidTransitionMsg = "Payment verification is currently in progress for this order. Please retry.";
      return;
    }

    const currRaw = String(curr.orderStatus || curr.status || "Pending").trim();
    const matchedKey =
      Object.keys(ALLOWED_ORDER_TRANSITIONS).find((k) => k.toLowerCase() === currRaw.toLowerCase()) || "Pending";

    if (matchedKey === "Cancelled") {
      if (nextStatus === "Cancelled") {
        alreadyCancelled = true;
      } else {
        invalidCode = "failed-precondition";
        invalidTransitionMsg = "Cancelled orders cannot be reopened or processed again.";
      }
      return;
    }

    if (matchedKey === "Fulfilled" && nextStatus !== "Fulfilled") {
      invalidCode = "failed-precondition";
      invalidTransitionMsg = `Fulfilled orders cannot be transitioned back to ${nextStatus}.`;
      return;
    }

    if (matchedKey === nextStatus) {
      alreadySameStatus = true;
      return;
    }

    const allowedSet = ALLOWED_ORDER_TRANSITIONS[matchedKey];
    if (!allowedSet || !allowedSet.has(nextStatus)) {
      invalidCode = "failed-precondition";
      invalidTransitionMsg = `Transition from ${matchedKey} to ${nextStatus} is not permitted.`;
      return;
    }

    previousPaymentStatus = String(curr.paymentStatus || "pending").toLowerCase();

    if (!isAdmin && (nextStatus === "Shipped" || nextStatus === "Fulfilled")) {
      const isPaid = previousPaymentStatus === "paid";
      if (!isPaid && curr.manualEntry !== true) {
        invalidCode = "failed-precondition";
        invalidTransitionMsg = `Unpaid or failed orders (${previousPaymentStatus}) cannot be marked ${nextStatus}.`;
        return;
      }
    }

    curr.orderStatus = nextStatus;
    curr.status = nextStatus;
    curr.updatedAt = nowIso;
    curr.statusUpdatedBy = actorUid;

    if (nextStatus === "Cancelled") {
      curr.cancelledAt = nowIso;
      curr.cancelledBy = actorUid;
      if (reason) curr.cancellationReason = reason;
      curr.inventoryReconciled = false;

      if (previousPaymentStatus === "paid") {
        // Never mark 'refunded' without an actual payment-provider refund confirmation
        curr.paymentStatus = "paid";
        curr.refundStatus = "pending_manual_refund";
        curr.refundNote = "Order cancelled after payment; manual refund required (no payment gateway integrated).";
      } else {
        curr.paymentStatus = previousPaymentStatus === "failed" ? "failed" : "cancelled";
        curr.refundStatus = "not_required";
      }
    }

    return curr;
  });

  if (invalidTransitionMsg) {
    throw new functions.https.HttpsError(invalidCode || "failed-precondition", invalidTransitionMsg);
  }

  if (alreadyCancelled) {
    const latest = (await orderRef.once("value")).val() || preSnap.val();
    return {
      ok: true,
      alreadyCancelled: true,
      orderId,
      orderStatus: "Cancelled",
      paymentStatus: latest.paymentStatus || "cancelled",
      refundStatus: latest.refundStatus || null,
      inventoryRestoredCount: 0,
      reservationsReleasedCount: 0,
    };
  }

  if (alreadySameStatus) {
    const latest = (await orderRef.once("value")).val() || preSnap.val();
    return {
      ok: true,
      noOp: true,
      orderId,
      orderStatus: latest.orderStatus || latest.status || nextStatus,
      paymentStatus: latest.paymentStatus || "pending",
      refundStatus: latest.refundStatus || null,
    };
  }

  if (!tx.committed || !tx.snapshot.exists()) {
    throw new functions.https.HttpsError("aborted", "Concurrent order update conflict; please refresh and retry.");
  }

  const updatedOrder = tx.snapshot.val();
  if (nextStatus !== "Cancelled") {
    return {
      ok: true,
      orderId,
      orderStatus: updatedOrder.orderStatus,
      paymentStatus: updatedOrder.paymentStatus || "pending",
      refundStatus: updatedOrder.refundStatus || null,
    };
  }

  // Only the single winner of the Pending/Shipped -> Cancelled transaction reaches reconciliation
  let reservationsReleasedCount = 0;
  let inventoryRestoredCount = 0;
  const releasedReservationByProduct = new Set();
  const publicStockUpdates = {};

  const orderReservations = Array.isArray(updatedOrder.reservations) ? updatedOrder.reservations : [];
  for (const res of orderReservations) {
    if (!res?.productId || !res?.reservationId) continue;
    const resRef = db.ref(`products/${res.productId}/reservations/${res.reservationId}`);
    const resSnap = await resRef.once("value");
    if (resSnap.exists() && resSnap.val()?.status === "reserved") {
      await releaseReservationIdempotent(res.productId, res.reservationId);
      reservationsReleasedCount++;
      releasedReservationByProduct.add(res.productId);
      const pSnap = await db.ref(`products/${res.productId}`).once("value");
      if (pSnap.exists()) {
        const pubSnap = await db.ref(`public_products/${res.productId}`).once("value");
        if (pubSnap.exists()) {
          publicStockUpdates[`public_products/${res.productId}/stock`] = computeAvailableStock(pSnap.val(), nowMs);
        }
      }
    }
  }

  // Only restore deducted base stock if payment was already settled (reservation consumed) OR order was manualEntry
  const stockWasAlreadyDeducted = previousPaymentStatus === "paid" || updatedOrder.manualEntry === true;
  if (stockWasAlreadyDeducted) {
    const qtyByProduct = new Map();
    if (Array.isArray(updatedOrder.items) && updatedOrder.items.length > 0) {
      for (const item of updatedOrder.items) {
        if (!item?.productId) continue;
        const q = Math.max(0, Number(item.quantity) || 0);
        if (q > 0) qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) || 0) + q);
      }
    } else if (updatedOrder.productId) {
      const q = Math.max(0, Number(updatedOrder.quantity) || 1);
      qtyByProduct.set(updatedOrder.productId, q);
    }

    for (const [productId, qty] of qtyByProduct.entries()) {
      if (releasedReservationByProduct.has(productId)) continue;
      const restoreRes = await restoreProductStockOnce(productId, qty, orderId, nowMs);
      if (restoreRes.restored) {
        inventoryRestoredCount++;
      }
      if (typeof restoreRes.newAvailableStock === "number") {
        const pubSnap = await db.ref(`public_products/${productId}`).once("value");
        if (pubSnap.exists()) {
          publicStockUpdates[`public_products/${productId}/stock`] = restoreRes.newAvailableStock;
        }
      }
    }
  }

  const reconcileUpdates = {
    ...publicStockUpdates,
    [`orders/${orderId}/inventoryReconciled`]: true,
    [`orders/${orderId}/inventoryReconciledAt`]: new Date().toISOString(),
    [`orders/${orderId}/inventoryRestoredCount`]: inventoryRestoredCount,
    [`orders/${orderId}/reservationsReleasedCount`]: reservationsReleasedCount,
  };

  await db.ref().update(reconcileUpdates);

  return {
    ok: true,
    alreadyCancelled: false,
    orderId,
    orderStatus: "Cancelled",
    paymentStatus: updatedOrder.paymentStatus,
    refundStatus: updatedOrder.refundStatus,
    inventoryRestoredCount,
    reservationsReleasedCount,
  };
}

/**
 * Admin: Update order status with strict state-machine enforcement, concurrency locking,
 * exactly-once inventory/reservation reconciliation on cancellation, and honest payment/refund handling.
 */
exports.adminUpdateOrderStatus = functions.https.onCall(async (data, context) => {
  assertAdmin(context);
  const orderId = assertBoundedString(data?.orderId, "orderId", { min: 2, max: 128 });
  const nextStatus = assertBoundedString(data?.nextStatus, "nextStatus", { min: 4, max: 20 });
  const reason = assertBoundedString(data?.reason, "reason", { min: 0, max: 500, required: false });
  return executeOrderStatusTransition({ orderId, nextStatus, actorUid: context.auth.uid, reason, isAdmin: true });
});

/**
 * Approved Vendor: Update own order fulfillment status or cancel safely via shared backend logic.
 */
exports.vendorUpdateOrderStatus = functions.https.onCall(async (data, context) => {
  if (!context || !context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
  }
  const vendorUid = context.auth.uid;
  await assertApprovedActiveVendor(vendorUid);

  const orderId = assertBoundedString(data?.orderId, "orderId", { min: 2, max: 128 });
  const nextStatus = assertBoundedString(data?.nextStatus, "nextStatus", { min: 4, max: 20 });
  const reason = assertBoundedString(data?.reason, "reason", { min: 0, max: 500, required: false });

  return executeOrderStatusTransition({
    orderId,
    nextStatus,
    actorUid: vendorUid,
    reason,
    isAdmin: false,
    requireVendorUid: vendorUid,
  });
});

/**
 * Release only expired active reservations without altering base stock or disturbing paid/active checkouts,
 * then recalculate /public_products/{id}/stock via computeAvailableStock.
 */
async function runExpiredReservationCleanup(nowMs = Date.now()) {
  const productsSnap = await db.ref("products").once("value");
  if (!productsSnap.exists()) {
    return { ok: true, scannedProducts: 0, releasedCount: 0, updatedPublicCount: 0 };
  }

  const allProducts = productsSnap.val() || {};
  let scannedProducts = 0;
  let releasedCount = 0;
  let updatedPublicCount = 0;

  for (const [productId, prod] of Object.entries(allProducts)) {
    if (!prod || typeof prod !== "object" || !prod.reservations || typeof prod.reservations !== "object") {
      continue;
    }
    scannedProducts++;

    const expiredEntries = Object.entries(prod.reservations).filter(
      ([, res]) => res && res.status === "reserved" && Number(res.expiresAt) > 0 && Number(res.expiresAt) <= nowMs
    );
    if (expiredEntries.length === 0) continue;

    try {
      const releasableIds = new Set();
      for (const [resId, res] of expiredEntries) {
        if (res.uid && res.idempotencyKey) {
          const sessSnap = await db.ref(`checkout_sessions/${res.uid}/${res.idempotencyKey}`).once("value");
          const sess = sessSnap.val();
          if (sess && (sess.status === "payment_settled" || sess.paymentStatus === "paid")) {
            continue; // Do not strip reservation already settled by payment
          }
          if (sess?.groupId) {
            const grpSnap = await db.ref(`order_groups/${sess.groupId}`).once("value");
            const grp = grpSnap.val();
            if (grp && (grp.paymentStatus === "paid" || grp.paymentLock === true)) {
              continue; // Payment active or settled
            }
          }
        }
        releasableIds.add(resId);
      }

      if (releasableIds.size === 0) continue;

      let removedHere = 0;
      const tx = await db.ref(`products/${productId}`).transaction((curr) => {
        if (curr === null) return null;
        const currRes = curr.reservations && typeof curr.reservations === "object" ? { ...curr.reservations } : {};
        let touched = false;
        for (const resId of releasableIds) {
          const target = currRes[resId];
          if (target && target.status === "reserved" && Number(target.expiresAt) <= nowMs) {
            delete currRes[resId];
            removedHere++;
            touched = true;
          }
        }
        if (!touched) return;
        curr.reservations = Object.keys(currRes).length > 0 ? currRes : null;
        return curr;
      });

      if (tx.committed && tx.snapshot.exists()) {
        releasedCount += removedHere;
        const pubSnap = await db.ref(`public_products/${productId}`).once("value");
        if (pubSnap.exists()) {
          const nextAvail = computeAvailableStock(tx.snapshot.val(), nowMs);
          await db.ref(`public_products/${productId}/stock`).set(nextAvail);
          updatedPublicCount++;
        }
      }
    } catch (err) {
      functions.logger.error("Expired reservation cleanup error for product:", productId, err?.message || err);
    }
  }

  return { ok: true, scannedProducts, releasedCount, updatedPublicCount };
}

exports.cleanupExpiredReservations = functions.pubsub.schedule("every 5 minutes").onRun(async () => {
  const result = await runExpiredReservationCleanup(Date.now());
  functions.logger.info("Expired reservation cleanup completed:", result);
  return null;
});

exports.adminCleanupExpiredReservations = functions.https.onCall(async (data, context) => {
  assertAdmin(context);
  return runExpiredReservationCleanup(Date.now());
});
