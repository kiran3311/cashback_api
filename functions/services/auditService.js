const db = require("../config/firebase");
const { logActivity, logError } = require("./loggerService");

const AUDIT_COLLECTION = "auditLogs";

/**
 * Append-only audit trail for important data changes.
 * Records are only ever added (never updated or deleted) so the trail stays immutable.
 * Never pass tokens or passwords in oldValue/newValue.
 * A failure here is logged but never breaks the business request.
 */
const recordAudit = async ({ eventType, entityType, entityId, performedBy, oldValue = null, newValue = null, ipAddress = null }) => {
    const entry = {
        eventType,
        entityType,
        entityId,
        performedBy,
        performedAt: new Date(),
        oldValue,
        newValue,
        ipAddress
    };

    logActivity(`AUDIT ${eventType}`, { type: "AUDIT", ...entry, performedAt: entry.performedAt.toISOString() });

    try {
        await db.collection(AUDIT_COLLECTION).add(entry);
    } catch (error) {
        logError("Failed to write audit log", error, { type: "AUDIT_WRITE_ERROR", eventType, entityType, entityId });
    }
};

module.exports = { recordAudit };
