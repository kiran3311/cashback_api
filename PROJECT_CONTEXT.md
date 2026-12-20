# Cashback API: Project Context

> Snapshot of branch `devphase2-20122026` @ `71e3bef` (2026-12-20).
> Covers the REST API in `functions/` and the real-time socket server in `cashback_socket/`.

---

## 1. What this project is

The backend for a **shop cashback mobile app**. There are two kinds of user, both stored in the `users` collection and told apart by the `profile` field:

| Profile | What they do |
|---|---|
| `shopkeeper` | Creates a shop (with GPS location and an image), publishes offers, links customers by mobile number, and issues cashback on each bill. Can ask to **redeem** a customer's cashback. |
| `customer` | Views cashback earned per shop, finds nearby shops and offers, and **approves or rejects** redemption requests in real time. |

Identity is mobile-number based: an OTP is sent through Fast2SMS, then login looks the user up by email or mobile. Notifications go out through **Firebase Cloud Messaging (FCM)** for push, and through a **Socket.IO server** for the live approve/reject prompt.

---

## 2. Architecture

```
 ┌──────────────┐  HTTPS/HTTP (JSON)   ┌──────────────────────────────┐   Firestore / Storage / Auth / FCM
 │  Mobile App  │ ───────────────────► │  REST API  (functions/)      │ ─────────────────────────────────►  Firebase project
 │ (shopkeeper/ │                      │  Express 5, port 5001        │                                      "my-cashback-app"
 │  customer)   │                      │  or Cloud Function "api"     │ ──► Fast2SMS (OTP SMS)
 └──────┬───────┘                      └──────────────▲───────────────┘ ──► Gmail SMTP / SendGrid (invite email, unused)
        │  Socket.IO (ws)                             │ POST /updateRedeemStatus
        ▼                                             │
 ┌──────────────────────────────┐                     │
 │ Socket server (cashback_socket/) ──────────────────┘
 │ Express + Socket.IO, port 8000│
 └──────────────────────────────┘
```

**Deployment.** The code supports two run modes:
1. **Plain Node server (what is actually used):** `node functions/index.js` listens on port **5001**. The socket server is hard-coded to call `http://72.62.195.21:5001`, so production appears to be a VPS at `72.62.195.21` running the API on `:5001` and the socket server on `:8000`, over **plain HTTP**.
2. **Firebase Cloud Functions:** `exports.api = functions.https.onRequest(app)`. In this mode the routes sit under `/api/...`. A scheduled function, `purgeExpiredAccounts`, runs every 24h.

---

## 3. Tech stack

| Area | Technology |
|---|---|
| Runtime | Node.js 24 (`firebase.json` → `nodejs24`) |
| Web framework | Express 5, `cors`, `multer` (in-memory file uploads, 5 MB limit) |
| Database | **Cloud Firestore** (NoSQL) through `firebase-admin` 13 |
| File storage | Firebase Storage (shop images) |
| Auth | No session/JWT auth on the API. Only `/deleteAccount` checks a Firebase ID token. |
| Push | FCM (`admin.messaging().sendEachForMulticast`) |
| Real-time | Socket.IO 4 (separate service) |
| SMS / OTP | Fast2SMS DLT route (`sender_id: TKKAPP`, template `223653`) |
| Email | nodemailer (Gmail) and `@sendgrid/mail`. Both are wired up but **never called**. |
| Logging | Custom file logger → `functions/logs/activity-YYYY-MM-DD.txt` and `error-YYYY-MM-DD.txt` (sensitive keys are masked) |
| API docs | Swagger UI at `GET /api-docs`, spec at `GET /swagger.json`, plus `functions/docs/api-reference.md` |
| Tests | One smoke test using `node:test` (`functions/tests/nearbyShops.test.js`). The `npm test` script is a placeholder. |

---

## 4. Folder structure

