/**
 * Milestone 3 browser verification.
 *
 * Uses the official runtime already loaded on the console and provider pages.
 * Model turns are scripted through LlmClient.chat. This is not live model
 * execution. Consent cards, confirmation dialogs and provider windows are the
 * real page UI.
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findChrome } from "./chrome-path.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reportDir = process.env.AFTERSTATE_REPORT_DIR || path.join(root, "docs/verification/milestone-3");
const chromePath = findChrome();
const debugPort = 9334;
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

async function corsCheck(url) {
  const response = await fetch(url, { headers: { Origin: "http://localhost:8080" } });
  return {
    status: response.status,
    cors: response.headers.get("access-control-allow-origin"),
  };
}

async function run() {
  await mkdir(reportDir, { recursive: true });
  const profile = await mkdtemp(path.join(os.tmpdir(), "afterstate-m3-verify-"));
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

  const results = {
    mode: "scripted-browser",
    liveModel: false,
    note: "No live model API key was available. Browser turns used the official runtime with LlmClient.chat replaced by a scripted stand-in. Consent cards, confirmation dialogs and provider windows were the real page UI.",
    checks: [],
  };

  const record = (name, ok, detail) => {
    results.checks.push({ name, ok, detail });
    if (!ok) {
      results.failed = true;
    }
  };

  let browser;
  try {
    const version = await waitForJson(`http://127.0.0.1:${debugPort}/json/version`);
    browser = new CdpClient(version.webSocketDebuggerUrl);
    await browser.connect();
    await browser.send("Target.setDiscoverTargets", { discover: true });

    const consolePage = await openPage(browser, consoleUrl);
    await waitForEngine(consolePage);
    const consoleState = await consolePage.evaluate(`
      (async () => {
        const { AssistantMount } = await import('/site.js');
        const localManifest = await fetch('/agent-manifest.json').then((r) => r.json());
        const localNetwork = await fetch('/afterstate_console.network.json').then((r) => r.json());
        return {
          origin: location.origin,
          peers: AssistantMount.engine.top.manifest.allowed_peers,
          networkTools: AssistantMount.engine.top.network.tools?.[0]?.tools || localNetwork.tools[0].tools,
          localNetworkName: localManifest.networks[0].name,
          skyrouteBookings: localStorage.getItem('skyroute.simulated.bookings.v1'),
          coaststayBookings: localStorage.getItem('coaststay.simulated.bookings.v1'),
          movegoBookings: localStorage.getItem('movego.simulated.bookings.v1'),
        };
      })()
    `);
    record("console-origin", consoleState.origin === "http://localhost:8080", consoleState.origin);
    record("console-discovers-three-providers", 
      consoleState.peers.includes("http://127.0.0.1:8081")
      && consoleState.peers.includes("http://127.0.0.1:8082")
      && consoleState.peers.includes("http://127.0.0.1:8083")
      && JSON.stringify(consoleState.networkTools).includes("127.0.0.1:8081/movego_transport")
      && JSON.stringify(consoleState.networkTools).includes("127.0.0.1:8082/skyroute_flights")
      && JSON.stringify(consoleState.networkTools).includes("127.0.0.1:8083/coaststay_hotels"),
      { peers: consoleState.peers, tools: consoleState.networkTools },
    );
    record("console-does-not-own-provider-bookings",
      consoleState.skyrouteBookings == null && consoleState.coaststayBookings == null && consoleState.movegoBookings == null,
      {
        skyroute: consoleState.skyrouteBookings,
        coaststay: consoleState.coaststayBookings,
        movego: consoleState.movegoBookings,
      },
    );

    const origins = [consoleState.origin];
    for (const provider of PROVIDERS) {
      const files = await consolePage.evaluate(`
        (async () => {
          const manifestResponse = await fetch(${JSON.stringify(`${provider.origin}/agent-manifest.json`)});
          const networkResponse = await fetch(${JSON.stringify(`${provider.origin}/${provider.network}.network.json`)});
          const manifest = await manifestResponse.json();
          const network = await networkResponse.json();
          return {
            manifestStatus: manifestResponse.status,
            networkStatus: networkResponse.status,
            brand: manifest.brand,
            network: manifest.networks[0].name,
            front: network.tools[0].name,
          };
        })()
      `);
      record(`console-loads-${provider.id}-files-cross-origin`, files.network === provider.network, files);

      const corsManifest = await corsCheck(`${provider.origin}/agent-manifest.json`);
      const corsNetwork = await corsCheck(`${provider.origin}/${provider.network}.network.json`);
      record(`${provider.id}-cors-public-files`, corsManifest.cors === "*" && corsNetwork.cors === "*", { corsManifest, corsNetwork });

      const providerPage = await openPage(browser, provider.url);
      await waitForEngine(providerPage);
      const providerOrigin = await providerPage.evaluate("location.origin");
      origins.push(providerOrigin);
      record(`${provider.id}-origin`, providerOrigin === provider.origin, providerOrigin);

      await providerPage.evaluate(`
        (() => {
          const form = document.querySelector('#quote-form');
          const fields = ${JSON.stringify(provider.pageQuoteFields)};
          for (const [name, value] of Object.entries(fields)) {
            form[name].value = value;
          }
          form.requestSubmit();
          return true;
        })()
      `);
      const quoteText = await providerPage.waitFor(`document.querySelector('#quote-result')?.textContent`);
      record(`${provider.id}-page-quote`, String(quoteText).includes(provider.quoteText) || String(quoteText).includes(Number(provider.quoteText).toLocaleString("en-IN")), quoteText);

      await providerPage.evaluate(`localStorage.removeItem(${JSON.stringify(provider.storageKey)}); true;`);
      await providerPage.evaluate(`
        (() => {
          const form = document.querySelector('#booking-form');
          const fields = ${JSON.stringify(provider.pageBookFields)};
          for (const [name, value] of Object.entries(fields)) {
            form[name].value = value;
          }
          form.requestSubmit();
          return true;
        })()
      `);
      const firstBookText = await providerPage.waitFor(`document.querySelector('#booking-result')?.textContent`);
      await providerPage.evaluate(`document.querySelector('#booking-form').requestSubmit(); true;`);
      const duplicateText = await providerPage.evaluate(`document.querySelector('#booking-result')?.textContent`);
      const afterDuplicate = await providerPage.evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(provider.storageKey)}))`);
      await providerPage.evaluate(`
        (() => {
          const form = document.querySelector('#booking-form');
          const fields = ${JSON.stringify(provider.conflictFields)};
          for (const [name, value] of Object.entries(fields)) {
            form[name].value = value;
          }
          form.requestSubmit();
          return true;
        })()
      `);
      const conflictText = await providerPage.evaluate(`document.querySelector('#booking-result')?.textContent`);
      const afterConflict = await providerPage.evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(provider.storageKey)}))`);
      record(`${provider.id}-page-booking-and-idempotency`, afterDuplicate.bookings.length === 1 && String(duplicateText).includes(afterDuplicate.bookings[0].providerOperationId), {
        firstBookText,
        duplicateText,
        booking: afterDuplicate.bookings[0],
      });
      record(`${provider.id}-page-conflict-rejected`, String(conflictText).includes("already used with a different request") && afterConflict.bookings.length === 1 && afterConflict.bookings[0].serviceId === provider.originalServiceId, {
        conflictText,
        booking: afterConflict.bookings[0],
      });

      await providerPage.evaluate(`localStorage.removeItem(${JSON.stringify(provider.storageKey)}); true;`);
      await installScriptedModel(providerPage, provider, "create", { idempotencyKey: `as_op_${provider.id}_decline_v1` });
      await startTurn(providerPage, "Book the demo service.");
      await providerPage.waitFor(`Boolean(document.querySelector('dialog.assistant-review'))`);
      const confirmDialog = await providerPage.evaluate(`document.querySelector('dialog.assistant-review')?.innerText || ''`);
      await providerPage.evaluate(`document.querySelector('dialog.assistant-review .assistant-decline').click()`);
      const pageDeclineTurn = await finishTurn(providerPage);
      const afterPageDecline = await providerPage.evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(provider.storageKey)}) || '{"bookings":[]}').bookings.length`);
      record(`${provider.id}-page-confirmation-decline`, confirmDialog.includes("Create this simulated booking?") && afterPageDecline === 0, {
        confirmDialog,
        bookings: afterPageDecline,
        turn: pageDeclineTurn.text || pageDeclineTurn.error,
      });

      await consolePage.send("Page.navigate", { url: consoleUrl });
      await consolePage.waitFor("document.readyState === 'complete'");
      await waitForEngine(consolePage);
      consolePage.requests = [];

      await installScriptedModel(consolePage, provider, "quote");
      const beforeDecline = providerRequests(consolePage, provider).length;
      await startTurn(consolePage, `Ask ${provider.name} what it offers.`);
      const declineCard = await clickConsent(consolePage, "decline");
      const declineTurn = await finishTurn(consolePage);
      const afterDecline = providerRequests(consolePage, provider);
      record(`${provider.id}-consent-identifies-provider`, declineCard.title.includes(provider.name) && declineCard.origin.includes(provider.host), declineCard);
      record(`${provider.id}-decline-prevents-peer-contact`, afterDecline.length === beforeDecline, {
        beforeDecline,
        afterDecline: afterDecline.map((request) => request.url),
        turn: declineTurn.text || declineTurn.error,
      });

      await installScriptedModel(consolePage, provider, "quote");
      const beforeAllow = providerRequests(consolePage, provider).length;
      await startTurn(consolePage, `Ask ${provider.name} to quote the demo service.`);
      const allowCard = await clickConsent(consolePage, "allow");
      const allowTurn = await finishTurn(consolePage);
      const allowRequests = providerRequests(consolePage, provider).slice(beforeAllow);
      const allowCalls = await consolePage.evaluate("window.__verify.calls");
      const quoteCall = allowCalls.find((call) => call.tools.includes("website_quote_service"));
      const quoteResult = allowCalls.flatMap((call) => call.messages).find((message) => message.role === "tool" && String(message.content).includes(provider.quoteAmount));
      const leaks = leakedSecrets(allowRequests);
      record(`${provider.id}-allow-consent-card`, allowCard.title.includes(provider.name) && allowCard.origin.includes(provider.host), allowCard);
      record(`${provider.id}-peer-quote-executed`, Boolean(quoteCall) && Boolean(quoteResult), {
        quoteOrigin: quoteCall?.origin || "",
        turn: allowTurn.text || allowTurn.error,
      });
      record(`${provider.id}-read-runs-on-provider-origin`, quoteCall?.origin === provider.host && allowRequests.some((request) => request.url.includes("/bridge/action-bridge.html")), {
        quoteOrigin: quoteCall?.origin || "",
        bridgeRequests: allowRequests.filter((request) => request.url.includes("/bridge/")).map((request) => request.url),
      });
      record(`${provider.id}-no-key-or-private-context-leaked`, !leaks.dummyKey && !leaks.privateMarker, leaks);

      await clearBookings(browser, provider);
      await installScriptedModel(consolePage, provider, "book", {
        partnerRequest: "Book the demo service.",
        idempotencyKey: `as_op_${provider.id}_peer_book_v1`,
      });
      await startTurn(consolePage, `Ask ${provider.name} to book the demo service.`);
      await clickConsent(consolePage, "allow");
      await consolePage.waitFor(`Boolean(document.querySelector('.ns-action-window button[data-d="open"]'))`, 20000);
      await consolePage.evaluate(`document.querySelector('.ns-action-window button[data-d="open"]').click()`);
      const popup = await waitForPopup(browser, provider);
      await popup.waitFor(`Boolean(document.querySelector('input[name="travellerName"]'))`);
      const popupOrigin = await popup.evaluate("location.origin");
      await popup.evaluate(`
        document.querySelector('input[name="travellerName"]').value = 'Verify Traveller';
        document.querySelector('form').requestSubmit();
        true;
      `);
      const bookTurn = await finishTurn(consolePage, 30000);
      const booked = await readBookings(browser, provider);
      record(`${provider.id}-partner-write-opens-provider-window`, popupOrigin === provider.origin, { popupOrigin });
      record(`${provider.id}-partner-booking-persists-on-provider`, booked.bookings.length === 1 && booked.bookings[0].idempotencyKey === `as_op_${provider.id}_peer_book_v1`, {
        bookings: booked.bookings.map((booking) => ({
          id: booking.providerOperationId,
          key: booking.idempotencyKey,
          status: booking.status,
        })),
        turn: bookTurn.text || bookTurn.error,
      });

      await clearBookings(browser, provider);
      await installScriptedModel(consolePage, provider, "book", {
        partnerRequest: "Book the demo service.",
        idempotencyKey: `as_op_${provider.id}_peer_decline_v1`,
      });
      await startTurn(consolePage, `Ask ${provider.name} to book the demo service.`);
      await clickConsent(consolePage, "allow");
      await consolePage.waitFor(`Boolean(document.querySelector('.ns-action-window button[data-d="open"]'))`, 20000);
      await consolePage.evaluate(`document.querySelector('.ns-action-window button[data-d="open"]').click()`);
      const declinePopup = await waitForPopup(browser, provider);
      await declinePopup.waitFor(`Boolean([...document.querySelectorAll('button')].find((button) => button.textContent === "Don't book"))`);
      await declinePopup.evaluate(`
        [...document.querySelectorAll('button')].find((button) => button.textContent === "Don't book").click();
        true;
      `);
      const declineBookTurn = await finishTurn(consolePage, 30000);
      const afterPartnerDecline = await readBookings(browser, provider);
      record(`${provider.id}-partner-confirmation-decline`, afterPartnerDecline.bookings.length === 0, {
        bookings: afterPartnerDecline.bookings,
        turn: declineBookTurn.text || declineBookTurn.error,
      });

      await browser.send("Target.closeTarget", { targetId: providerPage.targetId });
    }

    record("origins-are-independent", new Set(origins).size === 4, origins);

    const apiProviders = await fetch("http://127.0.0.1:8090/api/v1/providers").then((response) => response.json());
    record("api-registers-three-providers",
      ["movego", "skyroute", "coaststay"].every((id) => apiProviders.some((provider) => provider.id === id))
      && apiProviders.find((provider) => provider.id === "skyroute")?.origin === "http://127.0.0.1:8082"
      && apiProviders.find((provider) => provider.id === "coaststay")?.origin === "http://127.0.0.1:8083"
      && apiProviders.find((provider) => provider.id === "movego")?.origin === "http://127.0.0.1:8081",
      apiProviders.map((provider) => ({ id: provider.id, origin: provider.origin, networkUrl: provider.networkUrl })),
    );

    const criticalErrors = consolePage.errors.filter((text) => !/favicon|Download the React DevTools/i.test(text));
    record("no-critical-browser-errors", criticalErrors.length === 0, criticalErrors);

    results.passed = results.checks.every((check) => check.ok);
    results.summary = {
      passed: results.checks.filter((check) => check.ok).length,
      failed: results.checks.filter((check) => !check.ok).length,
      total: results.checks.length,
    };
  } catch (error) {
    results.passed = false;
    results.error = String(error && error.stack || error);
  } finally {
    browser?.close();
    chrome.kill("SIGTERM");
  }

  const jsonPath = path.join(reportDir, "browser-tests.json");
  const textPath = path.join(reportDir, "browser-tests.txt");
  await writeFile(jsonPath, JSON.stringify(results, null, 2));
  const lines = [
    "AFTERSTATE Milestone 3 browser verification",
    `Mode: ${results.mode}`,
    `Live model: ${results.liveModel}`,
    results.note,
    "",
    ...results.checks.map((check) => `${check.ok ? "PASS" : "FAIL"}  ${check.name}\n        ${JSON.stringify(check.detail)}`),
    "",
    results.error ? `ERROR  ${results.error}` : "",
    `Result: ${results.passed ? "PASS" : "FAIL"} (${results.summary?.passed || 0}/${results.summary?.total || results.checks.length})`,
  ];
  await writeFile(textPath, lines.filter((line) => line !== undefined).join("\n"));
  process.stdout.write(lines.join("\n") + "\n");
  process.exit(results.passed ? 0 : 1);
}

await run();
