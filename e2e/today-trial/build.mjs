// Standalone offline exercises. Bind real screens to fictional reads at build
// time. Nothing here is imported by the deployed app.
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

const local = (path) => fileURLToPath(new URL(path, import.meta.url));
const reads = local("./reads.ts");
const baseline = process.argv.includes("--baseline");
const portfolio = process.argv.includes("--portfolio");
const readiness = process.argv.includes("--readiness");
const saasDemo = process.argv.includes("--saas-demo");
if ([portfolio, baseline, readiness, saasDemo].filter(Boolean).length > 1)
  throw new Error("Choose one exercise");
const reference = "afa4e9c0072dcedb2973aece51fa94c035eaf45f";
const todayFile = local("../../src/routes/today.tsx").replaceAll("\\", "/");
const result = await build({
  configFile: false,
  envDir: false,
  publicDir: false,
  plugins: [
    baseline && {
      name: "trial-original-today",
      enforce: "pre",
      load(id) {
        if (id.replaceAll("\\", "/") === todayFile) {
          return execFileSync("git", ["show", reference + ":src/routes/today.tsx"], {
            encoding: "utf8",
          });
        }
      },
    },
    react(),
    tailwind(),
  ],
  resolve: {
    alias: {
      ...(readiness
        ? {
            "./portfolio-server": local("../readiness-trial/fixtures.ts"),
            "../portfolio-server": local("../readiness-trial/fixtures.ts"),
          }
        : {}),
      ...(portfolio ? { "./server-fns": local("../portfolio-trial/fixtures.ts") } : {}),
      "@/features/annual-return/server-fns": reads,
      "@/features/annual-return/work-views-other-server": reads,
      "@/features/operations/today-reminders-server": reads,
      "@": local("../../src"),
    },
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __BASELINE__: JSON.stringify(baseline),
  },
  build: {
    write: false,
    cssCodeSplit: false,
    lib: {
      entry: local(
        saasDemo
          ? "../saas-demo/entry.tsx"
          : readiness
            ? "../readiness-trial/entry.tsx"
            : portfolio
              ? "../portfolio-trial/entry.tsx"
              : "./entry.tsx",
      ),
      name: "TodayTrial",
      formats: ["iife"],
    },
  },
});
const output = (Array.isArray(result) ? result[0] : result).output;
const js = output.find((f) => f.type === "chunk" && f.isEntry);
const css = output.find((f) => f.fileName.endsWith(".css"));
if (
  !js ||
  !css ||
  js.imports.length ||
  js.dynamicImports.length ||
  js.moduleIds.some((id) =>
    /\/src\/server\/|\/today-reminders-server\.ts$|\/portfolio-server\.ts$|\/server-fns\.ts$/.test(
      id.replaceAll("\\", "/"),
    ),
  )
) {
  throw new Error("Expected a standalone client-only trial with fixture reads");
}
const html = `<!doctype html><html lang="zh-HK"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">
<title>${saasDemo ? "互動產品示範" : readiness ? "客戶組合與例外" : portfolio ? "匯入主要聯絡人" : "今日工作"} · ComSec OS 離線演練</title><style>${css.source}
body{margin:0} #trial{max-width:1160px;margin:auto}
.trial-banner{display:flex;align-items:center;gap:8px 16px;flex-wrap:wrap;padding:14px 24px;border-bottom:1px solid var(--border);font-size:14px}
.trial-banner div{flex:1;min-width:9rem}.trial-banner small{display:block;color:var(--muted-foreground);margin-top:3px}
.trial-case{margin:24px;display:grid;gap:16px}.trial-case h1{font-size:24px;font-weight:600}
.trial-case a{justify-self:start}
</style></head><body><div id="trial"></div>
<script>${js.code.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
const directory = saasDemo
  ? "saas-demo"
  : readiness
    ? "readiness-trial"
    : portfolio
      ? "portfolio-trial"
      : "today-trial";
await mkdir(local("../../logs/" + directory + "/"), { recursive: true });
if (readiness)
  await copyFile(
    local("../readiness-trial/scorecard.html"),
    local("../../logs/readiness-trial/scorecard.html"),
  );
const target = baseline ? "before.html" : "index.html";
await writeFile(local("../../logs/" + directory + "/" + target), html);
console.log("Built logs/" + directory + "/" + target);
