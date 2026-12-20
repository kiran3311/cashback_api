const express = require("express");
const router = express.Router();

const {
    generateShopQr,
    setShopQrStatus,
    resolveShopQr,
    resolveShopCode
} = require("../controller/shopQrController");
const { requireUserOwnership } = require("../middleware/firebaseAuth");

// Shopkeeper
router.post("/generateShopQr", requireUserOwnership("shopkeeperId"), generateShopQr);
router.post("/setShopQrStatus", requireUserOwnership("shopkeeperId"), setShopQrStatus);

// Customer: the QR is public (printed in the shop), so resolving only returns public shop info
router.post("/resolveShopQr", resolveShopQr);
router.post("/resolveShopCode", resolveShopCode);

module.exports = router;
