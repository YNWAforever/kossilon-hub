// Turns a caught error into text a Hong Kong user can act on.
//
// Server functions throw English `Error`s, and several are matched in code
// (`Forbidden:` / `Unauthorized:` prefixes, the work-queue stale-assignment
// checks), so the server text stays as it is. Screens used to print
// `error.message` straight into the page, which put sentences such as
// "Payment must be marked as received." in front of users who read 繁中.
// Render sites call this instead: known messages map to 繁中, messages that are
// already Chinese pass through, and anything else falls back to a generic line
// rather than leaking internal wording.

const CJK = /[\u3400-\u9fff]/;

/** Whole sentences the server throws that a user can do something about. */
const KNOWN_SENTENCES: ReadonlyArray<
  readonly [RegExp, string | ((match: RegExpMatchArray) => string)]
> = [
  // Annual-return completion blockers (workflow.ts completionBlockers and the
  // locked-case re-check in repository.ts).
  [/^Payment must be marked as received\.?$/, "必須先將付款標記為已收款。"],
  [/^Verified payment proof document is required\.?$/, "必須先有已核對的付款證明文件。"],
  [/^Filing reference is required\.?$/, "必須先填寫遞交編號。"],
  [/^Filing confirmation document is required\.?$/, "必須先上載遞交確認文件。"],
  [/^Verified filing confirmation document is required\.?$/, "必須先有已核對的遞交確認文件。"],
  [
    /^(\d+) required checklist items? (?:is|are) not verified\.?$/,
    (match) => `尚有 ${match[1]} 項必要清單項目未核對。`,
  ],
  [/^Completed annual return cases are locked\.?$/, "案件已完成並鎖定，不能再更改。"],
  [/^Cannot move from .+ to .+\.$/, "案件狀態已改變，未能直接轉到所選狀態。請重新載入後再試。"],
  // Concurrency and staleness.
  [/^Work item assignment is stale\.?$/, "工作項目的分配已被更新，請重新載入。"],
  [/^Selected assignee is no longer eligible\..*$/, "所選同事已不符合資格，請重新整理建議名單。"],
  [
    /^Selected assignee is not eligible for this work item\.?$/,
    "所選同事不符合處理此工作項目的資格。",
  ],
  [/^Scorecard changed; reload before saving\.?$/, "資料已被其他人更新，請重新載入後再儲存。"],
  [/^Recovery source changed; preview again\.?$/, "來源資料已改變，請重新預覽。"],
  // Outbound channels (notification dispatch).
  [/^Email channel is not configured\.?$/, "尚未設定電郵發送渠道。"],
  [/^WhatsApp channel is not configured\.?$/, "尚未設定 WhatsApp 發送渠道。"],
  // Billing.
  [/^Invoice is void\.?$/, "此發票已作廢。"],
  [/^Payment exceeds available invoice balance\.?$/, "付款金額超過發票尚欠餘額。"],
  [/^Credit exceeds available invoice balance\.?$/, "貸項金額超過發票尚欠餘額。"],
  [/^Invoice balance unavailable\.?$/, "發票餘額已改變或已付清，請重新載入後再試。"],
  [/^Invoice has active payments or credit notes\.?$/, "發票已有付款或貸項紀錄，不能作廢。"],
  [/^Payment already reviewed\.?$/, "此付款已覆核，請重新載入。"],
  [/^A different Admin must review the payment\.?$/, "付款須由另一位管理員覆核。"],
  [/^Payment reference already used\.?$/, "此付款參考編號已被使用。"],
  [/^Received date cannot be in the future\.?$/, "收款日期不能遲於今日。"],
  [
    /^Stripe checkout (\S+) was created for a superseded reservation .+$/,
    (match) => `Stripe 付款連結 ${match[1]} 已過時但未能失效，請在 Stripe 後台手動作廢。`,
  ],
  // Corporate changes.
  [
    /^Officer has already ceased; the recorded cessation date is kept\.?$/,
    "此人員已離任，系統會保留原有離任日期。",
  ],
  [
    /^(?:Shareholding|Controller) has already ceased; the recorded cessation date is kept\.?$/,
    "此紀錄已終止，系統會保留原有終止日期。",
  ],
  // Payment proofs.
  [
    /^Duplicate payment proof cannot create additional credit\.?$/,
    "此付款憑證已記錄過，不能重複入賬。",
  ],
  [
    /^Payment proof needs current same-case bytes and genuine scan evidence\.?$/,
    "此付款憑證未完成安全掃描，或不屬於此案件，暫不能使用。",
  ],
  [/^Payment not found in case\.?$/, "此案件未有付款紀錄。"],
  [
    /^Returned proof requires an additive replacement before review\.?$/,
    "此付款憑證已退回，請待客戶補傳新檔案後再覆核。",
  ],
  // Uploads.
  [/^Upload intent expired\.?$/, "上載已逾時，請重新選擇檔案。"],
  [/^Upload is missing chunks; resend the file\.?$/, "上載未完整，請重新上載檔案。"],
  [/^Uploaded size does not match intent\.?$/, "上載的檔案大小不符，請重新上載。"],
  [/^Uploaded checksum does not match intent\.?$/, "上載的檔案內容不完整，請重新上載。"],
  [/^Unsupported extension for .+ documents\.?$/, "此文件類別不支援這種檔案格式。"],
  [/^Content type does not match the file extension\.?$/, "檔案內容與副檔名的格式不符。"],
  [
    /^Content type does not match the file contents\.?$/,
    "檔案內容與其格式不符，檔案可能已損壞或只更改了副檔名。",
  ],
  [/^Document size must be .+$/, "檔案不能是空白，亦不能超過 10 MB。"],
  [/^Case does not belong to the company\.?$/, "所選案件不屬於此公司，請重新選擇。"],
  [/^Checklist item does not belong to the case\.?$/, "所選清單項目不屬於此案件，請重新選擇。"],
  [/^Workbook too large\.?$/, "工作簿太大，未能匯入。"],
  [/^The uploaded workbook is empty\.?$/, "上載的工作簿沒有內容。"],
  [/^Operating profile does not allow document uploads\.?$/, "目前的營運設定不容許上載文件。"],
  // Missing records: the record was deleted, moved or never existed.
  [/^.+ not found\b.*$/i, "找不到相關記錄，可能已被刪除或移動。請重新載入。"],
];

