import { integrationTest, assert, client } from "./helpers/context";

integrationTest("seasonalEvent.getOpen", async () => {
  const value = await client.seasonalEvent.getOpen();

  assert(value.event === null || typeof value.event === "string", "expected the open event's code, or null");
});
