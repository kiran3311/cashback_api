const db = require("../config/firebase");
const { encrypt, decrypt } = require("../encryption/crypto");
const { sendInviteEmail } = require("../services/emailService");
const { sendInviteEmail_2 } = require("../services/sendgridmailService");
const {
    sendCashbackReceivedNotification,
    sendRedeemStatusNotification
} = require("../services/firebaseNotificationService");
const { logError } = require("../services/loggerService");
const axios = require("axios");
const admin = require("firebase-admin");
const { randomUUID } = require("crypto");

const logControllerError = (source, error, req) => {
    logError(source, error, {
        type: "CONTROLLER_ERROR",
        userId: req.body?.userId || req.body?.shopkeeperId || null,
        mobile: req.body?.mobile || req.body?.customerMobile || null,
        body: req.body
    });
};

exports.addCustomerToShopkeeper = async (req, res) => {

    try {
        const data = req.body;
        const d = {
            shopkeeperid: "",

        }
        const ref = await db.collection("users").add(data);
        res.status(200).send({ id: ref.id, message: "User added!" });
    } catch (err) {
        logControllerError("addCustomerToShopkeeper failed", err, req);
        res.status(500).send(err);
    }


}


exports.getAllCustomerWithShopkeeperId = async (req, res) => {

    try {
        const data = req.body;
        const ref = await db.collection("users").add(data);
        res.status(200).send({ id: ref.id, message: "User added!" });
    } catch (err) {
        logControllerError("getAllCustomerWithShopkeeperId failed", err, req);
        res.status(500).send(err);
    }


}


exports.addCustomer = async (req, res) => {
    try {
        const { shopkeeperId, name, mobile, customerEmail, cashback, billAmount, issueCashback } = req.body;

        if (!shopkeeperId || !name || !mobile ) {
            return res.status(400).json({ message: "All fields required" });
        }

        // 1️⃣ Find user with this mobile (must be customer)
        const userRef = await db.collection("users")
            .where("mobile", "==", mobile)
            .get();

        if (userRef.empty) {
            // await sendInviteEmail(customerEmail, name);
            return res.status(200).json({
                errorCode: 4,
                message: "User not found"
            });
        }

        const user = userRef.docs[0];
        const userId = user.id;
        const userData = user.data();

        // 2️⃣ Prevent linking shopkeeper as customer (your main issue)
        if (userId === shopkeeperId) {
            return res.status(400).json({
                message: "You cannot add your own number as a customer."
            });
        }

        // (optional) block if user is not a customer
        if (userData.profile !== "customer") {
            return res.status(400).json({
                message: "This user is not a customer profile. Cannot assign cashback."
            });
        }

        // 3️⃣ Add customer under shopkeeper
        await db.collection("shopkeepers")
            .doc(shopkeeperId)
            .collection("customers")
            .doc(userId)
            .set({
                name,
                mobile,
                cashback: Number(cashback) || 0,
                billAmount: Number(billAmount) || 0,
                addedAt: new Date()
            }, { merge: true });

        // 4️⃣ Add cashback entry
        const cashbackRef = await db.collection("cashbacks").add({
            userId,
            shopkeeperId,
            billAmount: Number(billAmount),
            cashback: Number(cashback),
            issueCashback: issueCashback ? issueCashback : true,
            redeemcashback: false,
            date: new Date()
        });

        sendCashbackReceivedNotification({
            userId,
            cashback: Number(cashback) || 0,
            billAmount: Number(billAmount) || 0,
            cashbackId: cashbackRef.id,
            shopkeeperId
        }).catch(error => {
            console.log("[FCM] Cashback received notification error:", error.message);
        });

        return res.status(200).json({
            message: "Customer added and cashback updated",
            userId
        });

    } catch (error) {
        console.error(error);
        logControllerError("addCustomer failed", error, req);
        return res.status(500).json({ message: "Server error" });
    }
};



