import TelegramBot from "node-telegram-bot-api";
import { db } from "@workspace/db";
import { telegramUsersTable, telegramBotsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger.js";

const TOOLS_MENU = `*Spam Share Panel — Available Tools*

After admin approval, you can use these tools:

1️⃣ *AU2 FM Maker* — Facebook account creator with 2FA & cookies
2️⃣ *FB Clone* — Facebook account cloning tool
3️⃣ *Spam Share* — Facebook post mass sharer

Use the buttons below to run a tool, or type /tool followed by the number.`;

const WELCOME_PENDING = `Welcome to *Spam Share Panel*!

Your account has been registered and is *pending admin approval*.

You will be notified here once an admin approves your account.

*What happens next:*
- Admin reviews your request
- You receive a notification
- All premium tools become available

Please wait for approval.`;

const APPROVED_MSG = `✅ *Your account has been approved!*

You now have access to all premium tools. Type /menu or /start to see available tools.`;

const REJECTED_MSG = `❌ *Your access request was rejected.*

Please contact an administrator for more information.`;

class BotManager {
  private bots: Map<string, TelegramBot> = new Map();

  async initialize() {
    // Load all active bots from DB
    const activeBots = await db
      .select()
      .from(telegramBotsTable)
      .where(eq(telegramBotsTable.active, true));

    for (const bot of activeBots) {
      await this.addBot(bot.token, bot.name);
    }

    // Start the default bot from env if no bots in db
    const defaultToken = process.env.TELEGRAM_BOT_TOKEN;
    if (defaultToken && activeBots.length === 0) {
      try {
        const resp = await fetch(`https://api.telegram.org/bot${defaultToken}/getMe`);
        const data = await resp.json() as { ok: boolean; result?: { username?: string; first_name?: string } };
        if (data.ok && data.result) {
          const name = data.result.username || data.result.first_name || "SpamShareBot";
          // Save to DB
          const existing = await db.select().from(telegramBotsTable).where(eq(telegramBotsTable.token, defaultToken));
          if (existing.length === 0) {
            await db.insert(telegramBotsTable).values({ token: defaultToken, name, active: true });
          }
          await this.addBot(defaultToken, name);
        }
      } catch (e) {
        logger.error({ err: e }, "Failed to initialize default bot");
      }
    }
  }

  async addBot(token: string, name: string) {
    if (this.bots.has(token)) return;
    try {
      const bot = new TelegramBot(token, { polling: true });
      this.setupHandlers(bot, name);
      this.bots.set(token, bot);
      logger.info({ botName: name }, "Bot started polling");
    } catch (e) {
      logger.error({ err: e, botName: name }, "Failed to start bot");
    }
  }

  async removeBot(token: string) {
    const bot = this.bots.get(token);
    if (bot) {
      try {
        await bot.stopPolling();
      } catch {}
      this.bots.delete(token);
    }
  }

  private setupHandlers(bot: TelegramBot, botName: string) {
    bot.on("message", async (msg) => {
      const chatId = msg.chat.id;
      const telegramId = String(msg.from?.id || chatId);
      const username = msg.from?.username || null;
      const firstName = msg.from?.first_name || null;
      const lastName = msg.from?.last_name || null;
      const text = msg.text || "";

      // Register or fetch user
      try {
        const existing = await db
          .select()
          .from(telegramUsersTable)
          .where(eq(telegramUsersTable.telegramId, telegramId));

        if (existing.length === 0) {
          // New user — register as pending
          await db.insert(telegramUsersTable).values({
            telegramId,
            username,
            firstName,
            lastName,
            status: "pending",
            botName,
          });

          await bot.sendMessage(chatId, WELCOME_PENDING, { parse_mode: "Markdown" });
          return;
        }

        const user = existing[0];

        if (text === "/start" || text === "/menu") {
          if (user.status === "pending") {
            await bot.sendMessage(chatId, WELCOME_PENDING, { parse_mode: "Markdown" });
          } else if (user.status === "rejected") {
            await bot.sendMessage(chatId, REJECTED_MSG, { parse_mode: "Markdown" });
          } else if (user.status === "approved") {
            await this.sendToolsMenu(bot, chatId);
          }
          return;
        }

        if (user.status !== "approved") {
          if (user.status === "pending") {
            await bot.sendMessage(chatId, "⏳ Your account is still pending admin approval. Please wait.");
          } else {
            await bot.sendMessage(chatId, REJECTED_MSG, { parse_mode: "Markdown" });
          }
          return;
        }

        // User is approved — handle tool commands
        await this.handleApprovedUser(bot, chatId, telegramId, username, text);
      } catch (e) {
        logger.error({ err: e }, "Bot message handler error");
      }
    });

    bot.on("callback_query", async (query) => {
      const chatId = query.message?.chat.id;
      const telegramId = String(query.from.id);
      if (!chatId) return;

      try {
        await bot.answerCallbackQuery(query.id);
        const data = query.data || "";
        const [existing] = await db
          .select()
          .from(telegramUsersTable)
          .where(eq(telegramUsersTable.telegramId, telegramId));

        if (!existing || existing.status !== "approved") {
          await bot.sendMessage(chatId, "⏳ Your account is not approved yet.");
          return;
        }

        if (data === "tool_au2") {
          await bot.sendMessage(chatId, `*AU2 FM Maker*\n\nFacebook Account Creator with 2FA.\n\nThis tool runs on the server. Use the web panel to monitor execution.\n\nFeatures:\n- Auto account creation\n- 2FA key management\n- Cookie extraction\n\nThe tool is running — check the admin panel for session logs.`, { parse_mode: "Markdown" });
        } else if (data === "tool_fbclone") {
          await bot.sendMessage(chatId, `*FB Clone*\n\nFacebook account cloning tool.\n\nUse the web panel to start and monitor execution.\n\nFeatures:\n- Account cloning\n- Profile management`, { parse_mode: "Markdown" });
        } else if (data === "tool_spam") {
          await bot.sendMessage(chatId, `*Spam Share*\n\nFacebook post mass sharer.\n\nUse the web panel to configure and run sharing sessions.\n\nFeatures:\n- Mass post sharing\n- Thread management\n- Custom share count`, { parse_mode: "Markdown" });
        }
      } catch (e) {
        logger.error({ err: e }, "Callback query error");
      }
    });

    bot.on("polling_error", (err) => {
      logger.error({ err }, "Bot polling error");
    });
  }

  private async sendToolsMenu(bot: TelegramBot, chatId: number) {
    const opts: TelegramBot.SendMessageOptions = {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: "AU2 FM Maker", callback_data: "tool_au2" }],
          [{ text: "FB Clone", callback_data: "tool_fbclone" }],
          [{ text: "Spam Share", callback_data: "tool_spam" }],
        ],
      },
    };
    await bot.sendMessage(chatId, TOOLS_MENU, opts);
  }

  private async handleApprovedUser(bot: TelegramBot, chatId: number, telegramId: string, username: string | null, text: string) {
    if (text === "/tool 1" || text.toLowerCase().includes("au2")) {
      await bot.sendMessage(chatId, `*AU2 FM Maker* — Facebook Account Creator\n\nThis tool is available via the web panel. Your session is managed by the admin.\n\nFeatures:\n- Auto FB account creation\n- 2FA management\n- Cookie extraction\n\nSend /menu to see all tools.`, { parse_mode: "Markdown" });
    } else if (text === "/tool 2" || text.toLowerCase().includes("clone")) {
      await bot.sendMessage(chatId, `*FB Clone* — Facebook Cloning Tool\n\nClone and manage Facebook profiles.\n\nSend /menu to see all tools.`, { parse_mode: "Markdown" });
    } else if (text === "/tool 3" || text.toLowerCase().includes("spam") || text.toLowerCase().includes("share")) {
      await bot.sendMessage(chatId, `*Spam Share* — Mass Post Sharer\n\nShare posts across multiple accounts.\n\nSend /menu to see all tools.`, { parse_mode: "Markdown" });
    } else {
      await this.sendToolsMenu(bot, chatId);
    }
  }

  async notifyUserApproved(telegramId: string) {
    for (const [, bot] of this.bots) {
      try {
        await bot.sendMessage(parseInt(telegramId), APPROVED_MSG, { parse_mode: "Markdown" });
        return;
      } catch {}
    }
  }

  async notifyUserRejected(telegramId: string) {
    for (const [, bot] of this.bots) {
      try {
        await bot.sendMessage(parseInt(telegramId), REJECTED_MSG, { parse_mode: "Markdown" });
        return;
      } catch {}
    }
  }
}

let botManagerInstance: BotManager | null = null;

export function getBotManager(): BotManager {
  if (!botManagerInstance) {
    botManagerInstance = new BotManager();
  }
  return botManagerInstance;
}

export async function initBotManager() {
  const manager = getBotManager();
  await manager.initialize();
  return manager;
}
