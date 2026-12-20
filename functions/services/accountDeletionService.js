const admin = require("firebase-admin");
const db = require("../config/firebase");

const getAccountReferences = async userId => {
    const [
        shops,
        offers,
        legacyOffers,
        cashbackAsShopkeeper,
        cashbackAsCustomer,
        notificationLogs,
        customerLinks,
        shopQrCodes,
        cashbackRequestsAsShopkeeper,
        cashbackRequestsAsCustomer
    ] = await Promise.all([
        db.collection("shops").where("shopkeeperId", "==", userId).get(),
        db.collection("offers").where("shopkeeperId", "==", userId).get(),
        db.collection("shopOffers").where("shopkeeperId", "==", userId).get(),
        db.collection("cashbacks").where("shopkeeperId", "==", userId).get(),
        db.collection("cashbacks").where("userId", "==", userId).get(),
        db.collection("notifications").where("userId", "==", userId).get(),
        db.collectionGroup("customers").get(),
        db.collection("shopQr").where("shopkeeperId", "==", userId).get(),
        db.collection("cashbackRequests").where("shopkeeperId", "==", userId).get(),
        db.collection("cashbackRequests").where("customerId", "==", userId).get()
    ]);

    const customerLinksAsCustomer = customerLinks.docs.filter(doc => doc.id === userId).length;
    const customerLinksAsShopkeeper = customerLinks.docs.filter(
        doc => doc.ref.parent.parent?.id === userId
    ).length;

    const references = {
        shops: shops.size,
        offers: offers.size + legacyOffers.size,
        cashbackAsShopkeeper: cashbackAsShopkeeper.size,
        cashbackAsCustomer: cashbackAsCustomer.size,
        customerLinksAsShopkeeper,
        customerLinksAsCustomer,
        notificationLogs: notificationLogs.size,
        shopQrCodes: shopQrCodes.size,
        cashbackRequestsAsShopkeeper: cashbackRequestsAsShopkeeper.size,
        cashbackRequestsAsCustomer: cashbackRequestsAsCustomer.size
    };

    return {
        references,
        hasReferences: Object.values(references).some(count => count > 0)
    };
};

const purgeExpiredAccounts = async () => {
    const now = admin.firestore.Timestamp.now();
    const pendingUsers = await db.collection("users")
        .where("accountDeletionStatus", "==", "pending_deletion")
        .get();

    let deletedCount = 0;

    for (const userDoc of pendingUsers.docs) {
        const userData = userDoc.data();
        const deletionAt = userData.scheduledDeletionAt;

        if (!deletionAt || deletionAt.toMillis() > now.toMillis()) {
            continue;
        }

        const authUid = userData.authUid || userDoc.id;

        try {
            await admin.auth().deleteUser(authUid);
        } catch (error) {
            if (error.code !== "auth/user-not-found") {
                throw error;
            }
        }

        await userDoc.ref.delete();
        deletedCount += 1;
    }

    return deletedCount;
};

module.exports = {
    getAccountReferences,
    purgeExpiredAccounts
};
