/**
 * Cashback requests sent by customers after scanning a shop QR (create + respond).
 * Listing lives in cashbackRequestListService.js.
 *
 *   cashbackRequests/{requestId}               → the request (PENDING → APPROVED / REJECTED / EXPIRED)
 *   cashbackRequestLimits/{customerId_yyyymmdd} → per-customer daily counter
 *
 * Approval writes a normal `cashbacks` entry plus the shopkeeper→customer link,
 * the same shape as /addCashbackToExistingCustomer, so all existing screens show it.
 */
const db = require("../config/firebase");
const { AppError } = require("../utils/apiResponse");
const { logError } = require("./loggerService");
const { recordAudit } = require("./auditService");
const { loadActiveShopByToken } = require("./shopQrService");
const {
    sendCashbackRequestNotification,
    sendCashbackRequestRejectedNotification,
    sendCashbackReceivedNotification
} = require("./firebaseNotificationService");
const {
    REQUEST_STATUS,
    LIMITS,
    assertCashbackWithinBill,
    computeLocationCheck,
    isExpired,
    getDailyLimitKey
} = require("./cashbackRequestRules");

const REQUESTS = "cashbackRequests";
const DAILY_LIMITS = "cashbackRequestLimits";

const notifyInBackground = (promise, context) => {
    promise.catch(error => logError("Cashback request notification failed", error, { type: "FCM_SEND_ERROR", ...context }));
};

const loadCustomer = async (customerId, shopkeeperId) => {
    if (customerId === shopkeeperId) {
        throw new AppError("OWN_SHOP", "You cannot send a cashback request to your own shop.", 400);
    }

    const customerDoc = await db.collection("users").doc(customerId).get();
    if (!customerDoc.exists) {
        throw new AppError("USER_NOT_FOUND", "Your account was not found. Please log in again.", 404);
    }

    const customer = customerDoc.data();
    if (customer.profile !== "customer") {
        throw new AppError("NOT_A_CUSTOMER", "Only customer accounts can send cashback requests.", 403);
    }
    if (customer.accountDeletionStatus === "pending_deletion") {
        throw new AppError("ACCOUNT_PENDING_DELETION", "This account is scheduled for deletion.", 403);
    }
    return customer;
};

// ---------- Create ----------

const createCashbackRequest = async (input, ipAddress) => {
    const { shopId, shop, qrState } = await loadActiveShopByToken(input.qrToken);
    const shopkeeperId = qrState.shopkeeperId;
    const customer = await loadCustomer(input.customerId, shopkeeperId);
    const location = computeLocationCheck(input, shop);

    const now = new Date();
    const requestRef = db.collection(REQUESTS).doc();
    const limitRef = db.collection(DAILY_LIMITS).doc(getDailyLimitKey(input.customerId, now));
    const pendingQuery = db.collection(REQUESTS)
        .where("customerId", "==", input.customerId)
        .where("shopId", "==", shopId)
        .where("status", "==", REQUEST_STATUS.PENDING);

    const record = {
        customerId: input.customerId,
        customerName: customer.name || "",
        customerMobile: customer.mobile !== undefined ? String(customer.mobile) : "",
        shopId,
        shopName: shop.shopName || "",
        shopkeeperId,
        billAmount: input.billAmount,
        billNumber: input.billNumber,
        note: input.note,
        latitude: input.latitude,
        longitude: input.longitude,
        ...location,
        status: REQUEST_STATUS.PENDING,
        cashback: null,
        cashbackId: null,
        respondedAt: null,
        respondedBy: null,
        source: "QR_SCAN",
        createdAt: now,
        createdBy: input.customerId,
        updatedAt: now,
        updatedBy: input.customerId,
        isDeleted: false
    };

    // Duplicate check + daily limit + insert happen atomically, so double taps can't slip through
    await db.runTransaction(async transaction => {
        const pendingSnap = await transaction.get(pendingQuery);
        const limitSnap = await transaction.get(limitRef);

        const stalePending = pendingSnap.docs.filter(doc => isExpired(doc.data().createdAt, now));
        if (stalePending.length < pendingSnap.size) {
            throw new AppError("REQUEST_ALREADY_PENDING", "You already have a pending request at this shop. Please wait for the shopkeeper.", 409);
        }

        const usedToday = limitSnap.exists ? limitSnap.data().count || 0 : 0;
        if (usedToday >= LIMITS.MAX_DAILY_REQUESTS) {
            throw new AppError("DAILY_LIMIT_REACHED", "You have reached today's request limit. Please try again tomorrow.", 429);
        }

        stalePending.forEach(doc => transaction.update(doc.ref, {
            status: REQUEST_STATUS.EXPIRED, updatedAt: now, updatedBy: "system"
        }));
        transaction.set(limitRef, {
            customerId: input.customerId,
            count: usedToday + 1,
            updatedAt: now,
            ...(limitSnap.exists ? {} : { createdAt: now })
        }, { merge: true });
        transaction.set(requestRef, record);
    });

    notifyInBackground(sendCashbackRequestNotification({
        shopkeeperId,
        requestId: requestRef.id,
        customerName: record.customerName,
        billAmount: record.billAmount
    }), { requestId: requestRef.id, userId: shopkeeperId });

    await recordAudit({
        eventType: "CASHBACK_REQUEST_CREATED",
        entityType: "cashbackRequest",
        entityId: requestRef.id,
        performedBy: input.customerId,
        newValue: { shopId, shopkeeperId, billAmount: record.billAmount, billNumber: record.billNumber, outsideShop: record.outsideShop },
        ipAddress
    });

    return { requestId: requestRef.id, status: REQUEST_STATUS.PENDING };
};