exports.createShop = async (req, res) => {
    try {
        const {
            shopkeeperId,
            shopName,
            ownerName,
            mobile,
            category,
            address,
            latitude,
            longitude,
            pincode,
            gst
        } = req.body;

        // Validation
        if (!shopkeeperId || !shopName || !ownerName || !mobile) {
            return res.status(400).json({ message: "Missing required fields" });
        }

        //    const userRef = await db.collection("users")
        //         .where("id", "==", shopkeeperId)
        //         .get();

        //     if (userRef.empty) {
        //         return res.status(404).json({ message: "No user found with this shopkeeperId" });
        //     }

        //     const user = userRef.docs[0].data();

        //     if (user.profile !== "shopkeeper") {
        //         return res.status(400).json({ message: "User is not registered as shopkeeper" });
        //     }

        // Create shop object
        const shopData = {
            shopkeeperId,
            shopName,
            ownerName,
            mobile,
            category: category || "",
            address: address || "",
            latitude: latitude !== undefined && latitude !== "" ? Number(latitude) : null,
            longitude: longitude !== undefined && longitude !== "" ? Number(longitude) : null,
            pincode: pincode || "",
            gst: gst || "",
            createdAt: new Date()
        };

        // Save to Firestore
        const ref = await db.collection("shops").add(shopData);

        res.status(201).json({
            message: "Shop created successfully",
            shopId: ref.id,
            data: shopData
        });

    } catch (error) {
        console.error("createShop error:", error);
        logControllerError("createShop failed", error, req);
        res.status(500).json({ message: "Server error", error: error.message });
    }
};



exports.getShopsByUserId = async (req, res) => {
    try {
        const { shopkeeperId } = req.body;

        if (!shopkeeperId) {
            return res.status(400).json({ message: "shopkeeperId is required" });
        }

        // Fetch shops belonging to user
        const querySnapshot = await db
            .collection("shops")
            .where("shopkeeperId", "==", shopkeeperId)
            .get();

        if (querySnapshot.empty) {
            return res.status(404).json({ message: "No shops found for this user" });
        }

        const shopkeeperDoc = await db.collection("users").doc(shopkeeperId).get();
        const shopkeeperImageUrl = shopkeeperDoc.exists
            ? shopkeeperDoc.data().shopImageUrl || null
            : null;

        const shops = [];
        querySnapshot.forEach(doc => {
            const shopData = doc.data();
            shops.push({
                shopId: doc.id,
                ...shopData,
                shopImageUrl: shopData.shopImageUrl || shopkeeperImageUrl
            });
        });

        res.status(200).json({
            message: "Shops fetched successfully",
            count: shops.length,
            shops: shops
        });

    } catch (error) {
        console.error("getShopsByUserId error:", error);
        logControllerError("getShopsByUserId failed", error, req);
        res.status(500).json({ message: "Server error", error: error.message });
    }
};

exports.uploadShopImage = async (req, res) => {
    let uploadedFile;

    try {
        const { shopkeeperId } = req.body;

        if (!shopkeeperId || !req.file) {
            return res.status(400).json({
                message: "shopkeeperId and image are required"
            });
        }

        const userRef = db.collection("users").doc(shopkeeperId);
        const userDoc = await userRef.get();

        if (!userDoc.exists) {
            return res.status(404).json({ message: "Shopkeeper not found" });
        }

        const bucketName = process.env.FIREBASE_STORAGE_BUCKET || admin.app().options.storageBucket;
        if (!bucketName) {
            return res.status(500).json({
                message: "Firebase Storage bucket is not configured. Set FIREBASE_STORAGE_BUCKET."
            });
        }

        const extensionByMimeType = {
            "image/jpeg": "jpg",
            "image/png": "png",
            "image/webp": "webp",
            "image/gif": "gif"
        };
        const extension = extensionByMimeType[req.file.mimetype];
        const storagePath = `shops/${encodeURIComponent(shopkeeperId)}/${randomUUID()}.${extension}`;
        const downloadToken = randomUUID();
        uploadedFile = admin.storage().bucket(bucketName).file(storagePath);

        await uploadedFile.save(req.file.buffer, {
            resumable: false,
            metadata: {
                contentType: req.file.mimetype,
                metadata: {
                    firebaseStorageDownloadTokens: downloadToken
                }
            }
        });

        const imageUrl = `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encodeURIComponent(storagePath)}?alt=media&token=${downloadToken}`;
        const imageData = {
            shopImageUrl: imageUrl,
            shopImagePath: storagePath,
            shopImageUpdatedAt: new Date()
        };

        await userRef.set(imageData, { merge: true });

        const shopsSnap = await db.collection("shops")
            .where("shopkeeperId", "==", shopkeeperId)
            .get();
        const batch = db.batch();
        shopsSnap.docs.forEach(shopDoc => batch.set(shopDoc.ref, imageData, { merge: true }));
        if (!shopsSnap.empty) {
            await batch.commit();
        }

        return res.status(200).json({
            message: "Shop image uploaded successfully",
            shopkeeperId,
            shopImageUrl: imageUrl,
            updatedShopCount: shopsSnap.size
        });
    } catch (error) {
        console.error("uploadShopImage error:", error);
        logControllerError("uploadShopImage failed", error, req);
        return res.status(500).json({
            message: "Server error",
            error: error.message
        });
    }
};

