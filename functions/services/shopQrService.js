/**
 * Shop QR codes.
 *
 * Data layout (kept out of the `shops` documents so existing shop APIs never expose the token):
 *   shopQr/{shopId}            → current QR state: qrToken, shopCode, qrActive, audit fields
 *   shopQrTokens/{qrToken}     → lookup: token → shopId
 *   shopCodes/{shopCode}       → lookup: typed shop code → shopId
 *
 * The printed QR only contains  QR_BASE_URL + qrToken  (default "cashbackapp://shop/<token>").
 */
const QRCode = require("qrcode");
const { randomUUID } = require("crypto");
const db = require("../config/firebase");
const { AppError } = require("../utils/apiResponse");
const { recordAudit } = require("./auditService");
const { generateShopCode, normalizeShopCode, isValidQrToken } = require("./cashbackRequestRules");

const QR_BASE_URL = process.env.QR_BASE_URL || "cashbackapp://shop/";
const SHOP_CODE_PREFIX = process.env.SHOP_CODE_PREFIX || "TKK";
const MAX_SHOP_CODE_ATTEMPTS = 5;

const SHOP_QR = "shopQr";
const SHOP_QR_TOKENS = "shopQrTokens";
const SHOP_CODES = "shopCodes";

const ERRORS = {
    qrInvalid: () => new AppError("QR_INVALID", "This QR code is not valid anymore. Ask the shopkeeper for the latest QR code.", 404),
    qrPaused: () => new AppError("QR_PAUSED", "This shop is not accepting cashback requests right now.", 409),
    shopCodeInvalid: () => new AppError("SHOP_CODE_INVALID", "Shop code not found. Please check and try again.", 404),
    shopNotFound: () => new AppError("SHOP_NOT_FOUND", "Shop not found.", 404),
    notYourShop: () => new AppError("NOT_YOUR_SHOP", "You can only manage your own shop.", 403),
    qrNotGenerated: () => new AppError("QR_NOT_GENERATED", "This shop does not have a QR code yet. Open My Shop QR first.", 404)
};

const getOwnedShop = async (shopkeeperId, shopId) => {
    const shopDoc = await db.collection("shops").doc(shopId).get();
    if (!shopDoc.exists) {
        throw ERRORS.shopNotFound();
    }
    if (shopDoc.data().shopkeeperId !== shopkeeperId) {
        throw ERRORS.notYourShop();
    }
    return shopDoc.data();
};

const buildQrUrl = qrToken => `${QR_BASE_URL}${qrToken}`;

const toShopQrResponse = async (shopId, shopName, state) => {
    const qrUrl = buildQrUrl(state.qrToken);
    return {
        shopId,
        shopName: shopName || "",
        qrToken: state.qrToken,
        shopCode: state.shopCode,
        qrUrl,
        // Error-correction "H" keeps a printed code scannable even if partly scratched or covered
        qrImage: await QRCode.toDataURL(qrUrl, { errorCorrectionLevel: "H", width: 1024, margin: 4 }),
        qrActive: state.qrActive
    };
};

/** Finds a shop code nobody uses yet. Reads only, so it can run before the transaction's writes. */
const pickFreeShopCode = async transaction => {
    for (let attempt = 0; attempt < MAX_SHOP_CODE_ATTEMPTS; attempt += 1) {
        const candidate = generateShopCode(SHOP_CODE_PREFIX);
        const existing = await transaction.get(db.collection(SHOP_CODES).doc(candidate));
        if (!existing.exists) {
            return candidate;
        }
    }
    throw new Error("Could not allocate a unique shop code");
};

const writeNewQr = (transaction, { shopId, shopkeeperId, previous, shopCode }) => {
    const now = new Date();
    const qrToken = randomUUID();

    if (previous) {
        // Old printed QR and old shop code stop working immediately
        transaction.delete(db.collection(SHOP_QR_TOKENS).doc(previous.qrToken));
        transaction.delete(db.collection(SHOP_CODES).doc(previous.shopCode));
    }

    const lookup = { shopId, shopkeeperId, createdAt: now, createdBy: shopkeeperId };
    transaction.set(db.collection(SHOP_QR_TOKENS).doc(qrToken), lookup);
    transaction.set(db.collection(SHOP_CODES).doc(shopCode), lookup);

    const state = {
        shopId,
        shopkeeperId,
        qrToken,
        shopCode,
        qrActive: previous ? previous.qrActive : true,
        regeneratedCount: previous ? (previous.regeneratedCount || 0) + 1 : 0,
        createdAt: previous ? previous.createdAt : now,
        createdBy: previous ? previous.createdBy : shopkeeperId,
        updatedAt: now,
        updatedBy: shopkeeperId,
        isDeleted: false
    };
    transaction.set(db.collection(SHOP_QR).doc(shopId), state);
    return state;
};

