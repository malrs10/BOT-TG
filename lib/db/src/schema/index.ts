import { pgTable, text, serial, boolean, timestamp, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const telegramUsersTable = pgTable("telegram_users", {
  id: serial("id").primaryKey(),
  telegramId: text("telegram_id").notNull().unique(),
  username: text("username"),
  firstName: text("first_name"),
  lastName: text("last_name"),
  status: text("status").notNull().default("pending"), // pending | approved | rejected
  botName: text("bot_name"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  approvedAt: timestamp("approved_at"),
});

export const telegramBotsTable = pgTable("telegram_bots", {
  id: serial("id").primaryKey(),
  token: text("token").notNull().unique(),
  name: text("name").notNull().default("Bot"),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const toolSessionsTable = pgTable("tool_sessions", {
  id: serial("id").primaryKey(),
  telegramId: text("telegram_id"),
  username: text("username"),
  toolName: text("tool_name").notNull(),
  status: text("status").notNull().default("running"), // running | completed | failed
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const insertTelegramUserSchema = createInsertSchema(telegramUsersTable).omit({ id: true, createdAt: true, approvedAt: true });
export const insertTelegramBotSchema = createInsertSchema(telegramBotsTable).omit({ id: true, createdAt: true });
export const insertToolSessionSchema = createInsertSchema(toolSessionsTable).omit({ id: true, createdAt: true });

export type TelegramUser = typeof telegramUsersTable.$inferSelect;
export type InsertTelegramUser = z.infer<typeof insertTelegramUserSchema>;
export type TelegramBot = typeof telegramBotsTable.$inferSelect;
export type InsertTelegramBot = z.infer<typeof insertTelegramBotSchema>;
export type ToolSession = typeof toolSessionsTable.$inferSelect;
export type InsertToolSession = z.infer<typeof insertToolSessionSchema>;

export {};
