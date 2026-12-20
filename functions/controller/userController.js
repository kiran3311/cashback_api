const db = require("../config/firebase");
const admin = require("firebase-admin");
const { encrypt, decrypt } = require("../encryption/crypto");
const { logError } = require("../services/loggerService");
const { getAccountReferences } = require("../services/accountDeletionService");
const DELETION_GRACE_PERIOD_DAYS = 15;

const logControllerError = (source, error, req) => {
    logError(source, error, {
        type: "CONTROLLER_ERROR",
        userId: req.body?.userId || null,
        mobile: req.body?.mobile || req.body?.emailOrMobile || null,
        body: req.body
    });
};


exports.createUser = async (req, res) => {

    try {
        const data = req.body;
        const ref = await db.collection("users").add(data);
        res.status(200).send({ id: ref.id, message: "User added!" });
    } catch (err) {
        logControllerError("createUser failed", err, req);
        res.status(500).send(err);
    }


}


exports.getAllUsers = async (req, res) => {
    try {
        const snapshot = await db.collection("users").get();
        const users = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        res.status(200).send(users);
    } catch (err) {
        logControllerError("getAllUsers failed", err, req);
        res.status(500).send(err);
    }
}

exports.register = async (req, res) => {
    try {
        const { name, email, mobile, password, profile } = req.body;

        if (!name || !email || !mobile || !profile) {
            return res.status(200).json({

                success: false,
                errorCode: 2,
                message: "All fields required"
            });
        }

        // 1️⃣ Check if email exists
        const emailSnap = await db.collection("users")
            .where("email", "==", email)
            .get();

        if (!emailSnap.empty) {
            return res.status(200).json({
                success: false,
                errorCode: 1,
                message: "Email already registered"
            });
        }

        // 2️⃣ Check if mobile exists
        const mobileSnap = await db.collection("users")
            .where("mobile", "==", mobile)
            .get();

        if (!mobileSnap.empty) {
            return res.status(200).json({
                success: false,
                errorCode: 1,
                message: "Mobile number already registered"
            });
        }



        // 3️⃣ Encrypt password
        //const encryptedPassword = encrypt(password);

        // 4️⃣ Store user
        const docRef = await db.collection("users").add({
            name,
            email,
            mobile,
            // password: encryptedPassword,
            profile,
            createdAt: new Date()
        });

        res.status(200).json({
            success: true,
            errorCode: 0,
            message: "User registered successfully",
            userId: docRef.id
        });

    } catch (err) {
        console.error(err);
        logControllerError("register failed", err, req);
        res.status(500).json({ message: "Server error" });
    }
};




exports.login = async (req, res) => {
    try {
        const { emailOrMobile } = req.body;

        if (!emailOrMobile) {
            return res.status(200).json({
                success: false,
                errorCode:1,
                message: "Email/Mobile and password required" });
        }

        // 1️⃣ Check by email
        let userSnap = await db.collection("users")
            .where("email", "==", emailOrMobile)
            .get();

        // 2️⃣ If email not found → check by mobile
        if (userSnap.empty) {
            userSnap = await db.collection("users")
                .where("mobile", "==", emailOrMobile)
                .get();
        }

        // 3️⃣ User not found
        if (userSnap.empty) {
            return res.status(200).json({ 
                success: false,
                errorCode:1,
                message: "User not found" });
        }

        const user = userSnap.docs[0].data();

        // 4️⃣ Decrypt and match password
        // const decryptedPassword = decrypt(user.password);

        // if (decryptedPassword !== password) {
        //     return res.status(400).json({ message: "Invalid password" });
        // }
        const userDoc = userSnap.docs[0];
        const userData = userDoc.data();
        const userId = userDoc.id;

        if (userData.accountDeletionStatus === "pending_deletion") {
            return res.status(403).json({
                success: false,
                errorCode: 3,
                message: "This account is pending deletion",
                scheduledDeletionAt: userData.scheduledDeletionAt?.toDate?.().toISOString() || null
            });
        }

        res.status(200).json({
            success: true,
            errorCode:0,
            message: "Login successful",
            user: {
                userId: userId,
                name: user.name,
                email: user.email,
                mobile: user.mobile,
                profile: user.profile
            }
        });

    } catch (error) {
        console.error(error);
        logControllerError("login failed", error, req);
        res.status(500).json({ message: "Server error" });
    }
};

