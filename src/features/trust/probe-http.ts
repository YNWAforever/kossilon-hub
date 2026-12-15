import type { TrustAssessment } from "./controls";
import type { TrustAlertSeverity, TrustControlId } from "./controls";

export const MIN_TRUST_ALERT_PROBE_SECRET = 32;

function configured(value: unknown): value is string {
  return typeof value === "string" && value.trim().length >= MIN_TRUST_ALERT_PROBE_SECRET;
}

async function authorizedBearer(header: string | null, secret: string): Promise<boolean> {
  const prefix = "Bearer ";
  if (!header?.startsWith(prefix)) return false;
  const encoder = new TextEncoder();
  const [actual, expected] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(header.slice(prefix.length))),
    crypto.subtle.digest("SHA-256", encoder.encode(secret)),
  ]);
  const a = new Uint8Array(actual);
  const b = new Uint8Array(expected);
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index] ^ b[index];
  return difference === 0;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export type TrustAlertDigest = {
  id: string;
  control: TrustControlId;
  severity: TrustAlertSeverity;
  title: string;
  owner: string;
  nextAction: string;
};

/**
 * Machine-readable probe for an external uptime/on-call service.
 *
 * This application performs no outbound paging and sends no email. It exposes
 * only static alert metadata and aggregate counts. The external monitor owns
 * paging policy and must be configured with its own bearer credential.
 */
export function createTrustAlertHttpHandler(input: {
  now: () => Date;
  secret: string | null | undefined;
  read: () => Promise<TrustAssessment>;
}) {
  return async (request: Request): Promise<Response> => {
    if (!configured(input.secret))
      return json(503, { ok: false, error: "trust_probe_unconfigured" });
    if (request.method !== "GET") return json(405, { ok: false, error: "method-not-allowed" });
    const secret = input.secret.trim();
    if (!(await authorizedBearer(request.headers.get("authorization"), secret)))
      return json(401, { ok: false, error: "unauthorized" });
    try {
      const assessment = await input.read();
      const alerts: TrustAlertDigest[] = assessment.alerts.map((entry) => ({
        id: entry.id,
        control: entry.control,
        severity: entry.severity,
        title: entry.title,
        owner: entry.owner,
        nextAction: entry.nextAction,
      }));
      const critical = alerts.filter((entry) => entry.severity === "critical").length;
      const warning = alerts.filter((entry) => entry.severity === "warning").length;
      const unknownControls = assessment.controls.filter(
        (entry) => entry.level === "unknown",
      ).length;
      return json(assessment.level === "critical" ? 503 : 200, {
        ok: assessment.level === "healthy",
        level: assessment.level,
        checkedAt: input.now().toISOString(),
        counts: { critical, warning, unknownControls },
        alerts,
      });
    } catch {
      return json(503, { ok: false, error: "trust-unavailable" });
    }
  };
}
