import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { Registry, SubscriptionConflict } from "./registry.ts";
import type { Provider } from "./model.ts";
import { BackupMonitor, BackupConflict, type BackupProvider } from "./backup-monitor.ts";

type Assets = Map<string, { type: string; body: string | Uint8Array }>;
export async function buildClient() {
  const result = await build({
    configFile: false,
    envDir: false,
    publicDir: false,
    logLevel: "error",
    plugins: [react()],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      cssCodeSplit: false,
      lib: {
        entry: fileURLToPath(new URL("./entry.tsx", import.meta.url)),
        formats: ["iife"],
        name: "FirmAdmin",
      },
    },
  });
  if ("close" in result) throw Error("Unexpected build watcher");
  const output = (Array.isArray(result) ? result[0] : result).output;
  const js = output.find((f) => f.type === "chunk" && f.isEntry),
    css = output.find((f) => f.type === "asset" && f.fileName.endsWith(".css"));
  if (
    !js ||
    js.type !== "chunk" ||
    !css ||
    css.type !== "asset" ||
    js.moduleIds.some((id) =>
      /src\/server|local-provider\.ts|registry\.ts|server-fns\.ts/.test(id.replaceAll("\\", "/")),
    )
  )
    throw Error("Invalid standalone client");
  const html = `<!doctype html><html lang="zh-HK"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>事務所管理 · ComSec OS</title><link rel="stylesheet" href="/app.css"><script src="/app.js" defer></script></head><body><div id="root"></div></body></html>`;
  return new Map<string, { type: string; body: string | Uint8Array }>([
    ["/", { type: "text/html", body: html }],
    ["/app.js", { type: "application/javascript", body: js.code }],
    ["/app.css", { type: "text/css", body: css.source }],
  ]);
}
async function body(req: IncomingMessage) {
  let text = "";
  req.setEncoding("utf8");
  for await (const part of req) {
    text += part;
    if (text.length > 4096) throw Error("Body too large");
  }
  return JSON.parse(text);
}
export async function startConsole(
  root: string,
  provider: Provider,
  assets: Assets,
  backupProvider?: BackupProvider,
) {
  const registry = new Registry(root);
  registry.recheckReady();
  const backups = new BackupMonitor(root);
  let link: string | null = randomBytes(32).toString("hex");
  const token = randomBytes(32).toString("hex");
  const linkExpiry = Date.now() + 10 * 60000;
  let host = "",
    expires = 0,
    failed = false,
    backupFailed = false;
  const work = () =>
    registry.drain(provider).catch(() => {
      failed = true;
    });
  const backupWork = () =>
    backupProvider
      ? backups
          .drain(backupProvider, () => registry.list())
          .catch(() => {
            backupFailed = true;
          })
      : Promise.resolve();
  const server = createServer(async (req, res) => {
    const send = (status: number, value: unknown = {}) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; connect-src 'self'; style-src 'self'; script-src 'self'; img-src data:; font-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    if (!host || req.headers.host !== host || req.socket.remoteAddress !== "127.0.0.1")
      return send(403);
    const path = req.url ?? "";
    const asset = assets.get(path);
    if (req.method === "GET" && asset) {
      res.writeHead(200, { "Content-Type": asset.type + "; charset=utf-8" });
      res.end(asset.body);
      return;
    }
    const post = req.method === "POST";
    if (
      post &&
      (req.headers.origin !== "http://" + host ||
        req.headers["content-type"] !== "application/json")
    )
      return send(403);
    try {
      if (path === "/session" && post) {
        const { code } = await body(req);
        if (!link || Date.now() >= linkExpiry || code !== link) return send(403);
        link = null;
        expires = Date.now() + 8 * 3600000;
        return send(200, { token });
      }
      if (!expires || Date.now() >= expires || req.headers.authorization !== "Bearer " + token)
        return send(403);
      if (failed) return send(503);
      if (path === "/firms" && req.method === "GET") return send(200, registry.list());
      if (path === "/firms" && post) {
        const data = await body(req);
        const job = registry.submit(data);
        send(202, { id: job.id });
        void work();
        return;
      }
      if (path === "/backups" && req.method === "GET")
        return send(
          200,
          registry.list().map((firm) => backups.get(firm.id)),
        );
      if (path === "/backups" && post) {
        if (!backupProvider || backupFailed) return send(503);
        const data = await body(req);
        const firm = registry.list().find((item) => item.id === data?.firmId);
        if (!firm) return send(400);
        const state = backups.submit(firm, data);
        send(202, { firmId: state.firmId, revision: state.revision });
        void backupWork();
        return;
      }
      send(404);
    } catch (error) {
      send(error instanceof SubscriptionConflict || error instanceof BackupConflict ? 409 : 400);
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Expected loopback");
  host = `127.0.0.1:${address.port}`;
  void work();
  return {
    url: `http://${host}/#${link}`,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await work();
      await backupWork();
      const rows = registry.list();
      backups.close();
      registry.close();
      return rows;
    },
  };
}