```
cashback_api/
├── .env                       # Firebase service-account vars and email creds (⚠ tracked in git)
├── .firebaserc / firebase.json# Firebase project "my-cashback-app", emulator ports
├── config/firebase.js         # Root-level admin init (reads serviceAccountKey.json). Added by the last merge; not used by functions/
├── serviceAccountKey.json     # Placeholder (2 bytes)
├── cashback_socket/           # ── Real-time approval server ──
│   ├── index.js               # Express + Socket.IO server on :8000
│   ├── client.html            # Browser test client (simulates a customer approving)
│   └── package.json           # express, socket.io, axios, cors
└── functions/                 # ── Main REST API ──
    ├── index.js               # App bootstrap, route mounting, error handler, scheduled purge
    ├── config/firebase.js     # firebase-admin init (⚠ service-account private key hard-coded) → exports Firestore `db`
    ├── routes/                # user, otp, customer, shopkeeper, notification routers (all mounted at "/")
    ├── controller/            # Request handlers (business logic lives here too)
    │   ├── userController.js
    │   ├── customerController.js
    │   ├── shopkepperController.js   # (sic) largest file, ~1135 lines
    │   ├── otpController.js
    │   └── notificationController.js
    ├── middleware/
    │   ├── activityLogger.js  # Logs every request: method, url, status, time, ip, sanitized body
    │   └── otpValidation.js   # 10-digit mobile / 6-digit OTP checks
    ├── services/
    │   ├── otpService.js                 # Fast2SMS send + in-memory OTP store (5 min TTL, 3 attempts)
    │   ├── firebaseNotificationService.js# FCM token save, push send, notification log
    │   ├── accountDeletionService.js     # Reference counting + purge of expired accounts
    │   ├── loggerService.js              # File logger + sanitizer
    │   ├── emailService.js / sendgridmailService.js  # Unused email senders (⚠ hard-coded creds)
    ├── encryption/crypto.js   # AES via crypto-js with a placeholder key (unused; passwords are not stored)
    ├── docs/                  # swagger.json/html, api-reference.md, push-notification-api.md, FCM test page
    ├── seedNearbyShop.js      # Seeds one demo shop and offer
    ├── tests/nearbyShops.test.js
    └── node_modules/          # ⚠ ~12.5k files committed to git
```

---

## 5. Firestore data model

| Collection | Key fields | Written by |
|---|---|---|
| `users` | `name, email, mobile, profile ("customer" \| "shopkeeper"), createdAt`, `fcmToken, fcmTokens[], fcmTokenUpdatedAt`, `shopImageUrl, shopImagePath, shopImageUpdatedAt`, `accountDeletionStatus, deletionRequestedAt, scheduledDeletionAt, authUid` | register, save-fcm-token, uploadShopImage, deleteAccount |
| `shops` | `shopkeeperId, shopName, ownerName, mobile, category, address, latitude, longitude, pincode, gst, createdAt, shopImageUrl…` | createShop, uploadShopImage |
| `offers` | `shopkeeperId, title, description, category, discountType ("PERCENT"…), discountValue, minimumPurchase, validFrom, validUntil, isActive, createdAt, updatedAt` | createOffer |
| `shopOffers` | Legacy offers (`shopId, shopkeeperId, title, discountPercent, active`). Read only, as a fallback. | seed script |
| `cashbacks` | `userId` (customer), `shopkeeperId, billAmount, cashback, issueCashback, redeemcashback, redeemStatus ("PENDING" \| "APPROVED" \| "REJECTED"), date, createdAt, updatedAt, redeemedAt` | adduserToShop, addCashbackToExistingCustomer, updateCashback…, updateRedeemStatus |
| `shopkeepers/{shopkeeperId}/customers/{userId}` | `name, mobile, cashback, billAmount, addedAt` (link between shopkeeper and customer) | adduserToShop |
| `notifications` | `userId, title, body, data, status (SENT \| PARTIAL_SENT \| FAILED \| NO_TOKEN), error, createdAt` (push log) | firebaseNotificationService |

Firebase Storage path: `shops/{shopkeeperId}/{uuid}.{jpg|png|webp|gif}`.

---

## 6. REST API: full list and usage

**Base URLs**
- Local: `http://localhost:5001`
- VPS (inferred from code): `http://72.62.195.21:5001`
- Cloud Functions: `https://<region>-my-cashback-app.cloudfunctions.net/api`

**Common traits (endpoints 1–28).** All bodies are JSON (except the multipart image upload). There is no authentication header, except on `/deleteAccount`. Responses are **not** uniform: some return `{success, errorCode, message}`, others only `{message}`. Several "business failure" cases return **HTTP 200** with `success:false` / `errorCode`.

### 6.1 Docs and test utilities

