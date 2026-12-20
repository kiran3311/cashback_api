const test = require("node:test");
const assert = require("node:assert/strict");

const rules = require("../services/cashbackRequestRules");
const { AppError } = require("../utils/apiResponse");

const TOKEN = "7f3c9a1e-4b2d-4c8e-9f1a-2e6b5d8c1b21";

const assertAppError = (fn, errorCode) => {
    assert.throws(fn, error => error instanceof AppError && error.errorCode === errorCode);
};

// ---------- validateCreateRequestInput ----------

test("create: valid input is normalized", () => {
    // Arrange
    const body = { customerId: "cust1", qrToken: TOKEN, billAmount: "850.50", billNumber: " 1123 ", note: "  hi ", latitude: 19.07, longitude: "72.87" };

    // Act
    const input = rules.validateCreateRequestInput(body);

    // Assert
    assert.deepEqual(input, {
        customerId: "cust1", qrToken: TOKEN, billAmount: 850.5, billNumber: "1123", note: "hi", latitude: 19.07, longitude: 72.87
    });
});

test("create: location is optional", () => {
    // Arrange
    const body = { customerId: "cust1", qrToken: TOKEN, billAmount: 100 };

    // Act
    const input = rules.validateCreateRequestInput(body);

    // Assert
    assert.equal(input.latitude, null);
    assert.equal(input.longitude, null);
    assert.equal(input.billNumber, "");
});

test("create: rejects zero, negative, text and huge bill amounts", () => {
    for (const billAmount of [0, -5, "abc", "10.555", 1000001, undefined, NaN]) {
        assertAppError(() => rules.validateCreateRequestInput({ customerId: "c1", qrToken: TOKEN, billAmount }), "INVALID_AMOUNT");
    }
});

test("create: rejects ids that could address another Firestore path", () => {
    assertAppError(() => rules.validateCreateRequestInput({ customerId: "users/abc", qrToken: TOKEN, billAmount: 10 }), "INVALID_INPUT");
    assertAppError(() => rules.validateCreateRequestInput({ qrToken: TOKEN, billAmount: 10 }), "INVALID_INPUT");
});

test("create: bad QR token is QR_INVALID", () => {
    assertAppError(() => rules.validateCreateRequestInput({ customerId: "c1", qrToken: "x", billAmount: 10 }), "QR_INVALID");
    assertAppError(() => rules.validateCreateRequestInput({ customerId: "c1", qrToken: "../../etc", billAmount: 10 }), "QR_INVALID");
});

test("create: only one coordinate, or out-of-range coordinates, is rejected", () => {
    assertAppError(() => rules.validateCreateRequestInput({ customerId: "c1", qrToken: TOKEN, billAmount: 10, latitude: 19 }), "INVALID_INPUT");
    assertAppError(() => rules.validateCreateRequestInput({ customerId: "c1", qrToken: TOKEN, billAmount: 10, latitude: 95, longitude: 72 }), "INVALID_INPUT");
});

test("create: note longer than 200 characters is rejected", () => {
    assertAppError(() => rules.validateCreateRequestInput({ customerId: "c1", qrToken: TOKEN, billAmount: 10, note: "a".repeat(201) }), "INVALID_INPUT");
});

// ---------- validateRespondInput / assertCashbackWithinBill ----------

test("respond: approve needs a positive cashback", () => {
    // Arrange
    const body = { requestId: "r1", shopkeeperId: "s1", action: "APPROVED", cashback: 50 };

    // Act
    const input = rules.validateRespondInput(body);

    // Assert
    assert.equal(input.cashback, 50);
    assertAppError(() => rules.validateRespondInput({ ...body, cashback: 0 }), "INVALID_AMOUNT");
    assertAppError(() => rules.validateRespondInput({ ...body, cashback: undefined }), "INVALID_AMOUNT");
});

test("respond: reject ignores cashback", () => {
    // Act
    const input = rules.validateRespondInput({ requestId: "r1", shopkeeperId: "s1", action: "REJECTED", cashback: "junk" });

    // Assert
    assert.equal(input.cashback, null);
});

test("respond: unknown action is rejected", () => {
    assertAppError(() => rules.validateRespondInput({ requestId: "r1", shopkeeperId: "s1", action: "MAYBE" }), "INVALID_INPUT");
});

test("respond: cashback above the bill is rejected, equal is allowed", () => {
    assertAppError(() => rules.assertCashbackWithinBill(851, 850), "INVALID_AMOUNT");
    assert.doesNotThrow(() => rules.assertCashbackWithinBill(850, 850));
});

// ---------- validateListInput ----------

