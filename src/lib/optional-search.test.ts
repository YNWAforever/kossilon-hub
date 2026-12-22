import { describe, expect, it } from "vitest";
import { staffFiltersSchema } from "@/features/admin/types";
import { listAnnualReturnCasesSchema } from "@/features/annual-return/server-fns";
import { scopeFiltersSchema } from "@/features/bulk-operations/types";

// Every search box opens empty, and the case pickers on 客戶入口 and 文件 send
// what is in the box. Refusing "" broke both pickers for every signed-in member.
describe("list searches accept an empty box", () => {
  it.each([
    ["annual returns", listAnnualReturnCasesSchema],
    ["bulk scope", scopeFiltersSchema],
    ["staff", staffFiltersSchema],
  ])("%s treats a blank search as no search", (_name, schema) => {
    expect(schema.parse({ q: "" })).toEqual({});
    expect(schema.parse({ q: "   " })).toEqual({});
    expect(schema.parse({ q: " Harbour " })).toEqual({ q: "Harbour" });
    expect(schema.safeParse({ q: "x".repeat(121) }).success).toBe(false);
  });
});
