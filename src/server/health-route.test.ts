import { beforeEach, describe, expect, it, vi } from "vitest";

const repository = vi.hoisted(() => ({
  listRecentScheduledRuns: vi.fn(async () => []),
  listRecentScheduledCandidates: vi.fn(async () => []),
  lastScheduledSuccessAt: vi.fn(async () => null),
  databaseIdentity: vi.fn(async () => ({ database: "neondb", branchId: "br-private-branch" })),
  close: vi.fn(async () => undefined),
}));
const createMaintenanceRunRepository = vi.hoisted(() => vi.fn(() => repository));
vi.mock("../features/operations/repository", () => ({ createMaintenanceRunRepository }));

const get = () => new Request("https://app.test/api/health");

describe("/api/health wiring", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("opens the database once for a burst of anonymous requests", async () => {
    const { default: server } = await import("../server");

    const responses = await Promise.all([1, 2, 3].map(() => server.fetch(get(), {}, {})));
    responses.push(await server.fetch(get(), {}, {}));

    expect(createMaintenanceRunRepository).toHaveBeenCalledTimes(1);
    expect(repository.close).toHaveBeenCalledTimes(1);
    for (const response of responses) {
      // Never observed: still a 503 with a body, exactly as before.
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = await response.text();
      expect(JSON.parse(body)).toMatchObject({ ok: false, scheduler: { running: false } });
      expect(body).not.toContain("br-private-branch");
    }
  });

  it("does not touch the database for another method", async () => {
    const { default: server } = await import("../server");
    const response = await server.fetch(
      new Request("https://app.test/api/health", { method: "POST" }),
      {},
      {},
    );
    expect(response.status).toBe(405);
    expect(createMaintenanceRunRepository).not.toHaveBeenCalled();
  });
});
