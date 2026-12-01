import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const zapriteOrderSync = pgTable("zaprite_order_sync", {
  orderId: text("order_id").primaryKey(),
  orgId: text("org_id").notNull(),
  status: text("status").notNull(),
  lastEventAt: timestamp("last_event_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});
