/**
 * Milestone 6 browser verification.
 *
 * Drives the recovery console the way a visitor does: creates trips, grants
 * consent, confirms in provider windows, reconciles and approves recovery.
 * No model is involved.
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findChrome } from "./chrome-path.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reportDir = process.env.AFTERSTATE_REPORT_DIR || path.join(root, "docs/verification/milestone-6");
const chromePath = findChrome();
const debugPort = 9336;
const target = (id, local) => process.env[`AFTERSTATE_${id.toUpperCase()}_ORIGIN`] || local;
const O = { console: target("console", "http://localhost:8080"), movego: target("movego", "http://127.0.0.1:8081"), skyroute: target("skyroute", "http://127.0.0.1:8082"), coaststay: target("coaststay", "http://127.0.0.1:8083") };
const consoleUrl = `${O.console}/`;
const API = `${process.env.AFTERSTATE_CONSOLE_ORIGIN || "http://127.0.0.1:8090"}/api/v1`;
const PROVIDERS = {
  skyroute: { id: "skyroute", name: "SkyRoute Flights", origin: O.skyroute, host: new URL(O.skyroute).host, url: `${O.skyroute}/` },
  coaststay: { id: "coaststay", name: "CoastStay Hotels", origin: O.coaststay, host: new URL(O.coaststay).host, url: `${O.coaststay}/` },
  movego: { id: "movego", name: "MoveGo Transport", origin: O.movego, host: new URL(O.movego).host, url: `${O.movego}/` },
};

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

async function run() {
  await mkdir(reportDir, { recursive: true });
  const profile = await mkdtemp(path.join(os.tmpdir(), "afterstate-m6-verify-"));
  const downloads = await mkdtemp(path.join(os.tmpdir(), "afterstate-m6-downloads-"));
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
  const results = { mode: "console-ui", liveModel: false, checks: [] };
  const record = (name, ok, detail) => results.checks.push({ name, ok: Boolean(ok), detail });
  let browser;
  let page;
  const shot = async (name) => {
    await page.evaluate("window.scrollTo(0, 0); true");
    const { data } = await page.send("Page.captureScreenshot", { format: "png" });
    await writeFile(path.join(reportDir, `${name}.png`), Buffer.from(data, "base64"));
  };
  try {
    const version = await waitForJson(`http://127.0.0.1:${debugPort}/json/version`);
    browser = new CdpClient(version.webSocketDebuggerUrl);
    await browser.connect();
    await browser.send("Target.setDiscoverTargets", { discover: true });
    await browser.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
    for (const id of Object.keys(PROVIDERS)) await api("POST", `/demo/providers/${id}/faults`, { fault: "CLEAR" });
    page = await openPage(browser, consoleUrl);
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    const c = ui(page);
    tokenSource = () => page.evaluate(`(() => {
      const id = JSON.parse(localStorage.getItem("afterstate.current") || "null");
      return JSON.parse(localStorage.getItem("afterstate.tokens") || "{}")[id] || "";
    })()`);
    await page.waitFor(`document.querySelector('#backend-status')?.innerText.includes('online')`);

    const newTrip = async (only) => {
      await c.tab("trip");
      await page.waitFor(`Boolean(document.querySelector('form.form'))`);
      if (only) {
        await page.evaluate(`(() => {
          for (const label of document.querySelectorAll('label.check')) {
            const input = label.querySelector('input');
            if (!${q(only)}.includes(label.textContent.trim()) && input.checked) input.click();
          }
          return true;
        })()`);
      }
      await c.click("form.form", "Create trip");
      await page.waitFor(`Boolean(document.querySelector('#providers-heading'))`);
      return c.workflowId();
    };
    const allow = async (id) => {
      await c.click(card(id), "Allow contact");
      await page.waitFor(`document.querySelector(${q(card(id))}).innerText.includes('Consent given')`);
    };
    const acceptTerms = async (id) => {
      await c.tab("providers");
      await c.click(card(id), "Get quote");
      await c.click(card(id), "Accept terms");
      await page.waitFor(`document.querySelector('[data-testid="notice"]')?.innerText.includes('accepted')`);
      await c.tab("execution");
      await c.status(id, "AUTHORIZED");
    };
    const confirmIn = async (id, scope, choice = "confirm") => {
      const provider = PROVIDERS[id];
      await c.click(scope, `Open ${provider.name} to confirm`);
      const popup = await waitForPopup(browser, provider);
      await popup.waitFor(`Boolean(document.querySelector('main button'))`);
      const origin = await popup.evaluate("location.origin");
      if (choice === "close") {
        await browser.send("Target.closeTarget", { targetId: popup.targetId });
      } else if (choice === "decline") {
        await popup.evaluate(`[...document.querySelectorAll('main button')].find((b) => b.type === 'button' && /Don't|Keep/.test(b.textContent)).click(); true`);
      } else if (choice === "cancel") {
        await popup.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel simulated booking').click(); true`);
      } else {
        await popup.evaluate(`document.querySelector('input[name="travellerName"]').value = 'Verify Traveller'; document.querySelector('form').requestSubmit(); true`);
      }
      const notice = await c.notice();
      await c.idle();
      return { origin, notice };
    };
    const fault = async (id, name) => {
      await page.evaluate(`document.querySelector('details.demo').open = true; true`);
      await page.waitFor(`!document.querySelector('[data-faults="${id}"] select').disabled`);
      await c.fill(`[data-faults="${id}"] select`, name);
      await page.waitFor(`document.querySelector('[data-testid="notice"]')?.innerText.includes('demo faults')`);
    };

    // Validation and consent.
    await c.fill('input[name="endDate"]', "2027-01-19");
    await c.click("form.form", "Create trip");
    record("trip-form-validates-dates", (await c.text("form.form")).includes("return date must be after"), await c.text("form.form .error"));
    await c.fill('input[name="endDate"]', "2027-01-23");
    await shot("01-trip");
    const before = page.requests.length;
    const tripA = await newTrip();
    await sleep(500);
    const contacted = page.requests.slice(before).filter((r) => /127\.0\.0\.1:808[123]/.test(r.url));
    const frames = await page.evaluate(`document.querySelectorAll('iframe').length`);
    const providerText = await c.text(card("skyroute"));
    record("no-provider-contact-before-consent", contacted.length === 0 && frames === 0, { contacted: contacted.length, frames });
    record("consent-card-shows-origin-and-network", providerText.includes(O.skyroute) && providerText.includes("skyroute_flights") && providerText.includes("No consent"), providerText.slice(0, 200));
    await c.click(card("movego"), "Don't contact");
    record("consent-can-be-declined", (await c.text(card("movego"))).includes("Declined"), "Declined");

    // Scenario A.
    for (const id of Object.keys(PROVIDERS)) {
      await c.tab("providers");
      await allow(id);
      await acceptTerms(id);
      const done = await confirmIn(id, card(id));
      await c.status(id, "SUCCEEDED");
      record(`a-${id}-confirmed-on-provider-origin`, done.origin === PROVIDERS[id].origin, done);
    }
    await shot("02-execution");

    // Scenario E.
    await page.evaluate(`document.querySelector('details.demo').open = true; true`);
    await c.click('[data-faults="movego"]', "Resend same request");
    const dup = await c.notice();
    const opsA = await api("GET", `/workflows/${tripA}/operations`);
    record("e-duplicate-request-reuses-operation", dup.includes("Duplicate request recognised") && opsA.length === 3, { dup, operations: opsA.length });

    await page.evaluate(`document.querySelector(${q(`${card("skyroute")} button.link`)}).click(); true`);
    await page.waitFor(`Boolean(document.querySelector('dialog.evidence-panel[open]'))`);
    const evidenceText = await c.text("dialog.evidence-panel");
    record("evidence-panel-shows-verified-receipt", evidenceText.includes("Verified") && evidenceText.includes("Matches") && evidenceText.includes("skyroute-ed25519"), evidenceText.slice(0, 160));
    await shot("03-evidence");
    await c.click("dialog.evidence-panel", "Close");

    await c.tab("itinerary");
    await page.waitFor(`Boolean(document.querySelector('[data-testid="confirmed-total"]'))`);
    const total = await c.text('[data-testid="confirmed-total"]');
    record("a-itinerary-total", total.includes("25,700"), total);
    await shot("04-itinerary");
    await c.click("main", "Download JSON report");
    let files = [];
    for (let i = 0; i < 40 && !files.some((f) => f.endsWith(".json")); i += 1) {
      await sleep(150);
      files = await readdir(downloads);
    }
    const reportFile = files.find((f) => f.endsWith(".json"));
    const report = reportFile ? JSON.parse(await readFile(path.join(downloads, reportFile), "utf8")) : null;
    record("json-report-downloads", report?.workflow.id === tripA && report.itinerary.length === 3 && report.evidence.length === 3 && report.events.length > 0,
      report && { itinerary: report.itinerary.length, evidence: report.evidence.length, events: report.events.length });

    // Approved cancellation.
    await c.tab("recovery");
    const skyOp = opsA.find((op) => op.providerId === "skyroute");
    const skyCard = `[data-operation="${skyOp.id}"]`;
    await c.click(skyCard, "Review cancellation");
    await c.click(`${skyCard} [data-proposal="CANCEL"]`, "Approve");
    const cancelled = await confirmIn("skyroute", skyCard, "cancel");
    const afterCancel = await api("GET", `/workflows/${tripA}`);
    record("approved-cancellation-refunds", cancelled.notice.includes("cancellation confirmed") && afterCancel.confirmedTotalMinor === 2570000 - 900000, { notice: cancelled.notice, total: afterCancel.confirmedTotalMinor });

    // Scenario B: reject then approve.
    const tripB = await newTrip(["Transfer"]);
    await allow("movego");
    await acceptTerms("movego");
    await fault("movego", "REJECT_NEXT");
    await confirmIn("movego", card("movego"));
    await c.status("movego", "FAILED");
    await c.tab("recovery");
    await page.waitFor(`Boolean(document.querySelector('[data-proposal="REPLACE"]'))`);
    const replaceText = await c.text('[data-proposal="REPLACE"]');
    record("b-replacement-shows-cost-and-origin", replaceText.includes("1,800") && replaceText.includes(O.movego) && replaceText.includes("TR-410"), replaceText.slice(0, 220));
    await shot("05-recovery-replace");
    await c.click('[data-proposal="REPLACE"]', "Reject");
    const rejected = await c.notice();
    const opsB = await api("GET", `/workflows/${tripB}/operations`);
    record("b-rejecting-recovery-sends-nothing", rejected.includes("Proposal rejected") && opsB.length === 1, { rejected, operations: opsB.length });

    const tripB2 = await newTrip(["Transfer"]);
    await allow("movego");
    await acceptTerms("movego");
    await fault("movego", "REJECT_NEXT");
    await confirmIn("movego", card("movego"));
    await c.status("movego", "FAILED");
    await c.tab("recovery");
    await c.click('[data-proposal="REPLACE"]', "Approve");
    await confirmIn("movego", ".recovery-card");
    const summaryB2 = await api("GET", `/workflows/${tripB2}/recovery`);
    record("b-approved-replacement-confirmed", summaryB2.health === "COMPLETED" && summaryB2.workflow.confirmedTotalMinor === 180000, { health: summaryB2.health, total: summaryB2.workflow.confirmedTotalMinor });

    // Scenario C.
    const tripC = await newTrip(["Transfer"]);
    await allow("movego");
    await acceptTerms("movego");
    await fault("movego", "DROP_RESPONSE");
    await confirmIn("movego", card("movego"));
    await c.status("movego", "UNKNOWN");
    await c.tab("recovery");
    await page.waitFor(`Boolean(document.querySelector('.recovery-card[data-status="UNKNOWN"]'))`);
    const unknownText = await c.text(".recovery-card");
    record("c-unknown-is-explained", unknownText.includes("lost on the way back") && unknownText.includes("Whether the provider created this booking") && !unknownText.includes("Approve"), unknownText.slice(0, 300));
    await shot("06-recovery-unknown");
    await fault("movego", "STATUS_UNAVAILABLE");
    await c.click(".recovery-card", "Check with MoveGo Transport");
    const stillUnknown = await c.notice();
    record("c-unavailable-status-stays-unknown", stillUnknown.includes("outcome unknown"), stillUnknown);
    await fault("movego", "CLEAR");
    await c.click(".recovery-card", "Check with MoveGo Transport");
    await page.waitFor(`document.querySelector('[data-testid="notice"]')?.innerText.includes('booking confirmed')`);
    const opsC = await api("GET", `/workflows/${tripC}/operations`);
    record("c-reconciled-to-one-booking", opsC.length === 1 && opsC[0].status === "SUCCEEDED", opsC.map((op) => op.status));

    // Scenario D.
    await fault("movego", "CONTRADICTORY_STATUS");
    await c.click(".recovery-card", "Check with MoveGo Transport");
    await page.waitFor(`Boolean(document.querySelector('.recovery-card[data-status="MANUAL_REVIEW"]'))`);
    const reviewText = await c.text(".recovery-card");
    record("d-contradiction-needs-manual-review", reviewText.includes("contradict") && !reviewText.includes("Approve"), reviewText.slice(0, 240));
    await shot("07-manual-review");
    await fault("movego", "CLEAR");

    // Decline and closed window.
    const tripD = await newTrip(["Flight", "Stay"]);
    await allow("skyroute");
    await acceptTerms("skyroute");
    await confirmIn("skyroute", card("skyroute"), "decline");
    await c.status("skyroute", "FAILED");
    record("declining-in-provider-window-is-a-signed-failure", true, "FAILED");
    await c.tab("providers");
    await allow("coaststay");
    await acceptTerms("coaststay");
    await confirmIn("coaststay", card("coaststay"), "close");
    await c.status("coaststay", "UNKNOWN");
    record("closed-provider-window-is-unknown", true, "UNKNOWN");

    // Reload keeps the trip and asks for consent again.
    await page.send("Page.reload");
    await sleep(400);
    await c.status("coaststay", "UNKNOWN");
    await c.tab("providers");
    const reloaded = await c.text(card("coaststay"));
    record("reload-restores-trip-without-consent", (await c.workflowId()) === tripD && reloaded.includes("No consent"), reloaded.slice(0, 80));

    const assistantState = await page.evaluate(`import('/script.js').then((m) => m.App.page.getState().currentTrip)`);
    record("assistant-sees-current-trip", assistantState?.workflowId === tripD && assistantState.health === "RECONCILING", assistantState);

    // Mobile layout.
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const overflow = {};
    for (const tab of ["trip", "providers", "execution", "recovery", "itinerary"]) {
      await c.tab(tab);
      await sleep(150);
      overflow[tab] = await page.evaluate(`document.querySelector('main.shell').scrollWidth - document.querySelector('main.shell').clientWidth`);
    }
    await shot("08-mobile-itinerary");
    record("mobile-layout-fits", Object.values(overflow).every((value) => value <= 1), overflow);

    const errors = page.errors.filter((text) => !/favicon|Download the React DevTools/i.test(text));
    record("no-critical-browser-errors", errors.length === 0, errors);
  } catch (error) {
    results.error = String(error && error.stack || error);
    if (page) {
      results.pageText = await page.evaluate("document.querySelector('main')?.innerText").catch(() => null);
      await shot("failure").catch(() => {});
    }
  } finally {
    tokenSource = async () => "";
    for (const id of Object.keys(PROVIDERS)) await api("POST", `/demo/providers/${id}/faults`, { fault: "CLEAR" }).catch(() => {});
    browser?.close();
    chrome.kill("SIGTERM");
  }
  results.passed = !results.error && results.checks.every((check) => check.ok);
  await writeFile(path.join(reportDir, "browser-tests.json"), JSON.stringify(results, null, 2));
  const lines = [
    "AFTERSTATE Milestone 6 console verification (headless Chrome, no model)",
    ...results.checks.map((check) => `${check.ok ? "PASS" : "FAIL"}  ${check.name}\n        ${JSON.stringify(check.detail)}`),
    results.error ? `ERROR  ${results.error}\n${results.pageText ?? ""}` : "",
    `Result: ${results.passed ? "PASS" : "FAIL"} (${results.checks.filter((check) => check.ok).length}/${results.checks.length})`,
  ];
  await writeFile(path.join(reportDir, "browser-tests.txt"), lines.join("\n") + "\n");
  process.stdout.write(lines.join("\n") + "\n");
  process.exit(results.passed ? 0 : 1);
}

await run();