| # | Method | Path | Purpose |
|---|---|---|---|
| 1 | GET | `/swagger.json` | OpenAPI spec |
| 2 | GET | `/api-docs` | Swagger UI page |
| 3 | GET | `/test/*` | Static files from `functions/docs/` (FCM browser test page, service worker) |

### 6.2 User / auth: `routes/userRoute.js` → `userController.js`

| # | Method | Path | Request body | What it does / returns |
|---|---|---|---|---|
| 4 | POST | `/adduser` | Any JSON | Inserts the raw body into `users`. No validation. → `{id, message}` |
| 5 | GET | `/getUsers` | – | Returns **every** user document (all PII). |
| 6 | POST | `/register` | `name, email, mobile, profile` (`password` ignored) | Rejects a duplicate email or mobile (`errorCode:1`). Missing field → `errorCode:2`. Success → `{success:true, errorCode:0, userId}` |
| 7 | POST | `/login` | `emailOrMobile` | Looks up by email, then by mobile. **No password or OTP check here.** Returns 403 `errorCode:3` if pending deletion. → `{success, user:{userId,name,email,mobile,profile}}` |
| 8 | POST | `/getUserByMobileNo` | `mobile` (10 digits) | Finds a user, matching mobile as string or number. → `{success, user}`. 404 if not found. |
| 9 | POST | `/deleteAccount` | `userId, confirmDeletion:boolean` + header `Authorization: Bearer <Firebase ID token>` | The token must belong to the user (uid / verified email / phone). If `confirmDeletion=false`, returns counts of linked records. If `true`, marks `pending_deletion`, schedules deletion for **+15 days**, disables the Firebase Auth user and revokes its tokens → 202. |

### 6.3 OTP: `routes/otpRoute.js` → `otpController.js` / `otpService.js`

| # | Method | Path | Request body | What it does |
|---|---|---|---|---|
| 10 | POST | `/send-otp` | `mobile` (10 digits) | Generates a 6-digit OTP, sends it through Fast2SMS, stores it **in process memory** (5 min TTL, 3 attempts). → `{success:true}` |
| 11 | POST | `/verify-otp` | `mobile, otp` (6 digits) | Checks the OTP against memory. → `{success, message}` or 400 with an attempts-remaining error. |

> Test bypass: mobiles `1122334455` and `6677889900` skip the SMS and accept OTP `123456`.

**Intended app login flow:** `/send-otp` → `/verify-otp` → `/login` (or `/register` for a new user) → `/save-fcm-token`. The server does not link these steps together, so `/login` can be called without verifying an OTP.

### 6.4 Customer: `routes/customerRoute.js` → `customerController.js`

| # | Method | Path | Request body | What it does |
|---|---|---|---|---|
| 12 | POST | `/getCustCashbackListById` | `mobile` (required), `userId` (optional) | Customer's cashback grouped by shop → `{customerId, shops:[{shopkeeperId, shopId, shopName, totalCashback, cashbackHistory:[{cashbackid, billAmount, cashback, date (IST string), redeemcashback, issueCashback, redeemStatus}]}]}` |
| 13 | POST | `/getCustomerByMobileNo` | `mobile` (≥3 digits) | **Search-as-you-type** for customers. Tries an exact match, then falls back to scanning up to 500 customers for prefix/suffix matches → `{customer, customers[≤10]}` |

### 6.5 Shopkeeper, shops and offers: `routes/shopkeeperRoute.js` → `shopkepperController.js`

| # | Method | Path | Request body | What it does |
|---|---|---|---|---|
| 14 | POST | `/createShop` | `shopkeeperId, shopName, ownerName, mobile` (required) + `category, address, latitude, longitude, pincode, gst` | Creates a `shops` doc → 201 `{shopId, data}` |
| 15 | POST | `/getShopsByUserId` | `shopkeeperId` | The shopkeeper's shops, with image fallback from the user doc. 404 if none. |
| 16 | POST | `/uploadShopImage` | **multipart/form-data**: `image` (jpg/png/webp/gif ≤5 MB), `shopkeeperId` | Uploads to Firebase Storage and writes `shopImageUrl` to the user and all of their shops. Needs `FIREBASE_STORAGE_BUCKET` or a configured default bucket. |
| 17 | POST | `/getNearbyShops` | `latitude, longitude` (required), `radiusKm=10, limit=20, category` | Haversine distance over **all** shops, filtered by radius and category, sorted by distance, with offers attached (from `shopOffers`, `offers`, and embedded `offers`). |
| 18 | POST | `/createOffer` | `shopkeeperId, title` (required) + `description, category, discountType, discountValue, minimumPurchase, validFrom, validUntil, isActive` | Creates an `offers` doc → 201 |
| 19 | POST | `/getOffersByShopkeeperId` | `shopkeeperId` | The shopkeeper's offers, newest first, with `shopName` |
| 20 | POST | `/getAllOffers` | – | All offers, newest first, with `shopName` |

