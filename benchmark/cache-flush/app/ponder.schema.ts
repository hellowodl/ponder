import { onchainTable } from "ponder";

export const eventRecord = onchainTable("event_record", (t) => ({
  id: t.text().primaryKey(),
  sequence: t.bigint().notNull(),
  sender: t.hex().notNull(),
  payload: t.hex().notNull(),
  value: t.bigint().notNull(),
  blockNumber: t.bigint().notNull(),
}));