const toNumber = (value) => {
    if (value === null || value === undefined || value === "") {
        return null;
    }

    const numberValue = Number(value);
    return Number.isFinite(numberValue) ? numberValue : null;
};

const haversineDistanceKm = (lat1, lon1, lat2, lon2) => {
    if (lat1 === null || lon1 === null || lat2 === null || lon2 === null) {
        return null;
    }

    const toRadians = (degree) => (degree * Math.PI) / 180;
    const earthRadiusKm = 6371;

    const dLat = toRadians(lat2 - lat1);
    const dLon = toRadians(lon2 - lon1);

    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return earthRadiusKm * c;
};

const getShopOffers = async (shopData, shopId) => {
    const normalizedOffers = [];

    if (Array.isArray(shopData?.offers)) {
        normalizedOffers.push(...shopData.offers);
    } else if (shopData?.offers && typeof shopData.offers === "object") {
        normalizedOffers.push(shopData.offers);
    }

    const offerCollections = ["shopOffers", "offers"];

    for (const collectionName of offerCollections) {
        try {
            const offerSnap = await db.collection(collectionName)
                .where("shopId", "==", shopId)
                .get();

            if (!offerSnap.empty) {
                offerSnap.forEach(doc => {
                    const offer = doc.data();
                    normalizedOffers.push({
                        offerId: doc.id,
                        ...offer
                    });
                });
            }
        } catch (error) {
            console.log(`Warning: unable to fetch ${collectionName} offers`, error.message);
        }
    }

    if (shopData?.shopkeeperId && normalizedOffers.length === 0) {
        try {
            const fallbackSnap = await db.collection("offers")
                .where("shopkeeperId", "==", shopData.shopkeeperId)
                .get();

            fallbackSnap.forEach(doc => {
                normalizedOffers.push({
                    offerId: doc.id,
                    ...doc.data()
                });
            });
        } catch (error) {
            console.log("Warning: unable to fetch fallback offers", error.message);
        }
    }

    return normalizedOffers;
};

exports.getNearbyShops = async (req, res) => {
    try {
        const {
            latitude,
            longitude,
            radiusKm = 10,
            limit = 20,
            category
        } = req.body;

        const userLatitude = toNumber(latitude);
        const userLongitude = toNumber(longitude);
        const maxRadiusKm = toNumber(radiusKm) || 10;
        const maxLimit = Number(limit) || 20;

        if (userLatitude === null || userLongitude === null) {
            return res.status(400).json({
                message: "latitude and longitude are required"
            });
        }

        const shopsSnapshot = await db.collection("shops").get();

        if (shopsSnapshot.empty) {
            return res.status(200).json({
                message: "No shops found nearby",
                shops: []
            });
        }

        const nearbyShops = [];

        for (const doc of shopsSnapshot.docs) {
            const shopData = doc.data();
            const shopLatitude = toNumber(shopData.latitude);
            const shopLongitude = toNumber(shopData.longitude);

            if (shopLatitude === null || shopLongitude === null) {
                continue;
            }

            if (category && String(shopData.category || "").toLowerCase() !== String(category).toLowerCase()) {
                continue;
            }

            const distanceKm = haversineDistanceKm(userLatitude, userLongitude, shopLatitude, shopLongitude);

            if (distanceKm === null || distanceKm > maxRadiusKm) {
                continue;
            }

            const offers = await getShopOffers(shopData, doc.id);

            nearbyShops.push({
                shopId: doc.id,
                shopkeeperId: shopData.shopkeeperId || null,
                shopName: shopData.shopName || "",
                ownerName: shopData.ownerName || "",
                category: shopData.category || "",
                address: shopData.address || "",
                mobile: shopData.mobile || "",
                pincode: shopData.pincode || "",
                gst: shopData.gst || "",
                latitude: shopLatitude,
                longitude: shopLongitude,
                distanceKm: Number(distanceKm.toFixed(2)),
                offers
            });
        }

        nearbyShops.sort((a, b) => a.distanceKm - b.distanceKm);

        return res.status(200).json({
            message: "Nearby shops fetched successfully",
            count: nearbyShops.slice(0, maxLimit).length,
            shops: nearbyShops.slice(0, maxLimit)
        });
    } catch (error) {
        console.error("getNearbyShops error:", error);
        logControllerError("getNearbyShops failed", error, req);
        return res.status(500).json({
            message: "Server error",
            error: error.message
        });
    }
};

