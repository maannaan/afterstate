import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";
import { AfterstateStore } from "../src/services/store.js";
import { startTestApi } from "./helpers.js";

describe("demo fault controls", () => {
  it("are disabled by default", async () => {
    const api = await startTestApi();
    try {
      expect((await api.app.inject({ method: "GET", url: "/api/v1/demo" })).json()).toEqual({ faults: false });
      const response = await api.app.inject({ method: "POST", url: "/api/v1/demo/providers/movego/faults", payload: { fault: "CLEAR" } });
      expect(response.statusCode).toBe(404);
    } finally {
      await api.close();
    }
  });

  it("forward only known faults to configured providers when enabled", async () => {
    const seen: unknown[] = [];
    const provider = http.createServer((request, response) => {
      let raw = "";
      request.on("data", (chunk) => (raw += chunk));
      request.on("end", () => {
        seen.push({ url: request.url, body: JSON.parse(raw) });
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ ok: true, faults: ["DROP_RESPONSE"] }));
      });
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    const { port } = provider.address() as AddressInfo;
    const { sqlite } = openDatabase(":memory:");
    migrate(sqlite);
    const app = await buildApp({
      config: loadConfig({
        AFTERSTATE_LOG_LEVEL: "silent",
        AFTERSTATE_DEMO_FAULTS: "1",
        AFTERSTATE_PROVIDER_ENDPOINTS: JSON.stringify({ movego: `http://127.0.0.1:${port}` }),
      }),
      sqlite,
      store: new AfterstateStore(sqlite),
    });
    try {
      const ok = await app.inject({ method: "POST", url: "/api/v1/demo/providers/movego/faults", payload: { fault: "DROP_RESPONSE" } });
      expect(ok.statusCode).toBe(200);
      expect(seen).toEqual([{ url: "/v1/demo/faults", body: { fault: "DROP_RESPONSE" } }]);
      const bad = await app.inject({ method: "POST", url: "/api/v1/demo/providers/movego/faults", payload: { fault: "OTHER" } });
      expect(bad.statusCode).toBe(400);
      const unknown = await app.inject({ method: "POST", url: "/api/v1/demo/providers/toString/faults", payload: { fault: "CLEAR" } });
      expect(unknown.statusCode).toBe(404);
    } finally {
      await app.close();
      sqlite.close();
      provider.close();
    }
  });
});