const NETWORK_FAILURE =
  /^(Failed to fetch|NetworkError|Load failed|network down|connection (?:reset|lost|terminated)|timeout)/i;

function translateSentence(sentence: string): string | null {
  for (const [pattern, replacement] of KNOWN_SENTENCES) {
    const match = sentence.match(pattern);
    if (match) return typeof replacement === "string" ? replacement : replacement(match);
  }
  return null;
}

function rawMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return "";
}

/**
 * A server function's validator rejects with the Zod issue list serialised as
 * the message. Our own validation messages are 繁中; Zod's defaults are English.
 * Returns the 繁中 ones ("" when there are none), or null if this is not a list.
 */
function validationText(message: string): string | null {
  if (!message.startsWith("[")) return null;
  let issues: unknown;
  try {
    issues = JSON.parse(message);
  } catch {
    return null;
  }
  if (!Array.isArray(issues)) return null;
  const texts = issues
    .map(rawMessage)
    .map((text) => text.trim())
    .filter((text) => CJK.test(text));
  return [...new Set(texts)].join("");
}

function statusOf(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const failure = error as { status?: unknown; statusCode?: unknown };
  const status = failure.status ?? failure.statusCode;
  return typeof status === "number" ? status : undefined;
}

export const GENERIC_ERROR_MESSAGE = "操作未能完成，請稍後再試。如問題持續，請聯絡管理員。";

/**
 * The 繁中 text to show for a caught error.
 *
 * `fallback` replaces the generic line when the screen can say what failed
 * (e.g. 「未能儲存聯絡人。」).
 */
export function userErrorMessage(error: unknown, fallback: string = GENERIC_ERROR_MESSAGE): string {
  const message = rawMessage(error).trim();
  const status = statusOf(error);

  if (status === 401 || message.startsWith("Unauthorized")) {
    return "登入狀態已失效，請重新登入。";
  }
  if (status === 403 || message.startsWith("Forbidden")) {
    return "你沒有權限進行此操作。如有需要，請聯絡管理員。";
  }
  if (!message) return fallback;
  const caseBlockers = /^Cannot (?:prepare\/approve|complete) annual return case: (.+)$/s.exec(
    message,
  );
  if (caseBlockers) return `未能更新案件：${userErrorMessage(caseBlockers[1], fallback)}`;
  const validation = validationText(message);
  if (validation !== null) return validation || fallback;
  if (CJK.test(message)) return message;
  if (NETWORK_FAILURE.test(message)) return "網絡連線中斷，請檢查連線後再試。";

  // Blocker lists arrive joined into one string ("A. B. C."); translate each
  // sentence, and only use the translation when every sentence is known.
  const sentences =
    message
      .match(/[^.]+(?:\.|$)/g)
      ?.map((part) => part.trim())
      .filter(Boolean) ?? [];
  const translated = sentences.map(translateSentence);
  if (translated.length > 0 && translated.every((text): text is string => text !== null)) {
    return [...new Set(translated)].join("");
  }

  return fallback;
}
