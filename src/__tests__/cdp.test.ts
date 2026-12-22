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

test("once the tab is closed, no timer keeps the process alive", async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;

  for (const close of ["tab", "client"]) {
    const cdp = await CDPClient.connect(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
    const before = timers();
    const pending = [...Array.from({ length: 20 }, () => cdp.send("Runtime.evaluate")), ...Array.from({ length: 20 }, () => cdp.once("Page.loadEventFired"))];
    const settled = Promise.allSettled(pending);
    expect(timers()).toBeGreaterThanOrEqual(before + 40);

    if (close === "tab") for (const tab of server.clients) tab.terminate();
    else cdp.disconnect();
    expect((await settled).every((r) => r.status === "rejected")).toBe(true);
    // A few unrelated timers (the socket's own closing one, the test runner's) may come and go.
    expect(timers()).toBeLessThan(before + 10);
  }
  server.close();
});
