# Android Guide: Shop QR and Cashback Request APIs

What each new API does, which screen uses it, when to call it, and what to do with the answer.

> ✅ **These APIs are built** on branch `devphase2-20122026`, not yet deployed. The live reference with examples is Swagger: open `/api-docs` on the server and look under the **"QR Cashback Requests"** section.
>
> 🎨 **Screen designs:** open `ANDROID_QR_UI_MOCKUPS.html` (same folder) in a browser. It has every screen (S1–S8 shopkeeper, C1–C6 customer, N1 notifications), the error states and the colours.

---

## 1. The feature in 4 lines

1. The **shopkeeper** gets a QR code for the shop, prints it and pastes it at the counter.
2. The **customer** scans the QR, enters the bill amount, and sends a cashback request.
3. The **shopkeeper** gets a notification, checks the bill, enters the cashback amount and approves (or rejects).
4. The **customer** gets a notification. Approved cashback appears in the normal cashback list automatically.

---

## 2. The 7 new APIs at a glance

| # | API | Who uses it | Screen | When to call it |
|---|---|---|---|---|
| 1 | `generateShopQr` | Shopkeeper | My Shop QR | When the screen opens, and when the shopkeeper taps "Create new QR" |
| 2 | `setShopQrStatus` | Shopkeeper | My Shop QR | When the shopkeeper turns the "Accept requests" switch on or off |
| 3 | `resolveShopQr` | Customer | Send Request | Right after a QR is scanned |
| 4 | `resolveShopCode` | Customer | Send Request | When the customer types a shop code instead of scanning |
| 5 | `createCashbackRequest` | Customer | Send Request | When the customer taps "Send request" |
| 6 | `getCashbackRequests` | Both | Request List | When the list screen opens, on pull-to-refresh, and when the tab changes |
| 7 | `respondCashbackRequest` | Shopkeeper | Request List | When the shopkeeper taps Approve or Reject |

---

## 3. Rules that apply to every API

**Address:** the same server the app already uses (today `http://72.62.195.21:5001/`). Keep it in the app's config, not hard-coded, so it can move to a domain later.

**Method:** all 7 are `POST` with a JSON body.

**Every answer has the same shape:**

| Field | Meaning |
|---|---|
| `success` | `true` = it worked. `false` = something went wrong. |
| `data` | The result (shop details, list of requests, etc.). Empty on error. |
| `message` | A friendly sentence. **On error, show this text to the user as it is.** |
| `errorCode` | A short code such as `QR_INVALID`. Use it only when the app has to behave differently (see section 11). |
| `timestamp` | Server time (UTC). Can be ignored. |

**Handling errors, simply:**
- `success` is `false` → show `message` in a popup or toast.
- **Errors come with an error HTTP status** (400, 403, 404, 409, 429 or 500), but the body still has the same shape. Read `message` and `errorCode` from the **error body** too, not only from successful answers.
- No internet or server down (no answer at all) → show "Cannot reach the server. Check your internet and try again."
- Never show raw error text or crash.

**Login token (optional for now):** if the app has a Firebase login token, send it as the header `Authorization: Bearer <token>`. The server checks that the token belongs to the `shopkeeperId` / `customerId` in the request. Today the header is optional, because the current app login doesn't create Firebase tokens. Once the app sends it, the server team will make it required.

**Limits built into the server:**
- One pending request per customer per shop.
- At most 10 requests per customer per day (Indian calendar day).
- A pending request expires after 24 hours if the shopkeeper doesn't answer.
- A request is flagged `outsideShop` when the customer is more than 300 m from the shop.

**Before every call:** show a loading spinner, and disable the button so the user can't tap twice. Turn it back on when the answer arrives.

---

## 4. Each API in detail

### API 1: `generateShopQr`: get the shop's QR

**Purpose:** gives the shopkeeper the QR code for one shop. It also creates a new QR when the old one has to be replaced.

**Who / where:** Shopkeeper → **"My Shop QR"** screen.

