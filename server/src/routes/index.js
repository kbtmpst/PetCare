// ROUTES: collects every route group under /api.
// Later you will add customerRoutes, petRoutes, etc. here, one line each.
import { Router } from "express";
import healthRoutes from "./healthRoutes.js";
import serviceRoutes from "./serviceRoutes.js";
import customerRoutes from "./customerRoutes.js";
import petRoutes from "./petRoutes.js";
import appointmentRoutes from "./appointmentRoutes.js";
import transactionRoutes from "./transactionRoutes.js";
import authRoutes from "./authRoutes.js";

const router = Router();

router.use("/health", healthRoutes);
router.use("/services", serviceRoutes);
router.use("/customers", customerRoutes);
router.use("/pets", petRoutes);
router.use("/appointments", appointmentRoutes);
router.use("/transactions", transactionRoutes);
router.use("/auth", authRoutes);

export default router;
