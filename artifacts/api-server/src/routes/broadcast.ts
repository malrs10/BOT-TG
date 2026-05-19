import { Router } from "express";
import { requireAdmin } from "../middlewares/auth.js";
import { getBotManager } from "../lib/botManager.js";
import { BroadcastMessageBody } from "@workspace/api-zod";

const router = Router();
router.use(requireAdmin);

router.post("/", async (req, res) => {
  const parsed = BroadcastMessageBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid body" });
  }
  const { message } = parsed.data;
  try {
    const manager = getBotManager();
    const { sent, failed } = await manager.broadcast(message);
    return res.json({ sent, failed, total: sent + failed });
  } catch (e) {
    return res.status(500).json({ error: "Broadcast failed" });
  }
});

export default router;
