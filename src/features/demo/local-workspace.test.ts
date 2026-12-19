import { describe, expect, it } from "vitest";

import {
  demoClient,
  demoClients,
  demoOperationsSnapshot,
  demoPilotSnapshot,
  demoTodayPage,
} from "./local-workspace";

describe("local demo workspace", () => {
  it("lists the fictional companies already used by the annual-return demo", () => {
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
});
