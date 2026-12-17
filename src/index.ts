import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import express from "express";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ensureRepo, loadStore, updateRepo, type Store } from "./data.js";
import { ImageCache, safeImagePath } from "./images.js";
import { buildServer } from "./tools.js";

const env = process.env;
const PORT = Number(env.PORT ?? 3000);
const HOST = env.HOST ?? "0.0.0.0";
const REPO_DIR = path.resolve(env.REPO_DIR ?? "./5etools");
const REPO_URL = env.REPO_URL ?? "https://github.com/5etools-mirror-3/5etools-src.git";
const BRANCH = env.REPO_BRANCH ?? "main";
const REFRESH_HOURS = Number(env.REFRESH_HOURS ?? 24);
const SERVE_SITE = env.SERVE_SITE !== "false";
const TOKEN = env.MCP_TOKEN;
// claude.ai custom connectors can't send a static Authorization header, so a hard-to-guess
// path (e.g. /mcp/<random>) is the way to keep the endpoint private there.
const MCP_PATH = env.MCP_PATH ?? "/mcp";
const IMG_DIR = path.resolve(env.IMG_DIR ?? path.join(path.dirname(REPO_DIR), "img"));
const IMG_BASE = env.IMG_BASE ?? "https://raw.githubusercontent.com/5etools-mirror-3/5etools-img/main/";
const images = new ImageCache(IMG_DIR, IMG_BASE);
const ALLOWED_HOSTS = env.ALLOWED_HOSTS?.split(",").map((h) => h.trim()).filter(Boolean);

await ensureRepo(REPO_DIR, REPO_URL, BRANCH);
let store: Store = await loadStore(path.join(REPO_DIR, "data"));
const warmSearch = (s: Store) => {
  const t = Date.now();
  s.books.passages().then((p) => console.log(`indexed ${p.length} book passages in ${Date.now() - t} ms`), (err) => console.error("book index failed:", err));
};
warmSearch(store);
console.log(`loaded ${[...store.byCategory.values()].reduce((n, l) => n + l.length, 0)} entries`);

if (REFRESH_HOURS > 0) {
  setInterval(async () => {
    try {
      if (await updateRepo(REPO_DIR, BRANCH)) {
        store = await loadStore(path.join(REPO_DIR, "data"));
        warmSearch(store);
        console.log("data refreshed");
      }
    } catch (err) {
      console.error("refresh failed:", err);
    }
  }, REFRESH_HOURS * 3_600_000).unref();
}

const app = createMcpExpressApp({ host: HOST, allowedHosts: ALLOWED_HOSTS });

const authorized = (req: express.Request) => {
  if (!TOKEN) return true;
  const got = Buffer.from(req.headers.authorization ?? "");
  const want = Buffer.from(`Bearer ${TOKEN}`);
  return got.length === want.length && timingSafeEqual(got, want);
};

app.post(MCP_PATH, async (req, res) => {
  if (!authorized(req)) return void res.status(401).json({ error: "unauthorized" });
  const server = buildServer(() => store, images);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
  }
});

// Stateless server: no SSE stream or session to end.
app.all(MCP_PATH, (_req, res) => {
  res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
});

app.get("/healthz", (_req, res) => {
  res.json({ ok: true, loadedAt: store.loadedAt });
});

if (SERVE_SITE) {
  // The site loads pictures from /img; fetch each from the image repo on first request.
  app.get(/^\/img\/(.+)$/, async (req, res) => {
    const rel = safeImagePath(decodeURIComponent((req.params as Record<string, string>)[0]));
    const buf = rel && (await images.get(rel).catch(() => undefined));
    if (!rel || !buf) return void res.sendStatus(404);
    res.type(path.extname(rel)).set("Cache-Control", "public, max-age=604800").send(buf);
  });
  app.use(express.static(REPO_DIR, { index: "index.html", dotfiles: "ignore" }));
}

app.listen(PORT, HOST, () => {
  console.log(`MCP on http://${HOST}:${PORT}${MCP_PATH === "/mcp" ? "/mcp" : "/mcp/…"}${SERVE_SITE ? `, site on http://${HOST}:${PORT}/` : ""}`);
});

// Node as PID 1 in a container ignores SIGTERM by default.
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => process.exit(0));
