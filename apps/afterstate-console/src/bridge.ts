/**
 * Talks to each provider through the official runtime's action bridge.
 * Reads run in a hidden frame on the provider origin. Writes run in the
 * provider's own top-level window, where the visitor confirms them.
 */

type BridgeClient = {
  connect(popup?: boolean, signal?: AbortSignal): Promise<void>;
  request(type: string, payload?: unknown): Promise<unknown>;
  dispose(): void;
};

type Transport = {
  ActionBridgeClient: new (url: string, brand: string) => BridgeClient;
  sameOriginAsset(base: string, path: string): string;
  setActionWindowPrompt(prompt: (request: { url: string; origin: string }) => Promise<Window>): void;
};

export type BridgeAction = { name: string; description: string; effect: string };

export type ProviderConnection = {
  origin: string;
  bridgeUrl: string;
  network: string;
  brand: string;
  actions: BridgeAction[];
};

let transportPromise: Promise<Transport> | null = null;
const openedWindows = new Map<string, Window>();

function transport(): Promise<Transport> {
  // A separate module instance gives the console its own window prompt and
  // leaves the assistant's prompt untouched.
  const url = new URL("./runtime/action-transport.js?caller=console", document.baseURI).href;
  transportPromise ??= (import(/* @vite-ignore */ url) as Promise<Transport>).then((module) => {
    module.setActionWindowPrompt(async ({ url: target }) => {
      const popup = openedWindows.get(target);
      openedWindows.delete(target);
      if (!popup) throw new Error("The provider window was not opened; no action was sent.");
      return popup;
    });
    return module;
  });
  transportPromise.catch(() => {
    transportPromise = null;
  });
  return transportPromise;
}

export function preloadBridge() {
  void transport().catch(() => undefined);
}

export async function discoverProvider(origin: string, expectedNetwork: string, required: string[] = []): Promise<ProviderConnection> {
  const module = await transport();
  let manifest: { brand?: string; networks?: Array<{ name: string }>; actions?: { version?: number; bridge?: string } };
  try {
    const response = await fetch(`${origin}/agent-manifest.json`, { signal: AbortSignal.timeout(8000), redirect: "error" });
    if (!response.ok) throw new Error(String(response.status));
    manifest = await response.json();
  } catch {
    throw new Error(`${origin} did not answer with its agent manifest.`);
  }
  if (!manifest || manifest.actions?.version !== 1 || typeof manifest.actions.bridge !== "string") {
    throw new Error(`${origin} does not publish an action bridge.`);
  }
  const network = Array.isArray(manifest.networks) ? (manifest.networks[0]?.name ?? "") : "";
  if (network !== expectedNetwork) throw new Error(`${origin} publishes an unexpected network.`);
  const bridgeUrl = module.sameOriginAsset(origin, manifest.actions.bridge);
  const brand = typeof manifest.brand === "string" ? manifest.brand.slice(0, 80) : origin;
  const client = new module.ActionBridgeClient(bridgeUrl, brand);
  try {
    await client.connect(false);
    const catalog = await client.request("catalog");
    if (!Array.isArray(catalog) || catalog.length === 0 || catalog.length > 100) throw new Error(`${origin} shares no usable actions with this console.`);
    const actions = (catalog as BridgeAction[])
      .filter((item) => item && typeof item.name === "string" && typeof item.effect === "string")
      .map(({ name, description, effect }) => ({ name, description: String(description ?? ""), effect }));
    const missing = required.filter((name) => !actions.some((action) => action.name === name));
    if (missing.length > 0) throw new Error(`${origin} does not offer ${missing.join(", ")}.`);
    return { origin, bridgeUrl, network, brand, actions };
  } finally {
    client.dispose();
  }
}

export async function readAction<T>(connection: ProviderConnection, name: string, args: Record<string, unknown>): Promise<T> {
  const action = connection.actions.find((item) => item.name === name);
  if (!action || action.effect !== "read") throw new Error(`${name} is not a read action on ${connection.origin}.`);
  const module = await transport();
  const client = new module.ActionBridgeClient(connection.bridgeUrl, connection.brand);
  try {
    await client.connect(false);
    return (await client.request("execute", { name, args, requestId: crypto.randomUUID(), slyData: {} })) as T;
  } finally {
    client.dispose();
  }
}

export type WriteSession = {
  execute(name: string, args: Record<string, unknown>): Promise<unknown>;
  close(): void;
};

/**
 * Must be called directly from a click so the browser allows the popup.
 * Resolves once the provider window is connected and before anything is sent.
 */
export function openWriteSession(connection: ProviderConnection): Promise<WriteSession> {
  const popup = window.open(connection.bridgeUrl, "_blank", "popup,width=700,height=650");
  if (!popup) return Promise.reject(new Error("The browser blocked the provider window. Allow popups for this page and try again."));
  openedWindows.set(connection.bridgeUrl, popup);
  return (async () => {
    let client: BridgeClient | null = null;
    let timer = 0;
    try {
      const module = await transport();
      client = new module.ActionBridgeClient(connection.bridgeUrl, connection.brand);
      const closed = new Promise<never>((_, reject) => {
        timer = window.setInterval(() => {
          if (popup.closed) reject(new Error("The provider window was closed before anything was sent."));
        }, 300);
      });
      closed.catch(() => undefined);
      await Promise.race([client.connect(true), closed]);
      const connected = client;
      return {
        execute: (name, args) => connected.request("execute", { name, args, requestId: crypto.randomUUID(), slyData: {} }),
        close: () => connected.dispose(),
      };
    } catch (error) {
      openedWindows.delete(connection.bridgeUrl);
      client?.dispose();
      popup.close();
      throw error;
    } finally {
      window.clearInterval(timer);
    }
  })();
}