**When to call:**
- **When the screen opens**, with `regenerate = false`. This returns the **existing** QR; calling it again never changes the QR.
- **When the shopkeeper taps "Create new QR"**, with `regenerate = true`. First show a warning: *"Your old printed QR will stop working. You must print and paste the new one."* Call the API only if they confirm.

**What to send:**

| Field | Required | Value |
|---|---|---|
| `shopkeeperId` | Yes | The logged-in shopkeeper's user id |
| `shopId` | Yes | The shop's id (from the existing `getShopsByUserId` API) |
| `regenerate` | Yes | `false` normally; `true` only to replace the QR |

**What you get back (`data`):**

| Field | What to do with it |
|---|---|
| `shopName` | Show it as the screen title or heading |
| `qrImage` | The QR picture (a base64 PNG). Show it in the middle of the screen. |
| `shopCode` | A short code such as `TKK-7F3K9P`. Show it under the QR, and print it on the poster too. |
| `qrActive` | Set the "Accept requests" switch: `true` = on, `false` = off |
| `qrToken`, `qrUrl` | No need to show these. Don't save them on the phone. |

**What the screen should offer:**
- **Print:** make an A4 poster (shop name + "Scan to get cashback" + QR + shop code + "Open the CashBack app → Scan QR") and open Android's print screen. The shopkeeper can also choose "Save as PDF".
- **Share:** share the same poster image to WhatsApp etc., for example to send it to a print shop.

**Example:**

```json
// Send
{ "shopkeeperId": "5ZYHdMVR7tOjisBKgGuM", "shopId": "abc123", "regenerate": false }

// Get back
{
  "success": true,
  "message": "QR ready",
  "data": {
    "shopId": "abc123",
    "shopName": "Sharma General Store",
    "shopCode": "TKK-7F3K9P",
    "qrImage": "data:image/png;base64,iVBORw0...",
    "qrActive": true,
    "qrToken": "7f3c9a1e-...",
    "qrUrl": "cashbackapp://shop/7f3c9a1e-..."
  }
}
```

---

### API 2: `setShopQrStatus`: pause or resume requests

**Purpose:** lets the shopkeeper stop customers from sending requests for a while (shop closed, holiday) **without** reprinting the QR.

**Who / where:** Shopkeeper → **"My Shop QR"** screen → the **"Accept cashback requests"** switch.

**When to call:** every time the shopkeeper turns the switch on or off.

**What to send:**

| Field | Required | Value |
|---|---|---|
| `shopkeeperId` | Yes | Logged-in shopkeeper's id |
| `shopId` | Yes | The shop's id |
| `qrActive` | Yes | `true` = accept requests, `false` = pause |

**What you get back:** the same shop QR details as API 1. Update the switch and the status text from `qrActive`.

**If it fails:** move the switch back to where it was, and show `message`.

**Status text to show:**
- On: "✅ Customers can send cashback requests"
- Off: "⏸ Requests are paused"

---

### API 3: `resolveShopQr`: which shop is this QR?

**Purpose:** after a scan, asks the server which shop the QR belongs to, so the customer can see the shop before sending anything.

**Who / where:** Customer → **"Send Request"** screen, when it opens.

**When to call:** right after a QR is read. This happens in two ways:
1. **In-app scanner:** the customer taps "Scan shop QR" in the app.
2. **Phone camera:** the customer scans with the phone's normal camera, and the phone opens our app through the link `cashbackapp://shop/...`. The app must be set up to open the "Send Request" screen for this link.

**Before calling, the app must check the scanned text:**
- It must start with `cashbackapp://shop/`. If not, show "This is not a CashBack shop QR code" and **don't** call the API.
- The part after `cashbackapp://shop/` is the **token**. Send only that.

**Also check first:**
- **User not logged in?** Send them to login, then bring them back to this screen with the same token.
- **User is a shopkeeper?** Show "Only customer accounts can send cashback requests" and stop.

**What to send:**

| Field | Required | Value |
|---|---|---|
| `qrToken` | Yes | The token from the scanned text |

**What you get back (`data`):**

