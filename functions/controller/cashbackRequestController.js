const cashbackRequestService = require("../services/cashbackRequestService");
const { listCashbackRequests } = require("../services/cashbackRequestListService");
const {
    validateCreateRequestInput,
    validateListInput,
    validateRespondInput
} = require("../services/cashbackRequestRules");
const { sendSuccess, handleControllerError } = require("../utils/apiResponse");

/** POST /createCashbackRequest: customer sends a bill to the shopkeeper. */
exports.createCashbackRequest = async (req, res) => {
    try {
        const input = validateCreateRequestInput(req.body);
        const data = await cashbackRequestService.createCashbackRequest(input, req.ip);
        return sendSuccess(res, data, "Request sent. You will get a notification when the shopkeeper responds.", 201);
    } catch (error) {
        return handleControllerError(res, error, "createCashbackRequest failed", req);
    }
};

/** POST /getCashbackRequests: shopkeeper inbox or customer's own requests. */
exports.getCashbackRequests = async (req, res) => {
    try {
        const input = validateListInput(req.body);
        const data = await listCashbackRequests(input);
        return sendSuccess(res, data, "Requests fetched");
    } catch (error) {
        return handleControllerError(res, error, "getCashbackRequests failed", req);
    }
};

/** POST /respondCashbackRequest: shopkeeper approves (with cashback) or rejects. */
exports.respondCashbackRequest = async (req, res) => {
    try {
        const input = validateRespondInput(req.body);
        const data = await cashbackRequestService.respondToCashbackRequest(input, req.ip);
        const message = input.action === "APPROVED"
            ? "Cashback approved. The customer has been notified."
            : "Request rejected.";
        return sendSuccess(res, data, message);
    } catch (error) {
        return handleControllerError(res, error, "respondCashbackRequest failed", req);
    }
};
