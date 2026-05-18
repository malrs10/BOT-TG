import { Router } from "express";
import { db } from "@workspace/db";
import { telegramBotsTable, telegramUsersTable } from "@workspace/db";
import { eq, desc, count } from "drizzle-orm";
import { requireAdmin } from "../middlewares/auth.js";
import { getBotManager } from "../lib/botManager.js";
import { CreateBotBody } from "@workspace/api-zod";

const router = Router();

router.use(requireAdmin);

async function botWithUserCount(bot: typeof telegramBotsTable.$inferSelect) {
  const [{ value }] = await db
    .select({ value: count() })
    .from(telegramUsersTable)
    .where(eq(telegramUsersTable.botName, bot.name));
  return {
    id: bot.id,
    name: bot.name,
    token: maskToken(bot.token),
    active: bot.active,
    createdAt: bot.createdAt.toISOString(),
    userCount: Number(value),
  };
}

function maskToken(token: string) {
  const parts = token.split(":");
  if (parts.length === 2) {
    return parts[0] + ":***" + parts[1].slice(-6);
  }
  return token.slice(0, 6) + "***";
}

router.get("/", async (_req, res) => {
  const bots = await db.select().from(telegramBotsTable).orderBy(desc(telegramBotsTable.createdAt));
  const result = await Promise.all(bots.map(botWithUserCount));
  return res.json(result);
});

router.post("/", async (req, res) => {
  const parsed = CreateBotBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid body" });
  }
  const { token, name } = parsed.data;

  // Validate token by fetching bot info
  let botName = name || "Bot";
  try {
    const resp = await fetch(`https://api.telegram.org/bot${token}/getMe`);
    const data = await resp.json() as { ok: boolean; result?: { username?: string; first_name?: string } };
    if (data.ok && data.result) {
      botName = name || data.result.username || data.result.first_name || "Bot";
    } else {
      return res.status(400).json({ error: "Invalid bot token" });
    }
  } catch {
    return res.status(400).json({ error: "Could not validate bot token" });
  }

  const [bot] = await db.insert(telegramBotsTable).values({ token, name: botName, active: true }).returning();

  // Start polling for this bot
  try {
    const botManager = getBotManager();
    await botManager.addBot(token, botName);
  } catch (e) {
    // non-fatal, bot saved to db
  }

  return res.status(201).json(await botWithUserCount(bot));
});

router.delete("/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const [bot] = await db.select().from(telegramBotsTable).where(eq(telegramBotsTable.id, id));
  if (!bot) return res.status(404).json({ error: "Not found" });

  try {
    const botManager = getBotManager();
    await botManager.removeBot(bot.token);
  } catch {
    // non-fatal
  }

  await db.delete(telegramBotsTable).where(eq(telegramBotsTable.id, id));
  return res.json({ success: true });
});

router.put("/:id/toggle", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const [bot] = await db.select().from(telegramBotsTable).where(eq(telegramBotsTable.id, id));
  if (!bot) return res.status(404).json({ error: "Not found" });

  const [updated] = await db
    .update(telegramBotsTable)
    .set({ active: !bot.active })
    .where(eq(telegramBotsTable.id, id))
    .returning();

  try {
    const botManager = getBotManager();
    if (updated.active) {
      await botManager.addBot(bot.token, bot.name);
    } else {
      await botManager.removeBot(bot.token);
    }
  } catch {
    // non-fatal
  }

  return res.json(await botWithUserCount(updated));
});

export default router;
