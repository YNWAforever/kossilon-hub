import { describe, expect, it } from "vitest";

import { PAYMENT_PENDING_STATUSES } from "./board-metrics";
import { activeCaseSql, caseScopeSql, paymentPendingSql } from "./case-scope";

type Fragment = { strings: string[]; values: unknown[] };

function sql(strings: TemplateStringsArray, ...values: unknown[]): Fragment {
  return { strings: [...strings], values };
}

function overdueClause(fragment: Fragment) {
  const dueIndex = fragment.strings.findIndex((part) => part.includes("arc.filing_due_date<"));
  return {
    dueIndex,
    active: fragment.values[dueIndex - 1] as Fragment,
    today: fragment.values[dueIndex],
    enabled: fragment.values[dueIndex - 2],
  };
}

describe("overdueOnly SQL", () => {
  it("requires an active case whose filing date is before today", () => {
    const active = activeCaseSql(sql as never) as unknown as Fragment;
    expect(active.strings.join("")).toBe("arc.current_status not in ('Filed','Completed')");

    const scoped = caseScopeSql(
      sql as never,
      { overdueOnly: true },
      "2026-11-29",
    ) as unknown as Fragment;
    const clause = overdueClause(scoped);

    // `overdueOnly !== true` is false, so the OR does not skip the date predicate.
    expect(clause.enabled).toBe(false);
    expect(clause.active.strings.join("")).toBe("arc.current_status not in ('Filed','Completed')");
    expect(clause.today).toBe("2026-11-29");
    expect(clause.dueIndex).toBeGreaterThan(0);
    expect(scoped.strings.join("")).toContain("and arc.filing_due_date<");
  });

  it("skips the date predicate when overdueOnly is absent", () => {
    const clause = overdueClause(
      caseScopeSql(sql as never, {}, "2026-11-29") as unknown as Fragment,
    );

    // `overdueOnly !== true` is true, so SQL short-circuits before the date compare.
    expect(clause.enabled).toBe(true);
    expect(clause.today).toBe("2026-11-29");
    expect(clause.active.strings.join("")).toContain("not in ('Filed','Completed')");
  });
});

describe("paymentPendingSql", () => {
  it("counts the same payment statuses as the board", () => {
    const fragment = paymentPendingSql(sql as never) as unknown as Fragment;
    const text = fragment.strings.join("?");
    expect(text).toContain(
      "exists(select 1 from payments p where p.case_id=arc.id and p.status = any(?::text[]))",
    );
    expect(fragment.values).toEqual([[...PAYMENT_PENDING_STATUSES]]);
  });
});
