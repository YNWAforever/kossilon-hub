import { describe, expect, it, vi } from "vitest";
import type { AuthenticatedActor } from "@/features/auth/types";
import {
  buildWhatsAppInboundWebhookResponse,
  getWhatsAppIntegrationStatusForEnv,
  listWhatsAppConversationMessagesForActor,
  listWhatsAppConversationMessagesInputSchema,
  listWhatsAppConversationsForActor,
  listWhatsAppConversationsInputSchema,
  processWhatsAppInboundWebhookWithRepository,
  processWhatsAppInboundWebhookInputSchema,
} from "./server-fns";

it("reports presence only and never claims runtime verification from bindings", () => {
  const result = getWhatsAppIntegrationStatusForEnv({
    WOZTELL_API_BASE_URL: "https://bot.api.woztell.com",
    WOZTELL_ACCESS_TOKEN: "owned-token",
    WOZTELL_CHANNEL_ID: "owned-channel",
    WOZTELL_WEBHOOK_SECRET: "owned-secret",
  });
  expect(result).toMatchObject({
    verificationStatus: "not_verified",
    bindingPresence: {
      WOZTELL_API_BASE_URL: true,
      WOZTELL_ACCESS_TOKEN: true,
      WOZTELL_CHANNEL_ID: true,
      WOZTELL_WEBHOOK_SECRET: true,
    },
  });
  expect(JSON.stringify(result)).not.toContain("owned-token");
});

describe("WhatsApp server function validation", () => {
  it("validates inbound webhook processing payloads", () => {
    const parsed = processWhatsAppInboundWebhookInputSchema.parse({
      providerEventId: "phase2-webhook-event",
      signatureValid: true,
      payload: {
        id: "wamid.phase2",
        from: "85261234567",
        text: "Hello",
      },
    });

    expect(parsed).toEqual({
      providerEventId: "phase2-webhook-event",
      signatureValid: true,
      payload: {
        id: "wamid.phase2",
        from: "85261234567",
        text: "Hello",
      },
    });
    expect(() =>
      processWhatsAppInboundWebhookInputSchema.parse({
        signatureValid: true,
        payload: null,
      }),
    ).toThrow();
  });

  it("serializes inbound webhook matching metadata", () => {
    const response = buildWhatsAppInboundWebhookResponse({
      signatureValid: true,
      message: {
        id: "96000000-0000-0000-0000-000000000001",
        companyId: "95200000-0000-0000-0000-000000000001",
        caseId: "95300000-0000-0000-0000-000000000001",
        timelineEventCreated: true,
      },
      event: {
        id: "97000000-0000-0000-0000-000000000001",
        processingStatus: "processed",
        errorMessage: null,
      },
    });

    expect(response).toEqual({
      ok: true,
      messageId: "96000000-0000-0000-0000-000000000001",
      eventId: "97000000-0000-0000-0000-000000000001",
      processingStatus: "processed",
      errorMessage: null,
      matchedCompanyId: "95200000-0000-0000-0000-000000000001",
      matchedCaseId: "95300000-0000-0000-0000-000000000001",
      timelineEventCreated: true,
    });
  });

  it("does not record unverified inbound webhook payloads as WhatsApp messages", async () => {
    const recordInboundMessage = vi.fn();
    const recordWebhookEvent = vi.fn(async (input) => ({
      id: "97000000-0000-0000-0000-000000000002",
      provider: "woztell" as const,
      providerEventId: input.providerEventId,
      signatureValid: input.signatureValid,
      payload: input.payload,
      normalizedMessageId: input.normalizedMessageId,
      processingStatus: input.processingStatus,
      errorMessage: input.errorMessage,
      receivedAt: "2026-07-05T12:00:00.000Z",
      processedAt: "2026-07-05T12:00:00.000Z",
    }));

    const response = await processWhatsAppInboundWebhookWithRepository(
      {
        recordInboundMessage,
        recordWebhookEvent,
      },
      {
        providerEventId: "phase2-test-invalid-signature",
        signatureValid: false,
        payload: {
          event: "message",
          message: {
            id: "phase2-test-invalid-inbound",
            type: "text",
            text: { body: "Unverified message" },
          },
        },
      },
    );

    expect(recordInboundMessage).not.toHaveBeenCalled();
    expect(recordWebhookEvent).toHaveBeenCalledWith({
      providerEventId: "phase2-test-invalid-signature",
      signatureValid: false,
      payload: {
        event: "message",
        message: {
          id: "phase2-test-invalid-inbound",
          type: "text",
          text: { body: "Unverified message" },
        },
      },
      normalizedMessageId: null,
      processingStatus: "failed",
      errorMessage: "Webhook signature was not verified.",
    });
    expect(response).toEqual({
      ok: false,
      messageId: null,
      eventId: "97000000-0000-0000-0000-000000000002",
      processingStatus: "failed",
      errorMessage: "Webhook signature was not verified.",
      matchedCompanyId: null,
      matchedCaseId: null,
      timelineEventCreated: false,
    });
  });

  it("reports simulated delivery without requiring WOZTELL secrets", () => {
    expect(getWhatsAppIntegrationStatusForEnv({}, "simulated")).toEqual({
      verificationStatus: "not_verified",
      bindingPresence: {
        WOZTELL_API_BASE_URL: false,
        WOZTELL_ACCESS_TOKEN: false,
        WOZTELL_CHANNEL_ID: false,
        WOZTELL_WEBHOOK_SECRET: false,
      },
      provider: "simulated",
      deliveryMode: "simulated",
      webhookConfigured: false,
      liveSendConfigured: false,
      missingLiveEnvVars: [
        "WOZTELL_API_BASE_URL",
        "WOZTELL_ACCESS_TOKEN",
        "WOZTELL_CHANNEL_ID",
        "WOZTELL_WEBHOOK_SECRET",
      ],
    });
  });

  it("reports webhook and live-send readiness from env vars", () => {
    expect(
      getWhatsAppIntegrationStatusForEnv({
        WOZTELL_WEBHOOK_SECRET: "webhook-secret",
        WOZTELL_ACCESS_TOKEN: "token",
      }),
    ).toEqual({
      provider: "woztell",
      deliveryMode: "blocked",
      verificationStatus: "not_verified",
      bindingPresence: {
        WOZTELL_API_BASE_URL: false,
        WOZTELL_ACCESS_TOKEN: true,
        WOZTELL_CHANNEL_ID: false,
        WOZTELL_WEBHOOK_SECRET: true,
      },
      webhookConfigured: true,
      liveSendConfigured: false,
      missingLiveEnvVars: ["WOZTELL_API_BASE_URL", "WOZTELL_CHANNEL_ID"],
    });

    expect(
      getWhatsAppIntegrationStatusForEnv({
        WOZTELL_API_BASE_URL: "https://bot.api.woztell.com",
        WOZTELL_ACCESS_TOKEN: "token",
        WOZTELL_CHANNEL_ID: "channel",
        WOZTELL_WEBHOOK_SECRET: "webhook-secret",
      }),
    ).toEqual({
      provider: "woztell",
      deliveryMode: "live",
      verificationStatus: "not_verified",
      bindingPresence: {
        WOZTELL_API_BASE_URL: true,
        WOZTELL_ACCESS_TOKEN: true,
        WOZTELL_CHANNEL_ID: true,
        WOZTELL_WEBHOOK_SECRET: true,
      },
      webhookConfigured: true,
      liveSendConfigured: true,
      missingLiveEnvVars: [],
    });
  });
});