/** Returns the shop's existing QR, or creates one. `regenerate` replaces token and shop code. */
const generateShopQr = async ({ shopkeeperId, shopId, regenerate, ipAddress }) => {
    const shop = await getOwnedShop(shopkeeperId, shopId);
    const qrRef = db.collection(SHOP_QR).doc(shopId);

    const { state, previous, changed } = await db.runTransaction(async transaction => {
        const current = await transaction.get(qrRef);
        if (current.exists && !regenerate) {
            return { state: current.data(), previous: null, changed: false };
        }
        const previousState = current.exists ? current.data() : null;
        const shopCode = await pickFreeShopCode(transaction);
        const newState = writeNewQr(transaction, { shopId, shopkeeperId, previous: previousState, shopCode });
        return { state: newState, previous: previousState, changed: true };
    });

    if (changed) {
        await recordAudit({
            eventType: previous ? "SHOP_QR_REGENERATED" : "SHOP_QR_CREATED",
            entityType: "shopQr",
            entityId: shopId,
            performedBy: shopkeeperId,
            oldValue: previous ? { shopCode: previous.shopCode } : null,
            newValue: { shopCode: state.shopCode, qrActive: state.qrActive },
            ipAddress
        });
    }

    return toShopQrResponse(shopId, shop.shopName, state);
};

/** Pause / resume requests without changing the printed QR. */
const setShopQrStatus = async ({ shopkeeperId, shopId, qrActive, ipAddress }) => {
    const shop = await getOwnedShop(shopkeeperId, shopId);
    const qrRef = db.collection(SHOP_QR).doc(shopId);
    const current = await qrRef.get();

    if (!current.exists) {
        throw ERRORS.qrNotGenerated();
    }

    const previousActive = current.data().qrActive;
    await qrRef.update({ qrActive, updatedAt: new Date(), updatedBy: shopkeeperId });

    if (previousActive !== qrActive) {
        await recordAudit({
            eventType: "SHOP_QR_STATUS_CHANGED",
            entityType: "shopQr",
            entityId: shopId,
            performedBy: shopkeeperId,
            oldValue: { qrActive: previousActive },
            newValue: { qrActive },
            ipAddress
        });
    }

    return toShopQrResponse(shopId, shop.shopName, { ...current.data(), qrActive });
};

/**
 * Checks the token is the shop's CURRENT token and requests are on.
 * Used by resolve and by createCashbackRequest (the app's shopkeeperId is never trusted).
 */
const loadActiveShopByToken = async qrToken => {
    if (!isValidQrToken(qrToken)) {
        throw ERRORS.qrInvalid();
    }

    const tokenDoc = await db.collection(SHOP_QR_TOKENS).doc(qrToken).get();
    if (!tokenDoc.exists) {
        throw ERRORS.qrInvalid();
    }

    const { shopId } = tokenDoc.data();
    const [qrDoc, shopDoc] = await Promise.all([
        db.collection(SHOP_QR).doc(shopId).get(),
        db.collection("shops").doc(shopId).get()
    ]);

    const qrState = qrDoc.exists ? qrDoc.data() : null;
    if (!qrState || qrState.isDeleted || qrState.qrToken !== qrToken || !shopDoc.exists) {
        throw ERRORS.qrInvalid();
    }
    if (!qrState.qrActive) {
        throw ERRORS.qrPaused();
    }

    return { shopId, shop: shopDoc.data(), qrState };
};

const toShopInfo = async ({ shopId, shop, qrState }) => {
    let shopImageUrl = shop.shopImageUrl || null;
    if (!shopImageUrl && qrState.shopkeeperId) {
        const shopkeeperDoc = await db.collection("users").doc(qrState.shopkeeperId).get();
        shopImageUrl = shopkeeperDoc.exists ? shopkeeperDoc.data().shopImageUrl || null : null;
    }

    return {
        shopId,
        shopkeeperId: qrState.shopkeeperId,
        shopName: shop.shopName || "",
        address: shop.address || "",
        shopImageUrl,
        qrToken: qrState.qrToken
    };
};

const resolveShopQr = async qrToken => toShopInfo(await loadActiveShopByToken(qrToken));

const resolveShopCode = async rawShopCode => {
    const shopCode = normalizeShopCode(rawShopCode);
    if (!shopCode) {
        throw ERRORS.shopCodeInvalid();
    }

    const codeDoc = await db.collection(SHOP_CODES).doc(shopCode).get();
    if (!codeDoc.exists) {
        throw ERRORS.shopCodeInvalid();
    }

    const qrDoc = await db.collection(SHOP_QR).doc(codeDoc.data().shopId).get();
    if (!qrDoc.exists || qrDoc.data().shopCode !== shopCode) {
        throw ERRORS.shopCodeInvalid();
    }

    return toShopInfo(await loadActiveShopByToken(qrDoc.data().qrToken));
};

module.exports = {
    generateShopQr,
    setShopQrStatus,
    resolveShopQr,
    resolveShopCode,
    loadActiveShopByToken
};
