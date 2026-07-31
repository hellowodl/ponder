import { ponder } from "ponder:registry";
import { eventRecord } from "ponder:schema";

ponder.on("EventStorm:DemoEvent", async ({ event, context }) => {
  await context.db.insert(eventRecord).values({
    id: event.id,
    sequence: event.args.id,
    sender: event.args.sender,
    payload: event.args.payload,
    value: event.args.value,
    blockNumber: event.block.number,
  });
});
