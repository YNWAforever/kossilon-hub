import {
  createSqlClient,
  getSqlClient,
  type CreateSqlClientOptions,
  type SqlClient,
} from "@/server/db/client";
import type postgres from "postgres";
import { enqueueNotification } from "@/features/notifications/outbox";
import type { AuthenticatedActor } from "@/features/auth/types";
import { documentScopeForStaffActor } from "@/features/documents/authorization";
import {
  assertAnnualReturnActionAllowed,
  type AnnualReturnActorRole,
} from "@/features/annual-return/permissions";
import { classifyWoztellWebhookEvent } from "./woztell";
import { TEMPLATE_DEFINITION_PLACEHOLDER } from "./approved-templates";
// Both caps are bounded because a WhatsApp history has no natural end: an
// unbounded thread query would grow as the provider keeps delivering.
import {
  CONVERSATION_MESSAGE_PAGE_SIZE,
  CONVERSATION_PAGE_SIZE,
  type WhatsAppConversation,
  type WhatsAppConversationMessage,
  type WhatsAppHistoryCursor,
} from "./conversations";
import type {
  NormalizedInboundWhatsAppMessage,
  NormalizedWoztellStatusEvent,
  WhatsAppMessageDirection,
  WhatsAppMessageStatus,
  WhatsAppProvider,
} from "./types";

export type WhatsAppTemplateCategory =
  | "annual_return"
  | "payment"
  | "document"
  | "signature"
  | "general";

export type WhatsAppWebhookProcessingStatus = "received" | "processed" | "ignored" | "failed";

export type WhatsAppMessageRecord = {
  id: string;
  provider: WhatsAppProvider;
  providerMessageId: string | null;
  direction: WhatsAppMessageDirection;
  status: WhatsAppMessageStatus;
  contactId: string | null;
  companyId: string | null;
  caseId: string | null;
  templateId: string | null;
  phoneE164: string | null;
  whatsAppId: string | null;
  body: string;
  payload: postgres.JSONValue;
  sentBy: string | null;
  receivedAt: string | null;
  sentAt: string | null;
  createdAt: string;
  idempotentReplay?: boolean;
};

export type InboundWhatsAppMessageRecord = WhatsAppMessageRecord & {
  timelineEventCreated: boolean;
};

export type WhatsAppWebhookEventRecord = {
  id: string;
  provider: WhatsAppProvider;
  providerEventId: string | null;
  signatureValid: boolean;
  payload: postgres.JSONValue;
  normalizedMessageId: string | null;
  processingStatus: WhatsAppWebhookProcessingStatus;
  errorMessage: string | null;
  receivedAt: string;
  processedAt: string | null;
};

export type QueueOutboundTemplateMessageInput = {
  actorId: string;
  actorAuthUserId?: string;
  caseId: string;
  toPhone: string;
  toWhatsAppId?: string | null;
  contactName?: string | null;
  templateName: string;
  languageCode?: string;
  category: WhatsAppTemplateCategory;
  body: string;
  idempotencyKey?: string;
  followUpId?: string;
  metadata?: Record<string, postgres.JSONValue>;
};

export function resolveWhatsAppReplayMessageId(
  existingOutbox: { payload: postgres.JSONValue | null } | undefined,
): string | null {
  if (!existingOutbox) return null;

  const payload = existingOutbox.payload;
  if (
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    "whatsappMessageId" in payload &&
    typeof payload.whatsappMessageId === "string"
  ) {
    return payload.whatsappMessageId;
  }

  throw new Error("Existing WhatsApp follow-up cannot be replayed safely.");
}

export type RecordWebhookEventInput = {
  providerEventId: string | null;
  signatureValid: boolean;
  payload: unknown;
  processingStatus: WhatsAppWebhookProcessingStatus;
  normalizedMessageId: string | null;
  errorMessage: string | null;
};

export type WhatsAppStatusUpdateResult = {
  matched: boolean;
  messageId: string | null;
  status: WhatsAppMessageStatus | null;
};

/**
 * read supersedes delivered supersedes sent. Receipts can arrive out of order.
 *
 * This ladder is duplicated as an inline SQL `case` inside recordMessageStatusEvent,
 * which ranks the row's *current* status. Both must be changed together — adding a
 * status here and not there would silently misrank it.
 */
const WHATSAPP_STATUS_RANK: Readonly<Record<string, number>> = {
  sent: 1,
  delivered: 2,
  read: 3,
};

export type ListConversationsInput = {
  actor: AuthenticatedActor;
  limit?: number;
  search?: string;
  cursor?: WhatsAppHistoryCursor;
  asOf?: string;
};

export type ListConversationMessagesInput = {
  actor: AuthenticatedActor;
  contactId: string;
  limit?: number;
  cursor?: WhatsAppHistoryCursor;
  asOf?: string;
};

type QueryClient = SqlClient | postgres.TransactionSql;

export type CreateWhatsAppRepositoryOptions = CreateSqlClientOptions & {
  sql?: QueryClient;
};

export type WhatsAppRepository = {
  recordInboundMessage(
    input: NormalizedInboundWhatsAppMessage,
  ): Promise<InboundWhatsAppMessageRecord>;
  getCaseAuthorizationContext(caseId: string): Promise<WhatsAppCaseAuthorizationContext | null>;
  queueOutboundTemplateMessage(
    input: QueueOutboundTemplateMessageInput,
  ): Promise<WhatsAppMessageRecord>;
  recordWebhookEvent(input: RecordWebhookEventInput): Promise<WhatsAppWebhookEventRecord>;
  recordMessageStatusEvent(
    input: NormalizedWoztellStatusEvent,
  ): Promise<WhatsAppStatusUpdateResult>;
  attachProviderMessageId(input: {
    messageId: string;
    providerMessageId: string;
    /**
     * Which branch the dispatcher took. This is the only moment it is known, and
     * it decides whether `body` describes what the client received: outside the
     * 24-hour window a zero-variable template goes out instead of the draft.
     */
    sentAs?: "text" | "template";
    sentTemplateName?: string | null;
  }): Promise<boolean>;
  listConversations(input: ListConversationsInput): Promise<WhatsAppConversation[]>;
  listConversationMessages(
    input: ListConversationMessagesInput,
  ): Promise<WhatsAppConversationMessage[]>;
  lastInboundAtForPhoneDigits(phoneDigits: string): Promise<string | null>;
  close(): Promise<void>;
};

