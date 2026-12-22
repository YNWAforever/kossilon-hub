import { describe, expect, it, vi } from "vitest";

import { submitRequestAccess } from "./submission";
import { requestAccessSubmissionSchema } from "./types";

const submission = (overrides: Record<string, unknown> = {}) =>
  requestAccessSubmissionSchema.parse({
    name: "Amy Chan",
    email: `amy-${crypto.randomUUID()}@example.test`,
    firm: "Example Secretarial Ltd",
    consent: true,
    ...overrides,
  });

function repositoryDouble(created: { id: string | null; duplicate: boolean }) {
  return {
    tableExists: vi.fn(async () => true),
    create: vi.fn(async () => created),
    close: vi.fn(async () => undefined),
  };
}

describe("public request-access submission", () => {
  // The form is public, so a field or a value that differs here tells anyone
  // which addresses have asked this firm for access.
  it("answers a new and a duplicate request identically", async () => {
    const fresh = repositoryDouble({ id: "request-1", duplicate: false });
    const repeated = repositoryDouble({ id: null, duplicate: true });

    const first = await submitRequestAccess(submission(), async () => fresh);
    const second = await submitRequestAccess(submission(), async () => repeated);

    expect(first).toEqual({ ok: true });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(fresh.create).toHaveBeenCalledTimes(1);
    expect(repeated.create).toHaveBeenCalledTimes(1);
    expect(repeated.close).toHaveBeenCalledTimes(1);
  });

  it("gives a honeypot hit the same answer without opening the database", async () => {
    const open = vi.fn(async () => repositoryDouble({ id: "x", duplicate: false }));

    expect(await submitRequestAccess(submission({ website: "https://spam.test" }), open)).toEqual({
      ok: true,
    });
    expect(open).not.toHaveBeenCalled();
  });

  it("still reports a missing table and a failed write", async () => {
    const missing = {
      ...repositoryDouble({ id: null, duplicate: false }),
      tableExists: vi.fn(async () => false),
    };
    expect(await submitRequestAccess(submission(), async () => missing)).toEqual({
      ok: false,
      code: "unavailable",
    });
    const failing = {
      ...repositoryDouble({ id: null, duplicate: false }),
      create: vi.fn(async () => {
        throw new Error("write failed");
      }),
    };
    expect(await submitRequestAccess(submission(), async () => failing)).toEqual({
      ok: false,
      code: "error",
    });
    expect(failing.close).toHaveBeenCalledTimes(1);
  });
});
