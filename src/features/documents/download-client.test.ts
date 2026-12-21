// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const slice = vi.hoisted(() => vi.fn());
vi.mock("./server-fns", () => ({ downloadDocumentSlice: slice }));
import {
  BLOB_URL_LIFETIME_MS,
  fetchDocumentFile,
  previewDocumentFile,
  saveDocumentFile,
} from "./download-client";

const file = {
  blob: new Blob(["pdf"], { type: "application/pdf" }),
  fileName: "周年申報表 NAR1.pdf",
  contentType: "application/pdf",
  versionId: "v1",
};
const createObjectURL = vi.fn(() => "blob:doc");
const revokeObjectURL = vi.fn();
let clicked: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  clicked = [];
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push(this.download);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("saves under the real file name and revokes the URL only after a delay", () => {
  saveDocumentFile(file);
  expect(clicked).toEqual(["周年申報表 NAR1.pdf"]);
  expect(revokeObjectURL).not.toHaveBeenCalled();
  vi.advanceTimersByTime(BLOB_URL_LIFETIME_MS);
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:doc");
  expect(document.querySelector("a")).toBeNull();
});

it("opens the tab inside the click, severs its opener and does not download", async () => {
  const tab = { opener: {} as unknown, closed: false, close: vi.fn(), location: { href: "" } };
  const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  let resolveLoad!: (value: typeof file) => void;
  const result = previewDocumentFile(() => new Promise((resolve) => (resolveLoad = resolve)));
  // Synchronously, before the bytes arrive: a later window.open would be blocked.
  expect(open).toHaveBeenCalledWith("", "_blank");
  expect(tab.opener).toBeNull();
  resolveLoad(file);
  await expect(result).resolves.toBe("opened");
  expect(tab.location.href).toBe("blob:doc");
  expect(clicked).toEqual([]);
});

it("falls back to saving only when the tab was genuinely blocked", async () => {
  vi.spyOn(window, "open").mockReturnValue(null);
  await expect(previewDocumentFile(async () => file)).resolves.toBe("downloaded");
  expect(clicked).toEqual(["周年申報表 NAR1.pdf"]);
});

it("closes the blank tab when loading fails", async () => {
  const tab = { opener: null, closed: false, close: vi.fn(), location: { href: "" } };
  vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
  await expect(
    previewDocumentFile(async () => {
      throw new Error("文件在下載期間已更新");
    }),
  ).rejects.toThrow(/已更新/);
  expect(tab.close).toHaveBeenCalled();
});

it("fetches through the slice server function", async () => {
  vi.useRealTimers();
  slice.mockResolvedValue({
    documentId: "d",
    versionId: "v1",
    fileName: "a.pdf",
    contentType: "application/pdf",
    sizeBytes: 4,
    checksum: "9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a",
    sliceIndex: 0,
    sliceCount: 1,
    bodyBase64: "AQIDBA==",
  });
  const downloaded = await fetchDocumentFile({ documentId: "d", expectedVersionId: "v1" });
  expect(slice).toHaveBeenCalledWith({
    data: { documentId: "d", sliceIndex: 0, expectedVersionId: "v1" },
  });
  expect(downloaded.fileName).toBe("a.pdf");
});