exports.createOffer = async (req, res) => {
    try {
        const {
            shopkeeperId,
            title,
            description,
            category,
            discountType,
            discountValue,
            minimumPurchase,
            validFrom,
            validUntil,
            isActive = true
        } = req.body;

        if (!shopkeeperId || !title) {
            return res.status(400).json({
                message: "shopkeeperId and title are required"
            });
        }

        const offerData = {
            shopkeeperId,
            title,
            description: description || "",
            category: category || "",
            discountType: discountType || "PERCENT",
            discountValue: discountValue !== undefined ? Number(discountValue) : 0,
            minimumPurchase: minimumPurchase !== undefined ? Number(minimumPurchase) : 0,
            validFrom: validFrom ? new Date(validFrom) : new Date(),
            validUntil: validUntil ? new Date(validUntil) : null,
            isActive: Boolean(isActive),
            createdAt: new Date(),
            updatedAt: new Date()
        };

        const offerRef = await db.collection("offers").add(offerData);

        return res.status(201).json({
            message: "Offer created successfully",
            offerId: offerRef.id,
            offer: {
                offerId: offerRef.id,
                shopkeeperId,
                ...offerData
            }
        });
    } catch (error) {
        console.error("createOffer error:", error);
        logControllerError("createOffer failed", error, req);
        return res.status(500).json({
            message: "Server error",
            error: error.message
        });
    }
};

const addShopNamesToOffers = async (offers) => {
    const shopNameByShopkeeperId = new Map();

    return Promise.all(offers.map(async offer => {
        const { shopkeeperId } = offer;

        if (!shopkeeperId) {
            return { ...offer, shopName: null };
        }

        if (!shopNameByShopkeeperId.has(shopkeeperId)) {
            shopNameByShopkeeperId.set(shopkeeperId, db.collection("shops")
                .where("shopkeeperId", "==", shopkeeperId)
                .limit(1)
                .get()
                .then(shopSnap => shopSnap.empty ? null : shopSnap.docs[0].data().shopName || null));
        }

        return {
            ...offer,
            shopName: await shopNameByShopkeeperId.get(shopkeeperId)
        };
    }));
};

exports.getOffersByShopkeeperId = async (req, res) => {
    try {
        const { shopkeeperId } = req.body;

        if (!shopkeeperId) {
            return res.status(400).json({
                message: "shopkeeperId is required"
            });
        }

        const offerSnap = await db.collection("offers")
            .where("shopkeeperId", "==", shopkeeperId)
            .get();

        const offers = offerSnap.docs
            .map(doc => ({
                offerId: doc.id,
                ...doc.data(),
                shopkeeperId: doc.data().shopkeeperId || null
            }))
            .sort((a, b) => {
                const aTime = a.createdAt && a.createdAt.toDate ? a.createdAt.toDate().getTime() : 0;
                const bTime = b.createdAt && b.createdAt.toDate ? b.createdAt.toDate().getTime() : 0;
                return bTime - aTime;
            });
        const offersWithShopNames = await addShopNamesToOffers(offers);

        return res.status(200).json({
            message: "Offers fetched successfully",
            count: offersWithShopNames.length,
            offers: offersWithShopNames
        });
    } catch (error) {
        console.error("getOffersByShopkeeperId error:", error);
        logControllerError("getOffersByShopkeeperId failed", error, req);
        return res.status(500).json({
            message: "Server error",
            error: error.message
        });
    }
};

