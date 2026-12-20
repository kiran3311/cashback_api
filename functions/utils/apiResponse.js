const { logError } = require("../services/loggerService");

/**
 * An expected, user-facing failure (bad input, not found, conflict...).
 * `message` is safe to show in the app as-is.
 */
class AppError extends Error {
    constructor(errorCode, message, httpStatus = 400) {
        super(message);
        this.name = "AppError";
        this.errorCode = errorCode;
        this.httpStatus = httpStatus;
    }
}

const buildBody = (success, data, message, errorCode) => ({
    success,
    data,
    message,
    errorCode,
    timestamp: new Date().toISOString()
});

const sendSuccess = (res, data, message, httpStatus = 200) =>
    res.status(httpStatus).json(buildBody(true, data, message, null));

const sendError = (res, httpStatus, errorCode, message) =>
    res.status(httpStatus).json(buildBody(false, null, message, errorCode));

/**
 * AppError → its own status/code/message.
 * Anything else → logged with stack, generic 500 (no internal details leak to the client).
 */
const handleControllerError = (res, error, source, req) => {
    if (error instanceof AppError) {
        return sendError(res, error.httpStatus, error.errorCode, error.message);
    }

    logError(source, error, {
        type: "CONTROLLER_ERROR",
        url: req.originalUrl,
        body: req.body
    });

    return sendError(res, 500, "SERVER_ERROR", "Something went wrong. Please try again.");
};

module.exports = {
    AppError,
    sendSuccess,
    sendError,
    handleControllerError
};
