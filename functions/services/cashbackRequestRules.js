/**
 * Pure validation and business rules for the Shop QR / cashback request feature.
 * No Firestore access here, so everything in this file is unit-testable.
 */
const { randomInt } = require("crypto");
const { AppError } = require("../utils/apiResponse");
const { haversineDistanceKm } = require("../utils/geo");

const readNumberEnv = (name, fallback) => {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
};

const REQUEST_STATUS = Object.freeze({
    PENDING: "PENDING",
    APPROVED: "APPROVED",
    REJECTED: "REJECTED",
    EXPIRED: "EXPIRED"
});

const RESPOND_ACTIONS = [REQUEST_STATUS.APPROVED, REQUEST_STATUS.REJECTED];

const LIMITS = Object.freeze({
    MAX_BILL_AMOUNT: 1000000,
    MAX_BILL_NUMBER_LENGTH: 30,
    MAX_NOTE_LENGTH: 200,
    MAX_LIST_SIZE: 100,
    MAX_DAILY_REQUESTS: readNumberEnv("CASHBACK_REQUEST_DAILY_LIMIT", 10),
    REQUEST_EXPIRY_HOURS: readNumberEnv("CASHBACK_REQUEST_EXPIRY_HOURS", 24),
    OUTSIDE_SHOP_RADIUS_KM: readNumberEnv("CASHBACK_REQUEST_OUTSIDE_RADIUS_KM", 0.3)
});

const DOC_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const QR_TOKEN_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
const SHOP_CODE_PATTERN = /^[A-Z0-9]{2,10}-[A-Z0-9]{4,10}$/;
// No 0/O or 1/I, so codes are easy to read off a printed poster
const SHOP_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SHOP_CODE_LENGTH = 6;
const IST_TIME_ZONE = "Asia/Kolkata";

const invalidInput = message => new AppError("INVALID_INPUT", message, 400);

// ---------- Field helpers ----------

/** Firestore document ids only. Blocks "/" so a value can't address a different path. */
const requireDocId = (value, field) => {
    if (typeof value !== "string" || !DOC_ID_PATTERN.test(value)) {
        throw invalidInput(`${field} is required`);
    }
    return value;
};

const optionalText = (value, field, maxLength) => {
    if (value === undefined || value === null) {
        return "";
    }
    if (typeof value !== "string" && typeof value !== "number") {
        throw invalidInput(`${field} must be text`);
    }
    const text = String(value).trim();
    if (text.length > maxLength) {
        throw invalidInput(`${field} must be at most ${maxLength} characters`);
    }
    return text;
};

/** Accepts 850, 850.5 or "850.50". Returns a number rounded to 2 decimals, or NaN. */
const parseAmount = value => {
    if (typeof value === "number") {
        return Number.isFinite(value) ? Math.round(value * 100) / 100 : NaN;
    }
    if (typeof value === "string" && /^\d+(\.\d{1,2})?$/.test(value.trim())) {
        return Number(value.trim());
    }
    return NaN;
};

const requireAmount = (value, label, max) => {
    const amount = parseAmount(value);
    if (!Number.isFinite(amount) || amount <= 0 || amount > max) {
        throw new AppError("INVALID_AMOUNT", `Please enter a valid ${label}.`, 400);
    }
    return amount;
};

const toCoordinate = (value, min, max) => {
    if (value === undefined || value === null || value === "") {
        return null;
    }
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : undefined;
};

/** Both coordinates or neither. Returns { latitude, longitude } with nulls when not shared. */
const parseLocation = (latitudeInput, longitudeInput) => {
    const latitude = toCoordinate(latitudeInput, -90, 90);
    const longitude = toCoordinate(longitudeInput, -180, 180);

    if (latitude === undefined || longitude === undefined || (latitude === null) !== (longitude === null)) {
        throw invalidInput("latitude and longitude must both be valid numbers, or both be left out");
    }
    return { latitude, longitude };
};

const parseBoolean = (value, field, fallback) => {
    if (value === undefined) {
        if (fallback === undefined) {
            throw invalidInput(`${field} is required`);
        }
        return fallback;
    }
    if (typeof value !== "boolean") {
        throw invalidInput(`${field} must be true or false`);
    }
    return value;
};

// ---------- Request validators ----------

const validateGenerateQrInput = (body = {}) => ({
    shopkeeperId: requireDocId(body.shopkeeperId, "shopkeeperId"),
    shopId: requireDocId(body.shopId, "shopId"),
    regenerate: parseBoolean(body.regenerate, "regenerate", false)
});

const validateQrStatusInput = (body = {}) => ({
    shopkeeperId: requireDocId(body.shopkeeperId, "shopkeeperId"),
    shopId: requireDocId(body.shopId, "shopId"),
    qrActive: parseBoolean(body.qrActive, "qrActive")
});

const validateCreateRequestInput = (body = {}) => ({
    customerId: requireDocId(body.customerId, "customerId"),
    qrToken: requireQrToken(body.qrToken),
    billAmount: requireAmount(body.billAmount, "bill amount", LIMITS.MAX_BILL_AMOUNT),
    billNumber: optionalText(body.billNumber, "billNumber", LIMITS.MAX_BILL_NUMBER_LENGTH),
    note: optionalText(body.note, "note", LIMITS.MAX_NOTE_LENGTH),
    ...parseLocation(body.latitude, body.longitude)
});

