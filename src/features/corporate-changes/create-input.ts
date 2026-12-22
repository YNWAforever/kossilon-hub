import { z } from "zod";
import {
  identificationNumberError,
  normalizeBrNumber,
  normalizeHkid,
} from "@/features/clients/identifiers";
import { calendarDateSchema } from "@/lib/calendar-date";

/** Trimmed; whitespace-only is not a value. */
const requiredText = (message: string) => z.string().trim().min(1, message);
const optionalText = z
  .string()
  .trim()
  .nullable()
  .transform((value) => value || null);
const baseCreateSchema = z.object({
  companyId: z.string().guid(),
  quotedFee: z.number().nonnegative(),
});

const createNameChangeSchema = baseCreateSchema.extend({
  changeType: z.literal("name_change"),
  newNameEn: requiredText("請輸入新英文公司名稱。"),
  newNameZh: optionalText,
});

const transfereeFields = {
  transfereeShareholdingId: z.string().guid("請選擇有效的承讓人股權。").nullable(),
  transfereeNewShareholderName: z
    .string()
    .trim()
    .nullable()
    .transform((value) => value || null),
};

// Usable independently while a draft still has unfinished numeric fields.
export const shareTransferTransfereeSchema = z
  .object(transfereeFields)
  .superRefine((input, ctx) => {
    if (Boolean(input.transfereeShareholdingId) !== Boolean(input.transfereeNewShareholderName))
      return;
    for (const field of ["transfereeShareholdingId", "transfereeNewShareholderName"]) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: input.transfereeShareholdingId
          ? "只可選擇承讓人股權或填寫新股東名稱，不能同時提供。"
          : "請選擇承讓人股權或填寫新股東名稱。",
        path: [field],
      });
    }
  });

const createShareTransferSchema = baseCreateSchema.extend({
  changeType: z.literal("share_transfer"),
  transferorShareholdingId: z.string().guid("請選擇有效的轉讓人股權。"),
  sharesTransferred: z
    .number({ error: (issue) => (issue.input === undefined ? undefined : "請輸入有效轉讓股數。") })
    .int("轉讓股數必須為整數。")
    .min(1, "轉讓股數必須大於零。")
    .max(2147483647, "轉讓股數不可超過 2,147,483,647。"),
  consideration: z.number().finite().nonnegative(),
  stampDutyAmount: z.number().finite().nonnegative(),
  ...transfereeFields,
  transfereeNewShareholderAddress: optionalText,
});

const createOfficerChangeSchema = baseCreateSchema.extend({
  changeType: z.literal("officer_change"),
  officerAction: z.enum(["appoint", "resign", "detail_change"]),
  officerId: z.string().guid().nullable(),
  newOfficerType: z.enum(["director", "secretary"]).nullable(),
  newOfficerName: optionalText,
  newOfficerIdentificationType: z.enum(["hkid", "passport", "br_number"]).nullable(),
  newOfficerIdentificationNumber: optionalText,
  newOfficerAddress: optionalText,
  effectiveDate: calendarDateSchema,
});

const createAddressChangeSchema = baseCreateSchema.extend({
  changeType: z.literal("address_change"),
  newRegisteredOffice: requiredText("請輸入新註冊辦事處地址。"),
});

// Keep the discriminated union members as plain objects and apply the transferee
// cross-field check afterwards, only when the branch is share_transfer.
export const createCorporateChangeRequestSchema = z
  .discriminatedUnion("changeType", [
    createNameChangeSchema,
    createShareTransferSchema,
    createOfficerChangeSchema,
    createAddressChangeSchema,
  ])
  .superRefine((input, ctx) => {
    if (input.changeType === "share_transfer") {
      const result = shareTransferTransfereeSchema.safeParse(input);
      if (!result.success) for (const issue of result.error.issues) ctx.addIssue({ ...issue });
    }
    if (input.changeType === "officer_change") officerIdentityIssues(input, ctx);
  })
  .transform((input) =>
    input.changeType === "officer_change" &&
    input.newOfficerIdentificationType &&
    input.newOfficerIdentificationNumber
      ? {
          ...input,
          newOfficerIdentificationNumber: normalizeIdentificationNumber(
            input.newOfficerIdentificationType,
            input.newOfficerIdentificationNumber,
          ),
        }
      : input,
  );

function normalizeIdentificationNumber(
  type: "hkid" | "passport" | "br_number",
  value: string,
): string {
  if (type === "hkid") return normalizeHkid(value);
  if (type === "br_number") return normalizeBrNumber(value);
  return value.replace(/\s+/g, "").toUpperCase();
}

/**
 * An appointee is entered on the register of directors/secretaries, which
 * records an identification (HKID or passport for a person, BR number for a
 * corporate secretary), so an appointment requires one. Any number given is
 * checked against its declared type (HKID check digit, 8-digit BR number).
 */
function officerIdentityIssues(
  input: z.infer<typeof createOfficerChangeSchema>,
  ctx: z.RefinementCtx,
) {
  const appoint = input.officerAction === "appoint";
  if (appoint && !input.newOfficerName) {
    ctx.addIssue({ code: "custom", message: "請輸入獲委任人士的姓名。", path: ["newOfficerName"] });
  }
  const type = input.newOfficerIdentificationType;
  const number = input.newOfficerIdentificationNumber;
  if (appoint && !type && !number) {
    ctx.addIssue({
      code: "custom",
      message: "委任須提供身份證明文件類別及號碼。",
      path: ["newOfficerIdentificationNumber"],
    });
    return;
  }
  if (Boolean(type) !== Boolean(number)) {
    ctx.addIssue({
      code: "custom",
      message: "請同時提供身份證明文件類別及號碼，或兩者皆留空。",
      path: [type ? "newOfficerIdentificationNumber" : "newOfficerIdentificationType"],
    });
    return;
  }
  if (type && number) {
    const message = identificationNumberError(type, number);
    if (message)
      ctx.addIssue({ code: "custom", message, path: ["newOfficerIdentificationNumber"] });
  }
}