type ContactRow = {
  id: string;
  company_id: string | null;
  display_name: string | null;
  phone_e164: string | null;
  whatsapp_id: string | null;
};

export type ContactIdentityMergeInput = {
  whatsAppId: string | null;
  phoneE164: string | null;
};

export type ContactUpsertCandidate = ContactRow;

export type ContactIdentityMergePlan = {
  primary: ContactUpsertCandidate | null;
  duplicateContactIds: string[];
  duplicateCompanyId: string | null;
  duplicateDisplayName: string | null;
};

type ContactRecord = {
  id: string;
  companyId: string | null;
  displayName: string | null;
  phoneE164: string | null;
  whatsAppId: string | null;
};

type InboundMatch = {
  companyId: string | null;
  caseId: string | null;
};

type ActiveCaseRow = {
  id: string;
  company_id: string;
};

type AnnualReturnCaseRow = {
  company_id: string;
  company_name: string;
};

/** Structurally satisfies AnnualReturnActionCase in ../annual-return/permissions. */
export type WhatsAppCaseAuthorizationContext = {
  id: string;
  companyName: string;
  companyTeamId: string;
  ownerId: string;
  reviewerId: string | null;
};

type CaseAuthorizationRow = {
  id: string;
  company_name: string;
  assigned_team_id: string;
  owner_id: string;
  reviewer_id: string | null;
};

type TemplateRow = {
  id: string;
};

type MessageRow = {
  id: string;
  provider: WhatsAppProvider;
  provider_message_id: string | null;
  direction: WhatsAppMessageDirection;
  status: WhatsAppMessageStatus;
  contact_id: string | null;
  company_id: string | null;
  case_id: string | null;
  template_id: string | null;
  phone_e164: string | null;
  whatsapp_id: string | null;
  body: string;
  payload: postgres.JSONValue;
  sent_by: string | null;
  received_at: string | Date | null;
  sent_at: string | Date | null;
  created_at: string | Date;
};

type WebhookEventRow = {
  id: string;
  provider: WhatsAppProvider;
  provider_event_id: string | null;
  signature_valid: boolean;
  payload: postgres.JSONValue;
  normalized_message_id: string | null;
  processing_status: WhatsAppWebhookProcessingStatus;
  error_message: string | null;
  received_at: string | Date;
  processed_at: string | Date | null;
};

function timestampString(value: string | Date | null): string | null {
  if (value instanceof Date) {
    return value.toISOString();
  }

  return value;
}

function toJsonValue(value: unknown): postgres.JSONValue {
  return JSON.parse(JSON.stringify(value ?? {})) as postgres.JSONValue;
}

function withTransaction<T>(
  client: QueryClient,
  handler: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  if ("begin" in client) {
    return client.begin(handler) as Promise<T>;
  }

  return handler(client);
}

function normalizePhone(value: string): string {
  const trimmed = value.trim();
  const prefix = trimmed.startsWith("+") ? "+" : "";
  const digits = trimmed.replace(/\D/g, "");

  if (!digits) {
    throw new Error("WhatsApp recipient phone must contain digits.");
  }

  return `${prefix}${digits}`;
}

function mapMessage(row: MessageRow): WhatsAppMessageRecord {
  return {
    id: row.id,
    provider: row.provider,
    providerMessageId: row.provider_message_id,
    direction: row.direction,
    status: row.status,
    contactId: row.contact_id,
    companyId: row.company_id,
    caseId: row.case_id,
    templateId: row.template_id,
    phoneE164: row.phone_e164,
    whatsAppId: row.whatsapp_id,
    body: row.body,
    payload: row.payload,
    sentBy: row.sent_by,
    receivedAt: timestampString(row.received_at),
    sentAt: timestampString(row.sent_at),
    createdAt: timestampString(row.created_at)!,
  };
}

function mapWebhookEvent(row: WebhookEventRow): WhatsAppWebhookEventRecord {
  return {
    id: row.id,
    provider: row.provider,
    providerEventId: row.provider_event_id,
    signatureValid: row.signature_valid,
    payload: row.payload,
    normalizedMessageId: row.normalized_message_id,
    processingStatus: row.processing_status,
    errorMessage: row.error_message,
    receivedAt: timestampString(row.received_at)!,
    processedAt: timestampString(row.processed_at),
  };
}

function mapContact(row: ContactRow): ContactRecord {
  return {
    id: row.id,
    companyId: row.company_id,
    displayName: row.display_name,
    phoneE164: row.phone_e164,
    whatsAppId: row.whatsapp_id,
  };
}

type ConversationRow = {
  contact_id: string;
  display_name: string | null;
  phone_e164: string | null;
  company_id: string | null;
  company_name: string | null;
  case_id: string | null;
  last_message_body: string;
  last_message_direction: WhatsAppMessageDirection;
  last_message_at: string | Date;
};

type ConversationMessageRow = {
  id: string;
  direction: WhatsAppMessageDirection;
  status: WhatsAppMessageStatus;
  body: string;
  attachments: { providerMediaId: string; mediaType: string; hasDocument: boolean }[] | null;
  sent_as: "text" | "template" | null;
  sent_template_name: string | null;
  case_id: string | null;
  created_at: string | Date;
  received_at: string | Date | null;
  sent_at: string | Date | null;
};

function mapConversation(row: ConversationRow): WhatsAppConversation {
  return {
    contactId: row.contact_id,
    displayName: row.display_name,
    phoneE164: row.phone_e164,
    companyId: row.company_id,
    companyName: row.company_name,
    caseId: row.case_id,
    lastMessageBody: row.last_message_body,
    lastMessageDirection: row.last_message_direction,
    lastMessageAt: timestampString(row.last_message_at)!,
  };
}

function mapConversationMessage(row: ConversationMessageRow): WhatsAppConversationMessage {
  return {
    id: row.id,
    direction: row.direction,
    status: row.status,
    body: row.body,
    attachments: row.attachments ?? [],
    sentAs: row.sent_as,
    sentTemplateName: row.sent_template_name,
    caseId: row.case_id,
    createdAt: timestampString(row.created_at)!,
    receivedAt: timestampString(row.received_at),
    sentAt: timestampString(row.sent_at),
  };
}

function bodyPreview(body: string): string {
  const normalized = body.replace(/\s+/g, " ").trim();

  if (normalized.length <= 160) {
    return normalized;
  }

  return `${normalized.slice(0, 157)}...`;
}

