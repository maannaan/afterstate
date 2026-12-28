import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".hocon": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};
const WORKER_CSP = "default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'";

/** Loads one site into memory and serves it with the headers the official skill asks for. */
export function staticSite(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "agent-manifest.json"), "utf8"));
  const protocol = manifest.linking.protocol.replace(/-link\/v1$/, "");
  const publicPaths = new Set([
    "/agent-manifest.json",
    "/links.json",
    "/agent-mcp.json",
    `/.well-known/${protocol}.json`,
    `/.well-known/${protocol}-agent.json`,
    ...manifest.networks.map((network) => `/${network.hocon.replace(/^(\.\/|\/)+/, "")}`),
  ]);

  const assets = new Map();
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const urlPath = `/${path.relative(dir, file).split(path.sep).join("/")}`;
    const body = fs.readFileSync(file);
    const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    const headers = {
      "Content-Type": type,
      "Cache-Control": urlPath.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      ETag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`,
      Vary: "Accept-Encoding",
    };
    if (publicPaths.has(urlPath)) headers["Access-Control-Allow-Origin"] = "*";
    if (urlPath === "/runtime/sandbox-worker.js") headers["Content-Security-Policy"] = WORKER_CSP;
    const compress = body.length > 1024 && /text|json|svg/.test(type);
    assets.set(urlPath, {
      headers,
      body,
      br: compress ? brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }) : null,
      gzip: compress ? gzipSync(body) : null,
    });
  }

  return (request, response, pathname) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" });
      response.end();
      return;
    }
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      response.writeHead(400);
      response.end();
      return;
    }
    const asset = assets.get(decoded.endsWith("/") ? `${decoded}index.html` : decoded);
    if (!asset) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      response.end("Not found");
      return;
    }
    if (request.headers["if-none-match"] === asset.headers.ETag) {
      response.writeHead(304, asset.headers);
      response.end();
      return;
    }
    const accepted = String(request.headers["accept-encoding"] || "");
    const encoding = asset.br && /\bbr\b/.test(accepted) ? "br" : asset.gzip && /\bgzip\b/.test(accepted) ? "gzip" : null;
    const body = encoding ? asset[encoding] : asset.body;
    response.writeHead(200, {
      ...asset.headers,
      ...(encoding ? { "Content-Encoding": encoding } : {}),
      "Content-Length": body.length,
    });
    response.end(request.method === "HEAD" ? undefined : body);
  };
}
