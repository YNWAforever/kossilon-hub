import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { startConsole, buildClient } from "./server.ts";
import { localProvider } from "./local-provider.ts";
import { Registry } from "./registry.ts";

const root = fileURLToPath(new URL("../../logs/e5-registry/", import.meta.url));
mkdirSync(root, { recursive: true, mode: 0o700 });
if (process.argv.includes("--dispose")) {
  const registry = new Registry(root);
  try {
    const local = await localProvider();
    for (const f of registry.list()) {
      await local.dispose(f);
      registry.markDisposed(f.id);
    }
    console.log(
      "Verified removal of registered fictional containers. The local history is retained.",
    );
  } finally {
    registry.close();
  }
} else {
  if (!process.stdout.isTTY) throw Error("Start the console from a private interactive terminal.");
  let local: Awaited<ReturnType<typeof localProvider>> | undefined;
  const app = await startConsole(
    root,
    async (step, f) => {
      local ??= await localProvider();
      return local.run(step, f);
    },
    await buildClient(),
  );
  console.log("Open this single-use link locally. Keep it private.\n" + app.url);
  const stop = async () => {
    await app.close();
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