// ---------- Respond ----------

const loadPendingRequestForShopkeeper = async (transaction, requestRef, shopkeeperId, now) => {
    const snap = await transaction.get(requestRef);
    if (!snap.exists || snap.data().isDeleted) {
        throw new AppError("REQUEST_NOT_FOUND", "Cashback request not found.", 404);
    }

    const request = snap.data();
    if (request.shopkeeperId !== shopkeeperId) {
        throw new AppError("NOT_YOUR_REQUEST", "This request belongs to a different shop.", 403);
    }
    if (request.status !== REQUEST_STATUS.PENDING) {
        throw new AppError("REQUEST_ALREADY_HANDLED", "This request was already approved or rejected.", 409);
    }
    if (isExpired(request.createdAt, now)) {
        throw new AppError("REQUEST_ALREADY_HANDLED", "This request has expired. Ask the customer to send a new one.", 409);
    }
    return request;
};

/** Same cashback + link documents that /addCashbackToExistingCustomer and /adduserToShop write. */
const writeApproval = async (transaction, { requestRef, request, shopkeeperId, cashback, now }) => {
    const linkRef = db.collection("shopkeepers").doc(shopkeeperId).collection("customers").doc(request.customerId);
    const linkSnap = await transaction.get(linkRef);
    const cashbackRef = db.collection("cashbacks").doc();

    transaction.set(linkRef, {
        name: request.customerName,
        mobile: request.customerMobile,
        cashback,
        billAmount: request.billAmount,
        ...(linkSnap.exists ? {} : { addedAt: now })
    }, { merge: true });

    transaction.set(cashbackRef, {
        userId: request.customerId,
        shopkeeperId,
        billAmount: request.billAmount,
        cashback,
        issueCashback: true,
        redeemcashback: false,
        redeemStatus: "PENDING",
        date: now,
        createdAt: now,
        source: "QR_REQUEST",
        cashbackRequestId: requestRef.id
    });

    return cashbackRef.id;
};

const respondToCashbackRequest = async ({ requestId, shopkeeperId, action, cashback }, ipAddress) => {
    const requestRef = db.collection(REQUESTS).doc(requestId);
    const now = new Date();

    const { request, cashbackId } = await db.runTransaction(async transaction => {
        const pending = await loadPendingRequestForShopkeeper(transaction, requestRef, shopkeeperId, now);
        let newCashbackId = null;

        if (action === REQUEST_STATUS.APPROVED) {
            assertCashbackWithinBill(cashback, pending.billAmount);
            newCashbackId = await writeApproval(transaction, { requestRef, request: pending, shopkeeperId, cashback, now });
        }

        transaction.update(requestRef, {
            status: action,
            cashback: action === REQUEST_STATUS.APPROVED ? cashback : null,
            cashbackId: newCashbackId,
            respondedAt: now,
            respondedBy: shopkeeperId,
            updatedAt: now,
            updatedBy: shopkeeperId
        });
        return { request: pending, cashbackId: newCashbackId };
    });

    if (action === REQUEST_STATUS.APPROVED) {
        notifyInBackground(sendCashbackReceivedNotification({
            userId: request.customerId, cashback, billAmount: request.billAmount, cashbackId, shopkeeperId
        }), { requestId, userId: request.customerId });
    } else {
        notifyInBackground(sendCashbackRequestRejectedNotification({
            customerId: request.customerId, requestId, shopName: request.shopName
        }), { requestId, userId: request.customerId });
    }

    await recordAudit({
        eventType: `CASHBACK_REQUEST_${action}`,
        entityType: "cashbackRequest",
        entityId: requestId,
        performedBy: shopkeeperId,
        oldValue: { status: REQUEST_STATUS.PENDING },
        newValue: { status: action, cashback: action === REQUEST_STATUS.APPROVED ? cashback : null, cashbackId },
        ipAddress
    });

    return { requestId, status: action, cashbackId };
};

module.exports = {
    createCashbackRequest,
    respondToCashbackRequest
};