const validateListInput = (body = {}) => {
    const hasShopkeeper = body.shopkeeperId !== undefined;
    const hasCustomer = body.customerId !== undefined;

    if (hasShopkeeper === hasCustomer) {
        throw invalidInput("Send either shopkeeperId or customerId");
    }

    const status = body.status === undefined || body.status === "" ? null : body.status;
    if (status !== null && !Object.values(REQUEST_STATUS).includes(status)) {
        throw invalidInput("status must be PENDING, APPROVED, REJECTED or EXPIRED");
    }

    return hasShopkeeper
        ? { role: "shopkeeper", userId: requireDocId(body.shopkeeperId, "shopkeeperId"), status }
        : { role: "customer", userId: requireDocId(body.customerId, "customerId"), status };
};

const validateRespondInput = (body = {}) => {
    const action = body.action;
    if (!RESPOND_ACTIONS.includes(action)) {
        throw invalidInput("action must be APPROVED or REJECTED");
    }

    return {
        requestId: requireDocId(body.requestId, "requestId"),
        shopkeeperId: requireDocId(body.shopkeeperId, "shopkeeperId"),
        action,
        cashback: action === REQUEST_STATUS.APPROVED
            ? requireAmount(body.cashback, "cashback amount", LIMITS.MAX_BILL_AMOUNT)
            : null
    };
};

const assertCashbackWithinBill = (cashback, billAmount) => {
    if (cashback > billAmount) {
        throw new AppError("INVALID_AMOUNT", "Cashback cannot be more than the bill amount.", 400);
    }
};

// ---------- QR token and shop code ----------

const isValidQrToken = token => typeof token === "string" && QR_TOKEN_PATTERN.test(token);

function requireQrToken(token) {
    if (!isValidQrToken(token)) {
        throw new AppError("QR_INVALID", "This QR code is not valid. Ask the shopkeeper for the latest QR code.", 404);
    }
    return token;
}

/** " tkk-7f3k 9p " → "TKK-7F3K9P". Returns null when it can't be a shop code. */
const normalizeShopCode = value => {
    if (typeof value !== "string") {
        return null;
    }
    const code = value.replace(/\s+/g, "").toUpperCase();
    return SHOP_CODE_PATTERN.test(code) ? code : null;
};

const generateShopCode = (prefix, pickIndex = max => randomInt(max)) => {
    let suffix = "";
    for (let i = 0; i < SHOP_CODE_LENGTH; i += 1) {
        suffix += SHOP_CODE_ALPHABET[pickIndex(SHOP_CODE_ALPHABET.length)];
    }
    return `${prefix}-${suffix}`;
};

// ---------- Location, expiry, dates ----------

/** Flags a request sent from far away. No location (or shop without coordinates) → not flagged. */
const computeLocationCheck = ({ latitude, longitude }, shop = {}) => {
    const shopLatitude = toCoordinate(shop.latitude, -90, 90);
    const shopLongitude = toCoordinate(shop.longitude, -180, 180);
    const distanceKm = latitude === null || !Number.isFinite(shopLatitude) || !Number.isFinite(shopLongitude)
        ? null
        : haversineDistanceKm(latitude, longitude, shopLatitude, shopLongitude);

    return {
        locationShared: latitude !== null,
        distanceKm: distanceKm === null ? null : Math.round(distanceKm * 1000) / 1000,
        outsideShop: distanceKm !== null && distanceKm > LIMITS.OUTSIDE_SHOP_RADIUS_KM
    };
};

/** Firestore Timestamp | Date | ISO string → Date (or null). */
const toDate = value => {
    if (!value) {
        return null;
    }
    if (typeof value.toDate === "function") {
        return value.toDate();
    }
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
};

const isExpired = (createdAt, now = new Date()) => {
    const created = toDate(createdAt);
    return Boolean(created) && now.getTime() - created.getTime() > LIMITS.REQUEST_EXPIRY_HOURS * 60 * 60 * 1000;
};

/** "20 Dec 2026, 4:30 pm" in Indian time, ready to show in the app. */
const formatDisplayDate = value => {
    const date = toDate(value);
    return date
        ? date.toLocaleString("en-IN", {
            timeZone: IST_TIME_ZONE,
            day: "numeric",
            month: "short",
            year: "numeric",
            hour: "numeric",
            minute: "2-digit",
            hour12: true
        })
        : null;
};

/** One counter document per customer per Indian calendar day, e.g. "abc123_20261220". */
const getDailyLimitKey = (customerId, date = new Date()) => {
    const day = new Intl.DateTimeFormat("en-CA", {
        timeZone: IST_TIME_ZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).format(date);
    return `${customerId}_${day.replace(/-/g, "")}`;
};

module.exports = {
    REQUEST_STATUS,
    LIMITS,
    validateGenerateQrInput,
    validateQrStatusInput,
    validateCreateRequestInput,
    validateListInput,
    validateRespondInput,
    assertCashbackWithinBill,
    isValidQrToken,
    normalizeShopCode,
    generateShopCode,
    computeLocationCheck,
    toDate,
    isExpired,
    formatDisplayDate,
    getDailyLimitKey,
    parseAmount
};