test("list: picks role from the id that was sent", () => {
    assert.deepEqual(rules.validateListInput({ shopkeeperId: "s1", status: "PENDING" }), { role: "shopkeeper", userId: "s1", status: "PENDING" });
    assert.deepEqual(rules.validateListInput({ customerId: "c1" }), { role: "customer", userId: "c1", status: null });
});

test("list: both ids, no id, or a bad status is rejected", () => {
    assertAppError(() => rules.validateListInput({ shopkeeperId: "s1", customerId: "c1" }), "INVALID_INPUT");
    assertAppError(() => rules.validateListInput({}), "INVALID_INPUT");
    assertAppError(() => rules.validateListInput({ customerId: "c1", status: "DONE" }), "INVALID_INPUT");
});

// ---------- shop QR inputs ----------

test("generate QR: regenerate defaults to false and must be boolean", () => {
    assert.equal(rules.validateGenerateQrInput({ shopkeeperId: "s1", shopId: "shop1" }).regenerate, false);
    assertAppError(() => rules.validateGenerateQrInput({ shopkeeperId: "s1", shopId: "shop1", regenerate: "yes" }), "INVALID_INPUT");
});

test("QR status: qrActive is required", () => {
    assertAppError(() => rules.validateQrStatusInput({ shopkeeperId: "s1", shopId: "shop1" }), "INVALID_INPUT");
    assert.equal(rules.validateQrStatusInput({ shopkeeperId: "s1", shopId: "shop1", qrActive: false }).qrActive, false);
});

// ---------- shop codes ----------

test("shop code: generated codes are readable and normalizable", () => {
    // Arrange
    let call = 0;
    const pickIndex = () => call++;   // deterministic: A, B, C, D, E, F

    // Act
    const code = rules.generateShopCode("TKK", pickIndex);

    // Assert
    assert.equal(code, "TKK-ABCDEF");
    assert.equal(rules.normalizeShopCode(code), code);
});

test("shop code: random codes never contain 0, O, 1 or I", () => {
    for (let i = 0; i < 200; i += 1) {
        assert.match(rules.generateShopCode("TKK"), /^TKK-[A-HJ-NP-Z2-9]{6}$/);
    }
});

test("shop code: typed input is cleaned up", () => {
    assert.equal(rules.normalizeShopCode(" tkk-7f3k 9p "), "TKK-7F3K9P");
    assert.equal(rules.normalizeShopCode("hello"), null);
    assert.equal(rules.normalizeShopCode(1234), null);
});

// ---------- location ----------

test("location: customer inside the shop radius is not flagged", () => {
    // Arrange: ~100 m apart
    const shop = { latitude: 19.0765, longitude: 72.8777 };

    // Act
    const result = rules.computeLocationCheck({ latitude: 19.0774, longitude: 72.8777 }, shop);

    // Assert
    assert.equal(result.locationShared, true);
    assert.equal(result.outsideShop, false);
    assert.ok(result.distanceKm > 0.05 && result.distanceKm < 0.2);
});

test("location: customer far away is flagged", () => {
    const result = rules.computeLocationCheck({ latitude: 18.5204, longitude: 73.8567 }, { latitude: 19.0765, longitude: 72.8777 });
    assert.equal(result.outsideShop, true);
});

test("location: no customer location, or shop without coordinates, is not flagged", () => {
    assert.deepEqual(
        rules.computeLocationCheck({ latitude: null, longitude: null }, { latitude: 19, longitude: 72 }),
        { locationShared: false, distanceKm: null, outsideShop: false }
    );
    assert.equal(rules.computeLocationCheck({ latitude: 19, longitude: 72 }, { latitude: null }).outsideShop, false);
});

// ---------- expiry and dates ----------

test("expiry: pending requests expire after the configured hours", () => {
    // Arrange
    const now = new Date("2026-12-20T12:00:00Z");
    const hours = rules.LIMITS.REQUEST_EXPIRY_HOURS;

    // Assert
    assert.equal(rules.isExpired(new Date(now.getTime() - (hours * 3600000) - 1000), now), true);
    assert.equal(rules.isExpired(new Date(now.getTime() - 60000), now), false);
    assert.equal(rules.isExpired({ toDate: () => new Date(now.getTime() - 60000) }, now), false);
    assert.equal(rules.isExpired(null, now), false);
});

test("display date is in Indian time", () => {
    // 11:00 UTC = 4:30 pm IST
    assert.equal(rules.formatDisplayDate(new Date("2026-12-20T11:00:00Z")), "20 Dec 2026, 4:30 pm");
    assert.equal(rules.formatDisplayDate(null), null);
});

test("daily limit key uses the Indian calendar day", () => {
    // 20:00 UTC on 20 Dec = 01:30 IST on 21 Dec
    assert.equal(rules.getDailyLimitKey("cust1", new Date("2026-12-20T20:00:00Z")), "cust1_20261221");
});