exports.getAllOffers = async (req, res) => {
    try {
        const offerSnap = await db.collection("offers").get();

        const offers = offerSnap.docs
            .map(doc => ({
                offerId: doc.id,
                ...doc.data(),
                shopkeeperId: doc.data().shopkeeperId || null
            }))
            .sort((a, b) => {
                const aTime = a.createdAt && a.createdAt.toDate ? a.createdAt.toDate().getTime() : 0;
                const bTime = b.createdAt && b.createdAt.toDate ? b.createdAt.toDate().getTime() : 0;
                return bTime - aTime;
            });
        const offersWithShopNames = await addShopNamesToOffers(offers);

        return res.status(200).json({
            message: "All offers fetched successfully",
            count: offersWithShopNames.length,
            offers: offersWithShopNames
        });
    } catch (error) {
        console.error("getAllOffers error:", error);
        logControllerError("getAllOffers failed", error, req);
        return res.status(500).json({
            message: "Server error",
            error: error.message
        });
    }
};

exports.getCustomersByShopkeeper = async (req, res) => {
    try {
        const { shopkeeperId } = req.body;

        if (!shopkeeperId) {
            return res.status(400).json({ message: "shopkeeperId required" });
        }

        // 1️⃣ Fetch linked customers
        const customerSnap = await db.collection("shopkeepers")
            .doc(shopkeeperId)
            .collection("customers")
            .get();

        if (customerSnap.empty) {
            return res.status(200).json({
                message: "No customers linked",
                customers: []
            });
        }

        let customers = [];

        for (let doc of customerSnap.docs) {
            const shopCustomer = doc.data();
            const userId = doc.id;

            // Fetch main user profile
            const userDoc = await db.collection("users").doc(userId).get();
            if (!userDoc.exists) continue;

            const userData = userDoc.data();

            // Must be customer profile
            if (userData.profile !== "customer") continue;

            // 2️⃣ Fetch cashback history (from cashbacks collection)
            const cashbackSnap = await db.collection("cashbacks")
                .where("shopkeeperId", "==", shopkeeperId)
                .where("userId", "==", userId)
                .get();


            let totalCashback = 0;
            let cashbackHistory = [];

            cashbackSnap.forEach(cb => {
                const data = cb.data();
                totalCashback += data.cashback || 0;

                cashbackHistory.push({
                    cashbackId: cb.id,
                    billAmount: data.billAmount || null,
                    cashback: data.cashback,
                    issueCashback: data?.issueCashback || false,
                    redeemcashback: data?.redeemcashback || false,
                    redeemStatus: data?.redeemStatus || "PENDING",
                    date: data.date
                        ? data.date.toDate().toLocaleString("en-IN", {
                            timeZone: "Asia/Kolkata"
                        }).toString()
                        : null,
                    redeemedAt: data?.redeemedAt ? data.redeemedAt.toDate().toLocaleString("en-IN", {
                        timeZone: "Asia/Kolkata"
                    }).toString() : null,
                });

                console.log("cashbackHistory", cashbackHistory)
            });

            // 3️⃣ Final formatted customer record
            customers.push({
                userId: userId,
                name: userData.name || shopCustomer.name,
                email: userData.email || null,
                mobile: userData.mobile || shopCustomer.mobile,
                totalcashback: totalCashback,
                createdAt: shopCustomer.addedAt.toDate().toLocaleString("en-IN", {
                    timeZone: "Asia/Kolkata"
                }).toString() || userData.createdAt.toDate().toLocaleString("en-IN", {
                    timeZone: "Asia/Kolkata"
                }).toString() || null,
                cashbackHistory // remove this line if you do NOT want history
            });
        }

        return res.status(200).json({
            message: "Customer list fetched successfully",
            customers
        });

    } catch (error) {
        console.error(error);
        logControllerError("getCustomersByShopkeeper failed", error, req);
        return res.status(500).json({
            message: "Server error",
            error: error.message
        });
    }
};


