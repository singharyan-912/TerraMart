/**
 * TerraMart Custom Claims Provisioning Script (Firebase Admin SDK)
 *
 * Usage:
 *   set GOOGLE_APPLICATION_CREDENTIALS=path\to\service-account.json
 *   node scripts/set_custom_claims.cjs <uid> <role: admin|vendor|customer> [vendorStatus: pending|approved|rejected|suspended]
 *
 * Example (provision initial admin):
 *   node scripts/set_custom_claims.cjs cDMIFnP4C8XEIejiJrophJlyDhK2 admin
 */

let admin;
try {
  admin = require("firebase-admin");
} catch {
  admin = require("../functions/node_modules/firebase-admin");
}

const DATABASE_URL = "https://test-21190-default-rtdb.asia-southeast1.firebasedatabase.app";

async function main() {
  const [uid, role, vendorStatus] = process.argv.slice(2);
  if (!uid || !["admin", "vendor", "customer"].includes(role)) {
    console.error("Usage: node scripts/set_custom_claims.cjs <uid> <admin|vendor|customer> [vendorStatus]");
    process.exit(1);
  }

  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.applicationDefault(),
      databaseURL: DATABASE_URL,
    });
  }

  const userRecord = await admin.auth().getUser(uid);
  const existingClaims = userRecord.customClaims || {};
  const nextClaims = {
    ...existingClaims,
    role,
    admin: role === "admin",
  };

  if (role === "vendor" && vendorStatus) {
    nextClaims.vendorStatus = vendorStatus;
  }

  await admin.auth().setCustomUserClaims(uid, nextClaims);
  await admin.database().ref(`users/${uid}`).update({
    uid,
    role,
    accountStatus: vendorStatus === "suspended" ? "suspended" : "active",
    updatedAt: new Date().toISOString(),
  });

  console.log(`Updated claims for ${uid} (${userRecord.email || "no-email"}):`, nextClaims);
  process.exit(0);
}

main().catch((err) => {
  console.error("Failed to set custom claims:", err);
  process.exit(1);
});