function inboundDescriptionTarget(contact: ContactRecord): string {
  return contact.displayName ?? contact.phoneE164 ?? contact.whatsAppId ?? "client";
}

export function planContactIdentityMerge(
  input: ContactIdentityMergeInput,
  candidates: ContactUpsertCandidate[],
): ContactIdentityMergePlan {
  const primary =
    candidates.find(
      (candidate) => Boolean(input.whatsAppId) && candidate.whatsapp_id === input.whatsAppId,
    ) ??
    candidates.find(
      (candidate) => Boolean(input.phoneE164) && candidate.phone_e164 === input.phoneE164,
    ) ??
    candidates[0] ??
    null;
  const duplicates = primary ? candidates.filter((candidate) => candidate.id !== primary.id) : [];

  return {
    primary,
    duplicateContactIds: duplicates.map((candidate) => candidate.id),
    duplicateCompanyId: duplicates.find((candidate) => candidate.company_id)?.company_id ?? null,
    duplicateDisplayName:
      duplicates.find((candidate) => candidate.display_name)?.display_name ?? null,
  };
}

function contactIdentityLockKeys(input: {
  whatsAppId: string | null;
  phoneE164: string | null;
}): string[] {
  const keys = [
    input.whatsAppId ? `woztell:whatsapp_id:${input.whatsAppId}` : null,
    input.phoneE164 ? `woztell:phone_e164:${input.phoneE164}` : null,
  ];

  return Array.from(new Set(keys.filter((key): key is string => Boolean(key)))).sort();
}

async function lockContactIdentities(
  client: QueryClient,
  input: {
    whatsAppId: string | null;
    phoneE164: string | null;
  },
): Promise<void> {
  for (const lockKey of contactIdentityLockKeys(input)) {
    await client`
      select pg_advisory_xact_lock(hashtext('whatsapp_contacts'), hashtext(${lockKey}))
    `;
  }
}

