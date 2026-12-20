const express = require("express");
const router = express.Router();

const {
    createCashbackRequest,
    getCashbackRequests,
    respondCashbackRequest
} = require("../controller/cashbackRequestController");
const { requireUserOwnership } = require("../middleware/firebaseAuth");

router.post("/createCashbackRequest", requireUserOwnership("customerId"), createCashbackRequest);
router.post("/getCashbackRequests", requireUserOwnership("shopkeeperId", "customerId"), getCashbackRequests);
router.post("/respondCashbackRequest", requireUserOwnership("shopkeeperId"), respondCashbackRequest);

module.exports = router;
