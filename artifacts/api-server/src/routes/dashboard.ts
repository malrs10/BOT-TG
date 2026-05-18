import { Router } from "express";
import { db } from "@workspace/db";
import { telegramUsersTable, telegramBotsTable, toolSessionsTable } from "@workspace/db";
import { eq, count, gte } from "drizzle-orm";
import { requireAdmin } from "../middlewares/auth.js";

const router = Router();

router.use(requireAdmin);

router.get("/stats", async (_req, res) => {
  const [totalUsersRow] = await db.select({ value: count() }).from(telegramUsersTable);
  const [pendingRow] = await db.select({ value: count() }).from(telegramUsersTable).where(eq(telegramUsersTable.status, "pending"));
  const [approvedRow] = await db.select({ value: count() }).from(telegramUsersTable).where(eq(telegramUsersTable.status, "approved"));
  const [rejectedRow] = await db.select({ value: count() }).from(telegramUsersTable).where(eq(telegramUsersTable.status, "rejected"));
  const [activeBotsRow] = await db.select({ value: count() }).from(telegramBotsTable).where(eq(telegramBotsTable.active, true));
  const [totalBotsRow] = await db.select({ value: count() }).from(telegramBotsTable);

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [recentSessionsRow] = await db.select({ value: count() }).from(toolSessionsTable).where(gte(toolSessionsTable.createdAt, since));

  return res.json({
    totalUsers: Number(totalUsersRow.value),
    pendingUsers: Number(pendingRow.value),
    approvedUsers: Number(approvedRow.value),
    rejectedUsers: Number(rejectedRow.value),
    activeBots: Number(activeBotsRow.value),
    totalBots: Number(totalBotsRow.value),
    recentSessions: Number(recentSessionsRow.value),
  });
});

export default router;
