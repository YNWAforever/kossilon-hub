import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMAIL_FIRST_PILOT_PROFILE,
  LOCKED_OPERATING_PROFILE,
  STANDARD_OPERATING_PROFILE,
  currentOperatingProfile,
  isAutomaticReminderNotification,
  resolveOperatingProfile,
} from "./operating-profile";

afterEach(() => vi.unstubAllEnvs());

describe("operating profiles", () => {
  it("never falls back to the standard dispatcher when a rehearsal stage is misplaced", () => {
    for (const configured of [undefined, "standard", "pilot-typo"]) {
      expect(
        resolveOperatingProfile(configured, { KOSSILON_EMAIL_STAGE: "pilot_recipients" }),
      ).toEqual(LOCKED_OPERATING_PROFILE);
    }
  });
  it("keeps the standard deployment behaviour when nothing is configured", () => {
    expect(resolveOperatingProfile(undefined)).toEqual(STANDARD_OPERATING_PROFILE);
    expect(resolveOperatingProfile("")).toEqual(STANDARD_OPERATING_PROFILE);
    expect(STANDARD_OPERATING_PROFILE).toMatchObject({
      id: "standard",
      valid: true,
      allows: {
        outboundClientChannels: ["email", "whatsapp", "in_app"],
        automaticReminderSweeps: true,
        documentUploadIntake: "allowed",
        documentScanRelease: true,
      },
    });
  });

  it("defines an email-first pilot that pauses automation and keeps documents quarantined", () => {
    expect(EMAIL_FIRST_PILOT_PROFILE).toEqual({
      id: "email-first-pilot",
      valid: true,
      allows: {
        outboundClientChannels: ["email"],
        automaticReminderSweeps: false,
        documentUploadIntake: "quarantine-only",
        documentScanRelease: false,
      },
    });
    for (const configured of ["email-first-pilot", " Email-First-Pilot ", "EMAIL-FIRST-PILOT"]) {
      expect(resolveOperatingProfile(configured)).toEqual(EMAIL_FIRST_PILOT_PROFILE);
    }
  });

  it("locks sensitive actions on an unrecognised value without reflecting it", () => {
    for (const configured of ["sandbox", "email-first", "email-first-pilot;live", "standard?"]) {
      const profile = resolveOperatingProfile(configured);
      expect(profile).toEqual(LOCKED_OPERATING_PROFILE);
      expect(profile).toMatchObject({
        id: "locked",
        valid: false,
        allows: {
          outboundClientChannels: [],
          automaticReminderSweeps: false,
          documentUploadIntake: "disabled",
          documentScanRelease: false,
        },
      });
      expect(JSON.stringify(profile)).not.toContain(configured);
    }
  });

  it("reads the server-owned runtime variable each time", () => {
    vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot");
    expect(currentOperatingProfile()).toEqual(EMAIL_FIRST_PILOT_PROFILE);
    vi.stubEnv("KOSSILON_OPERATING_PROFILE", "not-recognised");
    expect(currentOperatingProfile()).toEqual(LOCKED_OPERATING_PROFILE);
  });

  it("distinguishes automatic reminder notifications from manual follow-ups", () => {
    for (const type of [
      "annual_return_reminder_1_month",
      "annual_return_reminder_2_week",
      "annual_return_reminder_1_week",
      "service_subscription_reminder_1_month",
      "service_subscription_reminder_2_week",
      "service_subscription_reminder_1_week",
    ]) {
      expect(isAutomaticReminderNotification(type)).toBe(true);
    }
    expect(isAutomaticReminderNotification("annual_return_reminder_manual")).toBe(false);
    expect(isAutomaticReminderNotification("follow_up")).toBe(false);
  });
});
