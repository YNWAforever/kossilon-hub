import { describe, expect, it } from "vitest";
import {
  classifyUploadFailure,
  createUploadJournal,
  matchesUploadFile,
  type UploadAttempt,
} from "./upload-resume";
const scope = { actorScope: "client-A", companyId: "company-A", caseId: "case-A" };
const attempt: UploadAttempt = {
  uploadRequestId: "98d2f4c9-0150-4150-8150-000000000001",
  fileName: "QA.pdf",
  contentType: "application/pdf",
  sizeBytes: 1024,
  checksum: "a".repeat(64),
  category: "signature",
  checklistItemId: "98d2f4c9-0150-4150-8150-000000000007",
  phase: "uncertain",
};
function fixture() {
  const values = new Map<string, string>();
  const storage = () => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  });
  return { values, storage, journal: createUploadJournal(scope, storage) };
}
describe("UC150 metadata-only upload journal", () => {
  it("persists a logical attempt through reopen, updating its phase without duplication", () => {
    const f = fixture();
    f.journal.save(attempt);
    f.journal.save({ ...attempt, phase: "sending" });
    expect(createUploadJournal(scope, f.storage).read()).toEqual([
      { ...attempt, phase: "sending" },
    ]);
    expect([...f.values.values()][0]).not.toMatch(/bodyBase64|access_token|fileBytes/);
  });
  it.each([{ actorScope: "client-B" }, { companyId: "company-B" }, { caseId: "case-B" }])(
    "isolates the journal scope for %j",
    (change) => {
      const f = fixture();
      f.journal.save(attempt);
      expect(createUploadJournal({ ...scope, ...change }, f.storage).read()).toEqual([]);
    },
  );
  it("refuses corrupt or unexpected persisted fields instead of losing a request identity", () => {
    const f = fixture();
    f.journal.save(attempt);
    const key = [...f.values.keys()][0];
    f.values.set(key, "{");
    expect(() => f.journal.read()).toThrow(/無法讀取/);
    f.values.set(key, JSON.stringify([{ ...attempt, fileBytes: "do-not-store" }]));
    expect(() => f.journal.read()).toThrow(/無法讀取/);
  });
  it("caps records without silently evicting uncertain attempts", () => {
    const f = fixture();
    for (let i = 0; i < 64; i++)
      f.journal.save({
        ...attempt,
        uploadRequestId: `98d2f4c9-0150-4150-8150-${String(i).padStart(12, "0")}`,
      });
    expect(() =>
      f.journal.save({ ...attempt, uploadRequestId: "98d2f4c9-0150-4150-8150-000000000999" }),
    ).toThrow(/已滿/);
    expect(f.journal.read()).toHaveLength(64);
  });
  it("M10: prunes received, expired and rejected rows so the cap counts only unresolved uploads", () => {
    const f = fixture();
    for (let i = 0; i < 70; i++) {
      const id = `98d2f4c9-0150-4150-8150-${String(i).padStart(12, "0")}`;
      f.journal.save({ ...attempt, uploadRequestId: id, phase: "sending" });
      f.journal.save({
        ...attempt,
        uploadRequestId: id,
        phase: (["received", "expired", "rejected"] as const)[i % 3],
      });
    }
    expect(f.journal.read()).toEqual([]);
    f.journal.save(attempt);
    expect(f.journal.read()).toEqual([attempt]);
  });
  it("M10: prunes terminal rows left by an older version on the next save", () => {
    const f = fixture();
    const key = `kossilon:upload-resume:v1:${JSON.stringify(scope)}`;
    const old = Array.from({ length: 64 }, (_, i) => ({
      ...attempt,
      uploadRequestId: `98d2f4c9-0150-4150-8150-${String(i).padStart(12, "0")}`,
      phase: "received",
    }));
    f.values.set(key, JSON.stringify(old));
    f.journal.save({ ...attempt, uploadRequestId: "98d2f4c9-0150-4150-8150-000000000999" });
    expect(f.journal.read()).toHaveLength(1);
  });
  it("M10: discards one unresolved attempt on request and keeps the rest", () => {
    const f = fixture();
    const other = { ...attempt, uploadRequestId: "98d2f4c9-0150-4150-8150-000000000002" };
    f.journal.save(attempt);
    f.journal.save(other);
    f.journal.discard(attempt.uploadRequestId);
    expect(f.journal.read()).toEqual([other]);
  });
  it.each([
    [new Error("Forbidden: company access denied."), "rejected"],
    [new Error("Unauthorized: sign in again."), "uncertain"],
    [new Error("Unsupported extension for identity documents."), "rejected"],
    [new Error("Content type does not match the file extension."), "rejected"],
    [new Error("Checklist item does not belong to the case."), "rejected"],
    [new Error("Uploaded checksum does not match intent."), "rejected"],
    [
      new Error(JSON.stringify([{ code: "too_big", path: ["sizeBytes"], message: "Too big" }])),
      "rejected",
    ],
    [new Error("Upload intent expired."), "expired"],
    [new TypeError("Failed to fetch"), "uncertain"],
    [new Error("Response lost after document commit"), "uncertain"],
    [new Error("Upload intent cannot be finalized."), "uncertain"],
    ["string thrown", "uncertain"],
  ])("M10: classifies %s as %s", (error, outcome) => {
    expect(classifyUploadFailure(error)).toBe(outcome);
  });
  it("requires the same bytes, file metadata and size for re-selection", () => {
    expect(matchesUploadFile(attempt, attempt)).toBe(true);
    for (const change of [
      { checksum: "b".repeat(64) },
      { fileName: "different.pdf" },
      { contentType: "image/png" },
      { sizeBytes: 1025 },
    ])
      expect(matchesUploadFile(attempt, { ...attempt, ...change })).toBe(false);
  });
});
