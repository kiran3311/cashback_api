/**
 * Read side of cashback requests: list for the shopkeeper inbox or the customer's own history.
 * Pending requests older than the expiry window are reported (and saved) as EXPIRED.
 */
const db = require("../config/firebase");
const { logError } = require("./loggerService");
const { REQUEST_STATUS, LIMITS, toDate, isExpired, formatDisplayDate } = require("./cashbackRequestRules");

const REQUESTS = "cashbackRequests";

const toRequestDto = ({ id, data, status }, role) => ({
    requestId: id,
    customerName: data.customerName || "",
    customerMobile: data.customerMobile || "",
    shopId: data.shopId,
    shopName: data.shopName || "",
    billAmount: data.billAmount,
    billNumber: data.billNumber || "",
    note: data.note || "",
    status,
    cashback: data.cashback === undefined ? null : data.cashback,
    // Location warning is only meant for the shopkeeper
    ...(role === "shopkeeper" ? { outsideShop: Boolean(data.outsideShop) } : {}),
    createdAt: toDate(data.createdAt)?.toISOString() || null,
    createdAtText: formatDisplayDate(data.createdAt)
});

/** Pending requests past the expiry window are shown (and saved) as EXPIRED. */
const markExpired = async refs => {
    if (!refs.length) {
        return;
    }
    try {
        const batch = db.batch();
        const now = new Date();
        refs.slice(0, 450).forEach(ref => batch.update(ref, { status: REQUEST_STATUS.EXPIRED, updatedAt: now, updatedBy: "system" }));
        await batch.commit();
    } catch (error) {
        logError("Failed to mark cashback requests as expired", error, { type: "CASHBACK_REQUEST_EXPIRE_ERROR" });
    }
};

const listCashbackRequests = async ({ role, userId, status }) => {
    const ownerField = role === "shopkeeper" ? "shopkeeperId" : "customerId";
    let query = db.collection(REQUESTS).where(ownerField, "==", userId);

    // EXPIRED needs PENDING rows too (they may have expired since last read), so don't filter it in Firestore
    if (status && status !== REQUEST_STATUS.EXPIRED) {
        query = query.where("status", "==", status);
    }

    const snapshot = await query.get();
    const now = new Date();
    const toExpire = [];

    const items = snapshot.docs
        .map(doc => {
            const data = doc.data();
            const expired = data.status === REQUEST_STATUS.PENDING && isExpired(data.createdAt, now);
            if (expired) {
                toExpire.push(doc.ref);
            }
            return { id: doc.id, data, status: expired ? REQUEST_STATUS.EXPIRED : data.status };
        })
        .filter(item => !item.data.isDeleted && (!status || item.status === status))
        .sort((a, b) => (toDate(b.data.createdAt)?.getTime() || 0) - (toDate(a.data.createdAt)?.getTime() || 0))
        .slice(0, LIMITS.MAX_LIST_SIZE);

    await markExpired(toExpire);

    return { requests: items.map(item => toRequestDto(item, role)) };
};

module.exports = { listCashbackRequests };
