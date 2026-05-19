import { Router, type IRouter } from "express";
import authRouter from "./auth.js";
import usersRouter from "./users.js";
import botsRouter from "./bots.js";
import dashboardRouter from "./dashboard.js";
import toolsRouter from "./tools.js";
import broadcastRouter from "./broadcast.js";

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  res.json({ status: "ok" });
});

router.use("/auth", authRouter);
router.use("/users", usersRouter);
router.use("/bots", botsRouter);
router.use("/dashboard", dashboardRouter);
router.use("/tools", toolsRouter);
router.use("/broadcast", broadcastRouter);

export default router;
