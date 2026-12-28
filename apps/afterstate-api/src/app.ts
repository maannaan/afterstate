import { randomUUID, timingSafeEqual } from "node:crypto";
import cors from "@fastify/cors";
import Fastify, { type FastifyInstance } from "fastify";
import type Database from "better-sqlite3";
import { ZodError } from "zod";
import type { ApiConfig } from "./config.js";
import { AppError } from "./errors.js";
import {
  acceptCommitmentSchema,
  createCommitmentSchema,
  createOperationSchema,
  createProviderSchema,
  createWorkflowSchema,
  idParamSchema,
  providerKeyParamSchema,
  registerProviderKeySchema,
  submitEvidenceSchema,
  transitionOperationSchema,
  updateProviderKeyStatusSchema,
  decideProposalSchema,
  demoFaultSchema,
  executeProposalSchema,
  expireStaleSchema,
  outcomeSchema,
  reconcileSchema,
} from "./schemas.js";
import { HttpProviderClient, type ProviderClient } from "./services/provider-client.js";
import { RecoveryService } from "./services/recovery.js";
import { AfterstateStore } from "./services/store.js";
import { WORKFLOW_TOKEN_HEADER, WorkflowAccess } from "./services/workflow-access.js";

export type AppContext = {
  config: ApiConfig;
  sqlite: Database.Database;
  store: AfterstateStore;
  providerClient?: ProviderClient;
};

