const admin = require("firebase-admin");
const db = require("../config/firebase");
const { sendError } = require("../utils/apiResponse");

const normalizePhone = value => String(value || "").replace(/\D/g, "");

/** True when the Firebase ID token belongs to this user document (uid, verified email, or phone). */
const tokenOwnsUser = (decodedToken, userId, userData) => {
    if (decodedToken.uid === userId || userData.authUid === decodedToken.uid) {
        return true;
    }

    if (
        decodedToken.email_verified === true
        && decodedToken.email
        && String(userData.email || "").toLowerCase() === decodedToken.email.toLowerCase()
    ) {
        return true;
    }

    return Boolean(
        decodedToken.phone_number
        && normalizePhone(userData.mobile) === normalizePhone(decodedToken.phone_number)
    );
};

/**
 * Checks that the caller is the user named in the request body (e.g. body.shopkeeperId).
 *
 * - "Authorization: Bearer <Firebase ID token>" present → verified; token must own that user.
 * - Header missing → rejected only when QR_API_AUTH_REQUIRED=true.
 *   (Default is off because the current mobile app login does not send Firebase ID tokens yet.)
 *
 * @param {string[]} idFields body fields to check, first one present wins
 */
const requireUserOwnership = (...idFields) => async (req, res, next) => {
    const authRequired = process.env.QR_API_AUTH_REQUIRED === "true";
    const match = (req.get("authorization") || "").match(/^Bearer\s+(.+)$/i);

    if (!match) {
        return authRequired
            ? sendError(res, 401, "AUTH_REQUIRED", "Please log in again.")
            : next();
    }

    let decodedToken;
    try {
        decodedToken = await admin.auth().verifyIdToken(match[1]);
    } catch (error) {
        return sendError(res, 401, "AUTH_INVALID", "Your session has expired. Please log in again.");
    }

    const field = idFields.find(name => typeof req.body?.[name] === "string");
    if (!field) {
        return next(); // body validation reports the missing id
    }

    try {
        const userId = req.body[field];
        const userDoc = await db.collection("users").doc(userId).get();
        if (!userDoc.exists || !tokenOwnsUser(decodedToken, userId, userDoc.data())) {
            return sendError(res, 403, "FORBIDDEN", "You are not allowed to do this.");
        }
        req.authUser = decodedToken;
        return next();
    } catch (error) {
        return next(error);
    }
};

module.exports = {
    tokenOwnsUser,
    requireUserOwnership
};
