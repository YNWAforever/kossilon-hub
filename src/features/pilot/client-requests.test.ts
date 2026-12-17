import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  allowedClientResponseChoices,
  clientResponseTokenSchema,
  createClientResponseRequestSchema,
  hashClientResponseToken,
  normalizeClientResponseSubmission,
  publicRequestState,
  requestStatusForStaff,
  snapshotForRequest,
} from "./client-requests";

const token = "A".repeat(43);
const now = "2026-12-16T10:00:00.000Z";
describe("client response request contract", () => {
  it("hashes a high-entropy opaque token and never accepts arbitrary text", async () => {
    expect(clientResponseTokenSchema.safeParse(token).success).toBe(true);
    expect(clientResponseTokenSchema.safeParse("short").success).toBe(false);
    expect(clientResponseTokenSchema.safeParse(`${token}!`).success).toBe(false);
    expect(await hashClientResponseToken(token)).toBe(
      createHash("sha256").update(token).digest("hex"),
    );
  });
  it("normalizes CR and strictly limits create inputs", () => {
    expect(
      createClientResponseRequestSchema.parse({
        companyCr: " f 0123456 ",
        kind: "details_confirmation",
        expiresInHours: 72,
      }),
    ).toEqual({ companyCr: "F0123456", kind: "details_confirmation", expiresInHours: 72 });
    for (const input of [
      { companyCr: "F0123456", kind: "details_confirmation", expiresInHours: 0 },
      { companyCr: "F0123456", kind: "details_confirmation", expiresInHours: 721 },
      { companyCr: "bad", kind: "details_confirmation", expiresInHours: 24 },
      { companyCr: "F0123456", kind: "details_confirmation", expiresInHours: 24, actor: "Admin" },
    ]) {
      expect(createClientResponseRequestSchema.safeParse(input).success).toBe(false);
    }
  });
  it("allows only kind-appropriate choices and requires an explanation for corrections or delay", () => {
    expect(allowedClientResponseChoices("details_confirmation")).toEqual([
      "confirmed",
      "correction",
    ]);
    expect(allowedClientResponseChoices("deadline_acknowledgement")).toEqual([
      "acknowledged",
      "delayed",
    ]);
    expect(
      normalizeClientResponseSubmission(
        { token, respondentName: " Chan Siu Ming ", choice: "confirmed", note: "   " },
        "details_confirmation",
      ),
    ).toEqual({ name: "Chan Siu Ming", choice: "confirmed", note: null });
    expect(() =>
      normalizeClientResponseSubmission(
        { token, respondentName: "Chan", choice: "correction", note: " " },
        "details_confirmation",
      ),
    ).toThrow();
    expect(() =>
      normalizeClientResponseSubmission(
        { token, respondentName: "Chan", choice: "acknowledged", note: "" },
        "details_confirmation",
      ),
    ).toThrow();
    expect(() =>
      normalizeClientResponseSubmission(
        { token, respondentName: "=formula", choice: "confirmed" },
        "details_confirmation",
      ),
    ).toThrow();
  });
  it("creates only the kind-specific minimal company snapshot", () => {
    expect(
      snapshotForRequest("details_confirmation", {
        companyName: "Paper Lantern Limited",
        registeredOffice: "Room 9",
        companySecretary: "Example Secretary Limited",
      }),
    ).toEqual({
      companyName: "Paper Lantern Limited",
      registeredOffice: "Room 9",
      companySecretary: "Example Secretary Limited",
    });
    expect(
      snapshotForRequest("deadline_acknowledgement", {
        companyName: "Paper Lantern Limited",
        returnYear: 2026,
        filingDueDate: "2026-12-18",
      }),
    ).toEqual({
      companyName: "Paper Lantern Limited",
      returnYear: 2026,
      filingDueDate: "2026-12-18",
    });
    expect(() =>
      snapshotForRequest("details_confirmation", {
        companyName: "Paper\u0000",
        registeredOffice: "Room 9",
        companySecretary: "Secretary",
      }),
    ).toThrow();
  });
  it("keeps expired, revoked and submitted reveals separate and staff status explicit", () => {
    const row = {
      id: "request-1",
      kind: "details_confirmation" as const,
      title: "請確認公司登記資料",
      snapshot: {
        companyName: "Paper Lantern Limited",
        registeredOffice: "Room 9",
        companySecretary: "Secretary",
      },
      status: "open" as const,
      expiresAt: "2026-12-17T10:00:00.000Z",
    };
    expect(publicRequestState(row, now)).toEqual({
      state: "open",
      request: {
        kind: row.kind,
        title: row.title,
        snapshot: row.snapshot,
        expiresAt: row.expiresAt,
      },
    });
    expect(publicRequestState({ ...row, status: "submitted" }, now)).toEqual({
      state: "submitted",
    });
    expect(publicRequestState({ ...row, status: "revoked" }, now)).toEqual({
      state: "unavailable",
    });
    expect(publicRequestState({ ...row, expiresAt: now }, now)).toEqual({ state: "unavailable" });
    expect(requestStatusForStaff({ ...row, expiresAt: now }, now)).toBe("expired");
    expect(requestStatusForStaff({ ...row, status: "submitted" }, now)).toBe("submitted");
    expect(requestStatusForStaff({ ...row, status: "revoked" }, now)).toBe("revoked");
  });
});
