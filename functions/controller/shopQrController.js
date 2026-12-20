const shopQrService = require("../services/shopQrService");
const { validateGenerateQrInput, validateQrStatusInput } = require("../services/cashbackRequestRules");
const { sendSuccess, handleControllerError } = require("../utils/apiResponse");

/** POST /generateShopQr: shopkeeper gets (or regenerates) the shop's QR. */
exports.generateShopQr = async (req, res) => {
    try {
        const input = validateGenerateQrInput(req.body);
        const data = await shopQrService.generateShopQr({ ...input, ipAddress: req.ip });
        return sendSuccess(res, data, input.regenerate ? "New QR created. Print it and replace the old one." : "QR ready");
    } catch (error) {
        return handleControllerError(res, error, "generateShopQr failed", req);
    }
};

/** POST /setShopQrStatus: pause or resume cashback requests. */
exports.setShopQrStatus = async (req, res) => {
    try {
        const input = validateQrStatusInput(req.body);
        const data = await shopQrService.setShopQrStatus({ ...input, ipAddress: req.ip });
        return sendSuccess(res, data, input.qrActive ? "Customers can send cashback requests" : "Cashback requests are paused");
    } catch (error) {
        return handleControllerError(res, error, "setShopQrStatus failed", req);
    }
};

/** POST /resolveShopQr: customer scanned a QR; returns the shop. */
exports.resolveShopQr = async (req, res) => {
    try {
        const data = await shopQrService.resolveShopQr(req.body?.qrToken);
        return sendSuccess(res, data, "Shop found");
    } catch (error) {
        return handleControllerError(res, error, "resolveShopQr failed", req);
    }
};

/** POST /resolveShopCode: customer typed the code printed under the QR. */
exports.resolveShopCode = async (req, res) => {
    try {
        const data = await shopQrService.resolveShopCode(req.body?.shopCode);
        return sendSuccess(res, data, "Shop found");
    } catch (error) {
        return handleControllerError(res, error, "resolveShopCode failed", req);
    }
};
