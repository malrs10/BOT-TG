import { Router } from "express";
import { db } from "@workspace/db";
import { toolSessionsTable, telegramUsersTable } from "@workspace/db";
import { eq, desc } from "drizzle-orm";
import { requireAdmin } from "../middlewares/auth.js";
import { ExecuteToolBody } from "@workspace/api-zod";
import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

const router = Router();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PYTHON_SCRIPT = path.resolve(__dirname, "../../python/premium_tools_combined.py");

router.use(requireAdmin);

router.get("/sessions", async (_req, res) => {
  const sessions = await db
    .select()
    .from(toolSessionsTable)
    .orderBy(desc(toolSessionsTable.createdAt))
    .limit(100);
  return res.json(sessions.map(s => ({
    id: s.id,
    telegramId: s.telegramId,
    username: s.username,
    toolName: s.toolName,
    status: s.status,
    createdAt: s.createdAt.toISOString(),
  })));
});

router.post("/execute", async (req, res) => {
  const parsed = ExecuteToolBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid body" });
  }
  const { toolName, telegramId } = parsed.data;

  // Check user is approved
  const [user] = await db
    .select()
    .from(telegramUsersTable)
    .where(eq(telegramUsersTable.telegramId, telegramId));

  if (!user || user.status !== "approved") {
    return res.status(403).json({ error: "User not approved" });
  }

  const [session] = await db
    .insert(toolSessionsTable)
    .values({
      telegramId,
      username: user.username,
      toolName,
      status: "running",
    })
    .returning();

  // Run in background
  runPythonTool(session.id, toolName).catch(() => {});

  return res.json({
    id: session.id,
    telegramId: session.telegramId,
    username: session.username,
    toolName: session.toolName,
    status: session.status,
    createdAt: session.createdAt.toISOString(),
  });
});

async function runPythonTool(sessionId: number, toolName: string) {
  return new Promise<void>((resolve) => {
    try {
      const proc = spawn("python3", [PYTHON_SCRIPT, "--tool", toolName, "--web"], {
        timeout: 300000,
      });
      proc.on("close", async (code) => {
        await db
          .update(toolSessionsTable)
          .set({ status: code === 0 ? "completed" : "failed" })
          .where(eq(toolSessionsTable.id, sessionId));
        resolve();
      });
      proc.on("error", async () => {
        await db
          .update(toolSessionsTable)
          .set({ status: "failed" })
          .where(eq(toolSessionsTable.id, sessionId));
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

export default router;
