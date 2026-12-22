import { DOCUMENT_CATEGORIES, type DocumentCategory } from "@/features/documents/types";

/**
 * The `documents.file_type` values each kind of annual-return evidence accepts.
 *
 * These guards used to match a single literal — "annual-return-evidence",
 * "payment-proof", "filing-confirmation" — that only the seed script ever wrote.
 * The upload pipeline writes a `DocumentCategory`, so every evidence lookup
 * matched zero rows against anything a user actually uploaded: required checklist
 * items could never be verified and a case could never be completed.
 *
 * Each set unions the seeded vocabulary with the upload categories that mean the
 * same thing, so seeded pilot data and real uploads both resolve. `file_type` is
 * a redundant check either way — the checklist item, the payment and the case all
 * reference the document by id — so the sets stay deliberately permissive rather
 * than rejecting evidence a user has explicitly attached.
 */
const LEGACY_CHECKLIST_EVIDENCE = "annual-return-evidence";
const LEGACY_PAYMENT_PROOF = "payment-proof";
const LEGACY_FILING_CONFIRMATION = "filing-confirmation";

/** A checklist item may require any kind of supporting document. */
const CHECKLIST_EVIDENCE_CATEGORIES = [
  "identity",
  "registry",
  "signature",
  "packet",
  "other",
] as const satisfies readonly DocumentCategory[];

/**
 * Disjoint on purpose. One document must never satisfy both guards, or a
 * client's payment slip could stand in for the Companies Registry's
 * acknowledgement and a case could complete with the filing never evidenced.
 *
 * Money is "payment", which is also all the payment review reads. The Registry's
 * acknowledgement is "receipt" (回條); "submission" is the firm's own record of
 * having filed.
 */
export const PAYMENT_PROOF_CATEGORIES = ["payment"] as const satisfies readonly DocumentCategory[];

export const FILING_CONFIRMATION_CATEGORIES = [
  "receipt",
  "submission",
] as const satisfies readonly DocumentCategory[];

export type EvidenceKind = "checklist" | "payment" | "filing";

/**
 * Which decision reviewing a document of this category makes.
 *
 * One rule for the review and for what it unlocks: when they disagreed, no
 * uploaded file could be both verified and accepted as a filing receipt.
 */
export function evidenceKindOf(fileType: string): EvidenceKind {
  if (PAYMENT_PROOF_FILE_TYPES.includes(fileType)) return "payment";
  if (FILING_CONFIRMATION_FILE_TYPES.includes(fileType)) return "filing";
  return "checklist";
}

export const CHECKLIST_EVIDENCE_FILE_TYPES: readonly string[] = [
  LEGACY_CHECKLIST_EVIDENCE,
  ...CHECKLIST_EVIDENCE_CATEGORIES,
];

export const PAYMENT_PROOF_FILE_TYPES: readonly string[] = [
  LEGACY_PAYMENT_PROOF,
  ...PAYMENT_PROOF_CATEGORIES,
];

export const FILING_CONFIRMATION_FILE_TYPES: readonly string[] = [
  LEGACY_FILING_CONFIRMATION,
  ...FILING_CONFIRMATION_CATEGORIES,
];

/** The seeded values, which are intentionally outside DOCUMENT_CATEGORIES. */
export const LEGACY_EVIDENCE_FILE_TYPES: readonly string[] = [
  LEGACY_CHECKLIST_EVIDENCE,
  LEGACY_PAYMENT_PROOF,
  LEGACY_FILING_CONFIRMATION,
];

export function isKnownEvidenceFileType(value: string): boolean {
  return (
    (DOCUMENT_CATEGORIES as readonly string[]).includes(value) ||
    LEGACY_EVIDENCE_FILE_TYPES.includes(value)
  );
}
