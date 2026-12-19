import { describe, expect, it } from "vitest";

import {
  demoActionGroups,
  demoAnnualReturnCaseView,
  demoClient,
  demoClients,
  demoCorporateChange,
  demoCorporateChanges,
  demoImportsSnapshot,
  demoIncorporationCase,
  demoIncorporationCases,
  demoOperationsSnapshot,
  demoPilotSnapshot,
  demoTodayPage,
  demoWorkQueueItems,
  demoWorkQueuePage,
} from "./local-workspace";

describe("local demo workspace", () => {
  it("organizes the demo into four populated next-action groups with company workspace links", () => {
    const groups = demoActionGroups();
    expect(groups.map((group) => group.key)).toEqual([
      "needs-you",
      "waiting-client",
      "ready-submit",
      "manager",
    ]);
    expect(groups.every((group) => group.items.length > 0)).toBe(true);
    expect(groups.find((group) => group.key === "needs-you")?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ companyName: "Crestview Logistics Limited" }),
      ]),
    );
    expect(groups.find((group) => group.key === "waiting-client")?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ companyName: "Delta Bloom Ventures Limited" }),
      ]),
    );
    expect(groups.find((group) => group.key === "ready-submit")?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ companyName: "Harbour Pixel Studio Limited" }),
      ]),
    );
    expect(
      groups
        .find((group) => group.key === "ready-submit")
        ?.items.every((item) => item.primaryTarget.kind === "annual-return"),
    ).toBe(true);
    expect(groups.find((group) => group.key === "manager")?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "incorporation:inc-amber-field",
          primaryLabel: "覆核公司註冊",
          reason: expect.stringContaining("不代表已可交件"),
        }),
        expect.objectContaining({
          id: "corporate-change:cc-delta-name",
          primaryLabel: "覆核公司變更",
          reason: expect.stringContaining("不代表已可交件"),
        }),
      ]),
    );
    expect(groups.find((group) => group.key === "manager")?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ companyName: "Delta Bloom Ventures Limited" }),
      ]),
    );
    const withCompanyLink = groups
      .flatMap((group) => group.items)
      .filter((item) => item.secondaryTarget?.kind === "company");
    expect(withCompanyLink.length).toBeGreaterThan(0);
    expect(withCompanyLink.every((item) => item.primaryTarget.kind !== "company")).toBe(true);
  });

  it("lists the sample companies already used by the annual-return demo", () => {
    const names = demoClients().map((client) => client.companyName);
    expect(names).toEqual(
      expect.arrayContaining([
        "Crestview Logistics Limited",
        "Delta Bloom Ventures Limited",
        "Aurora Trading Limited",
        "Harbour Pixel Studio Limited",
        "Summit Bamboo Holdings Limited",
      ]),
    );
    expect(demoClient("c-crestview")?.caseId).toBe("ar-crestview");
    expect(demoClient("missing")).toBeUndefined();
  });

  it("builds a chase list from open cases that still lack documents", () => {
    const page = demoTodayPage({ view: "chaseToday", q: "", sort: "deadline" });
    const names = page.rows.map((row) => row.companyName);
    expect(names).toContain("Crestview Logistics Limited");
    expect(names).not.toContain("Summit Bamboo Holdings Limited");
    expect(page.rows.every((row) => row.blocker.length > 0)).toBe(true);
    expect(page.counts.chaseToday).toBe(page.rows.length);
  });

  it("keeps ready-to-file and filed cases out of the chase list", () => {
    const ready = demoTodayPage({ view: "readyToFile", q: "", sort: "company" });
    expect(ready.rows.map((row) => row.companyName)).toContain("Harbour Pixel Studio Limited");
    const searched = demoTodayPage({ view: "chaseToday", q: "Delta", sort: "company" });
    expect(searched.rows.map((row) => row.companyName)).toEqual(["Delta Bloom Ventures Limited"]);
  });

  it("describes ready annual work as an internal approval step, never an external submission", () => {
    const view = demoAnnualReturnCaseView("ar-harbour");
    expect(view?.readyForInternalApproval).toBe(true);
    expect(view?.nextAction).toBe("核對交件套件及人手批准");
    expect(view?.nextAction).not.toContain("遞交");
  });

  it("describes a paused demonstration operations view with nothing sent", () => {
    const snapshot = demoOperationsSnapshot();
    expect(snapshot.remindersPaused).toBe(true);
    expect(snapshot.messagesSent).toBe(0);
    expect(snapshot.companies.every((company) => company.remindersPaused)).toBe(true);
    expect(snapshot.note).toMatch(/示範/);
  });

  it("describes a read-only pilot view that has not sent a message", () => {
    const snapshot = demoPilotSnapshot();
    expect(snapshot.messagesSent).toBe(0);
    expect(snapshot.remindersPaused).toBe(true);
    expect(snapshot.gates.length).toBeGreaterThan(0);
    expect(snapshot.gates.every((gate) => gate.passed === false)).toBe(true);
  });

  it("builds read-only work-queue items linked to the demo cases", () => {
    const items = demoWorkQueueItems();
    expect(items.map((item) => item.companyName)).toEqual(
      expect.arrayContaining([
        "Crestview Logistics Limited",
        "Delta Bloom Ventures Limited",
        "Aurora Trading Limited",
        "Harbour Pixel Studio Limited",
      ]),
    );
    expect(items.find((item) => item.id === "wq-crestview-missing")?.caseId).toBe("ar-crestview");
    expect(
      items
        .filter((item) => item.caseType === "annual_return")
        .every((item) => item.caseId.startsWith("ar-")),
    ).toBe(true);
    expect(items.find((item) => item.id === "wq-aurora-share")).toMatchObject({
      caseId: "cc-aurora-share",
      caseType: "corporate_change_request",
      workType: "corporate_change_request",
      companyName: "Aurora Trading Limited",
      ownerName: "Mandy Lee",
      ownerTeamName: "示範團隊 B",
    });
    expect(items.find((item) => item.id === "wq-aurora-share")?.filingDueDate).not.toBe("");
    expect(items.find((item) => item.id === "wq-crestview-receipt")?.businessContext).toMatchObject(
      {
        blockers: [],
        receiptExceptions: { unreconciled: 1, rejected: 0, unknown: 0 },
      },
    );
  });

  it("filters the demo work queue by view, owner, SLA, search, priority and sort order", () => {
    const team = demoWorkQueuePage({ view: "team" });
    expect(team.items.length).toBe(demoWorkQueueItems().length);
    expect(team.owners).toHaveLength(4);
    expect(team.owners).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Amy Chan", teamName: "示範團隊 A" }),
        expect.objectContaining({ name: "Iris Wong", teamName: "示範團隊 B" }),
      ]),
    );
    expect(demoWorkQueuePage({ view: "mine" }).items.map((item) => item.ownerName)).toEqual([
      "Amy Chan",
    ]);
    expect(demoWorkQueuePage({ view: "breached" }).items).toMatchObject([
      { id: "wq-crestview-missing", escalationState: "breach", priority: 95 },
    ]);
    expect(
      demoWorkQueuePage({ view: "team", owner: "unassigned" }).items.map((item) => item.id),
    ).toEqual(["wq-aurora-unassigned"]);
    const calvinId = team.items.find((item) => item.id === "wq-crestview-missing")?.ownerId;
    expect(calvinId).toBeTruthy();
    expect(
      demoWorkQueuePage({ view: "team", owner: calvinId! }).items.every(
        (item) => item.ownerId === calvinId,
      ),
    ).toBe(true);
    expect(
      demoWorkQueuePage({ view: "team", q: "Delta" }).items.map((item) => item.companyName),
    ).toEqual(["Delta Bloom Ventures Limited"]);
    expect(
      demoWorkQueuePage({ view: "team", priority: "high" }).items.every(
        (item) => item.priority >= 70,
      ),
    ).toBe(true);
    const byDeadline = demoWorkQueuePage({ view: "team", sort: "deadline" }).items;
    expect(byDeadline.map((item) => item.id)).toEqual(
      [...byDeadline].sort((a, b) => a.slaDueAt.localeCompare(b.slaDueAt)).map((item) => item.id),
    );
    const byPriority = demoWorkQueuePage({ view: "team", sort: "priority" }).items;
    expect(byPriority.map((item) => item.priority)).toEqual(
      [...byPriority].map((item) => item.priority).sort((a, b) => b - a),
    );
    expect(team.metrics.breached).toBe(1);
  });

  it("provides a sample imports preview with dispositions and counts", () => {
    const snapshot = demoImportsSnapshot();
    expect(snapshot.fileName).toBe("DEMO-NAR-Monthly-2026-08.xlsx");
    expect(snapshot.rows).toHaveLength(6);
    expect(
      (Object.values(snapshot.counts) as number[]).reduce((total, count) => total + count, 0),
    ).toBe(snapshot.rows.length);
    expect(snapshot.counts.new).toBe(1);
    expect(snapshot.counts.updated).toBe(1);
    expect(snapshot.counts.unchanged).toBe(1);
    expect(snapshot.counts.conflict).toBe(1);
    expect(snapshot.counts.needsCompanyMapping).toBe(1);
    expect(snapshot.counts.invalid).toBe(1);
    expect(snapshot.rows.find((row) => row.disposition === "conflict")).toMatchObject({
      companyName: "Crestview Logistics Limited",
      clientId: "c-crestview",
      caseId: "ar-crestview",
    });
    expect(
      snapshot.rows.find((row) => row.disposition === "needsCompanyMapping")?.clientId,
    ).toBeNull();
    expect(snapshot.note).toMatch(/示範/);
  });

  it("provides sample incorporation cases and lookups for list and detail screens", () => {
    const cases = demoIncorporationCases();
    expect(cases.map((caseItem) => caseItem.proposedCompanyNameEn)).toEqual([
      "Violet Harbour Technology Limited",
      "Amber Field Studio Limited",
      "Summit Bamboo Holdings Limited",
    ]);
    expect(cases.map((caseItem) => caseItem.status)).toEqual([
      "Documents pending",
      "Ready to file",
      "Completed",
    ]);
    expect(cases[0].checklist).toHaveLength(4);
    expect(cases[0].checklist[0]).toMatchObject({
      itemLabel: "nnc1 incorporation form",
      status: "Received",
    });
    expect(demoIncorporationCase("inc-violet-harbour")?.ownerName).toBe("Mandy Lee");
    expect(demoIncorporationCase("missing")).toBeUndefined();
  });

  it("provides sample corporate changes for all four change types and detail lookups", () => {
    const requests = demoCorporateChanges();
    expect(requests).toHaveLength(4);
    expect(requests.map((request) => request.changeType).sort()).toEqual([
      "address_change",
      "name_change",
      "officer_change",
      "share_transfer",
    ]);
    expect(new Set(requests.map((request) => request.companyName)).size).toBe(4);
    expect(demoCorporateChange("cc-aurora-share")).toMatchObject({
      companyName: "Aurora Trading Limited",
      changeType: "share_transfer",
      status: "Ready to file",
      ownerName: "Amy Chan",
      quotedFee: 4500,
      sharesTransferred: 1000,
    });
    expect(
      demoCorporateChange("cc-aurora-share")?.checklistItems.map((item) => item.itemLabel),
    ).toEqual(expect.arrayContaining(["instrument of transfer", "stamp duty payment receipt"]));
    expect(demoCorporateChange("missing")).toBeUndefined();
  });
});