export function createWhatsAppRepository(
  options?: CreateWhatsAppRepositoryOptions,
): WhatsAppRepository;
export function createWhatsAppRepository(
  databaseUrl: string | undefined,
  options?: CreateWhatsAppRepositoryOptions,
): WhatsAppRepository;
export function createWhatsAppRepository(
  databaseUrlOrOptions?: string | CreateWhatsAppRepositoryOptions,
  maybeOptions?: CreateWhatsAppRepositoryOptions,
): WhatsAppRepository {
  const hasDatabaseUrlArgument =
    typeof databaseUrlOrOptions === "string" || maybeOptions !== undefined;
  const options = hasDatabaseUrlArgument ? (maybeOptions ?? {}) : (databaseUrlOrOptions ?? {});
  const databaseUrl = typeof databaseUrlOrOptions === "string" ? databaseUrlOrOptions : undefined;
  const sql = options.sql ?? (databaseUrl ? createSqlClient(databaseUrl, options) : getSqlClient());
  const ownsClient = !options.sql && Boolean(databaseUrl);

  async function upsertContact(
    client: QueryClient,
    input: {
      whatsAppId: string | null;
      phoneE164: string | null;
      displayName: string | null;
      companyId?: string | null;
    },
  ): Promise<ContactRecord> {
    await lockContactIdentities(client, input);

    const existingRows = await client<ContactRow[]>`
      select id, company_id, display_name, phone_e164, whatsapp_id
      from whatsapp_contacts
      where provider = 'woztell'
        and (
          (${input.whatsAppId}::text is not null and whatsapp_id = ${input.whatsAppId})
          or (${input.phoneE164}::text is not null and phone_e164 = ${input.phoneE164})
        )
      order by
        case
          when ${input.whatsAppId}::text is not null
            and whatsapp_id = ${input.whatsAppId}
          then 0
          when ${input.phoneE164}::text is not null
            and phone_e164 = ${input.phoneE164}
          then 1
          else 2
        end,
        id asc
    `;
    const mergePlan = planContactIdentityMerge(input, existingRows);
    const existing = mergePlan.primary;

    if (existing) {
      if (mergePlan.duplicateContactIds.length > 0) {
        await client`
          update whatsapp_messages
          set contact_id = ${existing.id},
              updated_at = now()
          where contact_id = any(${mergePlan.duplicateContactIds}::uuid[])
        `;
        await client`
          delete from whatsapp_contacts
          where id = any(${mergePlan.duplicateContactIds}::uuid[])
        `;
      }

      const updatedRows = await client<ContactRow[]>`
        update whatsapp_contacts
        set whatsapp_id = coalesce(whatsapp_contacts.whatsapp_id, ${input.whatsAppId}),
            phone_e164 = coalesce(whatsapp_contacts.phone_e164, ${input.phoneE164}),
            display_name = coalesce(
              ${input.displayName},
              whatsapp_contacts.display_name,
              ${mergePlan.duplicateDisplayName}
            ),
            -- A shared number belongs to nobody in particular.
            --
            -- The caller's value used to come first in a coalesce, so every staff
            -- send repointed the contact at whichever company messaged last. A
            -- nominee director serving several shell companies from one number
            -- was silently reassigned on each send, and an unsolicited inbound
            -- reply -- the one case where resolveInboundMatch falls back to this
            -- column rather than to the last outbound message -- was then filed
            -- against the wrong client's timeline.
            --
            -- Agreement keeps it, silence keeps it, and a genuine conflict clears
            -- it. Null is the honest answer for a number two companies use: the
            -- match falls through, the message is still recorded, and nothing is
            -- attributed to a client it may not belong to.
            company_id = case
              when whatsapp_contacts.company_id is null
                -- Both cast, not just the ones below. Two untyped null parameters
                -- make this coalesce infer as text, and a CASE cannot mix text
                -- with the uuid branches that follow -- so every inbound message
                -- failed to record. Caught by CI, which is the first time any of
                -- this SQL had run.
                then coalesce(${input.companyId ?? null}::uuid, ${mergePlan.duplicateCompanyId}::uuid)
              when ${input.companyId ?? null}::uuid is null then whatsapp_contacts.company_id
              when whatsapp_contacts.company_id = ${input.companyId ?? null}::uuid
                then whatsapp_contacts.company_id
              else null
            end,
            last_seen_at = now(),
            updated_at = now()
        where id = ${existing.id}
        returning id, company_id, display_name, phone_e164, whatsapp_id
      `;

      return mapContact(updatedRows[0]);
    }

    const insertedRows = await client<ContactRow[]>`
      insert into whatsapp_contacts (
        provider,
        whatsapp_id,
        phone_e164,
        display_name,
        company_id,
        metadata
      )
      values (
        'woztell',
        ${input.whatsAppId},
        ${input.phoneE164},
        ${input.displayName},
        ${input.companyId ?? null},
        ${client.json({})}
      )
      returning id, company_id, display_name, phone_e164, whatsapp_id
    `;

    return mapContact(insertedRows[0]);
  }

  /** Returns the template row for a send, creating it only if it does not exist. */
  async function ensureTemplate(
    client: QueryClient,
    input: {
      templateName: string;
      languageCode: string;
      category: WhatsAppTemplateCategory;
      body: string;
      actorId: string;
    },
  ): Promise<string> {
    const rows = await client<TemplateRow[]>`
      insert into whatsapp_templates (
        provider,
        template_name,
        language_code,
        category,
        status,
        body,
        created_by
      )
      values (
        'woztell',
        ${input.templateName},
        ${input.languageCode},
        ${input.category},
        'active',
        ${TEMPLATE_DEFINITION_PLACEHOLDER},
        ${input.actorId}
      )
      -- Insert-if-missing only, with generic text. Every governed send passes
      -- its own case-specific body; storing it here made one client's message
      -- the shared definition that follow-up drafts read (and overwriting also
      -- resurrected paused or archived rows). The send's text is kept on its
      -- whatsapp_messages row. The self-assignment touches nothing but lets
      -- RETURNING yield the existing id.
      on conflict (provider, template_name, language_code)
      do update set template_name = whatsapp_templates.template_name
      returning id
    `;

    return rows[0].id;
  }

  async function resolveInboundMatch(
    client: QueryClient,
    contact: ContactRecord,
  ): Promise<InboundMatch> {
    let companyId: string | null = null;
    let caseId: string | null = null;

    const companies = await client<{ company_id: string }[]>`
      select distinct c.id company_id
      from whatsapp_messages wm
      left join annual_return_cases arc on arc.id = wm.case_id
      join companies c on c.id=coalesce(wm.company_id,arc.company_id)
      where wm.contact_id = ${contact.id}
        and wm.direction = 'outbound'
        and c.data_origin='client'
      union
      select id from companies where id=${contact.companyId}::uuid and data_origin='client'
    `;
    // Recency cannot identify which company a shared phone's sender means.
    // Leave this individual inbound message in Admin intake for a human decision.
    if (companies.length !== 1) return { companyId: null, caseId: null };
    companyId = companies[0].company_id;

    if (!caseId && companyId) {
      const activeCaseRows = await client<ActiveCaseRow[]>`
        select id, company_id
        from annual_return_cases
        where company_id = ${companyId}
          and current_status not in ('Filed', 'Completed')
        order by filing_due_date asc, created_at desc
        limit 2
      `;
      const [activeCase] = activeCaseRows;

      if (activeCaseRows.length === 1 && activeCase) {
        caseId = activeCase.id;
        companyId = activeCase.company_id;
      }
    }

    if (companyId && contact.companyId !== companyId) {
      await client`
        update whatsapp_contacts
        set company_id = ${companyId},
            updated_at = now()
        where id = ${contact.id}
      `;
    }

    return { companyId, caseId };
  }

  async function recordInboundMessage(
    input: NormalizedInboundWhatsAppMessage,
  ): Promise<InboundWhatsAppMessageRecord> {
    return withTransaction(sql, async (tx) => {
      const contact = await upsertContact(tx, {
        whatsAppId: input.fromWhatsAppId,
        phoneE164: input.fromPhone,
        displayName: input.contactName,
      });
      const existingRows = await tx<MessageRow[]>`
        select
          id,
          provider,
          provider_message_id,
          direction,
          status,
          contact_id,
          company_id,
          case_id,
          template_id,
          phone_e164,
          whatsapp_id,
          body,
          payload,
          sent_by,
          received_at::text as received_at,
          sent_at::text as sent_at,
          created_at::text as created_at
        from whatsapp_messages
        where provider = 'woztell'
          and provider_message_id = ${input.providerMessageId}
        limit 1
      `;
      const [existing] = existingRows;

      if (existing) {
        return {
          ...mapMessage(existing),
          timelineEventCreated: false,
        };
      }

      const match = await resolveInboundMatch(tx, contact);
      const rows = await tx<MessageRow[]>`
        insert into whatsapp_messages (
          provider,
          provider_message_id,
          direction,
          status,
          contact_id,
          company_id,
          case_id,
          phone_e164,
          whatsapp_id,
          body,
          payload,
          received_at
        )
        values (
          'woztell',
          ${input.providerMessageId},
          'inbound',
          'received',
          ${contact.id},
          ${match.companyId},
          ${match.caseId},
          ${input.fromPhone},
          ${input.fromWhatsAppId},
          ${input.body},
          ${tx.json(toJsonValue(input.rawPayload))},
          ${input.receivedAt}
        )
        on conflict (provider, provider_message_id)
        where provider_message_id is not null
        do nothing
        returning
          id,
          provider,
          provider_message_id,
          direction,
          status,
          contact_id,
          company_id,
          case_id,
          template_id,
          phone_e164,
          whatsapp_id,
          body,
          payload,
          sent_by,
          received_at::text as received_at,
          sent_at::text as sent_at,
          created_at::text as created_at
      `;
      const [inserted] = rows;

      // In the same transaction as the message, so a client's file reference can
      // never exist without the message that carried it, nor the message without
      // the reference. The unique constraint makes a redelivered webhook a no-op
      // rather than showing the client sending the same file twice.
      //
      // Only the source reference is recorded here. Explicit staff intake uses
      // universal fileId and the quarantine/version lifecycle; legacy waMediaId
      // remains blocked pending provider evidence.
      if (inserted && input.attachments.length > 0) {
        for (const attachment of input.attachments) {
          await tx`
            insert into whatsapp_message_media (
              message_id, provider_media_id, media_type, position, provider_media_kind
            ) values (
              ${inserted.id}, ${attachment.providerMediaId}, ${attachment.mediaType},
              ${attachment.position}, ${attachment.providerMediaKind ?? "legacy-wa-media"}
            )
            on conflict do nothing
          `;
        }
      }

      if (!inserted) {
        const conflictRows = await tx<MessageRow[]>`
          select
            id,
            provider,
            provider_message_id,
            direction,
            status,
            contact_id,
            company_id,
            case_id,
            template_id,
            phone_e164,
            whatsapp_id,
            body,
            payload,
            sent_by,
            received_at::text as received_at,
            sent_at::text as sent_at,
            created_at::text as created_at
          from whatsapp_messages
          where provider = 'woztell'
            and provider_message_id = ${input.providerMessageId}
          limit 1
        `;

        return {
          ...mapMessage(conflictRows[0]),
          timelineEventCreated: false,
        };
      }

      const message = mapMessage(inserted);
      const timelineEventCreated = Boolean(match.companyId && match.caseId);

      if (timelineEventCreated) {
        await tx`
          insert into timeline_events (
            company_id,
            case_id,
            event_type,
            actor_type,
            actor_id,
            description,
            metadata
          )
          values (
            ${match.companyId},
            ${match.caseId},
            'whatsapp_message_received',
            'system',
            null,
            ${`Received WhatsApp reply from ${inboundDescriptionTarget(contact)}.`},
            ${tx.json({
              source: "woztell",
              messageId: message.id,
              providerMessageId: input.providerMessageId,
              contactId: contact.id,
              phoneE164: input.fromPhone,
              whatsAppId: input.fromWhatsAppId,
              bodyPreview: bodyPreview(input.body),
            })}
          )
        `;
      }

      return {
        ...message,
        timelineEventCreated,
      };
    });
  }

  /**
   * The fields `getAnnualReturnActionPermission` needs to decide whether this
   * actor may message this case's client. Sending a WhatsApp message to a client
   * is an action on the case, so it is scoped like every other case action rather
   * than being open to any staff member who knows a case id.
   */
  async function getCaseAuthorizationContext(
    caseId: string,
  ): Promise<WhatsAppCaseAuthorizationContext | null> {
    const rows = await sql<CaseAuthorizationRow[]>`
      select arc.id, c.company_name, c.assigned_team_id, arc.owner_id, arc.reviewer_id
      from annual_return_cases arc
      join companies c on c.id = arc.company_id
      where arc.id = ${caseId}
      limit 1
    `;
    const [row] = rows;
    if (!row) return null;

    return {
      id: row.id,
      companyName: row.company_name,
      companyTeamId: row.assigned_team_id,
      ownerId: row.owner_id,
      reviewerId: row.reviewer_id,
    };
  }

  async function queueOutboundTemplateMessage(
    input: QueueOutboundTemplateMessageInput,
  ): Promise<WhatsAppMessageRecord> {
    return withTransaction(sql, async (tx) => {
      const caseRows = await tx<AnnualReturnCaseRow[]>`
        select arc.company_id, c.company_name
        from annual_return_cases arc
        join companies c on c.id = arc.company_id
        where arc.id = ${input.caseId}
        limit 1
      `;
      const [caseRow] = caseRows;

      if (!caseRow) {
        throw new Error("Annual return case not found for WhatsApp template message.");
      }
      await tx`select id from companies where id=${caseRow.company_id} for update`;
      const [scope] = await tx<
        {
          company_id: string;
          company_name: string;
          assigned_team_id: string;
          owner_id: string;
          reviewer_id: string | null;
          current_status: string;
          locked_at: string | null;
        }[]
      >`select a.company_id,c.company_name,c.assigned_team_id,a.owner_id,a.reviewer_id,a.current_status,a.locked_at from annual_return_cases a join companies c on c.id=a.company_id where a.id=${input.caseId} for update of a`;
      if (
        !scope ||
        scope.company_id !== caseRow.company_id ||
        scope.locked_at ||
        ["Filed", "Completed"].includes(scope.current_status)
      )
        throw new Error("Case is locked, closed or changed; refresh before queueing.");
      const [staff] = await tx<
        { role: AnnualReturnActorRole; team_id: string | null }[]
      >`select u.role,u.team_id from users u join staff_profiles sp on sp.user_id=u.id where u.id=${input.actorId} and u.active and sp.active and u.role in ('Admin','Manager','Staff') and sp.role=u.role and sp.team_id is not distinct from u.team_id and (${input.actorAuthUserId ?? null}::text is null or sp.auth_user_id=${input.actorAuthUserId ?? null}) for share of u,sp`;
      if (!staff)
        throw new Error("Forbidden: current verified staff identity is required to queue.");
      assertAnnualReturnActionAllowed(
        { id: input.actorId, role: staff.role, teamId: staff.team_id, active: true },
        {
          id: input.caseId,
          companyName: scope.company_name,
          companyTeamId: scope.assigned_team_id,
          ownerId: scope.owner_id,
          reviewerId: scope.reviewer_id,
        },
        "record_reminder",
      );

      if (input.idempotencyKey) {
        await tx`
          select pg_advisory_xact_lock(
            hashtext('whatsapp_follow_up'),
            hashtext(${input.idempotencyKey})
          )
        `;
        const existingOutbox = await tx<{ payload: postgres.JSONValue | null }[]>`
          select payload
          from notification_outbox
          where idempotency_key = ${input.idempotencyKey}
          limit 1
        `;
        const existingMessageId = resolveWhatsAppReplayMessageId(existingOutbox[0]);
        if (existingMessageId) {
          const existingMessages = await tx<MessageRow[]>`
            select
              id, provider, provider_message_id, direction, status, contact_id, company_id,
              case_id, template_id, phone_e164, whatsapp_id, body, payload, sent_by,
              received_at::text as received_at, sent_at::text as sent_at,
              created_at::text as created_at
            from whatsapp_messages
            where id = ${existingMessageId}
            limit 1
          `;
          if (existingMessages[0]) {
            return { ...mapMessage(existingMessages[0]), idempotentReplay: true };
          }
          throw new Error("Existing WhatsApp follow-up cannot be replayed safely.");
        }
      }

      const phoneE164 = normalizePhone(input.toPhone);
      const contact = await upsertContact(tx, {
        whatsAppId: input.toWhatsAppId ?? null,
        phoneE164,
        displayName: input.contactName ?? null,
        companyId: caseRow.company_id,
      });
      const templateId = await ensureTemplate(tx, {
        templateName: input.templateName,
        languageCode: input.languageCode ?? "en",
        category: input.category,
        body: input.body,
        actorId: input.actorId,
      });
      const payload = {
        source: "phase2-whatsapp-test",
        templateName: input.templateName,
        languageCode: input.languageCode ?? "en",
        category: input.category,
        followUpId: input.followUpId ?? null,
        ...input.metadata,
      };
      const messageRows = await tx<MessageRow[]>`
        insert into whatsapp_messages (
          provider,
          direction,
          status,
          contact_id,
          company_id,
          case_id,
          template_id,
          phone_e164,
          whatsapp_id,
          body,
          payload,
          sent_by
        )
        values (
          'woztell',
          'outbound',
          'queued',
          ${contact.id},
          ${caseRow.company_id},
          ${input.caseId},
          ${templateId},
          ${phoneE164},
          ${input.toWhatsAppId ?? null},
          ${input.body},
          ${tx.json(payload)},
          ${input.actorId}
        )
        returning
          id,
          provider,
          provider_message_id,
          direction,
          status,
          contact_id,
          company_id,
          case_id,
          template_id,
          phone_e164,
          whatsapp_id,
          body,
          payload,
          sent_by,
          received_at::text as received_at,
          sent_at::text as sent_at,
          created_at::text as created_at
      `;
      const descriptionTarget = input.contactName ?? phoneE164;

      await tx`
        insert into timeline_events (
          company_id,
          case_id,
          event_type,
          actor_type,
          actor_id,
          description,
          metadata
        )
        values (
          ${caseRow.company_id},
          ${input.caseId},
          'whatsapp_message_queued',
          'user',
          ${input.actorId},
          ${`Queued WhatsApp template ${input.templateName} for ${descriptionTarget}.`},
          ${tx.json({ ...payload, messageId: messageRows[0].id })}
        )
      `;

      await enqueueNotification(tx, {
        companyId: caseRow.company_id,
        channel: "whatsapp",
        notificationType: "whatsapp_template",
        idempotencyKey: input.idempotencyKey ?? `whatsapp-message:${messageRows[0].id}`,
        recipient: phoneE164,
        payload: {
          ...payload,
          body: input.body,
          toPhone: phoneE164,
          toWhatsAppId: input.toWhatsAppId ?? null,
          caseId: input.caseId,
          whatsappMessageId: messageRows[0].id,
        },
      });
      return { ...mapMessage(messageRows[0]), idempotentReplay: false };
    });
  }

  async function recordWebhookEvent(
    input: RecordWebhookEventInput,
  ): Promise<WhatsAppWebhookEventRecord> {
    let statusEvent: NormalizedWoztellStatusEvent | undefined;
    if (input.signatureValid) {
      try {
        const classified = classifyWoztellWebhookEvent(input.payload);
        if (classified.kind === "status") statusEvent = classified.status;
      } catch {
        /* Preserve malformed source as a failed audit event. */
      }
    }
    return withTransaction(sql, async (tx) => {
      if (statusEvent)
        await tx`select pg_advisory_xact_lock(hashtext('woztell:receipt'),hashtext(${statusEvent.providerMessageId}))`;
      const processedAt = input.processingStatus === "received" ? null : new Date().toISOString();
      const rows = await tx<WebhookEventRow[]>`
      insert into whatsapp_webhook_events (
        provider,
        provider_event_id,
        signature_valid,
        payload,
        normalized_message_id,
        processing_status,
        error_message,
        processed_at
      )
      values (
        'woztell',
        ${input.providerEventId},
        ${input.signatureValid},
        ${tx.json(toJsonValue(input.payload))},
        ${input.normalizedMessageId},
        ${input.processingStatus},
        ${input.errorMessage},
        ${processedAt}
      )
      on conflict (provider, provider_event_id)
      where provider_event_id is not null
      do update set signature_valid = excluded.signature_valid,
                    payload = excluded.payload,
                    normalized_message_id = excluded.normalized_message_id,
                    processing_status = excluded.processing_status,
                    error_message = excluded.error_message,
                    processed_at = excluded.processed_at
      where excluded.signature_valid
        and (not whatsapp_webhook_events.signature_valid or whatsapp_webhook_events.payload=excluded.payload)
      returning
        id,
        provider,
        provider_event_id,
        signature_valid,
        payload,
        normalized_message_id,
        processing_status,
        error_message,
        received_at::text as received_at,
        processed_at::text as processed_at
    `;

      if (!rows[0]) {
        // An invalid or conflicting duplicate cannot replace an authenticated
        // source. Retain its actual raw payload as a separate failed audit row.
        const [collision] = await tx<
          WebhookEventRow[]
        >`insert into whatsapp_webhook_events(provider,provider_event_id,signature_valid,payload,normalized_message_id,processing_status,error_message,processed_at) values('woztell',null,${input.signatureValid},${tx.json(toJsonValue(input.payload))},null,'failed','Provider event ID collision; original signed source retained.',now()) returning *,received_at::text received_at,processed_at::text processed_at`;
        return mapWebhookEvent(collision);
      }
      if (statusEvent) {
        const applied = await recordMessageStatusEvent(statusEvent, tx);
        if (applied.matched) {
          const [updated] = await tx<
            WebhookEventRow[]
          >`update whatsapp_webhook_events set normalized_message_id=${applied.messageId},processing_status='processed',error_message=null,processed_at=now() where id=${rows[0].id} and signature_valid returning *,received_at::text received_at,processed_at::text processed_at`;
          return mapWebhookEvent(updated);
        }
      }
      return mapWebhookEvent(rows[0]);
    });
  }

  async function recordMessageStatusEvent(
    input: NormalizedWoztellStatusEvent,
    client: QueryClient = sql,
  ): Promise<WhatsAppStatusUpdateResult> {
    const rank = WHATSAPP_STATUS_RANK[input.status] ?? 0;
    // The timestamp column is set with coalesce so the *first* receipt of a kind
    // wins; the status column only moves forward. WOZTELL gives no ordering
    // guarantee, and a redelivered DELIVERED after a READ must be a no-op.
    const rows = await client<{ id: string; status: WhatsAppMessageStatus }[]>`
      update whatsapp_messages
      set
        status = case
          when ${rank}::int > coalesce(
            case status
              when 'read' then 3
              when 'delivered' then 2
              when 'sent' then 1
              else 0
            end, 0)
          then ${input.status}
          else status
        end,
        sent_at = case
          when ${input.status} = 'sent' then coalesce(sent_at, ${input.occurredAt}::timestamptz)
          else sent_at
        end,
        delivered_at = case
          when ${input.status} = 'delivered'
            then coalesce(delivered_at, ${input.occurredAt}::timestamptz)
          else delivered_at
        end,
        read_at = case
          when ${input.status} = 'read' then coalesce(read_at, ${input.occurredAt}::timestamptz)
          else read_at
        end,
        updated_at = now()
      where provider = 'woztell'
        and provider_message_id = ${input.providerMessageId}
      returning id, status
    `;
    const [updated] = rows;

    if (!updated) {
      return { matched: false, messageId: null, status: null };
    }

    return { matched: true, messageId: updated.id, status: updated.status };
  }

  /**
   * Links a queued outbound row to the id WOZTELL assigned when it was actually
   * sent. Without this the row's provider_message_id stays null forever and no
   * DELIVERED or READ receipt can ever match it.
   *
   * Shares the provider-ID advisory lock with status audit ingestion. A signed
   * receipt arriving first stays in the ledger and is replayed here; one arriving
   * after linkage is reconciled while its ledger row is written. No send retry,
   * receipt fabrication or change to outbox fencing is involved.
   */
  async function attachProviderMessageId(input: {
    messageId: string;
    providerMessageId: string;
    sentAs?: "text" | "template";
    sentTemplateName?: string | null;
  }): Promise<boolean> {
    return withTransaction(sql, async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('woztell:receipt'),hashtext(${input.providerMessageId}))`;
      const rows = await tx<{ id: string }[]>`
      update whatsapp_messages
      set provider_message_id = ${input.providerMessageId},
          status = case when status = 'queued' then 'sent' else status end,
          sent_at = coalesce(sent_at, now()),
          -- Left alone when the caller does not know, rather than defaulted to
          -- 'text'. Null means "not recorded", and asserting text would claim the
          -- client received the body when nobody checked.
          sent_as = coalesce(${input.sentAs ?? null}, sent_as),
          sent_template_name = coalesce(${input.sentTemplateName ?? null}, sent_template_name),
          updated_at = now()
      where id = ${input.messageId}
        and provider_message_id is null
      returning id
    `;

      const [linked] = await tx<
        { id: string }[]
      >`select id from whatsapp_messages where id=${input.messageId} and provider='woztell' and direction='outbound' and provider_message_id=${input.providerMessageId}`;
      if (linked) {
        // At most three classes are replayed; every signed raw event stays in the
        // audit ledger, and duplicates never move a status backwards.
        const receipts = await tx<
          WebhookEventRow[]
        >`select distinct on (upper(payload->>'type')) * from whatsapp_webhook_events where provider='woztell' and signature_valid and processing_status='ignored' and upper(payload->>'type') in ('SENT','DELIVERED','READ') and coalesce(payload->'data'->>'messageId',payload->>'messageId')=${input.providerMessageId} order by upper(payload->>'type'),received_at,id`;
        for (const receipt of receipts) {
          const event = classifyWoztellWebhookEvent(receipt.payload);
          if (event.kind === "status") await recordMessageStatusEvent(event.status, tx);
        }
        await tx`update whatsapp_webhook_events set normalized_message_id=${linked.id},processing_status='processed',error_message=null,processed_at=now() where provider='woztell' and signature_valid and processing_status='ignored' and upper(payload->>'type') in ('SENT','DELIVERED','READ') and coalesce(payload->'data'->>'messageId',payload->>'messageId')=${input.providerMessageId}`;
      }
      return rows.length > 0;
    });
  }

  // `coalesce(sent_at, received_at, created_at)` here has to stay in step with
  // conversationMessageOccurredAt() in ./conversations — the same rule decides
  // which rows a limit keeps and how the thread reads once it reaches the browser.
  async function listConversations(input: ListConversationsInput): Promise<WhatsAppConversation[]> {
    documentScopeForStaffActor(input.actor, "access");
    const limit = input.limit ?? CONVERSATION_PAGE_SIZE;
    if (!Number.isInteger(limit) || limit < 1 || limit > 501)
      throw new Error("Invalid inbox page limit.");
    const search = input.search?.trim() ?? "";
    const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
    // Bind timestamp strings as text before PostgreSQL converts them; the
    // driver's timestamptz serializer otherwise drops microseconds via Date.
    const rows = await sql<ConversationRow[]>`
      -- One pass over whatsapp_messages. Two distinct-on CTEs read the same rows
      -- twice, and the ordering expression is not cheap.
      with ranked as (
        select
          m.contact_id,
          m.body,
          m.direction,
          m.company_id,
          coalesce(m.sent_at, m.received_at, m.created_at) as occurred_at,
          row_number() over (
            partition by m.contact_id
            order by coalesce(m.sent_at, m.received_at, m.created_at) desc, m.id desc
          ) as recency,
          -- The case of the most recent message that HAS one, so a single
          -- unmatched inbound reply cannot make the annual-return link vanish
          -- from a thread that is plainly about it. A null case sorts last, so
          -- rows carrying a case win the window regardless of recency.
          first_value(m.case_id) over (
            partition by m.contact_id
            order by
              (m.case_id is null),
              coalesce(m.sent_at, m.received_at, m.created_at) desc,
              m.id desc
          ) as case_id,
          -- Taken from that same row, so the company shown never belongs to a
          -- different case than the one the link points at.
          first_value(m.company_id) over (
            partition by m.contact_id
            order by
              (m.case_id is null),
              coalesce(m.sent_at, m.received_at, m.created_at) desc,
              m.id desc
          ) as case_company_id
        from whatsapp_messages m
        left join companies scoped_company on scoped_company.id=m.company_id
        left join annual_return_cases scoped_case on scoped_case.id=m.case_id and scoped_case.company_id=m.company_id
        where m.contact_id is not null
          and (${input.asOf ?? null}::text::timestamptz is null or coalesce(m.sent_at,m.received_at,m.created_at) <= ${input.asOf ?? null}::text::timestamptz)
          and (${input.actor.role === "Admin"} or scoped_company.assigned_team_id=${input.actor.teamId}::uuid
            or (m.case_id is not null and (scoped_case.owner_id=${input.actor.userId}::uuid or scoped_case.reviewer_id=${input.actor.userId}::uuid)))
      ),
      latest as (
        select
          contact_id,
          body,
          direction,
          occurred_at,
          case_id,
          coalesce(
            case when case_id is not null then case_company_id end,
            company_id
          ) as company_id
        from ranked
        where recency = 1
      )
      select
        contact.id as contact_id,
        contact.display_name,
        contact.phone_e164,
        coalesce(latest.company_id, contact.company_id) as company_id,
        company.company_name,
        latest.case_id,
        latest.body as last_message_body,
        latest.direction as last_message_direction,
        latest.occurred_at::text as last_message_at
      from latest
      join whatsapp_contacts contact on contact.id = latest.contact_id
      left join companies company on company.id = coalesce(latest.company_id, contact.company_id)
      where (${search} = '' or contact.display_name ilike ${pattern}
        or contact.phone_e164 ilike ${pattern} or company.company_name ilike ${pattern})
        and (${input.cursor?.at ?? null}::text::timestamptz is null
          or latest.occurred_at < ${input.cursor?.at ?? null}::text::timestamptz
          or (latest.occurred_at = ${input.cursor?.at ?? null}::text::timestamptz and contact.id > ${input.cursor?.id ?? null}::uuid))
      order by latest.occurred_at desc, contact.id asc
      limit ${limit}
    `;

    return rows.map(mapConversation);
  }

  async function listConversationMessages(
    input: ListConversationMessagesInput,
  ): Promise<WhatsAppConversationMessage[]> {
    documentScopeForStaffActor(input.actor, "access");
    const limit = input.limit ?? CONVERSATION_MESSAGE_PAGE_SIZE;
    if (!Number.isInteger(limit) || limit < 1 || limit > 501)
      throw new Error("Invalid message page limit.");
    // Newest first so the limit keeps the most recent slice of a long thread;
    // sortConversationMessagesOldestFirst() restores reading order for display.
    const rows = await sql<ConversationMessageRow[]>`
      select
        id,
        direction,
        status,
        body,
        -- Aggregated rather than joined, so one message with three attachments
        -- stays one row instead of three copies of the message.
        (
          select coalesce(
            json_agg(
              json_build_object(
                'providerMediaId', m.provider_media_id,
                'mediaType', m.media_type,
                'hasDocument', m.document_id is not null
              )
              order by m.position asc
            ),
            '[]'::json
          )
          from whatsapp_message_media m
          where m.message_id = whatsapp_messages.id
        ) as attachments,
        sent_as,
        sent_template_name,
        case_id,
        created_at::text as created_at,
        received_at::text as received_at,
        sent_at::text as sent_at
      from whatsapp_messages
      where contact_id = ${input.contactId}::uuid
        and (${input.asOf ?? null}::text::timestamptz is null or coalesce(sent_at, received_at, created_at) <= ${input.asOf ?? null}::text::timestamptz)
        and (${input.cursor?.at ?? null}::text::timestamptz is null
          or coalesce(sent_at, received_at, created_at) < ${input.cursor?.at ?? null}::text::timestamptz
          or (coalesce(sent_at, received_at, created_at) = ${input.cursor?.at ?? null}::text::timestamptz and id < ${input.cursor?.id ?? null}::uuid))
        and (${input.actor.role === "Admin"} or exists (
          select 1 from companies c left join annual_return_cases a on a.id=whatsapp_messages.case_id and a.company_id=c.id
          where c.id=whatsapp_messages.company_id and (c.assigned_team_id=${input.actor.teamId}::uuid
            or (whatsapp_messages.case_id is not null and (a.owner_id=${input.actor.userId}::uuid or a.reviewer_id=${input.actor.userId}::uuid)))))
      order by coalesce(sent_at, received_at, created_at) desc, id desc
      limit ${limit}
    `;

    return rows.map(mapConversationMessage);
  }

  /**
   * The 24-hour session window clock. whatsapp_contacts.last_seen_at cannot serve
   * here: its single write is reached from both recordInboundMessage AND
   * queueOutboundTemplateMessage, and the outbound one fires at queue time.
   *
   * Matched digits-only because the two sides are stored in three incompatible
   * formats (see phone.ts). This also spans the duplicate contact rows the format
   * split has already created — a staff-created "+85291234567" and an
   * inbound-created "85291234567" are distinct rows under
   * whatsapp_contacts_provider_phone_uidx, and max() across both is the answer we
   * want.
   *
   * The regexp_replace expression must stay character-identical to
   * whatsapp_contacts_phone_digits_idx (migration 0021) or the planner will not
   * use the index.
   *
   * Returns ISO-8601 ("2026-08-26T02:00:00.000Z"), NOT the Postgres text rendering
   * the `received_at::text` reads elsewhere in this file return. The `::text` cast
   * is deliberately omitted: it renders timestamptz as "2026-08-26 02:00:00+00",
   * which JavaScriptCore rejects outright and V8 only parses via a lenient
   * fallback. Left uncast, postgres.js returns a Date and timestampString
   * normalizes it.
   */
  async function lastInboundAtForPhoneDigits(phoneDigits: string): Promise<string | null> {
    // An empty string would match EVERY contact whose phone_e164 and whatsapp_id
    // are both digitless — coalesce(...) yields '' for those — and max() would then
    // return an unrelated contact's timestamp, silently opening the window for the
    // wrong person. toPhoneDigits returns null rather than "" precisely so callers
    // can avoid this, but the type signature cannot enforce it.
    if (phoneDigits === "") return null;

    const rows = await sql<{ last_inbound_at: string | Date | null }[]>`
      select max(wm.received_at) as last_inbound_at
      from whatsapp_messages wm
      join whatsapp_contacts wc on wc.id = wm.contact_id
      where regexp_replace(coalesce(wc.phone_e164, wc.whatsapp_id), '[^0-9]', '', 'g') = ${phoneDigits}
        and wm.direction = 'inbound'
    `;

    return timestampString(rows[0]?.last_inbound_at ?? null);
  }

  return {
    recordInboundMessage,
    getCaseAuthorizationContext,
    queueOutboundTemplateMessage,
    recordWebhookEvent,
    recordMessageStatusEvent,
    attachProviderMessageId,
    listConversations,
    listConversationMessages,
    lastInboundAtForPhoneDigits,
    async close() {
      if (ownsClient && "end" in sql) {
        await sql.end();
      }
    },
  };
}