| Field | What to do with it |
|---|---|
| `shopName` | Show it big at the top |
| `address` | Show it under the name |
| `shopImageUrl` | Show the shop photo, or hide the photo area if it's empty |
| `qrToken` | **Keep it in screen memory only.** You need it for API 5. Don't save it on the phone. |
| `shopId`, `shopkeeperId` | Not needed on screen. If you build a "recent shops" list, save `shopId`, not the token. |

**If it fails** (`QR_INVALID`, `QR_PAUSED`): show `message` in a popup, and close the screen when they tap OK.

**Example:**

```json
// Send
{ "qrToken": "7f3c9a1e-4b2d-4c8e-9f1a-2e6b5d8c1b21" }

// Get back
{
  "success": true,
  "data": {
    "shopId": "abc123",
    "shopkeeperId": "5ZYHdMVR7tOjisBKgGuM",
    "shopName": "Sharma General Store",
    "address": "Main Market Road, Mumbai",
    "shopImageUrl": "https://firebasestorage.googleapis.com/...",
    "qrToken": "7f3c9a1e-4b2d-4c8e-9f1a-2e6b5d8c1b21"
  }
}
```

---

### API 4: `resolveShopCode`: which shop is this code?

**Purpose:** a backup for when the camera can't read the QR (damaged print, poor light, old phone). The customer types the short code printed under the QR.

**Who / where:** Customer → home screen → **"Enter shop code"** button → small popup with a text box → **"Send Request"** screen.

**When to call:** when the customer types the code and taps "Next". Convert the code to CAPITAL letters and remove spaces first.

**What to send:**

| Field | Required | Value |
|---|---|---|
| `shopCode` | Yes | e.g. `TKK-7F3K9P` |

**What you get back:** exactly the same as API 3. From here the screen works the same way.

**If it fails** (`SHOP_CODE_INVALID`): show "Shop code not found. Please check and try again."

---

### API 5: `createCashbackRequest`: send the request

**Purpose:** sends the customer's bill to the shopkeeper for cashback approval.

**Who / where:** Customer → **"Send Request"** screen → **"Send request"** button.

**When to call:** when the customer taps "Send request", after the app checks the bill amount is filled in and greater than 0.

**Screen fields:**

| Field on screen | Required | Notes |
|---|---|---|
| Bill amount (₹) | Yes | Number keypad. Must be more than 0. |
| Bill number | No | Helps the shopkeeper match the request to a real bill |
| Note for shopkeeper | No | Up to 200 characters |

**Location:** when the screen opens, ask for location permission and get the customer's current location in the background.
- If the customer **allows** it, send `latitude` and `longitude`. The server checks whether the customer is near the shop and warns the shopkeeper if not.
- If the customer **denies** it, or GPS is off, **still send the request**, just without location. Never block the request because of location.

**What to send:**

| Field | Required | Value |
|---|---|---|
| `customerId` | Yes | Logged-in customer's user id |
| `qrToken` | Yes | The token you got back from API 3 or 4 |
| `billAmount` | Yes | e.g. `850` |
| `billNumber` | No | e.g. `"1123"` |
| `note` | No | Free text |
| `latitude`, `longitude` | No | Only if the location is available |

**What you get back (`data`):** `requestId` and `status` (`"PENDING"`). The HTTP status is **201** (created), which still counts as success.

**On success:** show a popup: *"Request sent ✅ The shopkeeper will check your bill. You will get a notification when it is approved."* Close the screen when they tap OK.

**If it fails:** turn the button back on and show `message`. Common cases:

| `errorCode` | Message the user sees (from the server) |
|---|---|
| `REQUEST_ALREADY_PENDING` | You already have a pending request at this shop. Please wait for the shopkeeper. |
| `DAILY_LIMIT_REACHED` | You have reached today's request limit. Try again tomorrow. |
| `QR_PAUSED` | This shop is not accepting cashback requests right now. |
| `OWN_SHOP` | You cannot send a request to your own shop. |
| `INVALID_AMOUNT` | Please enter a valid bill amount. |

**Example:**