exports.updateCashbackToExistingCustomer = async (req, res) => {
    try {
        const {
            mobile,
            cashback,
            billAmount,
            issueCashback,
            cashbackId,

        } = req.body;

        if (!mobile || !cashbackId) {
            return res.status(400).json({
                message: "mobile and cashbackId are required"
            });
        }

        // 1️⃣ Find user by mobile
        const userRef = await db.collection("users")
            .where("mobile", "==", mobile)
            .get();

        if (userRef.empty) {
            return res.status(404).json({
                message: "User not registered"
            });
        }

        const userDoc = userRef.docs[0];
        const userId = userDoc.id;
        const userData = userDoc.data();

        // 2️⃣ Ensure customer profile
        if (userData.profile !== "customer") {
            return res.status(400).json({
                message: "This user is not a customer"
            });
        }

        // 3️⃣ Fetch existing cashback by cashbackId
        const cashbackRef = db.collection("cashbacks").doc(cashbackId);
        const cashbackDoc = await cashbackRef.get();

        if (!cashbackDoc.exists) {
            return res.status(404).json({
                message: "Cashback record not found"
            });
        }

        const cashbackData = cashbackDoc.data();

        // 4️⃣ Security check (VERY IMPORTANT)
        // if (
        //     cashbackData.userId !== userId ||
        //     cashbackData.shopkeeperId !== shopkeeperId
        // ) {
        //     return res.status(403).json({
        //         message: "Unauthorized cashback update"
        //     });
        // }

        // 5️⃣ Update cashback only
        await cashbackRef.update({
            billAmount: billAmount !== undefined ? Number(billAmount) : cashbackData.billAmount,
            cashback: cashback !== undefined ? Number(cashback) : cashbackData.cashback,
            issueCashback: issueCashback !== undefined ? issueCashback : cashbackData.issueCashback,
            updatedAt: new Date()
        });

        return res.status(200).json({
            message: "Cashback updated successfully",
            cashbackId
        });

    } catch (error) {
        console.error(error);
        logControllerError("updateCashbackToExistingCustomer failed", error, req);
        return res.status(500).json({
            message: "Server error",
            error: error.message
        });
    }

};



exports.addCashbackToExistingCustomer = async (req, res) => {
    try {
        const {
            shopkeeperId,
            mobile,
            billAmount,
            cashback,
            issueCashback
        } = req.body;

        if (!shopkeeperId || !mobile || !billAmount || !cashback) {
            return res.status(400).json({
                message: "shopkeeperId, mobile, billAmount and cashback are required"
            });
        }

        // 1️⃣ Find customer by mobile
        const userSnap = await db.collection("users")
            .where("mobile", "==", mobile)
            .get();

        if (userSnap.empty) {
            return res.status(404).json({
                message: "Customer not registered"
            });
        }

        const userDoc = userSnap.docs[0];
        const userId = userDoc.id;
        const userData = userDoc.data();

        if (userData.profile !== "customer") {
            return res.status(400).json({
                message: "User is not a customer"
            });
        }

        // 2️⃣ Check customer already linked to shopkeeper
        const customerRef = db
            .collection("shopkeepers")
            .doc(shopkeeperId)
            .collection("customers")
            .doc(userId);

        const customerDoc = await customerRef.get();

        if (!customerDoc.exists) {
            return res.status(400).json({
                message: "Customer not linked to this shopkeeper"
            });
        }

        // 3️⃣ Add new cashback entry
        const cashbackRef = await db.collection("cashbacks").add({
            userId,
            shopkeeperId,
            billAmount: Number(billAmount),
            cashback: Number(cashback),
            issueCashback: issueCashback || true,
            redeemcashback: false,
            redeemStatus: "PENDING",
            date: new Date(),
            createdAt: new Date()
        });

        sendCashbackReceivedNotification({
            userId,
            cashback: Number(cashback) || 0,
            billAmount: Number(billAmount) || 0,
            cashbackId: cashbackRef.id,
            shopkeeperId
        }).catch(error => {
            console.log("[FCM] Cashback received notification error:", error.message);
        });

        return res.status(200).json({
            message: "Cashback added successfully",
            cashbackId: cashbackRef.id,
            userId
        });

    } catch (error) {
        console.error(error);
        logControllerError("addCashbackToExistingCustomer failed", error, req);
        return res.status(500).json({
            message: "Server error",
            error: error.message
        });
    }
};