### 6.6 Cashback: `shopkepperController.js`

| # | Method | Path | Request body | What it does |
|---|---|---|---|---|
| 21 | POST | `/adduserToShop` | `shopkeeperId, name, mobile` (required) + `cashback, billAmount, issueCashback, customerEmail` | Finds a registered **customer** by mobile (unregistered → 200 `errorCode:4`). Links them under `shopkeepers/{id}/customers/{userId}`, creates a `cashbacks` entry, and sends an FCM push: "Cashback received". |
| 22 | POST | `/getCustomerListByShopkeeperId` | `shopkeeperId` | Linked customers, each with `totalcashback` and full `cashbackHistory` (`redeemStatus`, IST dates). |
| 23 | POST | `/addCashbackToExistingCustomer` | `shopkeeperId, mobile, billAmount, cashback` (required) + `issueCashback` | The customer must already be linked. Adds a new `cashbacks` entry (`redeemStatus:"PENDING"`) and sends an FCM push. |
| 24 | POST | `/updateCashbackToExistingCustomer` | `mobile, cashbackId` (required) + `cashback, billAmount, issueCashback` | Edits an existing cashback entry. The ownership check is commented out. |

### 6.7 Redemption

| # | Method | Path | Request body | What it does |
|---|---|---|---|---|
| 25 | POST | `/redeemCashback` | `customerMobile, redeemAmount, cashbackId` (intended) | **Currently a stub.** Logs the body and returns 200 `"…notification send successfully"` without doing anything. The real implementation, which posted to the socket server's `/send-notification`, is commented out. |
| 26 | POST | `/updateRedeemStatus` | `cashbackId, action ("APPROVED" \| "REJECTED"), redeemAmount` | Called **by the socket server**. APPROVED → `cashback -= redeemAmount`, `redeemcashback:true`, `redeemStatus:"APPROVED"`, `redeemedAt`, and an FCM push to the **shopkeeper**. REJECTED → `redeemStatus:"REJECTED"` and an FCM push to the **customer**. |

### 6.8 Push notifications: `routes/notificationRoute.js` → `notificationController.js`

| # | Method | Path | Request body | What it does |
|---|---|---|---|---|
| 27 | POST | `/save-fcm-token` | `userId, fcmToken` | Saves the latest token in `fcmToken` and appends it to `fcmTokens[]` on the user doc. Call this after login and on token refresh. |
| 28 | POST | `/send-push-notification` | `userId, title, body, data?` | Sends to all of the user's tokens and logs to `notifications`. |

**Automatic FCM triggers:** `/adduserToShop` and `/addCashbackToExistingCustomer` → customer gets "Cashback received". `/updateRedeemStatus` → "Cashback request approved/rejected".

### 6.9 Scheduled job (Cloud Functions only)

| Name | Schedule | What it does |
|---|---|---|
| `purgeExpiredAccounts` | every 24 hours | For users with `pending_deletion` whose `scheduledDeletionAt` has passed: deletes the Firebase Auth user and the `users` doc. It does **not** delete the related shops, cashbacks or links. |

### 6.10 Shop QR and cashback requests (new)

These follow the org standard response `{success, data, message, errorCode, timestamp}` and return real HTTP error codes. Code: `routes/shopQrRoute.js`, `routes/cashbackRequestRoute.js` → thin controllers → `services/shopQrService.js`, `cashbackRequestService.js`, `cashbackRequestListService.js`. Validation lives in `services/cashbackRequestRules.js`. Usage for the app team is in `ANDROID_QR_CASHBACK_GUIDE.md`, and the full spec is in Swagger.