```json
// Send
{
  "customerId": "vOiA8xpDZuIKb7ieX1YF",
  "qrToken": "7f3c9a1e-4b2d-4c8e-9f1a-2e6b5d8c1b21",
  "billAmount": 850,
  "billNumber": "1123",
  "note": "",
  "latitude": 19.0765,
  "longitude": 72.8777
}

// Get back
{ "success": true, "message": "Request sent", "data": { "requestId": "req_901", "status": "PENDING" } }
```

---

### API 6: `getCashbackRequests`: list of requests

**Purpose:** shows the list of cashback requests.
- The **shopkeeper** sees requests **from customers** to their shop.
- The **customer** sees **their own** requests to all shops.

**Who / where:** Both → **"Request List"** screen. **One screen can serve both:** check who is logged in and change what's shown.
- Shopkeeper opens it from **"Cashback Requests"** on their home screen.
- Customer opens it from **"My cashback requests"** on their home screen.

**When to call:**
- When the screen opens or comes back into view, for example after tapping a notification
- When the user pulls down to refresh
- When the user switches tab: **Pending / Approved / Rejected**
- After the shopkeeper approves or rejects (API 7)

**What to send:**

| Field | Required | Value |
|---|---|---|
| `shopkeeperId` | Shopkeeper only | Logged-in shopkeeper's id |
| `customerId` | Customer only | Logged-in customer's id |
| `status` | No | `PENDING`, `APPROVED` or `REJECTED`, matching the selected tab |

Send **either** `shopkeeperId` **or** `customerId`, never both.

**What you get back:** `data.requests`, a list. Each item has:

| Field | Shopkeeper sees | Customer sees |
|---|---|---|
| `customerName`, `customerMobile` | ✅ Title and subtitle | ❌ |
| `shopName` | ❌ | ✅ Title |
| `billAmount`, `billNumber` | ✅ "Bill: ₹850 (Bill no. 1123)" | ✅ Same |
| `note` | ✅ If not empty | ✅ If not empty |
| `createdAtText` | ✅ Ready-to-show date, e.g. "20 Dec 2026, 4:30 pm" | ✅ Same |
| `outsideShop` | ✅ If `true`, show a red warning: "⚠ Customer was not at the shop when sending this" | ❌ Never show it |
| `status` | ✅ Coloured status text (below) | ✅ Same |
| `cashback` | ✅ When approved | ✅ When approved |
| `requestId` | Hidden. Needed for API 7. | Hidden |

**Status text and colour:**

| `status` | Show | Colour |
|---|---|---|
| `PENDING` | Waiting for shopkeeper | Orange |
| `APPROVED` | Approved • Cashback ₹`cashback` | Green |
| `REJECTED` | Rejected | Red |
| `EXPIRED` | Expired (no reply in time) | Grey |

**Buttons:** show **Approve** and **Reject** only when the user is the **shopkeeper** and the status is **PENDING**.

**Empty list:** show "No requests here".

---

### API 7: `respondCashbackRequest`: approve or reject

**Purpose:** the shopkeeper decides on a request. On **approve**, the server creates a normal cashback entry, exactly like adding cashback by mobile number today, and notifies the customer.

**Who / where:** Shopkeeper → **"Request List"** screen → **Approve** or **Reject** button on a pending request.

**When to call:**

**Approve:**
1. Open a popup showing the customer name and the bill amount.
2. The shopkeeper types the **cashback amount**.
3. Check: the amount must be **more than 0** and **not more than the bill amount**. If wrong, show the error inside the popup and keep it open.
4. Call the API with `action = APPROVED`.

**Reject:**
1. Ask: *"Reject the cashback request from Ravi Kumar?"*
2. If they confirm, call the API with `action = REJECTED`.

**What to send:**

| Field | Required | Value |
|---|---|---|
| `requestId` | Yes | From the list item |
| `shopkeeperId` | Yes | Logged-in shopkeeper's id |
| `action` | Yes | `APPROVED` or `REJECTED` |
| `cashback` | For approve only | e.g. `50` |

**What you get back (`data`):** `requestId`, `status`, and `cashbackId` (approve only).

