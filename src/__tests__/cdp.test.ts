import type { AddressInfo } from "node:net";
import { expect, test, vi } from "vitest";
import { WebSocketServer } from "ws";
import { CDPClient } from "../cdp";

test("once the tab is closed, a command fails at once instead of waiting for its timeout", async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  const cdp = await CDPClient.connect(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
  expect(cdp.closed).toBe(false);

  for (const tab of server.clients) tab.terminate();
  await vi.waitFor(() => expect(cdp.closed).toBe(true));
  await expect(cdp.send("Runtime.evaluate")).rejects.toThrow("WebSocket closed");
  server.close();
});