| # | Method | Path | Who | What it does |
|---|---|---|---|---|
| 29 | POST | `/generateShopQr` | Shopkeeper | Gets the shop's QR, or creates a new one with `regenerate:true` (which kills the old token and shop code) |
| 30 | POST | `/setShopQrStatus` | Shopkeeper | Pauses or resumes requests without reprinting |
| 31 | POST | `/resolveShopQr` | Customer | Scanned token → shop info (public) |
| 32 | POST | `/resolveShopCode` | Customer | Typed shop code → shop info (public) |
| 33 | POST | `/createCashbackRequest` | Customer | Sends a bill for cashback (one pending request per shop, 10 per day, location flag) → FCM `CASHBACK_REQUEST` to the shopkeeper |
| 34 | POST | `/getCashbackRequests` | Both | Shopkeeper inbox or the customer's history. Pending requests older than 24h show as `EXPIRED`. |
| 35 | POST | `/respondCashbackRequest` | Shopkeeper | Approve: creates a normal `cashbacks` entry plus the customer link, and sends FCM `CASHBACK_RECEIVED`. Reject: sends FCM `CASHBACK_REQUEST_REJECTED`. |

New Firestore collections: `shopQr/{shopId}` (QR state), `shopQrTokens/{token}` and `shopCodes/{code}` (lookups), `cashbackRequests`, `cashbackRequestLimits/{customerId_yyyymmdd}`, and `auditLogs` (append-only audit trail).

Auth: `middleware/firebaseAuth.js` verifies `Authorization: Bearer <Firebase ID token>` when it is sent. The token is only *required* when `QR_API_AUTH_REQUIRED=true`, because the current app login doesn't create Firebase tokens.

---

## 7. Socket server (`cashback_socket/`)

A small standalone service (`node cashback_socket/index.js`) on **port 8000**. Socket.IO CORS is `origin: "*"`. Its only job is the **real-time cashback-redemption approval** loop between shopkeeper and customer.

### 7.1 Socket.IO events

| Direction | Event | Payload | Meaning |
|---|---|---|---|
| client → server | `connection` | – | Customer app connects. |
| client → server | `register` | `userId` (string, Firestore user id) | Joins a room named after the user id, so the server can target that user. |
| server → client | `notification` | `{notificationId, redeemAmount, message}` | Redemption request shown to the customer (`notificationId` = `cashbackId`). |
| client → server | `notification-response` | `{notificationId, userId, action: "APPROVED"\|"REJECTED", redeemAmount}` | Customer's answer. The server forwards it to the API as `POST http://72.62.195.21:5001/updateRedeemStatus {cashbackId, action, redeemAmount}`. |
| client → server | `disconnect` | – | Logged only. |

### 7.2 REST endpoint on the socket server

| Method | Path | Body | What it does |
|---|---|---|---|
| POST | `/send-notification` | `userId, notificationId, message, redeemAmount` | Emits a `notification` event to room `userId` → `{success:true}`. Does not check whether anyone is connected. |

### 7.3 End-to-end redemption flow

```
Shopkeeper app                API :5001                 Socket :8000                 Customer app
     │ POST /redeemCashback ──►│  (stub today: returns 200 and does nothing)
     │                         │ ─ POST /send-notification ─►│  (old code; now commented out)
     │                         │                             │ ── emit "notification" ──►│ confirm dialog
     │                         │                             │◄─ "notification-response" ─│ APPROVED/REJECTED
     │                         │◄── POST /updateRedeemStatus ─│
     │◄── FCM push (approved)──│ updates cashbacks doc
                                 └── FCM push (rejected) ─────────────────────────────►│
```

> **Gap:** `/redeemCashback` no longer calls the socket server. Unless the mobile app calls `POST :8000/send-notification` directly (not visible in this repo), customers never receive the approval prompt.

`client.html` is a browser test harness. It connects to `http://72.62.195.21:8000`, registers a fixed `USER_ID`, and uses `confirm()` to approve or reject.

---

## 8. Running locally

```bash
# API
cd functions
npm install
node index.js            # → http://localhost:5001  (Swagger: /api-docs)
# or Firebase emulators: firebase emulators:start  (functions :5001, firestore :8080, UI :4000)

# Socket server (edit the hard-coded URL in index.js to http://localhost:5001 first)
cd cashback_socket
npm install
node index.js            # → http://localhost:8000
```