// exports.redeemCashbackToExistingCustomer = async (req, res) => {
//     try {

        const {
            customerMobile,
            redeemAmount,
            cashbackId,

//         } = req.body;

//         if (!customerMobile || !cashbackId) {
//             return res.status(400).json({
//                 message: "customerMobile and cashbackId are required"
//             });
//         }

//         // 1️⃣ Find user by customerMobile
//         const userRef = await db.collection("users")
//             .where("mobile", "==", customerMobile)
//             .get();

        if (userRef.empty) {
            return res.status(404).json({
                message: "User not registered"
            }); 
        }

//         const userDoc = userRef.docs[0];
//         const userId = userDoc.id;
//         const userData = userDoc.data();

//         console.log("userData", userId)

//         // 2️⃣ Ensure customer profile
//         if (userData.profile !== "customer") {
//             return res.status(400).json({
//                 message: "This user is not a customer"
//             });
//         }

//         // 3️⃣ Fetch existing cashback by cashbackId
//         const cashbackRef = db.collection("cashbacks").doc(cashbackId);
//         const cashbackDoc = await cashbackRef.get();

//         if (!cashbackDoc.exists) {
//             return res.status(404).json({
//                 message: "Cashback record not found"
//             });
//         }

//         const cashbackData = cashbackDoc.data();

         const url = " http://72.62.195.21:8000";



       // const url = "http://localhost:8000"

        await axios.post(`${url}/send-notification`, {
            userId,
            notificationId: cashbackId,
            redeemAmount: redeemAmount,
            message: `Shopkeeper wants to redeem ₹${redeemAmount}. Approve?`
        });

//         await axios.post(`${url}/send-notification`, {
//             userId,
//             notificationId: cashbackId,
//             message: `Shopkeeper wants to redeem ₹${billAmount}. Approve?`
//         });


//         return res.status(200).json({
//             message: "Cashback redeem request notification send successfully",
//             cashbackId,
//             customerResponse: res?.data
//         });

//     } catch (error) {
//         console.error(error);
//         return res.status(500).json({
//             message: "Server error",
//             error: error.message
//         });
//     }

// };



// POST /redeem-response




exports.redeemCashbackToExistingCustomer = async (req, res) => {
    try {

        console.log("redeemCashbackToExistingCustomer called", req.body)
        res.status(200).json({
            message: "Cashback redeem request notification send successfully",
            cashbackId: null,
            customerResponse: null
        });

    } catch (error) {
        console.error(error);
        logControllerError("redeemCashbackToExistingCustomer failed", error, req);
        return res.status(500).json({
            message: "Server error",
            error: error.message
        });
    }

};












exports.updateRedeemStatus = async (req, res) => {
    try {
        const { cashbackId, action, redeemAmount } = req.body;

        console.log("updateRedeemStatus---", req.body)

        if (!cashbackId || !action) {
            return res.status(400).json({
                message: "cashbackId and action are required"
            });
        }

        const cashbackRef = db.collection("cashbacks").doc(cashbackId);
        const cashbackDoc = await cashbackRef.get();

        if (!cashbackDoc.exists) {
            return res.status(404).json({ message: "Cashback not found" });
        }

        const updatedCashbakAmt = cashbackDoc.data().cashback - redeemAmount;

        const updateData =
            action === "APPROVED"
                ? {
                    redeemcashback: true,
                    redeemStatus: "APPROVED",
                    redeemedAt: new Date(),
                    cashback: updatedCashbakAmt
                }
                : {
                    redeemcashback: false,
                    redeemStatus: "REJECTED"
                };

        await cashbackRef.update(updateData);

        const cashbackData = cashbackDoc.data();
        const notificationUserId = action === "APPROVED"
            ? cashbackData.shopkeeperId
            : cashbackData.userId;

        if (notificationUserId) {
            sendRedeemStatusNotification({
                userId: notificationUserId,
                cashbackId,
                action,
                redeemAmount
            }).catch(error => {
                console.log("[FCM] Redeem status notification error:", error.message);
            });
        }

        console.log("redeen updateData", updateData, redeemAmount)
        return res.status(200).json({
            message: `Redeem ${action.toLowerCase()} successfully`
        });

    } catch (error) {
        console.error(error);
        logControllerError("updateRedeemStatus failed", error, req);
        return res.status(500).json({
            message: "Server error",
            error: error.message
        });
    }
};