**On success:**
- Approve → toast: "Cashback approved. The customer has been notified."
- Reject → toast: "Request rejected."
- Then **reload the list** (call API 6 again).

**If it fails:**
- `REQUEST_ALREADY_HANDLED` → it was already approved or rejected, maybe from another phone. Show `message` and **reload the list**.
- Anything else → show `message`.

---

## 5. Screen-by-screen map

### Shopkeeper app

| Screen | What's on it | APIs used |
|---|---|---|
| **Home** (existing) | Add two buttons: "My Shop QR" and "Cashback Requests". Optional: a badge with the pending count. | – |
| **My Shop QR** (new) | Shop name, QR picture, shop code, status text, Print button, Share button, "Accept requests" switch, "Create new QR" button | 1, 2 |
| **Request List** (new) | Tabs Pending / Approved / Rejected, list of requests, Approve and Reject buttons, approve popup with a cashback amount box | 6, 7 |

If a shopkeeper has **more than one shop**, show a shop picker before "My Shop QR". Each shop has its own QR.

### Customer app

| Screen | What's on it | APIs used |
|---|---|---|
| **Home** (existing) | Add three buttons: "Scan shop QR", "Enter shop code", "My cashback requests" | – |
| **QR Scanner** | Camera view: "Point your camera at the shop's QR code" (use any QR scanner library) | – (checks the text only) |
| **Send Request** (new) | Shop photo, name and address, then bill amount, bill number, note, location status line, and the "Send request" button | 3 or 4, then 5 |
| **Request List** (same screen as the shopkeeper's) | Tabs, and the customer's own requests with status. No buttons. | 6 |

---

## 6. Full journey: what the app does at each step

```
SHOPKEEPER (one time)
  Home → "My Shop QR"
     → API 1 (generateShopQr, regenerate=false) → show QR
     → tap "Print" → print the poster → paste it at the counter

CUSTOMER (every visit)
  Scans the QR (in-app scanner or phone camera)
     → app checks the text starts with "cashbackapp://shop/"
     → not logged in? → login → come back
     → API 3 (resolveShopQr) → show shop name, photo, address
     → app gets location in the background (optional)
     → customer types bill amount → taps "Send request"
     → API 5 (createCashbackRequest) → "Request sent ✅"

SHOPKEEPER
  Gets push notification "New cashback request"
     → tap → Request List opens → API 6 (getCashbackRequests, PENDING)
     → tap Approve → types cashback → API 7 (respondCashbackRequest, APPROVED)
     → list reloads

CUSTOMER
  Gets push notification "Cashback received"
     → cashback shows in the existing cashback list (no new work needed)
```

---

## 7. Notifications the app must handle

These aren't APIs. The server sends them automatically. The type is in the notification's `data.type`.

| `data.type` | Who gets it | When | Tapping it should open |
|---|---|---|---|
| `CASHBACK_REQUEST` (**new**) | Shopkeeper | A customer sent a request | Request List |
| `CASHBACK_REQUEST_REJECTED` (**new**) | Customer | The shopkeeper rejected it | Request List |
| `CASHBACK_RECEIVED` (already exists) | Customer | The shopkeeper approved it | Existing cashback screen |

Things to check:
- Handle taps both when the app is **open** and when it's **closed**. When closed, Android opens the app's first screen with `type` attached, so that screen must redirect.
- If a type is **unknown**, just show the notification. **Never crash.** Older app versions will also receive the new types.

---

## 8. QR link setup (one-time app setting)

- The printed QR contains the text **`cashbackapp://shop/<token>`**.
- Register the app to open the **Send Request** screen for links starting with `cashbackapp://shop`.
- Handle both cases: the app was **closed** when the link arrived, and the app was **already open**.
- **Important:** some phone camera apps show this link as plain text and don't open the app. That's why the poster says "Open the CashBack app → Scan QR", and the **in-app scanner must always be available**. Test with the camera apps your customers use (Samsung, Xiaomi, Google Lens).

---

## 9. Do's and don'ts

| ✅ Do | ❌ Don't |
|---|---|
| Show the server's `message` text on errors | Write your own error texts for every case |
| Disable buttons while a call is running | Allow double taps that send two requests |
| Send location if available | Block the request when location is off |
| Keep the token in screen memory only | Save the QR token on the phone |
| Save `shopId` if you need "recent shops" | Save `qrToken` for "recent shops" (it can change) |
| Always confirm before "Create new QR" | Regenerate without a warning (it breaks the printed QR) |
| Reload the list after approve or reject | Change the list on the phone without reloading |
| Keep the server address in app config | Hard-code the IP inside screens |

---

## 10. Testing checklist

**Shopkeeper**
- [ ] "My Shop QR" shows the QR, shop name and shop code
- [ ] Print opens the print screen, and "Save as PDF" works
- [ ] Share sends the poster to WhatsApp
- [ ] Switch off → a customer scan shows "not accepting requests"
- [ ] "Create new QR" warns first; afterwards the **old** QR shows "not valid"
- [ ] A new request arrives as a notification, and tapping it opens the list
- [ ] Approve with an empty, zero or larger-than-bill amount shows an error
- [ ] Approve moves the request to the Approved tab; Reject moves it to Rejected

**Customer**
- [ ] The in-app scanner opens the Send Request screen
- [ ] A random QR (e.g. a website) shows "not a CashBack shop QR"
- [ ] The phone camera opens the app (when the app is closed and when it's open)
- [ ] "Enter shop code" works, and a wrong code shows an error
- [ ] An empty bill amount shows an error
- [ ] Sending twice to the same shop shows "already pending"
- [ ] With location permission denied, the request still sends
- [ ] Logged out → scan → login → the app continues to Send Request
- [ ] A shopkeeper account scanning sees "Only customer accounts…"
- [ ] After approval, the cashback shows in the existing cashback list
- [ ] No internet shows a friendly message, with no crash

---

## 11. All error codes

| `errorCode` | Comes from API | Meaning | App action |
|---|---|---|---|
| `QR_INVALID` | 3, 5 | Fake QR, or the shopkeeper made a new one | Show message, close screen |
| `QR_PAUSED` | 3, 5 | Shopkeeper paused requests | Show message, close screen |
| `SHOP_CODE_INVALID` | 4 | Typed code doesn't exist | Show message, let them retype |
| `NOT_A_CUSTOMER` | 5 | A shopkeeper account tried to send | Show message |
| `OWN_SHOP` | 5 | Customer is the owner of this shop | Show message |
| `INVALID_AMOUNT` | 5, 7 | Amount missing or wrong | Show message |
| `REQUEST_ALREADY_PENDING` | 5 | Already waiting at this shop | Show message |
| `DAILY_LIMIT_REACHED` | 5 | Too many requests today | Show message |
| `REQUEST_ALREADY_HANDLED` | 7 | Already approved, rejected or expired | Show message **and reload the list** |
| `REQUEST_NOT_FOUND` | 7 | Request id doesn't exist | Show message, reload the list |
| `NOT_YOUR_REQUEST` | 7 | Request belongs to another shop | Show message |
| `NOT_YOUR_SHOP` | 1, 2 | Shop belongs to another shopkeeper | Show message |
| `SHOP_NOT_FOUND` | 1, 2 | Shop id doesn't exist | Show message |
| `QR_NOT_GENERATED` | 2 | Switch used before the QR was ever created | Call API 1 first |
| `USER_NOT_FOUND` | 5 | Customer account not found | Show message, send to login |
| `ACCOUNT_PENDING_DELETION` | 5 | Customer asked to delete the account | Show message |
| `INVALID_INPUT` | Any | A required field is missing or wrong (an app bug) | Show message, log it |
| `AUTH_REQUIRED` / `AUTH_INVALID` | 1, 2, 5, 6, 7 | Login token missing or expired | Send to login |
| `FORBIDDEN` | 1, 2, 5, 6, 7 | Login token belongs to a different user | Send to login |
| `SERVER_ERROR` | Any | Unexpected server problem | Show message |
| *(no answer)* | Any | No internet or server down | Show "Cannot reach the server…" |
