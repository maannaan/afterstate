/**
 * Milestone 1 browser verification.
 *
 * Uses the official runtime already loaded on the console and MoveGo pages.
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
const reportDir = process.env.AFTERSTATE_REPORT_DIR || path.join(root, "docs/verification");
const chromePath = findChrome();
const debugPort = 9333;
const dummyKey = "sk-afterstate-verify-secret-key";
const privateMarker = "AFTERSTATE_PRIVATE_CONTEXT_MARKER";
const consoleUrl = "http://localhost:8080/";
const movegoUrl = "http://127.0.0.1:8081/";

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

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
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

const SCRIPT_MODEL = `
(async () => {
  const { LlmClient } = await import('/runtime/llm.js');
  const { AssistantMount } = await import('/site.js');
  window.__verify = window.__verify || {
    scenario: 'quote',
    partnerRequest: 'Quote TR-309 for 2 passengers on 2027-01-20.',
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
    if (tools.includes('movego_transport') && !called.has('movego_transport')) {
      return call('movego_transport', { request: window.__verify.partnerRequest });
    }
    if (window.__verify.scenario === 'quote' && tools.includes('website_quote_service') && !called.has('website_quote_service')) {
      return call('website_quote_service', { serviceId: 'TR-309', pickupDate: '2027-01-20', passengerCount: 2 });
    }
    if (window.__verify.scenario === 'book' && tools.includes('website_quote_service') && !called.has('website_quote_service')) {
      return call('website_quote_service', { serviceId: 'TR-309', pickupDate: '2027-01-20', passengerCount: 2 });
    }
    if (window.__verify.scenario === 'book' && tools.includes('website_book_transfer') && !called.has('website_book_transfer')) {
      return call('website_book_transfer', {
        serviceId: 'TR-309',
        pickupDate: '2027-01-20',
        passengerCount: 2,
        idempotencyKey: window.__verify.idempotencyKey || 'as_op_peer_book_v1',
      });
    }
    if (window.__verify.scenario === 'create' && tools.includes('website_create_booking') && !called.has('website_create_booking')) {
      return call('website_create_booking', {
        serviceId: 'TR-309',
        pickupDate: '2027-01-20',
        passengerCount: 2,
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

async function installScriptedModel(page, scenario, extra = {}) {
  await page.evaluate(SCRIPT_MODEL);
  await page.evaluate(`
    window.__verify.scenario = ${JSON.stringify(scenario)};
    window.__verify.partnerRequest = ${JSON.stringify(extra.partnerRequest || "Quote TR-309 for 2 passengers on 2027-01-20.")};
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

function movegoRequests(page) {
  return page.requests.filter((request) => request.url.includes("127.0.0.1:8081"));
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

async function clearMovegoBookings(browser) {
  const page = await openPage(browser, movegoUrl);
  await page.evaluate(`localStorage.removeItem('movego.simulated.bookings.v1'); true;`);
  await browser.send("Target.closeTarget", { targetId: page.targetId });
}

async function readMovegoBookings(browser) {
  const page = await openPage(browser, movegoUrl);
  const stored = await page.evaluate(`
    JSON.parse(localStorage.getItem('movego.simulated.bookings.v1') || '{"bookings":[],"byKey":{}}')
  `);
  await browser.send("Target.closeTarget", { targetId: page.targetId });
  return stored;
}

async function waitForPopup(browser, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const targets = await browser.send("Target.getTargets");
    const popup = targets.targetInfos.find((info) => info.type === "page" && info.url.includes("127.0.0.1:8081") && info.url.includes("booking"));
    const anyMovego = targets.targetInfos.find((info) => info.type === "page" && info.url.includes("127.0.0.1:8081") && info.url !== movegoUrl);
    const chosen = popup || anyMovego;
    if (chosen && chosen.url && chosen.url !== "about:blank") {
      return attachToTarget(browser, chosen.targetId);
    }
    await sleep(200);
  }
  const targets = await browser.send("Target.getTargets");
  throw new Error(`MoveGo booking window did not open. Targets: ${JSON.stringify(targets.targetInfos)}`);
}

async function run() {
  await mkdir(reportDir, { recursive: true });
  const profile = await mkdtemp(path.join(os.tmpdir(), "afterstate-verify-"));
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
          status: document.querySelector('#assistant-status')?.textContent || '',
          agentsText: document.querySelector('#agent-app')?.innerText || '',
          peers: AssistantMount.engine.top.manifest.allowed_peers,
          networkTools: AssistantMount.engine.top.network.tools?.[0]?.tools || localNetwork.tools[0].tools,
          localNetworkName: localManifest.networks[0].name,
          consoleBookings: localStorage.getItem('movego.simulated.bookings.v1'),
        };
      })()
    `);
    record("console-origin", consoleState.origin === "http://localhost:8080", consoleState.origin);
    record("console-discovers-movego-network", consoleState.peers.includes("http://127.0.0.1:8081") && JSON.stringify(consoleState.networkTools).includes("127.0.0.1:8081/movego_transport"), {
      peers: consoleState.peers,
      tools: consoleState.networkTools,
      agentsTextHasMoveGo: consoleState.agentsText.includes("MoveGo") || consoleState.agentsText.includes("127.0.0.1:8081"),
    });
    const crossOriginFiles = await consolePage.evaluate(`
      (async () => {
        const manifestResponse = await fetch('http://127.0.0.1:8081/agent-manifest.json');
        const networkResponse = await fetch('http://127.0.0.1:8081/movego_transport.network.json');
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
    record("console-loads-movego-files-cross-origin", crossOriginFiles.network === "movego_transport" && crossOriginFiles.front === "movego_assistant", crossOriginFiles);
    record("console-does-not-own-movego-bookings", consoleState.consoleBookings == null, consoleState.consoleBookings);

    const movegoPage = await openPage(browser, movegoUrl);
    await waitForEngine(movegoPage);
    const movegoOrigin = await movegoPage.evaluate("location.origin");
    record("movego-origin", movegoOrigin === "http://127.0.0.1:8081", movegoOrigin);
    record("origins-are-distinct", consoleState.origin !== movegoOrigin, { console: consoleState.origin, movego: movegoOrigin });

    // Reload the console so the discovery fetches above are not counted as peer contact.
    await consolePage.send("Page.navigate", { url: consoleUrl });
    await consolePage.waitFor("document.readyState === 'complete'");
    await waitForEngine(consolePage);
    consolePage.requests = [];

    // Decline path.
    await installScriptedModel(consolePage, "quote");
    const beforeDecline = movegoRequests(consolePage).length;
    await startTurn(consolePage, "Ask MoveGo Transport which airport transfers it offers.");
    const declineCard = await clickConsent(consolePage, "decline");
    const declineTurn = await finishTurn(consolePage);
    const afterDecline = movegoRequests(consolePage);
    record("consent-identifies-provider-and-origin", declineCard.title.includes("MoveGo Transport") && declineCard.origin.includes("127.0.0.1:8081"), declineCard);
    record("decline-prevents-peer-contact", afterDecline.length === beforeDecline, {
      beforeDecline,
      afterDecline: afterDecline.map((request) => request.url),
      turn: declineTurn.text || declineTurn.error,
    });

    // Allow + quote path.
    await installScriptedModel(consolePage, "quote");
    const beforeAllow = movegoRequests(consolePage).length;
    await startTurn(consolePage, "Ask MoveGo Transport to quote TR-309 for 2 passengers on 2027-01-20.");
    const allowCard = await clickConsent(consolePage, "allow");
    const allowTurn = await finishTurn(consolePage);
    const allowRequests = movegoRequests(consolePage).slice(beforeAllow);
    const allowCalls = await consolePage.evaluate("window.__verify.calls");
    const quoteCall = allowCalls.find((call) => call.tools.includes("website_quote_service"));
    const quoteResult = allowCalls.flatMap((call) => call.messages).find((message) => message.role === "tool" && String(message.content).includes("120000"));
    const leaks = leakedSecrets(allowRequests);
    const iframeOrigins = await consolePage.evaluate(`
      [...document.querySelectorAll('iframe')].map((frame) => frame.src)
    `);
    const readOnMovego = quoteCall?.origin === "127.0.0.1:8081"
      && allowRequests.some((request) => request.url.includes("/bridge/action-bridge.html"));
    record("allow-consent-card", allowCard.title.includes("MoveGo Transport") && allowCard.origin.includes("127.0.0.1:8081"), allowCard);
    record("allow-permits-peer-fetch", allowRequests.some((request) => request.url.includes("/agent-manifest.json")) && allowRequests.some((request) => request.url.includes("movego_transport")), allowRequests.map((request) => request.url));
    record("peer-quote-capability-executed", Boolean(quoteCall) && Boolean(quoteResult), {
      quoteTools: quoteCall?.tools || [],
      quoteOrigin: quoteCall?.origin || "",
      turn: allowTurn.text || allowTurn.error,
    });
    record("provider-read-runs-on-movego-origin", readOnMovego, {
      quoteOrigin: quoteCall?.origin || "",
      iframeOrigins,
      bridgeRequests: allowRequests.filter((request) => request.url.includes("/bridge/")).map((request) => request.url),
    });
    record("no-key-or-private-context-leaked-to-movego", !leaks.dummyKey && !leaks.privateMarker, leaks);

    // Partner booking confirm.
    await clearMovegoBookings(browser);
    await installScriptedModel(consolePage, "book", {
      partnerRequest: "Book TR-309 for 2 passengers on 2027-01-20.",
      idempotencyKey: "as_op_peer_book_v1",
    });
    await startTurn(consolePage, "Ask MoveGo Transport to book TR-309 for 2 passengers on 2027-01-20.");
    await clickConsent(consolePage, "allow");
    await consolePage.waitFor(`Boolean(document.querySelector('.ns-action-window button[data-d="open"]'))`, 20000);
    const windowPrompt = await consolePage.evaluate(`
      ({
        title: document.querySelector('.ns-action-window .ns-consent-title')?.textContent || '',
        origin: document.querySelector('.ns-action-window .ns-consent-sub')?.textContent || '',
      })
    `);
    await consolePage.evaluate(`document.querySelector('.ns-action-window button[data-d="open"]').click()`);
    const popup = await waitForPopup(browser);
    await popup.waitFor(`Boolean(document.querySelector('input[name="travellerName"]'))`);
    const popupOrigin = await popup.evaluate("location.origin");
    await popup.evaluate(`
      document.querySelector('input[name="travellerName"]').value = 'Verify Traveller';
      document.querySelector('form').requestSubmit();
      true;
    `);
    const bookTurn = await finishTurn(consolePage, 30000);
    const booked = await readMovegoBookings(browser);
    record("partner-write-opens-movego-window", windowPrompt.origin.includes("127.0.0.1:8081") && popupOrigin === "http://127.0.0.1:8081", {
      prompt: windowPrompt,
      popupOrigin,
    });
    record("partner-booking-persists-on-movego", booked.bookings.length === 1 && booked.bookings[0].idempotencyKey === "as_op_peer_book_v1", {
      bookings: booked.bookings.map((booking) => ({
        id: booking.providerOperationId,
        key: booking.idempotencyKey,
        status: booking.status,
      })),
      turn: bookTurn.text || bookTurn.error,
    });

    // Partner booking decline.
    await clearMovegoBookings(browser);
    await installScriptedModel(consolePage, "book", {
      partnerRequest: "Book TR-309 for 2 passengers on 2027-01-20.",
      idempotencyKey: "as_op_peer_decline_v1",
    });
    await startTurn(consolePage, "Ask MoveGo Transport to book TR-309 for 2 passengers on 2027-01-20.");
    await clickConsent(consolePage, "allow");
    await consolePage.waitFor(`Boolean(document.querySelector('.ns-action-window button[data-d="open"]'))`, 20000);
    await consolePage.evaluate(`document.querySelector('.ns-action-window button[data-d="open"]').click()`);
    const declinePopup = await waitForPopup(browser);
    await declinePopup.waitFor(`Boolean([...document.querySelectorAll('button')].find((button) => button.textContent === "Don't book"))`);
    await declinePopup.evaluate(`
      [...document.querySelectorAll('button')].find((button) => button.textContent === "Don't book").click();
      true;
    `);
    const declineBookTurn = await finishTurn(consolePage, 30000);
    const afterPartnerDecline = await readMovegoBookings(browser);
    record("declining-provider-confirmation-creates-no-booking", afterPartnerDecline.bookings.length === 0, {
      bookings: afterPartnerDecline.bookings,
      turn: declineBookTurn.text || declineBookTurn.error,
    });

    // Console cannot bypass provider confirmation: cancel the window prompt.
    await clearMovegoBookings(browser);
    await installScriptedModel(consolePage, "book", {
      partnerRequest: "Book TR-309 for 2 passengers on 2027-01-20.",
      idempotencyKey: "as_op_peer_cancel_v1",
    });
    await startTurn(consolePage, "Ask MoveGo Transport to book TR-309 for 2 passengers on 2027-01-20.");
    await clickConsent(consolePage, "allow");
    await consolePage.waitFor(`Boolean(document.querySelector('.ns-action-window button[data-d="cancel"]'))`, 20000);
    await consolePage.evaluate(`document.querySelector('.ns-action-window button[data-d="cancel"]').click()`);
    const cancelTurn = await finishTurn(consolePage, 30000);
    const afterCancel = await readMovegoBookings(browser);
    const consoleStorage = await consolePage.evaluate(`localStorage.getItem('movego.simulated.bookings.v1')`);
    record("console-cannot-bypass-provider-confirmation", afterCancel.bookings.length === 0 && consoleStorage == null, {
      movegoBookings: afterCancel.bookings.length,
      consoleStorage,
      turn: cancelTurn.text || cancelTurn.error,
    });

    // MoveGo page booking, idempotency and confirmation.
    await movegoPage.evaluate(`localStorage.removeItem('movego.simulated.bookings.v1'); true;`);
    await movegoPage.evaluate(`
      (() => {
        document.querySelector('#quote-form').requestSubmit();
        return true;
      })()
    `);
    const quoteText = await movegoPage.waitFor(`document.querySelector('#quote-result')?.textContent`);
    await movegoPage.evaluate(`
      (() => {
        const form = document.querySelector('#booking-form');
        form.serviceId.value = 'TR-309';
        form.pickupDate.value = '2027-01-20';
        form.passengerCount.value = '2';
        form.idempotencyKey.value = 'as_op_browser_v1';
        form.travellerName.value = 'Verify Traveller';
        form.requestSubmit();
        return true;
      })()
    `);
    const firstBookText = await movegoPage.waitFor(`document.querySelector('#booking-result')?.textContent`);
    await movegoPage.evaluate(`document.querySelector('#booking-form').requestSubmit(); true;`);
    const duplicateText = await movegoPage.evaluate(`document.querySelector('#booking-result')?.textContent`);
    const afterDuplicate = await movegoPage.evaluate(`JSON.parse(localStorage.getItem('movego.simulated.bookings.v1'))`);
    await movegoPage.evaluate(`
      (() => {
        const form = document.querySelector('#booking-form');
        form.serviceId.value = 'TR-410';
        form.pickupDate.value = '2027-01-21';
        form.passengerCount.value = '3';
        form.idempotencyKey.value = 'as_op_browser_v1';
        form.travellerName.value = 'Verify Traveller';
        form.requestSubmit();
        return true;
      })()
    `);
    const conflictText = await movegoPage.evaluate(`document.querySelector('#booking-result')?.textContent`);
    const afterConflict = await movegoPage.evaluate(`JSON.parse(localStorage.getItem('movego.simulated.bookings.v1'))`);
    record("page-quote", String(quoteText).includes("1200") || String(quoteText).includes("1,200"), quoteText);
    record("page-booking-persists", afterDuplicate.bookings.length === 1 && afterDuplicate.bookings[0].providerOperationId && afterDuplicate.bookings[0].status === "CONFIRMED", {
      firstBookText,
      duplicateText,
      booking: afterDuplicate.bookings[0],
    });
    record("page-duplicate-returns-original", afterDuplicate.bookings.length === 1 && String(duplicateText).includes(afterDuplicate.bookings[0].providerOperationId), duplicateText);
    record("page-conflict-rejected-original-unchanged", String(conflictText).includes("already used with a different request") && afterConflict.bookings.length === 1 && afterConflict.bookings[0].serviceId === "TR-309", {
      conflictText,
      booking: afterConflict.bookings[0],
    });

    await movegoPage.evaluate(`localStorage.removeItem('movego.simulated.bookings.v1'); true;`);
    await installScriptedModel(movegoPage, "create", { idempotencyKey: "as_op_page_decline_v1" });
    await startTurn(movegoPage, "Book TR-309 for 2 passengers on 2027-01-20.");
    await movegoPage.waitFor(`Boolean(document.querySelector('dialog.assistant-review'))`);
    const confirmDialog = await movegoPage.evaluate(`document.querySelector('dialog.assistant-review')?.innerText || ''`);
    await movegoPage.evaluate(`document.querySelector('dialog.assistant-review .assistant-decline').click()`);
    const pageDeclineTurn = await finishTurn(movegoPage);
    const afterPageDecline = await movegoPage.evaluate(`JSON.parse(localStorage.getItem('movego.simulated.bookings.v1') || '{"bookings":[]}').bookings.length`);
    record("page-confirmation-required-and-decline-creates-nothing", confirmDialog.includes("Create this simulated booking?") && afterPageDecline === 0, {
      confirmDialog,
      bookings: afterPageDecline,
      turn: pageDeclineTurn.text || pageDeclineTurn.error,
    });

    const criticalErrors = [...consolePage.errors, ...movegoPage.errors].filter((text) => !/favicon|Download the React DevTools/i.test(text));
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
    "AFTERSTATE Milestone 1 browser verification",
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