Environment variables read by the code: `FAST2SMS_API_KEY` (required for real OTPs) and `FIREBASE_STORAGE_BUCKET` (required for image upload). The QR feature adds optional ones: `QR_BASE_URL` (default `cashbackapp://shop/`), `SHOP_CODE_PREFIX` (default `TKK`), `QR_API_AUTH_REQUIRED` (default off), `CASHBACK_REQUEST_DAILY_LIMIT` (10), `CASHBACK_REQUEST_EXPIRY_HOURS` (24) and `CASHBACK_REQUEST_OUTSIDE_RADIUS_KM` (0.3).

Tests: `npm test` in `functions/` runs the unit tests (`node:test`).

Firebase credentials are currently hard-coded in `functions/config/firebase.js`. The `FB_*` values in `.env` are referenced only in commented-out code.

---

## 9. Known issues and risks (verified on this branch)

### ✅ Fixed (uncommitted): the API could not start after merge `71e3bef`
1. `shopkepperController.js` had uncommented fragments of the old `redeemCashbackToExistingCustomer` (a `SyntaxError`). The dead block was removed.
2. `index.js` was missing `const functions = require("firebase-functions");`. The import was restored.
3. The committed `node_modules` was missing `multer`. Run `npm install` in `functions/` after pulling.

### 🔴 Security
- **Secrets committed to git:** a Firebase service-account private key in `functions/config/firebase.js` and `.env`, a Gmail app password in `emailService.js`, and a SendGrid API key in `sendgridmailService.js`. `.env` is tracked even though it is listed in `.gitignore`. **Rotate all of them** and move them to a secret store.
- **No authentication on any endpoint except `/deleteAccount`.** Anyone can read every user (`GET /getUsers`), log in as any user knowing only their mobile (`/login` has no password or OTP proof), change cashback amounts (`/updateCashbackToExistingCustomer`, whose ownership check is commented out), or approve redemptions directly (`/updateRedeemStatus`).
- **Socket server:** CORS `*`, no auth on `register` (any client can join any `userId` room and approve or reject someone else's redemption), and `/send-notification` is open.
- Plain HTTP to a hard-coded public IP (`72.62.195.21`) for both services.
- OTP bypass numbers and a fixed OTP (`123456`) are live in production code.
- Error responses leak `error.message`. `/adduser` writes arbitrary JSON into `users`.

### 🟠 Functional bugs
- `/redeemCashback` is a stub (see §7.3).
- `/updateRedeemStatus`: no validation of `redeemAmount`. A missing value stores `NaN`, and values can exceed the balance or go negative. Repeat calls subtract again. On REJECTED it notifies the customer (who did the rejecting) instead of the shopkeeper.
- `issueCashback ? issueCashback : true` (`adduserToShop`) and `issueCashback || true` (`addCashbackToExistingCustomer`) always resolve to `true`, so `false` can never be stored.
- `/getCustCashbackListById` requires `mobile` even when `userId` is given, and crashes if a cashback has no `date`.
- `/getCustomerListByShopkeeperId` crashes if a link doc has no `addedAt`.
- The socket `notification-response` handler has no try/catch. If the API call fails, the result is an unhandled rejection, which **crashes the socket process** on Node ≥15.
- The OTP store is in memory: OTPs are lost on restart and do not work across multiple instances, such as Cloud Functions scaling.
- The file logger writes to `functions/logs/`, which is read-only on Cloud Functions, so logs are silently lost there.
- Account purge leaves orphaned shops, cashbacks and customer links.

### 🟡 Performance and maintainability
- Full-collection scans: `/getNearbyShops` (all shops, plus 2–3 offer queries per shop), `/getCustomerByMobileNo` (up to 500 users), `getAccountReferences` (`collectionGroup("customers")` over everything). There are also N+1 queries in the customer and cashback listings.
- `shopkepperController.js` is 1135 lines and contains dead exports (`addCustomerToShopkeeper`, `getAllCustomerWithShopkeeperId`) and large commented blocks. Business logic sits in the controllers.
- `functions/node_modules/` (~12.5k files) is committed. Many `console.log` debug statements remain, plus a `debugger` statement in the socket server.
- There is no API versioning (`/api/v1`) and no standard response wrapper. Test coverage is effectively zero.