exports.getUserByMobileNo = async (req, res) => {
    try {
        const mobile = String(req.body?.mobile || "").replace(/\D/g, "");

        if (mobile.length !== 10) {
            return res.status(400).json({
                success: false,
                message: "Enter a valid 10-digit mobile number"
            });
        }

        let userSnapshot = await db.collection("users")
            .where("mobile", "==", mobile)
            .limit(1)
            .get();

        if (userSnapshot.empty) {
            userSnapshot = await db.collection("users")
                .where("mobile", "==", Number(mobile))
                .limit(1)
                .get();
        }

        if (userSnapshot.empty) {
            return res.status(404).json({
                success: false,
                message: "User not found"
            });
        }

        const userDoc = userSnapshot.docs[0];
        const userData = userDoc.data();

        return res.status(200).json({
            success: true,
            message: "User fetched successfully",
            user: {
                userId: userDoc.id,
                name: userData.name || null,
                email: userData.email || null,
                mobile: userData.mobile,
                profile: userData.profile || null
            }
        });
    } catch (error) {
        console.error(error);
        logControllerError("getUserByMobileNo failed", error, req);
        return res.status(500).json({ message: "Server error" });
    }
};

const normalizePhone = value => String(value || "").replace(/\D/g, "");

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

exports.deleteAccount = async (req, res) => {
    try {
        const { userId, confirmDeletion = false } = req.body;
        const authorization = req.get("authorization") || "";
        const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);

        if (!userId || typeof userId !== "string") {
            return res.status(400).json({ message: "userId is required" });
        }

        if (typeof confirmDeletion !== "boolean") {
            return res.status(400).json({ message: "confirmDeletion must be a boolean" });
        }

        if (!tokenMatch) {
            return res.status(401).json({ message: "A Firebase ID token is required" });
        }

        let decodedToken;
        try {
            decodedToken = await admin.auth().verifyIdToken(tokenMatch[1], true);
        } catch (error) {
            return res.status(401).json({ message: "Invalid or expired Firebase ID token" });
        }

        const userRef = db.collection("users").doc(userId);
        const userDoc = await userRef.get();

        if (!userDoc.exists) {
            return res.status(404).json({ message: "User not found" });
        }

        const userData = userDoc.data();
        if (!tokenOwnsUser(decodedToken, userId, userData)) {
            return res.status(403).json({ message: "You can only delete your own account" });
        }

        if (userData.accountDeletionStatus === "pending_deletion") {
            await admin.auth().updateUser(decodedToken.uid, { disabled: true });
            await admin.auth().revokeRefreshTokens(decodedToken.uid);

            return res.status(200).json({
                success: true,
                status: "pending_deletion",
                message: "Account deletion is already scheduled",
                scheduledDeletionAt: userData.scheduledDeletionAt?.toDate?.().toISOString() || null
            });
        }

        const { references, hasReferences } = await getAccountReferences(userId);

        if (!confirmDeletion) {
            return res.status(200).json({
                success: true,
                status: "confirmation_required",
                warningRequired: hasReferences,
                requiresConfirmation: true,
                message: hasReferences
                    ? "This account is referenced by other records. Review the references and confirm deletion to schedule it."
                    : "No linked records were found. Confirm deletion to schedule it.",
                references
            });
        }

        const requestedAt = admin.firestore.Timestamp.now();
        const scheduledDeletionAt = admin.firestore.Timestamp.fromMillis(
            requestedAt.toMillis() + DELETION_GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000
        );

        const deletionSchedule = await db.runTransaction(async transaction => {
            const currentUser = await transaction.get(userRef);
            if (!currentUser.exists) {
                throw new Error("User not found");
            }

            if (currentUser.data().accountDeletionStatus === "pending_deletion") {
                return {
                    deletionRequestedAt: currentUser.data().deletionRequestedAt,
                    scheduledDeletionAt: currentUser.data().scheduledDeletionAt
                };
            }

            transaction.update(userRef, {
                accountDeletionStatus: "pending_deletion",
                deletionRequestedAt: requestedAt,
                scheduledDeletionAt,
                authUid: decodedToken.uid
            });

            return { deletionRequestedAt: requestedAt, scheduledDeletionAt };
        });

        await admin.auth().updateUser(decodedToken.uid, { disabled: true });
        await admin.auth().revokeRefreshTokens(decodedToken.uid);

        return res.status(202).json({
            success: true,
            status: "pending_deletion",
            message: "Account deletion is scheduled. The account will be permanently deleted after 15 days.",
            deletionRequestedAt: deletionSchedule.deletionRequestedAt.toDate().toISOString(),
            scheduledDeletionAt: deletionSchedule.scheduledDeletionAt.toDate().toISOString(),
            references
        });
    } catch (error) {
        console.error(error);
        logControllerError("deleteAccount failed", error, req);
        return res.status(500).json({ message: "Server error" });
    }
};
