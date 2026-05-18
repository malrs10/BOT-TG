import { Router } from "express";
import { db } from "@workspace/db";
import { telegramUsersTable } from "@workspace/db";
import { eq, desc } from "drizzle-orm";
import { requireAdmin } from "../middlewares/auth.js";
import { getBotManager } from "../lib/botManager.js";

const router = Router();

router.use(requireAdmin);

router.get("/", async (req, res) => {
  const { status } = req.query;
  let users;
  if (status && ["pending", "approved", "rejected"].includes(status as string)) {
    users = await db
      .select()
      .from(telegramUsersTable)
      .where(eq(telegramUsersTable.status, status as string))
      .orderBy(desc(telegramUsersTable.createdAt));
  } else {
    users = await db
      .select()
      .from(telegramUsersTable)
      .orderBy(desc(telegramUsersTable.createdAt));
  }
  return res.json(users.map(u => ({
    id: u.id,
    telegramId: u.telegramId,
    username: u.username,
    firstName: u.firstName,
    lastName: u.lastName,
    status: u.status,
    createdAt: u.createdAt.toISOString(),
    approvedAt: u.approvedAt ? u.approvedAt.toISOString() : null,
    botName: u.botName,
  })));
});

router.get("/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const [user] = await db.select().from(telegramUsersTable).where(eq(telegramUsersTable.id, id));
  if (!user) return res.status(404).json({ error: "User not found" });
  return res.json({
    id: user.id,
    telegramId: user.telegramId,
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    status: user.status,
    createdAt: user.createdAt.toISOString(),
    approvedAt: user.approvedAt ? user.approvedAt.toISOString() : null,
    botName: user.botName,
  });
});

router.put("/:id/approve", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const [user] = await db
    .update(telegramUsersTable)
    .set({ status: "approved", approvedAt: new Date() })
    .where(eq(telegramUsersTable.id, id))
    .returning();
  if (!user) return res.status(404).json({ error: "User not found" });

  // Notify user via the specific bot they registered through
  try {
    const botManager = getBotManager();
    await botManager.notifyUserApproved(user.telegramId, user.botName);
  } catch (e) {
    // non-fatal
  }

  return res.json({
    id: user.id,
    telegramId: user.telegramId,
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    status: user.status,
    createdAt: user.createdAt.toISOString(),
    approvedAt: user.approvedAt ? user.approvedAt.toISOString() : null,
    botName: user.botName,
  });
});

router.put("/:id/reject", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const [user] = await db
    .update(telegramUsersTable)
    .set({ status: "rejected" })
    .where(eq(telegramUsersTable.id, id))
    .returning();
  if (!user) return res.status(404).json({ error: "User not found" });

  // Notify user via the specific bot they registered through
  try {
    const botManager = getBotManager();
    await botManager.notifyUserRejected(user.telegramId, user.botName);
  } catch (e) {
    // non-fatal
  }

  return res.json({
    id: user.id,
    telegramId: user.telegramId,
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    status: user.status,
    createdAt: user.createdAt.toISOString(),
    approvedAt: user.approvedAt ? user.approvedAt.toISOString() : null,
    botName: user.botName,
  });
});

router.delete("/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  await db.delete(telegramUsersTable).where(eq(telegramUsersTable.id, id));
  return res.json({ success: true });
});

export default router;