export async function buildApp(context: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: 128 * 1024,
    genReqId: () => randomUUID(),
    logger: {
      level: context.config.logLevel,
    },
  });

  await app.register(cors, {
    origin: context.config.corsOrigins,
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("x-request-id", request.id);
    reply.header("cache-control", "no-store");
    reply.header("x-content-type-options", "nosniff");
    return payload;
  });

  const access = new WorkflowAccess(context.sqlite);
  if (context.config.workflowAuth) {
    app.addHook("preHandler", async (request) => {
      const match = /^\/api\/v1\/(workflows|operations|commitments|recovery-proposals)\/:id(\/|$)/.exec(request.routeOptions.url ?? "");
      if (!match || request.method === "OPTIONS") return;
      const id = String((request.params as { id?: string }).id ?? "");
      access.require(access.workflowFor(match[1]!, id), request.headers[WORKFLOW_TOKEN_HEADER]);
    });
  }

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      request.log.warn({ err: error }, "request validation failed");
      return reply.status(400).send({
        error: "VALIDATION_ERROR",
        message: "The request did not match the API schema.",
        details: error.flatten(),
      });
    }
    if (error instanceof AppError) {
      request.log.warn({ err: error, code: error.code }, error.message);
      return reply.status(error.statusCode).send({
        error: error.code,
        message: error.message,
        details: error.details,
      });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({ error: "BAD_REQUEST", message: "The request could not be read." });
    }
    request.log.error({ err: error }, "unhandled error");
    return reply.status(500).send({
      error: "INTERNAL_ERROR",
      message: "The API could not complete the request.",
    });
  });

  app.get("/health", async () => {
    context.sqlite.prepare("SELECT 1").get();
    return {
      status: "ok",
      service: "afterstate-api",
      db: "sqlite",
    };
  });

  app.post("/api/v1/workflows", async (request, reply) => {
    const body = createWorkflowSchema.parse(request.body);
    if (!context.config.workflowAuth) return reply.status(201).send(context.store.createWorkflow(body));
    const created = context.sqlite.transaction(() => {
      const workflow = context.store.createWorkflow(body);
      return { ...workflow, accessToken: access.issue(workflow.id) };
    }).immediate();
    return reply.status(201).send(created);
  });

  app.get("/api/v1/workflows", async (request) => {
    const workflows = context.store.listWorkflows();
    if (!context.config.workflowAuth) return workflows;
    const token = request.headers[WORKFLOW_TOKEN_HEADER];
    return workflows.filter((workflow) => access.allows(workflow.id, token));
  });

  app.get("/api/v1/workflows/:id", async (request) => {
    const params = idParamSchema.parse(request.params);
    return context.store.requireWorkflow(params.id);
  });

  app.get("/api/v1/workflows/:id/events", async (request) => {
    const params = idParamSchema.parse(request.params);
    return context.store.listWorkflowEvents(params.id);
  });

  app.get("/api/v1/providers", async () => context.store.listProviders());

  app.get("/api/v1/providers/:id", async (request) => {
    const params = idParamSchema.parse(request.params);
    return context.store.requireProvider(params.id);
  });

  app.post("/api/v1/providers", async (request, reply) => {
    if (context.config.workflowAuth) requireAdmin(request.headers.authorization);
    const body = createProviderSchema.parse(request.body);
    const provider = context.store.createProvider(body);
    return reply.status(201).send(provider);
  });

  app.post("/api/v1/workflows/:id/operations", async (request, reply) => {
    const params = idParamSchema.parse(request.params);
    const body = createOperationSchema.parse(request.body);
    const result = context.store.createOperation({
      workflowId: params.id,
      ...body,
    });
    return reply.status(result.duplicate ? 200 : 201).send({
      ...result.operation,
      duplicate: result.duplicate,
    });
  });

  app.get("/api/v1/operations/:id", async (request) => {
    const params = idParamSchema.parse(request.params);
    return context.store.requireOperation(params.id);
  });

  app.get("/api/v1/workflows/:id/operations", async (request) => {
    const params = idParamSchema.parse(request.params);
    return context.store.listWorkflowOperations(params.id);
  });

  app.post("/api/v1/operations/:id/transitions", async (request) => {
    const params = idParamSchema.parse(request.params);
    const body = transitionOperationSchema.parse(request.body);
    return context.store.transitionOperation({
      operationId: params.id,
      ...body,
    });
  });

  app.post("/api/v1/workflows/:id/commitments", async (request, reply) => {
    const params = idParamSchema.parse(request.params);
    const body = createCommitmentSchema.parse(request.body);
    const commitment = context.store.commitments.create({ workflowId: params.id, ...body });
    return reply.status(201).send(commitment);
  });

  app.get("/api/v1/commitments/:id", async (request) => {
    const params = idParamSchema.parse(request.params);
    return context.store.commitments.require(params.id);
  });

  app.post("/api/v1/commitments/:id/accept", async (request, reply) => {
    const params = idParamSchema.parse(request.params);
    const body = acceptCommitmentSchema.parse(request.body);
    const result = context.store.commitments.accept(params.id, body);
    return reply.status(200).send({ ...result.commitment, duplicate: result.duplicate });
  });

  app.post(
    "/api/v1/operations/:id/evidence",
    { bodyLimit: 64 * 1024 },
    async (request, reply) => {
      const params = idParamSchema.parse(request.params);
      const body = submitEvidenceSchema.parse(request.body);
      const result = context.store.evidence.submit(params.id, body);
      const invalid = result.evidence.verificationStatus === "INVALID";
      const status = invalid ? 422 : result.duplicate ? 200 : 201;
      return reply.status(status).send({
        ...(invalid
          ? { error: "RECEIPT_REJECTED", message: "The receipt was recorded as INVALID evidence and confirms nothing." }
          : {}),
        duplicate: result.duplicate,
        signatureValid: result.signatureValid,
        evidence: result.evidence,
      });
    },
  );

  app.get("/api/v1/operations/:id/evidence", async (request) => {
    const params = idParamSchema.parse(request.params);
    return context.store.evidence.listByOperation(params.id);
  });

  app.get("/api/v1/workflows/:id/evidence", async (request) => {
    const params = idParamSchema.parse(request.params);
    return context.store.listWorkflowEvidence(params.id);
  });

  app.get("/api/v1/providers/:id/keys", async (request) => {
    const params = idParamSchema.parse(request.params);
    return {
      providerId: params.id,
      algorithm: "Ed25519",
      keys: context.store.providerKeys.list(params.id),
    };
  });

  const requireAdmin = (header: string | string[] | undefined) => {
    const expected = context.config.adminToken;
    if (!expected) throw new AppError(403, "KEY_ADMIN_DISABLED", "Key administration is disabled on this server.");
    const given = Buffer.from(typeof header === "string" ? header : "");
    const wanted = Buffer.from(`Bearer ${expected}`);
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
      throw new AppError(401, "UNAUTHORIZED", "Key administration requires the admin token.");
    }
  };

  app.post("/api/v1/providers/:id/keys", async (request, reply) => {
    requireAdmin(request.headers.authorization);
    const params = idParamSchema.parse(request.params);
    const body = registerProviderKeySchema.parse(request.body);
    const result = context.store.providerKeys.register({ providerId: params.id, ...body });
    return reply.status(result.duplicate ? 200 : 201).send({ ...result.key, duplicate: result.duplicate });
  });

  app.post("/api/v1/providers/:id/keys/:keyId/status", async (request) => {
    requireAdmin(request.headers.authorization);
    const params = providerKeyParamSchema.parse(request.params);
    const body = updateProviderKeyStatusSchema.parse(request.body);
    return context.store.providerKeys.updateStatus(params.id, params.keyId, body);
  });

  const recovery = new RecoveryService(
    context.sqlite,
    context.store,
    context.providerClient ?? new HttpProviderClient(context.config.providerEndpoints),
  );

  app.post("/api/v1/operations/:id/outcome", { bodyLimit: 64 * 1024 }, async (request) => {
    const params = idParamSchema.parse(request.params);
    return recovery.recordOutcome(params.id, outcomeSchema.parse(request.body));
  });

  app.post("/api/v1/operations/:id/reconcile", async (request) => {
    const params = idParamSchema.parse(request.params);
    const body = reconcileSchema.parse(request.body);
    return recovery.reconcile(params.id, body.expectedVersion);
  });

  app.post("/api/v1/operations/:id/recovery-proposals", async (request) => {
    const params = idParamSchema.parse(request.params);
    return recovery.generateProposals(params.id);
  });

  app.get("/api/v1/operations/:id/recovery-proposals", async (request) => {
    const params = idParamSchema.parse(request.params);
    return recovery.listProposals(params.id);
  });

  app.post("/api/v1/recovery-proposals/:id/approve", async (request) => {
    const params = idParamSchema.parse(request.params);
    return recovery.decideProposal(params.id, "APPROVED", decideProposalSchema.parse(request.body));
  });

  app.post("/api/v1/recovery-proposals/:id/reject", async (request) => {
    const params = idParamSchema.parse(request.params);
    return recovery.decideProposal(params.id, "REJECTED", decideProposalSchema.parse(request.body));
  });

  app.post("/api/v1/recovery-proposals/:id/execute", async (request, reply) => {
    const params = idParamSchema.parse(request.params);
    const result = await recovery.executeProposal(params.id, executeProposalSchema.parse(request.body));
    return reply.status(201).send(result);
  });

  app.post("/api/v1/workflows/:id/expire-stale", async (request) => {
    const params = idParamSchema.parse(request.params);
    const body = expireStaleSchema.parse(request.body);
    return recovery.expireStale(params.id, body.olderThanMs);
  });

  app.get("/api/v1/demo", async () => ({ faults: context.config.demoFaults }));

  if (context.config.demoFaults) {
    app.post("/api/v1/demo/providers/:id/faults", async (request) => {
      const params = idParamSchema.parse(request.params);
      const body = demoFaultSchema.parse(request.body);
      const endpoints = context.config.providerEndpoints;
      const base = Object.hasOwn(endpoints, params.id) ? endpoints[params.id] : undefined;
      if (!base) throw new AppError(404, "NOT_FOUND", `No demo endpoint for ${params.id}.`);
      const response = await fetch(`${base}/v1/demo/faults`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(4000),
      }).catch(() => null);
      if (!response?.ok) throw new AppError(503, "DEMO_FAULTS_UNAVAILABLE", "The provider's demo faults are unavailable.");
      return response.json();
    });
  }

  app.get("/api/v1/workflows/:id/recovery", async (request) => {
    const params = idParamSchema.parse(request.params);
    return recovery.summary(params.id);
  });

  if (context.config.staleAfterMs > 0) {
    const sweep = setInterval(() => {
      try {
        recovery.expireAllStale(context.config.staleAfterMs);
      } catch (error) {
        app.log.error({ err: error }, "stale operation sweep failed");
      }
    }, Math.min(30000, context.config.staleAfterMs));
    sweep.unref();
    app.addHook("onClose", async () => clearInterval(sweep));
  }

  return app;
}
