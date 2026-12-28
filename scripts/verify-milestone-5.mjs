/**
 * Milestone 5 browser verification.
 *
 * Drives commitment-bound bookings through the official runtime and the real
 * provider windows, then reconciles them through the AFTERSTATE API.
 * Model turns are scripted through LlmClient.chat.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findChrome } from "./chrome-path.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reportDir = process.env.AFTERSTATE_REPORT_DIR || path.join(root, "docs/verification/milestone-5");
const chromePath = findChrome();
const debugPort = 9335;
const dummyKey = "sk-afterstate-verify-secret-key";
const privateMarker = "AFTERSTATE_PRIVATE_CONTEXT_MARKER";
const consoleUrl = "http://localhost:8080/";

const PROVIDERS = [
  {
    id: "skyroute",
    name: "SkyRoute Flights",
    origin: "http://127.0.0.1:8082",
    host: "127.0.0.1:8082",
    url: "http://127.0.0.1:8082/",
    network: "skyroute_flights",
    storageKey: "skyroute.simulated.bookings.v1",
    quoteAmount: "950000",
    quoteText: "9500",
    quoteArgs: { serviceId: "FL-102", travelDate: "2027-01-20", passengerCount: 2 },
    bookAction: "website_book_flight",
    bookName: "book_flight",
    pageQuoteFields: { serviceId: "FL-102", travelDate: "2027-01-20", passengerCount: "2" },
    pageBookFields: {
      serviceId: "FL-102",
      travelDate: "2027-01-20",
      passengerCount: "2",
      idempotencyKey: "as_op_sky_page_v1",
      travellerName: "Verify Traveller",
    },
    conflictFields: {
      serviceId: "FL-218",
      travelDate: "2027-01-21",
      passengerCount: "3",
      idempotencyKey: "as_op_sky_page_v1",
      travellerName: "Verify Traveller",
    },
    originalServiceId: "FL-102",
  },
  {
    id: "coaststay",
    name: "CoastStay Hotels",
    origin: "http://127.0.0.1:8083",
    host: "127.0.0.1:8083",
    url: "http://127.0.0.1:8083/",
    network: "coaststay_hotels",
    storageKey: "coaststay.simulated.bookings.v1",
    quoteAmount: "1500000",
    quoteText: "15000",
    quoteArgs: { serviceId: "HT-205", checkInDate: "2027-01-20", nights: 3, guestCount: 2 },
    bookAction: "website_book_stay",
    bookName: "book_stay",
    pageQuoteFields: { serviceId: "HT-205", checkInDate: "2027-01-20", nights: "3", guestCount: "2" },
    pageBookFields: {
      serviceId: "HT-205",
      checkInDate: "2027-01-20",
      nights: "3",
      guestCount: "2",
      idempotencyKey: "as_op_coast_page_v1",
      travellerName: "Verify Guest",
    },
    conflictFields: {
      serviceId: "HT-318",
      checkInDate: "2027-01-21",
      nights: "2",
      guestCount: "3",
      idempotencyKey: "as_op_coast_page_v1",
      travellerName: "Verify Guest",
    },
    originalServiceId: "HT-205",
  },
  {
    id: "movego",
    name: "MoveGo Transport",
    origin: "http://127.0.0.1:8081",
    host: "127.0.0.1:8081",
    url: "http://127.0.0.1:8081/",
    network: "movego_transport",
    storageKey: "movego.simulated.bookings.v1",
    quoteAmount: "120000",
    quoteText: "1200",
    quoteArgs: { serviceId: "TR-309", pickupDate: "2027-01-20", passengerCount: 2 },
    bookAction: "website_book_transfer",
    bookName: "book_transfer",
    pageQuoteFields: { serviceId: "TR-309", pickupDate: "2027-01-20", passengerCount: "2" },
    pageBookFields: {
      serviceId: "TR-309",
      pickupDate: "2027-01-20",
      passengerCount: "2",
      idempotencyKey: "as_op_move_page_v1",
      travellerName: "Verify Traveller",
    },
    conflictFields: {
      serviceId: "TR-410",
      pickupDate: "2027-01-21",
      passengerCount: "3",
      idempotencyKey: "as_op_move_page_v1",
      travellerName: "Verify Traveller",
    },
    originalServiceId: "TR-309",
  },
];

class CdpClient {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
  }

  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const waiter = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) {
          waiter.reject(new Error(`${waiter.method}: ${JSON.stringify(message.error)}`));
        } else {
          waiter.resolve(message.result);
        }
        return;
      }
      for (const listener of this.listeners) {
        listener(message);
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) {
      payload.sessionId = sessionId;
    }
    this.ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
    });
  }

  close() {
    this.ws?.close();
  }
}

class PageSession {
  constructor(browser, sessionId, targetId) {
    this.browser = browser;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.requests = [];
    this.errors = [];
    this.browser.listeners.push((message) => this.onEvent(message));
  }

  onEvent(message) {
    if (message.sessionId !== this.sessionId) {
      return;
    }
    if (message.method === "Network.requestWillBeSent") {
      const request = message.params.request;
      this.requests.push({
        url: request.url,
        method: request.method,
        headers: request.headers,
        postData: request.postData || "",
        timestamp: message.params.timestamp,
      });
    }
    if (message.method === "Runtime.exceptionThrown") {
      this.errors.push(message.params.exceptionDetails?.text || "exception");
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      const text = (message.params.args || []).map((arg) => arg.value || arg.description || "").join(" ");
      this.errors.push(text);
    }
  }

  send(method, params = {}) {
    return this.browser.send(method, params, this.sessionId);
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text;
      throw new Error(detail);
    }
    return result.result?.value;
  }

  async waitFor(expression, timeoutMs = 15000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const value = await this.evaluate(expression);
      if (value) {
        return value;
      }
      await sleep(150);
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForJson(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return await response.json();
      }
    } catch {
      // Chrome is still starting.
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function attachToTarget(browser, targetId) {
  const attached = await browser.send("Target.attachToTarget", { targetId, flatten: true });
  const page = new PageSession(browser, attached.sessionId, targetId);
  await page.send("Runtime.enable");
  await page.send("Network.enable");
  await page.send("Page.enable");
  return page;
}

async function openPage(browser, url) {
  const created = await browser.send("Target.createTarget", { url });
  const page = await attachToTarget(browser, created.targetId);
  await page.waitFor(`document.readyState === 'complete' && location.href.startsWith(${JSON.stringify(url.replace(/\/$/, ""))})`);
  return page;
}

async function waitForEngine(page) {
  await page.waitFor(`
    (async () => {
      if (!location.origin.startsWith('http')) return false;
      const mod = await import('/site.js');
      return Boolean(mod.AssistantMount.engine);
    })()
  `, 20000);
}

function scriptedModel(provider) {
  return `
(async () => {
  const { LlmClient } = await import('/runtime/llm.js');
  const { AssistantMount } = await import('/site.js');
  window.__verify = window.__verify || {
    scenario: 'quote',
    partnerTool: ${JSON.stringify(provider.network)},
    partnerRequest: 'Quote the demo service.',
    quoteArgs: ${JSON.stringify(provider.quoteArgs)},
    bookAction: ${JSON.stringify(provider.bookAction)},
    bookName: ${JSON.stringify(provider.bookName)},
    calls: [],
  };
  AssistantMount.engine.byokKey = ${JSON.stringify(dummyKey)};
  AssistantMount.engine.slyData = { visitor_note: ${JSON.stringify(privateMarker)} };
  if (AssistantMount.engine.top?.llm) {
    AssistantMount.engine.top.llm.apiKey = ${JSON.stringify(dummyKey)};
  }
  LlmClient.prototype.chat = async function chat(request) {
    const tools = (request.tools || []).map((tool) => tool.function.name);
    const toolMessages = (request.messages || []).filter((message) => message.role === 'tool');
    const called = new Set(toolMessages.map((message) => message.name).filter(Boolean));
    window.__verify.calls.push({
      origin: request.origin || '',
      tools,
      called: [...called],
      apiKeyOnClient: this.apiKey || '',
      messages: request.messages || [],
    });
    const call = (name, args) => ({
      content: '',
      toolCalls: [{
        id: 'verify-' + window.__verify.calls.length,
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      }],
      finishReason: 'tool_calls',
    });
    const text = (content) => ({ content, toolCalls: [], finishReason: 'stop' });
    if (tools.includes(window.__verify.partnerTool) && !called.has(window.__verify.partnerTool)) {
      return call(window.__verify.partnerTool, { request: window.__verify.partnerRequest });
    }
    if ((window.__verify.scenario === 'quote' || window.__verify.scenario === 'book') && tools.includes('website_quote_service') && !called.has('website_quote_service')) {
      return call('website_quote_service', window.__verify.quoteArgs);
    }
    if (window.__verify.scenario === 'book' && tools.includes(window.__verify.bookAction) && !called.has(window.__verify.bookAction)) {
      return call(window.__verify.bookAction, {
        ...window.__verify.quoteArgs,
        idempotencyKey: window.__verify.idempotencyKey || 'as_op_peer_book_v1',
        ...(window.__verify.commitment || {}),
      });
    }
    if (window.__verify.scenario === 'create' && tools.includes('website_create_booking') && !called.has('website_create_booking')) {
      return call('website_create_booking', {
        ...window.__verify.quoteArgs,
        idempotencyKey: window.__verify.idempotencyKey || 'as_op_page_confirm_v1',
        travellerName: 'Verify Traveller',
      });
    }
    const last = toolMessages.at(-1);
    return text(last ? String(last.content) : 'Verification turn finished.');
  };
  return true;
})()
`;
}

async function installScriptedModel(page, provider, scenario, extra = {}) {
  await page.evaluate(scriptedModel(provider));
  await page.evaluate(`
    window.__verify.scenario = ${JSON.stringify(scenario)};
    window.__verify.partnerRequest = ${JSON.stringify(extra.partnerRequest || "Quote the demo service.")};
    window.__verify.idempotencyKey = ${JSON.stringify(extra.idempotencyKey || "")};
    window.__verify.commitment = ${JSON.stringify(extra.commitment || null)};
    window.__verify.calls = [];
    true;
  `);
}

async function startTurn(page, text) {
  await page.evaluate(`
    window.__verify.turn = (async () => {
      const { AssistantMount } = await import('/site.js');
      try {
        const result = await AssistantMount.engine.runTurn(${JSON.stringify(text)});
        return { ok: true, text: result.text, trace: AssistantMount.engine.trace.events };
      } catch (error) {
        return { ok: false, error: String(error && error.message || error), trace: AssistantMount.engine.trace.events };
      }
    })();
    true;
  `);
}

async function finishTurn(page, timeoutMs = 45000) {
  return page.waitFor(`window.__verify.turn`, 1000).then(async () => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const done = await page.evaluate(`
        Promise.race([
          window.__verify.turn,
          new Promise((resolve) => setTimeout(() => resolve(null), 200)),
        ])
      `);
      if (done) {
        return done;
      }
    }
    throw new Error("Timed out waiting for the scripted turn.");
  });
}

function providerRequests(page, provider) {
  return page.requests.filter((request) => request.url.includes(provider.host));
}

function leakedSecrets(requests) {
  const haystack = JSON.stringify(requests);
  return {
    dummyKey: haystack.includes(dummyKey),
    privateMarker: haystack.includes(privateMarker),
  };
}

async function clickConsent(page, decision) {
  await page.waitFor(`Boolean(document.querySelector('.ns-consent button[data-d="${decision}"]'))`);
  const card = await page.evaluate(`
    (() => {
      const card = document.querySelector('.ns-consent');
      return {
        title: card?.querySelector('.ns-consent-title')?.textContent || '',
        origin: card?.querySelector('.ns-consent-sub')?.textContent || '',
        request: card?.querySelector('.ns-consent-req')?.textContent || '',
      };
    })()
  `);
  await page.evaluate(`document.querySelector('.ns-consent button[data-d="${decision}"]').click()`);
  return card;
}

async function clearBookings(browser, provider) {
  const page = await openPage(browser, provider.url);
  await page.evaluate(`localStorage.removeItem(${JSON.stringify(provider.storageKey)}); true;`);
  await browser.send("Target.closeTarget", { targetId: page.targetId });
}

async function readBookings(browser, provider) {
  const page = await openPage(browser, provider.url);
  const stored = await page.evaluate(`
    JSON.parse(localStorage.getItem(${JSON.stringify(provider.storageKey)}) || '{"bookings":[],"byKey":{}}')
  `);
  await browser.send("Target.closeTarget", { targetId: page.targetId });
  return stored;
}

async function waitForPopup(browser, provider, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const targets = await browser.send("Target.getTargets");
    const chosen = targets.targetInfos.find((info) => info.type === "page" && info.url.includes(provider.host) && info.url !== provider.url);
    if (chosen && chosen.url && chosen.url !== "about:blank") {
      return attachToTarget(browser, chosen.targetId);
    }
    await sleep(200);
  }
  const targets = await browser.send("Target.getTargets");
  throw new Error(`${provider.name} booking window did not open. Targets: ${JSON.stringify(targets.targetInfos)}`);
}

const API = "http://127.0.0.1:8090/api/v1";
const SIGNERS = { movego: "http://127.0.0.1:9081", skyroute: "http://127.0.0.1:9082", coaststay: "http://127.0.0.1:9083" };

let workflowToken = "";

async function api(method, route, body) {
  const response = await fetch(`${API}${route}`, {
    method,
    headers: { "X-Afterstate-Workflow-Token": workflowToken, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${JSON.stringify(json)}`);
  return json;
}

async function fault(providerId, name) {
  const response = await fetch(`${SIGNERS[providerId]}/v1/demo/faults`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fault: name }),
  });
  if (!response.ok) throw new Error(`Could not set fault ${name}`);
}

async function newWorkflow() {
  const workflow = await api("POST", "/workflows", {
    userId: "verify-m5",
    workflowType: "GOA_TRIP",
    destination: "Goa",
    startDate: "2027-01-20",
    endDate: "2027-01-23",
    currency: "INR",
    budgetMinor: 3500000,
  });
  workflowToken = workflow.accessToken;
  return workflow;
}

async function prepare(workflow, provider) {
  const amountMinor = Number(provider.quoteAmount);
  const terms = { ...provider.quoteArgs, providerId: provider.id, operationType: "create_booking", amountMinor, currency: "INR" };
  const created = await api("POST", `/workflows/${workflow.id}/commitments`, {
    providerId: provider.id,
    operationType: "create_booking",
    terms,
    currency: "INR",
    amountMinor,
  });
  const commitment = await api("POST", `/commitments/${created.id}/accept`, { expectedVersion: 1, termsHash: created.termsHash });
  let operation = await api("POST", `/workflows/${workflow.id}/operations`, {
    providerId: provider.id,
    operationType: "create_booking",
    idempotencyKey: `as_m5_${randomUUID()}`,
    commitmentId: commitment.id,
    request: provider.quoteArgs,
  });
  for (const to of ["AUTHORIZED", "EXECUTING"]) {
    operation = await api("POST", `/operations/${operation.id}/transitions`, { to, expectedVersion: operation.version });
  }
  return { commitment, operation };
}

function findToolResult(calls, action) {
  for (const call of calls) {
    for (const message of call.messages) {
      if (message.role !== "tool" || message.name !== action) continue;
      try {
        const parsed = JSON.parse(String(message.content));
        return parsed.result ?? parsed;
      } catch {
        // Keep looking.
      }
    }
  }
  return null;
}

async function bookThroughRuntime(browser, consolePage, provider, { commitment, operation }, cancel = false) {
  await consolePage.send("Page.navigate", { url: consoleUrl });
  await sleep(300);
  await consolePage.waitFor("document.readyState === 'complete'");
  await waitForEngine(consolePage);
  await installScriptedModel(consolePage, provider, "book", {
    partnerRequest: "Book the demo service.",
    idempotencyKey: operation.idempotencyKey,
    commitment: {
      workflowId: operation.workflowId,
      commitmentId: commitment.id,
      operationId: operation.id,
      termsHash: commitment.termsHash,
    },
  });
  await startTurn(consolePage, `Ask ${provider.name} to book the demo service.`);
  await clickConsent(consolePage, "allow");
  await consolePage.waitFor(`Boolean(document.querySelector('.ns-action-window button[data-d="open"]'))`, 20000);
  await consolePage.evaluate(`document.querySelector('.ns-action-window button[data-d="open"]').click()`);
  const popup = await waitForPopup(browser, provider);
  if (cancel) {
    await popup.waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent === 'Cancel simulated booking')`);
  } else {
    await popup.waitFor(`Boolean(document.querySelector('input[name="travellerName"]'))`);
  }
  const popupOrigin = await popup.evaluate("location.origin");
  await popup.evaluate(cancel
    ? `[...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel simulated booking').click(); true;`
    : `
    document.querySelector('input[name="travellerName"]').value = 'Verify Traveller';
    document.querySelector('form').requestSubmit();
    true;
  `);
  const turn = await finishTurn(consolePage, 30000);
  const calls = await consolePage.evaluate("window.__verify.calls");
  return { popupOrigin, turn, result: findToolResult(calls, provider.bookAction) };
}

function outcomeFor(result) {
  if (result?.outcome === "RESPONSE") return { outcome: "RESPONSE", receipt: result.signedReceipt };
  if (result?.outcome === "REJECTED") return { outcome: "REJECTED", statusAttestation: result.statusAttestation };
  if (result?.outcome === "REFUSED") return { outcome: "REFUSED", reason: String(result.reason).slice(0, 300) };
  return { outcome: "TRANSPORT_ERROR", reason: String(result?.reason || "No provider result.").slice(0, 300) };
}

async function run() {
  await mkdir(reportDir, { recursive: true });
  const profile = await mkdtemp(path.join(os.tmpdir(), "afterstate-m5-verify-"));
  const chrome = spawn(chromePath, [
    "--headless=new",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    "--disable-popup-blocking",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "about:blank",
  ], { stdio: "ignore" });
  const results = { mode: "scripted-browser", liveModel: false, checks: [] };
  const record = (name, ok, detail) => results.checks.push({ name, ok: Boolean(ok), detail });
  let browser;
  try {
    const version = await waitForJson(`http://127.0.0.1:${debugPort}/json/version`);
    browser = new CdpClient(version.webSocketDebuggerUrl);
    await browser.connect();
    await browser.send("Target.setDiscoverTargets", { discover: true });
    const consolePage = await openPage(browser, consoleUrl);
    await waitForEngine(consolePage);

    for (const provider of PROVIDERS) {
      await fault(provider.id, "CLEAR");
      const workflow = await newWorkflow();
      const prepared = await prepare(workflow, provider);
      const booked = await bookThroughRuntime(browser, consolePage, provider, prepared);
      const outcome = await api("POST", `/operations/${prepared.operation.id}/outcome`, {
        expectedVersion: prepared.operation.version,
        ...outcomeFor(booked.result),
      });
      record(`${provider.id}-signed-booking-through-runtime`,
        booked.popupOrigin === provider.origin && outcome.operation.status === "SUCCEEDED" && outcome.evidence[0]?.verificationStatus === "VERIFIED",
        { status: outcome.operation.status, reference: outcome.operation.providerOperationId, turn: outcome.operation.status === "SUCCEEDED" ? undefined : booked.turn.text || booked.turn.error },
      );
      if (provider.id === "skyroute" && outcome.operation.status === "SUCCEEDED") {
        const [proposal] = await api("POST", `/operations/${outcome.operation.id}/recovery-proposals`);
        const approved = await api("POST", `/recovery-proposals/${proposal.id}/approve`, {
          userId: "verify-m5",
          proposalHash: proposal.proposalHash,
          expectedVersion: proposal.version,
        });
        const executed = await api("POST", `/recovery-proposals/${proposal.id}/execute`, {
          proposalHash: approved.proposalHash,
          expectedVersion: approved.version,
        });
        const executing = await api("POST", `/operations/${executed.operation.id}/transitions`, {
          to: "EXECUTING",
          expectedVersion: executed.operation.version,
        });
        const cancelProvider = {
          ...provider,
          bookAction: "website_cancel_flight",
          bookName: "cancel_flight",
          quoteArgs: { providerOperationId: outcome.operation.providerOperationId },
        };
        const cancelled = await bookThroughRuntime(browser, consolePage, cancelProvider, { commitment: executed.commitment, operation: executing }, true);
        const done = await api("POST", `/operations/${executing.id}/outcome`, {
          expectedVersion: executing.version,
          ...outcomeFor(cancelled.result),
        });
        record("skyroute-approved-cancellation-through-runtime", done.operation.status === "SUCCEEDED", {
          status: done.operation.status,
          turn: done.operation.status === "SUCCEEDED" ? undefined : cancelled.turn.text || cancelled.turn.error,
        });
      }
    }

    const movego = PROVIDERS.find((provider) => provider.id === "movego");
    const workflow = await newWorkflow();
    const prepared = await prepare(workflow, movego);
    await fault("movego", "DROP_RESPONSE");
    const dropped = await bookThroughRuntime(browser, consolePage, movego, prepared);
    const unknown = await api("POST", `/operations/${prepared.operation.id}/outcome`, {
      expectedVersion: prepared.operation.version,
      ...outcomeFor(dropped.result),
    });
    record("dropped-response-is-unknown", dropped.result?.outcome === "UNKNOWN" && unknown.operation.status === "UNKNOWN", {
      provider: dropped.result,
      status: unknown.operation.status,
    });
    const reconciled = await api("POST", `/operations/${unknown.operation.id}/reconcile`, { expectedVersion: unknown.operation.version });
    record("reconciled-to-confirmed", reconciled.operation.status === "SUCCEEDED" && reconciled.decision.decision === "CONFIRM", {
      status: reconciled.operation.status,
      decision: reconciled.decision,
    });
    const operations = await api("GET", `/workflows/${workflow.id}/operations`);
    const receipts = (await api("GET", `/operations/${unknown.operation.id}/evidence`)).filter((item) => item.evidenceType === "PROVIDER_RECEIPT");
    record("exactly-one-booking", operations.length === 1 && receipts.length === 1, { operations: operations.length, receipts: receipts.length });

    const rejectedWorkflow = await newWorkflow();
    const rejectedPrepared = await prepare(rejectedWorkflow, movego);
    await fault("movego", "REJECT_NEXT");
    const rejected = await bookThroughRuntime(browser, consolePage, movego, rejectedPrepared);
    const failed = await api("POST", `/operations/${rejectedPrepared.operation.id}/outcome`, {
      expectedVersion: rejectedPrepared.operation.version,
      ...outcomeFor(rejected.result),
    });
    const proposals = await api("POST", `/operations/${failed.operation.id}/recovery-proposals`);
    record("rejection-fails-and-proposes-replacement", failed.operation.status === "FAILED" && proposals[0]?.type === "REPLACE", {
      status: failed.operation.status,
      proposals: proposals.map((item) => ({ type: item.type, cost: item.estimatedCostMinor })),
    });
    const errors = consolePage.errors.filter((text) => !/favicon|Download the React DevTools/i.test(text));
    record("no-critical-browser-errors", errors.length === 0, errors);
  } catch (error) {
    results.error = String(error && error.stack || error);
  } finally {
    for (const id of Object.keys(SIGNERS)) await fault(id, "CLEAR").catch(() => {});
    browser?.close();
    chrome.kill("SIGTERM");
  }
  results.passed = !results.error && results.checks.every((check) => check.ok);
  await writeFile(path.join(reportDir, "browser-tests.json"), JSON.stringify(results, null, 2));
  const lines = [
    "AFTERSTATE Milestone 5 browser verification (scripted model, official runtime)",
    ...results.checks.map((check) => `${check.ok ? "PASS" : "FAIL"}  ${check.name}\n        ${JSON.stringify(check.detail)}`),
    results.error ? `ERROR  ${results.error}` : "",
    `Result: ${results.passed ? "PASS" : "FAIL"} (${results.checks.filter((check) => check.ok).length}/${results.checks.length})`,
  ];
  await writeFile(path.join(reportDir, "browser-tests.txt"), lines.join("\n") + "\n");
  process.stdout.write(lines.join("\n") + "\n");
  process.exit(results.passed ? 0 : 1);
}

await run();
