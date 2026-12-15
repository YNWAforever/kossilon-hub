import { DurableObject } from "cloudflare:workers";
import { handleApi, type ScannerEnv } from "../../handler.ts";
import {
  jsonResponse,
  MAX_INPUT_BYTES,
  parseContainerScanResult,
  publicScanResult,
  RECEIPT_TTL_MS,
  sha256Hex,
  validChecksum,
  validReference,
  type ContainerScanResult,
  type ProviderReceipt,
} from "../../policy.ts";

const PORT = 8080;
const INACTIVITY_TIMEOUT_MS = 2 * 60 * 1000;
const STARTUP_ATTEMPTS = 150;
type StoredReceipt = ProviderReceipt & { expiresAt: number };

interface Env extends ScannerEnv {
  SCANNER: DurableObjectNamespace<ScannerContainer>;
  SCANNER_API_KEY: string;
}

export class ScannerContainer extends DurableObject<Env> {
  private starting: Promise<void> | undefined;
  private monitoring: Promise<void> | undefined;
  private scanTail: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS));
      this.observeExit();
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      try {
        await this.ensureStarted();
        const response = await this.ctx
          .container!.getTcpPort(PORT)
          .fetch("http://container/health");
        const body = await response.text();
        if (!response.ok || body.length > 16_384)
          return jsonResponse({ status: "unavailable" }, 503);
        return new Response(body, {
          status: 200,
          headers: {
            "cache-control": "no-store",
            "content-type": "application/json; charset=utf-8",
            "x-content-type-options": "nosniff",
          },
        });
      } catch {
        return jsonResponse({ status: "unavailable" }, 503);
      }
    }
    if (url.pathname === "/scan" && request.method === "POST") {
      let release: () => void = () => undefined;
      const previous = this.scanTail;
      this.scanTail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous.catch(() => undefined);
      try {
        return await this.performScan(request);
      } catch {
        return jsonResponse({ error: "scanner_unavailable" }, 503);
      } finally {
        release();
      }
    }
    if (url.pathname.startsWith("/receipt/") && request.method === "GET") {
      return this.receipt(url.pathname.slice("/receipt/".length));
    }
    return jsonResponse({ error: "not_found" }, 404);
  }

  private async performScan(request: Request): Promise<Response> {
    const declared = request.headers.get("x-document-checksum-sha256");
    if (!validChecksum(declared)) return jsonResponse({ error: "invalid_checksum" }, 400);
    const data = await request.arrayBuffer();
    if (data.byteLength === 0) return jsonResponse({ error: "empty_body" }, 400);
    if (data.byteLength > MAX_INPUT_BYTES) return jsonResponse({ error: "payload_too_large" }, 413);
    const actual = await sha256Hex(new Uint8Array(data));
    if (actual !== declared) return jsonResponse({ error: "checksum_mismatch" }, 400);

    await this.ensureStarted();
    const reference = `e7-clamav-${crypto.randomUUID()}`;
    const startedAt = Date.now();
    let result: ContainerScanResult | null = null;
    try {
      const response = await this.ctx.container!.getTcpPort(PORT).fetch(
        new Request("http://container/scan", {
          method: "POST",
          headers: {
            "content-type": "application/octet-stream",
            "x-kossilon-reference": reference,
          },
          body: data,
        }),
      );
      if (response.ok) {
        const text = await response.text();
        if (text.length <= 4096) {
          try {
            result = parseContainerScanResult(JSON.parse(text), actual);
          } catch {
            result = null;
          }
        }
      } else {
        await response.body?.cancel();
      }
    } catch {
      result = null;
    }
    if (!result) return jsonResponse({ error: "scanner_unavailable" }, 503);

    const finishedAt = Date.now();
    const receipt: ProviderReceipt = {
      reference,
      provider: "ClamAV",
      engine: result.engine,
      verdict: result.verdict,
      signature: result.verdict === "infected" ? result.signature : null,
      inputSha256: actual,
      bytes: data.byteLength,
      durationMs: Math.max(0, finishedAt - startedAt),
      createdAt: new Date(finishedAt).toISOString(),
    };
    try {
      const expiresAt = finishedAt + RECEIPT_TTL_MS;
      await this.ctx.storage.put(`receipt:${reference}`, { ...receipt, expiresAt });
      const currentAlarm = await this.ctx.storage.getAlarm();
      if (currentAlarm === null || expiresAt < currentAlarm)
        await this.ctx.storage.setAlarm(expiresAt);
    } catch {
      // Never return an untraceable verdict. The app keeps the upload quarantined.
      return jsonResponse({ error: "receipt_unavailable" }, 503);
    }
    return jsonResponse(publicScanResult(receipt));
  }

  private async receipt(reference: string): Promise<Response> {
    if (!validReference(reference)) return jsonResponse({ error: "not_found" }, 404);
    const key = `receipt:${reference}`;
    const stored = await this.ctx.storage.get<StoredReceipt>(key);
    if (!stored || stored.expiresAt <= Date.now()) {
      if (stored) await this.ctx.storage.delete(key);
      return jsonResponse({ error: "not_found" }, 404);
    }
    const { expiresAt: _expiresAt, ...receipt } = stored;
    return jsonResponse(receipt);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const entries = await this.ctx.storage.list<StoredReceipt>({ prefix: "receipt:" });
    let next: number | null = null;
    for (const [key, receipt] of entries) {
      if (receipt.expiresAt <= now) await this.ctx.storage.delete(key);
      else if (next === null || receipt.expiresAt < next) next = receipt.expiresAt;
    }
    if (next !== null) await this.ctx.storage.setAlarm(next);
  }

  private async ensureStarted(): Promise<void> {
    this.starting ??= this.startAndWaitForPort().finally(() => {
      this.starting = undefined;
    });
    await this.starting;
  }

  private async startAndWaitForPort(): Promise<void> {
    const container = this.ctx.container;
    if (!container) throw new Error("Scanner container binding is unavailable");
    if (!container.running) {
      container.start({
        image: container.images.base,
        instance: "standard-1",
        enableInternet: false,
        env: {},
      });
      this.observeExit();
    }
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
    const port = container.getTcpPort(PORT);
    for (let attempt = 0; attempt < STARTUP_ATTEMPTS; attempt++) {
      try {
        const response = await port.fetch("http://container/health", {
          signal: AbortSignal.timeout(1000),
        });
        await response.body?.cancel();
        if (response.ok) return;
      } catch {
        // The port is not ready yet. Retry only the local readiness probe.
      }
      await scheduler.wait(200);
    }
    throw new Error("Container did not become ready");
  }

  private observeExit(): void {
    if (this.monitoring) return;
    this.monitoring = this.ctx
      .container!.monitor()
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        this.monitoring = undefined;
      });
    this.ctx.waitUntil(this.monitoring);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleApi(request, env);
  },
};
