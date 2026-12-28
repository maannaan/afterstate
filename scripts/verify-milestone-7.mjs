/**
 * Milestone 7 browser verification.
 *
 * Checks peer denial, malformed peers, private context leakage and recovery
 * after the console is reloaded in the middle of a provider write.
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findChrome } from "./chrome-path.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reportDir = process.env.AFTERSTATE_REPORT_DIR || path.join(root, "docs/verification/milestone-7");
const chromePath = findChrome();
const debugPort = 9337;
const dummyKey = "sk-afterstate-verify-secret-key";
const privateMarker = "AFTERSTATE_PRIVATE_CONTEXT_MARKER";
const target = (id, local) => process.env[`AFTERSTATE_${id.toUpperCase()}_ORIGIN`] || local;
const O = { console: target("console", "http://localhost:8080"), movego: target("movego", "http://127.0.0.1:8081"), skyroute: target("skyroute", "http://127.0.0.1:8082"), coaststay: target("coaststay", "http://127.0.0.1:8083") };
const consoleUrl = `${O.console}/`;

const PROVIDERS = [
  {
    id: "skyroute",
    name: "SkyRoute Flights",
    origin: O.skyroute,
    host: new URL(O.skyroute).host,
    url: `${O.skyroute}/`,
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
    origin: O.coaststay,
    host: new URL(O.coaststay).host,
    url: `${O.coaststay}/`,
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
    origin: O.movego,
    host: new URL(O.movego).host,
    url: `${O.movego}/`,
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

const API = `${process.env.AFTERSTATE_CONSOLE_ORIGIN || "http://127.0.0.1:8090"}/api/v1`;

let tokenSource = async () => "";

async function api(method, route, body) {
  const response = await fetch(`${API}${route}`, {
    method,
    headers: { "X-Afterstate-Workflow-Token": await tokenSource(), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${JSON.stringify(json)}`);
  return json;
}

const q = JSON.stringify;
const card = (id) => `article.provider[data-provider="${id}"]`;

function ui(page) {
  const find = (scope, text) =>
    `[...document.querySelectorAll(${q(`${scope} button`)})].find((b) => b.textContent.trim() === ${q(text)} && !b.disabled)`;
  return {
    async click(scope, text) {
      await page.waitFor(`Boolean(${find(scope, text)})`);
      // A real mouse click, so the browser's popup blocker applies.
      const point = await page.evaluate(`(() => {
        const button = ${find(scope, text)};
        button.scrollIntoView({ block: "center" });
        const box = button.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      })()`);
      for (const type of ["mousePressed", "mouseReleased"]) {
        await page.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
      }
    },
    tab: (name) => page.evaluate(`document.querySelector('[data-tab="${name}"]').click(); true`),
    text: (scope = "main") => page.evaluate(`document.querySelector(${q(scope)})?.innerText ?? ""`),
    async fill(selector, value) {
      await page.evaluate(`(() => {
        const el = document.querySelector(${q(selector)});
        const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${q(value)});
        el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
        return true;
      })()`);
    },
    notice: () => page.waitFor(`document.querySelector('[data-testid="notice"]')?.innerText`),
    status: (id, status) => page.waitFor(`document.querySelector(${q(card(id))})?.dataset.status === ${q(status)}`, 20000),
    workflowId: () => page.evaluate(`JSON.parse(localStorage.getItem("afterstate.current"))`),
    async idle() {
      await sleep(150);
      await page.waitFor(`!document.querySelector('main')?.innerText.includes("Waiting for")`, 20000);
    },
  };
}


const byId = (id) => PROVIDERS.find((provider) => provider.id === id);

async function intercept(page, pattern, body, contentType = "application/json") {
  const listener = (message) => {
    if (message.sessionId !== page.sessionId || message.method !== "Fetch.requestPaused") return;
    page.send("Fetch.fulfillRequest", {
      requestId: message.params.requestId,
      responseCode: 200,
      responseHeaders: [
        { name: "Content-Type", value: contentType },
        { name: "Access-Control-Allow-Origin", value: "*" },
      ],
      body: Buffer.from(body).toString("base64"),
    }).catch(() => {});
  };
  page.browser.listeners.push(listener);
  await page.send("Fetch.enable", { patterns: [{ urlPattern: pattern, requestStage: "Request" }] });
  return async () => {
    await page.send("Fetch.disable");
    page.browser.listeners.splice(page.browser.listeners.indexOf(listener), 1);
  };
}

async function run() {
  await mkdir(reportDir, { recursive: true });
  const profile = await mkdtemp(path.join(os.tmpdir(), "afterstate-m7-verify-"));
  const chrome = spawn(chromePath, [
    "--headless=new",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    "--window-size=1280,1000",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "about:blank",
  ], { stdio: "ignore" });
  const results = { mode: "fault-injection-browser", liveModel: false, checks: [] };
  const record = (name, ok, detail) => results.checks.push({ name, ok: Boolean(ok), detail });
  const movego = byId("movego");
  let browser;
  let page;
  try {
    const version = await waitForJson(`http://127.0.0.1:${debugPort}/json/version`);
    browser = new CdpClient(version.webSocketDebuggerUrl);
    await browser.connect();
    await browser.send("Target.setDiscoverTargets", { discover: true });
    for (const provider of PROVIDERS) await api("POST", `/demo/providers/${provider.id}/faults`, { fault: "CLEAR" });

    // Runtime-level checks.
    const fresh = async () => {
      const opened = await openPage(browser, consoleUrl);
      await waitForEngine(opened);
      return opened;
    };
    const close = (opened) => browser.send("Target.closeTarget", { targetId: opened.targetId });

    let rt = await fresh();
    await installScriptedModel(rt, movego, "quote");
    await startTurn(rt, "Ask MoveGo for a quote.");
    await clickConsent(rt, "decline");
    await finishTurn(rt);
    record("FI-09-declined-consent-contacts-no-peer", providerRequests(rt, movego).length === 0, providerRequests(rt, movego).length);
    await close(rt);

    rt = await fresh();
    await installScriptedModel(rt, movego, "quote");
    await startTurn(rt, "Ask MoveGo for a quote.");
    await clickConsent(rt, "allow");
    const quoted = await finishTurn(rt);
    const calls = await rt.evaluate("window.__verify.calls");
    const leaks = leakedSecrets(providerRequests(rt, movego));
    const inMessages = JSON.stringify(calls.map((call) => call.messages)).includes(privateMarker);
    record("FI-15-private-context-stays-private", quoted.ok && providerRequests(rt, movego).length > 0 && !leaks.dummyKey && !leaks.privateMarker && !inMessages, { ...leaks, inMessages });
    await close(rt);

    rt = await fresh();
    const denied = await rt.evaluate(`(async () => {
      const { AssistantMount } = await import('/site.js');
      try { AssistantMount.engine._assertAllowedPeer('https://evil.example/agent'); return null; }
      catch (error) { return error.message; }
    })()`);
    record("unlisted-peer-is-refused", /refusing to contact/.test(denied ?? ""), denied);
    await close(rt);

    for (const [name, body] of [
      ["unparseable", "{ this is not a network"],
      ["invalid", JSON.stringify({ tools: [{ name: "movego_assistant", function: { description: "x" }, instructions: "x", tools: ["missing_agent"] }] })],
    ]) {
      rt = await fresh();
      const stop = await intercept(rt, "*movego_transport.network.json*", body);
      await installScriptedModel(rt, movego, "quote");
      await startTurn(rt, "Ask MoveGo for a quote.");
      await clickConsent(rt, "allow");
      const turn = await finishTurn(rt);
      const seen = await rt.evaluate("window.__verify.calls.map((call) => call.tools)");
      const ran = seen.some((tools) => tools.includes("website_quote_service"));
      const frames = await rt.evaluate("document.querySelectorAll('iframe').length");
      record(`FI-14-${name}-network-is-rejected`, !ran && frames === 0, { ran, frames, text: String(turn.text || turn.error).slice(0, 160) });
      await stop();
      await close(rt);
    }

    // A foreign origin cannot use a provider bridge.
    const foreign = await openPage(browser, byId("skyroute").url);
    const foreignCatalog = await foreign.evaluate(`(async () => {
      const { ActionBridgeClient } = await import('/runtime/action-transport.js');
      const client = new ActionBridgeClient('${O.movego}/bridge/action-bridge.html', 'x');
      try { await client.connect(false); return await client.request('catalog'); }
      catch (error) { return String(error.message); }
      finally { client.dispose(); }
    })()`);
    record("foreign-origin-gets-no-bridge-actions", Array.isArray(foreignCatalog) ? foreignCatalog.length === 0 : true, foreignCatalog);
    await close(foreign);

    // Console-level checks.
    page = await openPage(browser, consoleUrl);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    const c = ui(page);
    const token = () => page.evaluate(`(() => {
      const id = JSON.parse(localStorage.getItem("afterstate.current") || "null");
      return JSON.parse(localStorage.getItem("afterstate.tokens") || "{}")[id] || "";
    })()`);
    tokenSource = token;
    await page.waitFor(`document.querySelector('#backend-status')?.innerText.includes('online')`);

    const newTrip = async () => {
      await c.tab("trip");
      await page.waitFor(`Boolean(document.querySelector('form.form'))`);
      await c.fill('input[name="notes"]', privateMarker);
      await page.evaluate(`(() => {
        for (const label of document.querySelectorAll('label.check')) {
          const input = label.querySelector('input');
          if (label.textContent.trim() !== 'Transfer' && input.checked) input.click();
        }
        return true;
      })()`);
      await c.click("form.form", "Create trip");
      await page.waitFor(`Boolean(document.querySelector('#providers-heading'))`);
      return c.workflowId();
    };
    const prepare = async () => {
      await c.click(card("movego"), "Allow contact");
      await c.click(card("movego"), "Get quote");
      await c.click(card("movego"), "Accept terms");
      await page.waitFor(`document.querySelector('[data-testid="notice"]')?.innerText.includes('accepted')`);
      await c.tab("execution");
      await c.status("movego", "AUTHORIZED");
    };
    const openWindow = async () => {
      await c.click(card("movego"), "Open MoveGo Transport to confirm");
      const popup = await waitForPopup(browser, movego);
      await popup.waitFor(`Boolean(document.querySelector('input[name="travellerName"]'))`);
      await c.status("movego", "EXECUTING");
      return popup;
    };
    const submit = (popup) => popup.evaluate(`document.querySelector('input[name="travellerName"]').value = 'Verify Traveller'; document.querySelector('form').requestSubmit(); true`);

    const trip = await newTrip();
    const anonymous = await fetch(`${API}/workflows/${trip}`);
    record("workflow-needs-its-access-token", anonymous.status === 403, anonymous.status);

    await c.click(card("movego"), "Don't contact");
    await sleep(300);
    record("FI-09-console-decline-contacts-no-peer", providerRequests(page, movego).length === 0 && (await page.evaluate("document.querySelectorAll('iframe').length")) === 0, 0);

    const stopManifest = await intercept(page, `*${new URL(O.movego).host}/agent-manifest.json*`, JSON.stringify({ networks: [{ name: "movego_transport" }], actions: { version: 1, bridge: "https://evil.example/bridge.html" } }));
    await c.click(card("movego"), "Allow contact");
    const refused = await page.waitFor(`document.querySelector(${q(`${card("movego")} .error`)})?.innerText`);
    record("FI-14-console-refuses-foreign-bridge", refused.includes("publishing origin"), refused);
    await stopManifest();

    // Record every message the console sends to the provider bridge.
    await page.evaluate(`(() => {
      window.__sent = [];
      const post = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (data, ...rest) { window.__sent.push(JSON.stringify(data)); return post.call(this, data, ...rest); };
      return true;
    })()`);
    await prepare();
    const accessToken = await token();
    let popup = await openWindow();
    await submit(popup);
    await c.status("movego", "SUCCEEDED");
    const sent = await page.evaluate("window.__sent.join('\\n')");
    const sentToProvider = JSON.stringify(providerRequests(page, movego));
    const sentToApi = JSON.stringify(page.requests.filter((request) => request.url.startsWith(API)));
    record("FI-15-console-sends-no-private-context",
      sent.includes("book_transfer") && !sent.includes(privateMarker) && !sent.includes(accessToken) && !sentToProvider.includes(accessToken) && !sentToApi.includes(privateMarker),
      { bridgeMessages: sent.split("\n").length });

    // FI-08: reload while the provider window is open.
    const tripB = await newTrip();
    await prepare();
    popup = await openWindow();
    await page.send("Page.reload");
    await sleep(500);
    await c.status("movego", "UNKNOWN");
    const notice = await c.notice();
    const opsB = await api("GET", `/workflows/${tripB}/operations`);
    record("FI-08-reload-mid-write-becomes-unknown", opsB.length === 1 && opsB[0].status === "UNKNOWN" && notice.includes("outcome unknown"), notice);
    await browser.send("Target.closeTarget", { targetId: popup.targetId }).catch(() => {});

    // The provider commits, but the console cannot store the result.
    const tripC = await newTrip();
    await prepare();
    popup = await openWindow();
    const listener = (message) => {
      if (message.sessionId !== page.sessionId || message.method !== "Fetch.requestPaused") return;
      const { requestId, request } = message.params;
      if (request.method === "POST") page.send("Fetch.failRequest", { requestId, errorReason: "ConnectionRefused" }).catch(() => {});
      else page.send("Fetch.continueRequest", { requestId }).catch(() => {});
    };
    browser.listeners.push(listener);
    await page.send("Fetch.enable", { patterns: [{ urlPattern: "*/outcome", requestStage: "Request" }] });
    await submit(popup);
    await page.waitFor(`document.querySelector('[data-testid="notice"]')?.innerText.includes('could not be saved')`);
    await page.send("Fetch.disable");
    browser.listeners.splice(browser.listeners.indexOf(listener), 1);
    await page.send("Page.reload");
    await sleep(500);
    await c.status("movego", "SUCCEEDED");
    const opsC = await api("GET", `/workflows/${tripC}/operations`);
    const evidenceC = await api("GET", `/workflows/${tripC}/evidence`);
    record("FI-08-unsaved-result-is-recovered-after-reload", opsC.length === 1 && evidenceC.length === 1 && evidenceC[0].verificationStatus === "VERIFIED", { operations: opsC.length, evidence: evidenceC.length });

    // A result that arrives after the operation was expired is reconciled.
    const tripD = await newTrip();
    await prepare();
    popup = await openWindow();
    await api("POST", `/workflows/${tripD}/expire-stale`, { olderThanMs: 0 });
    await submit(popup);
    await c.status("movego", "SUCCEEDED");
    const opsD = await api("GET", `/workflows/${tripD}/operations`);
    record("late-result-is-reconciled", opsD.length === 1 && opsD[0].status === "SUCCEEDED", opsD.map((op) => op.status));

    // Double click opens one provider window.
    await newTrip();
    await prepare();
    await page.evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Open MoveGo Transport to confirm');
      button.click(); button.click();
      return true;
    })()`);
    await sleep(1500);
    const targets = (await browser.send("Target.getTargets")).targetInfos.filter((info) => info.type === "page" && info.url.includes(movego.host));
    record("double-click-opens-at-most-one-window", targets.length <= 1, targets.length);
    for (const target of targets) await browser.send("Target.closeTarget", { targetId: target.targetId }).catch(() => {});

    const errors = page.errors.filter((text) => !/favicon|Download the React DevTools/i.test(text));
    record("no-critical-browser-errors", errors.length === 0, errors);
  } catch (error) {
    results.error = String(error && error.stack || error);
    if (page) results.pageText = await page.evaluate("document.querySelector('main')?.innerText").catch(() => null);
  } finally {
    tokenSource = async () => "";
    for (const provider of PROVIDERS) await api("POST", `/demo/providers/${provider.id}/faults`, { fault: "CLEAR" }).catch(() => {});
    browser?.close();
    chrome.kill("SIGTERM");
  }
  results.passed = !results.error && results.checks.every((check) => check.ok);
  await writeFile(path.join(reportDir, "browser-tests.json"), JSON.stringify(results, null, 2));
  const lines = [
    "AFTERSTATE Milestone 7 browser fault verification",
    ...results.checks.map((check) => `${check.ok ? "PASS" : "FAIL"}  ${check.name}\n        ${JSON.stringify(check.detail)}`),
    results.error ? `ERROR  ${results.error}\n${results.pageText ?? ""}` : "",
    `Result: ${results.passed ? "PASS" : "FAIL"} (${results.checks.filter((check) => check.ok).length}/${results.checks.length})`,
  ];
  await writeFile(path.join(reportDir, "browser-tests.txt"), lines.join("\n") + "\n");
  process.stdout.write(lines.join("\n") + "\n");
  process.exit(results.passed ? 0 : 1);
}

await run();
