export const SITES = {
  console: { dir: "apps/afterstate-console/dist", network: "afterstate_console", local: "http://localhost:8080" },
  movego: { dir: "apps/providers/movego-transport", network: "movego_transport", local: "http://127.0.0.1:8081", signer: "http://127.0.0.1:9081" },
  skyroute: { dir: "apps/providers/skyroute-flights", network: "skyroute_flights", local: "http://127.0.0.1:8082", signer: "http://127.0.0.1:9082" },
  coaststay: { dir: "apps/providers/coaststay-hotels", network: "coaststay_hotels", local: "http://127.0.0.1:8083", signer: "http://127.0.0.1:9083" },
};

export const PROVIDER_IDS = ["movego", "skyroute", "coaststay"];

/** Reads AFTERSTATE_<SITE>_ORIGIN for the four sites. */
export function originsFromEnv(env = process.env) {
  const origins = {};
  for (const id of Object.keys(SITES)) {
    const name = `AFTERSTATE_${id.toUpperCase()}_ORIGIN`;
    if (!env[name]) throw new Error(`${name} is required.`);
    const url = new URL(env[name]);
    const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname.endsWith(".localhost");
    if (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) throw new Error(`${name} must use https.`);
    if (url.pathname !== "/" || url.search || url.hash || url.username) throw new Error(`${name} must be a bare origin.`);
    origins[id] = url.origin;
  }
  if (new Set(Object.values(origins)).size !== Object.keys(SITES).length) throw new Error("Each site needs its own origin.");
  return origins;
}
