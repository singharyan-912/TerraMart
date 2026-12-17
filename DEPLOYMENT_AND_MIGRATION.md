# TerraMart Deployment, Migration & Rollback Guide

> **Safety Rule:** Never deploy security rules or run live migrations without first backing up your Realtime Database and testing locally against the Firebase Emulator Suite.

---

## 1. Prerequisites

1. Install Firebase CLI globally (or run via `npx firebase-tools`):
   ```bash
   npm install -g firebase-tools
   firebase login
   ```
2. Install Cloud Functions dependencies:
   ```bash
   cd functions && npm install
   ```
3. Obtain a Firebase Admin Service Account JSON from Firebase Console (**Project Settings → Service Accounts → Generate new private key**) and store it **outside** version control:
   ```powershell
   $env:GOOGLE_APPLICATION_CREDENTIALS="C:\secure\test-21190-service-account.json"
   ```

---

## 2. Step-by-Step Safe Production Rollout

### Step 1: Backup Live Database First
```bash
node scripts/backup_and_migrate_rtdb.cjs --backup-only
```
Verify a timestamped snapshot is created in `backups/rtdb-backup-*.json`.

### Step 2: Dry-Run Legacy Data Audit
```bash
node scripts/backup_and_migrate_rtdb.cjs --dry-run
```
Review the audit report carefully:
- Duplicate emails / legacy non-UID user keys (e.g. `-OcLLN4p...` with plaintext passwords)
- Legacy vendors missing `approvalStatus` (defaulted safely to `pending` until reviewed)
- Legacy products missing `status` or `userId` (defaulted safely to `pending`)
- Approved products whose vendors are not yet approved (not published to `/public_products`)

### Step 3: Provision Trusted Admin Custom Claims
For each verified administrator UID (never via client signup):
```bash
node scripts/set_custom_claims.cjs <ADMIN_UID> admin
```
Have the admin sign out and sign back in (or refresh their ID token) so `auth.token.admin === true` is active.

### Step 4: Deploy Cloud Functions
```bash
firebase deploy --only functions
```
Verify `processCheckout`, `adminSetVendorStatus`, `adminSetProductStatus`, `adminSetUserRole`, `vendorCreateManualOrder`, and `syncPublicProductOnWrite` deploy cleanly.

### Step 5: Apply Non-Destructive Migration
```bash
node scripts/backup_and_migrate_rtdb.cjs --apply
```
After applying, inspect pending vendors and pending products inside **Admin Dashboard → Vendors** and **Admin Dashboard → Products** and approve the legitimate legacy vendors/products.

### Step 6: Deploy Security Rules & Frontend Hosting
```bash
firebase deploy --only database,storage
cd React-app && npm run build
cd ..
firebase deploy --only hosting
```

---

## 3. Local Emulator Verification

Run the automated Rules & Cloud Functions integration test suite locally without touching production:
```bash
npm run test:emulators
```
Or inspect visually in local development:
```bash
# Terminal 1
firebase emulators:start --only auth,database,functions

# Terminal 2
cd React-app
# Set VITE_USE_EMULATOR=true in React-app/.env.local
npm run dev
```

---

## 4. Rollback Procedure

1. **Rollback Hosting:**
   In Firebase Console → Hosting → Release History → Roll back to previous release.
2. **Rollback Security Rules:**
   Keep a copy of your previous RTDB rules JSON before deploying `database.rules.json`, and re-deploy or restore via Firebase Console → Realtime Database → Rules → History.
3. **Rollback Database State:**
   Restore strictly from the pre-migration snapshot created in Step 1:
   ```bash
   # Using Firebase Console → Realtime Database → Import JSON
   # Select backups/rtdb-backup-<timestamp>.json
   ```