describe("WhatsApp inbox reads", () => {
  const conversation = {
    contactId: "11111111-1111-4111-8111-111111111111",
    displayName: "Ada Wong",
    phoneE164: "+85290001111",
    companyId: null,
    companyName: null,
    caseId: null,
    lastMessageBody: "Any update on the annual return?",
    lastMessageDirection: "inbound" as const,
    lastMessageAt: "2026-07-30T02:00:00.000Z",
  };

  function repositoryStub() {
    return {
      listConversations: vi.fn().mockResolvedValue([conversation]),
      listConversationMessages: vi.fn().mockResolvedValue([]),
    };
  }

  function actor(overrides: Partial<AuthenticatedActor> = {}): AuthenticatedActor {
    return {
      authUserId: "auth-user",
      userId: "22222222-2222-4222-8222-222222222222",
      role: "Staff",
      teamId: "33333333-3333-4333-8333-333333333333",
      active: true,
      ...overrides,
    };
  }

  it("returns conversations to an active staff actor", async () => {
    const repository = repositoryStub();

    await expect(
      listWhatsAppConversationsForActor(actor(), { limit: 25 }, { repository }),
    ).resolves.toEqual([conversation]);
    expect(repository.listConversations).toHaveBeenCalledWith({ limit: 25, actor: actor() });
  });

  it("refuses a client actor", async () => {
    // The inbox is an internal surface. whatsapp_contacts.company_id is nullable,
    // so an unmatched inbound message belongs to no company and could not be
    // scoped to a client even if we wanted to expose it.
    const repository = repositoryStub();

    await expect(
      listWhatsAppConversationsForActor(
        actor({ role: "Client", userId: null, teamId: null }),
        {},
        { repository },
      ),
    ).rejects.toThrow(/^Forbidden:/);
    expect(repository.listConversations).not.toHaveBeenCalled();
  });

  it("refuses a deactivated staff actor", async () => {
    const repository = repositoryStub();

    await expect(
      listWhatsAppConversationsForActor(actor({ active: false }), {}, { repository }),
    ).rejects.toThrow(/^Forbidden:/);
    expect(repository.listConversations).not.toHaveBeenCalled();
  });

  it("refuses a client actor reading a thread", async () => {
    const repository = repositoryStub();

    await expect(
      listWhatsAppConversationMessagesForActor(
        actor({ role: "Client", userId: null, teamId: null }),
        { contactId: conversation.contactId },
        { repository },
      ),
    ).rejects.toThrow(/^Forbidden:/);
    expect(repository.listConversationMessages).not.toHaveBeenCalled();
  });

  it("rejects a contact id that is not a uuid before it reaches the repository", () => {
    expect(() =>
      listWhatsAppConversationMessagesInputSchema.parse({ contactId: "not-a-uuid" }),
    ).toThrow();
  });

  it("caps the conversation limit a caller can ask for", () => {
    expect(() => listWhatsAppConversationsInputSchema.parse({ limit: 5000 })).toThrow();
  });
});

describe("ungoverned outbound sends", () => {
  // Every outbound WhatsApp message must go through a governed flow: the annual
  // return reminder (recipient must be a contact on file for the case's company)
  // or the approved follow-up draft (approved template, derived body). A generic
  // RPC taking any phone number and any body from the caller bypassed both, and
  // overwrote the firm-wide template row with the caller's text.
  it("does not expose a free-form template send RPC", async () => {
    const serverFns = await import("./server-fns");
    expect(serverFns).not.toHaveProperty("queueWhatsAppTemplateMessage");
    expect(serverFns).not.toHaveProperty("queueWhatsAppTemplateMessageForActor");
    expect(serverFns).not.toHaveProperty("queueWhatsAppTemplateMessageInputSchema");
  });
});
