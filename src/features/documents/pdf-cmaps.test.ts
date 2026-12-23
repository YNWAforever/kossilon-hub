import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cmapSource, collectionOf } from "./pdf-cmaps";

const CMAPS = fileURLToPath(new URL("../../../node_modules/pdfjs-dist/cmaps/", import.meta.url));

describe("bundled CMaps", () => {
  /** A CMap missing from the bundle would make its documents unreadable again. */
  it("serves every CMap pdf.js ships, byte for byte or as its superset", async () => {
    const names = readdirSync(CMAPS).filter((name) => name.endsWith(".bcmap"));
    expect(names.length).toBeGreaterThan(160);

    const factory = new (cmapSource().BinaryDataFactory)();
    for (const filename of names) {
      const data = await factory.fetch({ kind: "cMapUrl", filename });
      // UCS-2 CMaps are answered with their UTF-16 supersets.
      const served = filename.replace(/^(Uni(?:CNS|GB|JIS|KS))-UCS2-([HV]\.)/, "$1-UTF16-$2");
      expect(Buffer.from(data).equals(readFileSync(CMAPS + served)), filename).toBe(true);
    }
  });

  it.each([
    ["cMapUrl", "Unknown-H.bcmap"],
    ["cMapUrl", "../../../package.json"],
    ["cMapUrl", "constructor"],
    ["standardFontDataUrl", "FoxitSans.pfb"],
    ["wasmUrl", "openjpeg.wasm"],
  ])("refuses %s %s", async (kind, filename) => {
    await expect(new (cmapSource().BinaryDataFactory)().fetch({ kind, filename })).rejects.toThrow(
      /not bundled/,
    );
  });

  it.each([
    ["CNS1", ["UniCNS-UCS2-H", "ETenms-B5-V", "B5pc-H", "HKscs-B5-H", "CNS1-H", "Adobe-CNS1-6"]],
    ["GB1", ["UniGB-UTF16-H", "GBK-EUC-H", "GB-H", "GBK2K-V", "Adobe-GB1-0"]],
    ["Korea1", ["UniKS-UCS2-H", "KSCms-UHC-H", "KSC-Johab-V", "Adobe-Korea1-2"]],
    ["Japan1", ["UniJIS2004-UTF16-H", "90ms-RKSJ-H", "H", "V", "EUC-H", "Adobe-Japan1-6"]],
  ])("knows the %s CMaps", (collection, names) => {
    expect(names.map(collectionOf)).toEqual(names.map(() => collection));
  });
});
