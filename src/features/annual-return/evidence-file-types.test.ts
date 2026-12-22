import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { DOCUMENT_CATEGORIES } from "@/features/documents/types";
import {
  CHECKLIST_EVIDENCE_FILE_TYPES,
  evidenceKindOf,
  FILING_CONFIRMATION_FILE_TYPES,
  isKnownEvidenceFileType,
  LEGACY_EVIDENCE_FILE_TYPES,
  PAYMENT_PROOF_FILE_TYPES,
} from "./evidence-file-types";

const EVIDENCE_SETS = {
  checklist: CHECKLIST_EVIDENCE_FILE_TYPES,
  payment: PAYMENT_PROOF_FILE_TYPES,
  filing: FILING_CONFIRMATION_FILE_TYPES,
};

/**
 * The regression: the evidence guards matched "annual-return-evidence",
 * "payment-proof" and "filing-confirmation", none of which the upload pipeline
 * can write. Every lookup matched zero rows, so required checklist items could
 * never be verified and no case could ever be completed — while the tests passed,
 * because the integration fixtures are seeded with the same dead vocabulary.
 */
describe("annual-return evidence file types", () => {
  it("accepts at least one category the upload pipeline can actually write", () => {
    for (const [kind, accepted] of Object.entries(EVIDENCE_SETS)) {
      const writable = accepted.filter((value) =>
        (DOCUMENT_CATEGORIES as readonly string[]).includes(value),
      );

      expect(writable, `${kind} evidence accepts no uploadable DocumentCategory`).not.toHaveLength(
        0,
      );
    }
  });

  it("still accepts the seeded vocabulary so existing pilot data resolves", () => {
    expect(CHECKLIST_EVIDENCE_FILE_TYPES).toContain("annual-return-evidence");
    expect(PAYMENT_PROOF_FILE_TYPES).toContain("payment-proof");
    expect(FILING_CONFIRMATION_FILE_TYPES).toContain("filing-confirmation");
  });

  it("keeps payment and filing evidence meaningfully distinct", () => {
    // Permissive is fine for generic checklist evidence, but a payment proof
    // should not be satisfied by, say, an identity document.
    expect(PAYMENT_PROOF_FILE_TYPES).not.toContain("identity");
    expect(FILING_CONFIRMATION_FILE_TYPES).not.toContain("identity");
  });

  /**
   * "receipt" was in both sets, so one document satisfied the payment-proof guard
   * and the filing-confirmation guard alike — a client's payment receipt could
   * stand in for the Registry's acknowledgement of the NAR1, and a case could be
   * completed with the filing never actually evidenced.
   */
  it("does not let one document satisfy both payment and filing guards", () => {
    const shared = PAYMENT_PROOF_FILE_TYPES.filter((value) =>
      FILING_CONFIRMATION_FILE_TYPES.includes(value),
    );

    expect(shared, `these satisfy both guards: ${shared.join(", ")}`).toEqual([]);
  });

  // The review service refused "submission" and the filing proof refused
  // "receipt", so no uploaded file could pass both and no case could complete.
  it("lets staff review every category its evidence set accepts", () => {
    const targets = { checklist: "checklist", payment: "payment", filing: "filing" } as const;
    for (const [kind, accepted] of Object.entries(EVIDENCE_SETS)) {
      for (const category of DOCUMENT_CATEGORIES.filter((value) => accepted.includes(value))) {
        expect(evidenceKindOf(category), category).toBe(targets[kind as keyof typeof targets]);
      }
    }
    expect(evidenceKindOf("receipt")).toBe("filing");
    expect(evidenceKindOf("submission")).toBe("filing");
  });

  it("recognises every accepted value as either a category or a legacy value", () => {
    for (const accepted of Object.values(EVIDENCE_SETS)) {
      for (const value of accepted) {
        expect(isKnownEvidenceFileType(value), `${value} is not a known file type`).toBe(true);
      }
    }
  });

  it("treats an unknown file type as unknown", () => {
    expect(isKnownEvidenceFileType("not-a-real-file-type")).toBe(false);
  });

  // The seed script is the only writer of the legacy vocabulary. If it stops
  // using a value, that value should stop being special-cased here.
  it("keeps the legacy list aligned with what the seed script writes", () => {
    const seed = readFileSync(
      new URL("../../../scripts/db-seed-annual-return.ts", import.meta.url),
      "utf8",
    );

    for (const legacy of LEGACY_EVIDENCE_FILE_TYPES) {
      expect(seed, `${legacy} is no longer seeded`).toContain(`"${legacy}"`);
    }
  });
});

describe("annual-return repository evidence predicates", () => {
  const repository = readFileSync(new URL("./repository.ts", import.meta.url), "utf8");

  it("matches evidence against the accepted set rather than one literal", () => {
    expect(repository).not.toMatch(/file_type = \$\{[A-Z_]*FILE_TYPE\}/);
    expect(repository.match(/file_type = any\(\$\{[A-Z_]+\}\)/g) ?? []).toHaveLength(6);
  });
});
