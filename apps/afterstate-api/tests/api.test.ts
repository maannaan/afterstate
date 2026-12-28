import { afterEach, describe, expect, it } from "vitest";
import { sampleOperation, sampleWorkflow, startTestApi, type TestApi } from "./helpers.js";

describe("API workflows, providers and operations", () => {
  let api: TestApi;

  afterEach(async () => {
    await api?.close();
  });

  it("creates and retrieves a workflow", async () => {
    api = await startTestApi();
    const created = await api.app.inject({
      method: "POST",
      url: "/api/v1/workflows",
      payload: sampleWorkflow,
    });
    expect(created.statusCode).toBe(201);
    const workflow = created.json();
    expect(workflow.currency).toBe("INR");
    expect(workflow.budgetMinor).toBe(500000);
    expect(workflow.confirmedTotalMinor).toBe(0);

    const listed = await api.app.inject({ method: "GET", url: "/api/v1/workflows" });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toHaveLength(1);

    const fetched = await api.app.inject({ method: "GET", url: `/api/v1/workflows/${workflow.id}` });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.json().id).toBe(workflow.id);
  });

  it("rejects an invalid workflow payload", async () => {
    api = await startTestApi();
    const response = await api.app.inject({
      method: "POST",
      url: "/api/v1/workflows",
      payload: { destination: "Goa" },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("VALIDATION_ERROR");
  });

  it("lists the seeded MoveGo provider and can register another provider record", async () => {
    api = await startTestApi();
    const listed = await api.app.inject({ method: "GET", url: "/api/v1/providers" });
    expect(listed.json().map((provider: { id: string }) => provider.id)).toEqual(
      expect.arrayContaining(["movego", "skyroute", "coaststay"]),
    );
    expect(listed.json().find((provider: { id: string }) => provider.id === "movego")?.origin).toBe(
      "http://127.0.0.1:8081",
    );

    const created = await api.app.inject({
      method: "POST",
      url: "/api/v1/providers",
      payload: {
        id: "demo-provider",
        name: "Demo Provider",
        origin: "http://127.0.0.1:8099",
        manifestUrl: "http://127.0.0.1:8099/agent-manifest.json",
        networkUrl: "http://127.0.0.1:8099/demo",
        capabilities: ["get_provider_state"],
      },
    });
    expect(created.statusCode).toBe(201);
    const fetched = await api.app.inject({ method: "GET", url: "/api/v1/providers/demo-provider" });
    expect(fetched.json().origin).toBe("http://127.0.0.1:8099");
  });

  it("registers SkyRoute and CoastStay with independent origins and capabilities", async () => {
    api = await startTestApi();
    const skyroute = await api.app.inject({ method: "GET", url: "/api/v1/providers/skyroute" });
    const coaststay = await api.app.inject({ method: "GET", url: "/api/v1/providers/coaststay" });
    expect(skyroute.statusCode).toBe(200);
    expect(coaststay.statusCode).toBe(200);
    expect(skyroute.json()).toMatchObject({
      id: "skyroute",
      origin: "http://127.0.0.1:8082",
      manifestUrl: "http://127.0.0.1:8082/agent-manifest.json",
      networkUrl: "http://127.0.0.1:8082/skyroute_flights",
    });
    expect(coaststay.json()).toMatchObject({
      id: "coaststay",
      origin: "http://127.0.0.1:8083",
      manifestUrl: "http://127.0.0.1:8083/agent-manifest.json",
      networkUrl: "http://127.0.0.1:8083/coaststay_hotels",
    });
    expect(skyroute.json().capabilities).toEqual(
      expect.arrayContaining(["quote_service", "create_booking", "get_operation_status", "cancel_booking", "book_flight"]),
    );
    expect(coaststay.json().capabilities).toEqual(
      expect.arrayContaining(["quote_service", "create_booking", "get_operation_status", "cancel_booking", "book_stay"]),
    );
  });

  it("creates and retrieves an operation", async () => {
    api = await startTestApi();
    const workflow = (
      await api.app.inject({ method: "POST", url: "/api/v1/workflows", payload: sampleWorkflow })
    ).json();
    const created = await api.app.inject({
      method: "POST",
      url: `/api/v1/workflows/${workflow.id}/operations`,
      payload: sampleOperation,
    });
    expect(created.statusCode).toBe(201);
    const operation = created.json();
    expect(operation.status).toBe("PROPOSED");
    expect(operation.idempotencyKey).toBe(sampleOperation.idempotencyKey);

    const fetched = await api.app.inject({ method: "GET", url: `/api/v1/operations/${operation.id}` });
    expect(fetched.json().id).toBe(operation.id);

    const listed = await api.app.inject({
      method: "GET",
      url: `/api/v1/workflows/${workflow.id}/operations`,
    });
    expect(listed.json()).toHaveLength(1);
  });

  it("returns health", async () => {
    api = await startTestApi();
    const response = await api.app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe("ok");
  });
});
