import { LoadingRows } from "@/components/ui/skeleton";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Paperclip } from "lucide-react";
import { userErrorMessage } from "@/lib/user-error-message";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { useAuth } from "@/features/auth/auth-context-neon";
import { labelValue } from "@/lib/format-label";
import { MessageIntake } from "./message-intake";
import {
  CONVERSATION_MESSAGE_PAGE_SIZE,
  CONVERSATION_PAGE_SIZE,
  conversationContactLabel,
  conversationMessageOccurredAt,
  formatHongKongTimestamp,
  sortConversationMessagesOldestFirst,
  type WhatsAppConversation,
  type WhatsAppConversationMessage,
  type WhatsAppHistoryCursor,
} from "../conversations";
import {
  getWhatsAppIntegrationStatus,
  listWhatsAppConversationMessagePage,
  listWhatsAppConversationPage,
} from "../server-fns";

const EMPTY_INBOX_MESSAGE = "您目前的權限範圍內未有 WhatsApp 對話記錄。";

function errorMessage(error: unknown): string {
  return userErrorMessage(error, "無法載入 WhatsApp 收件箱。");
}

/**
 * These states describe configuration, never verified tenant health. An empty
 * database page only describes the actor's recorded conversations.
 */
type InboxConnection = "checking" | "unknown" | "blocked" | "simulated" | "live";

/**
 * The production WhatsApp inbox.
 *
 * Narrower than the demo screen by necessity rather than by omission:
 *
 * - No reply composer. Outbound messages are only sent through governed flows
 *   (the annual-return reminder and the approved follow-up draft on
 *   /whatsapp/automation), so free text has nowhere to go.
 * - No AI assistant panel. `AiAssistantPanel` reads the demo annual-return and
 *   client-portal stores, so it cannot appear on a production screen at all.
 * - No intent or conversation status chips. Neither has a column behind it;
 *   per-message delivery status does, and is shown.
 */
export function ProductionWhatsAppInbox() {
  const { session } = useAuth();
  const actorKey = JSON.stringify([session?.id, session?.role, session?.team]);
  return <InboxWorkspace key={actorKey} actorKey={actorKey} />;
}

function InboxWorkspace({ actorKey }: { actorKey: string }) {
  const [selectedContactId, setSelectedContactId] = useState<string | undefined>();
  const [search, setSearch] = useState("");
  const transcript = useRef<HTMLDivElement>(null);
  const olderAnchor = useRef<{ contactId: string | undefined; height: number; top: number } | null>(
    null,
  );

  const conversationsQuery = useInfiniteQuery({
    queryKey: ["whatsapp-conversations", actorKey, search],
    initialPageParam: undefined as WhatsAppHistoryCursor | undefined,
    queryFn: ({ pageParam }) =>
      listWhatsAppConversationPage({
        data: { limit: CONVERSATION_PAGE_SIZE, search, cursor: pageParam },
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  });

  const integrationQuery = useQuery({
    queryKey: ["whatsapp-integration-status", actorKey],
    queryFn: () => getWhatsAppIntegrationStatus(),
    retry: false,
  });

  const conversations = useMemo(() => {
    const unique = new Map<string, WhatsAppConversation>();
    for (const page of conversationsQuery.data?.pages ?? []) {
      for (const row of page.items) if (!unique.has(row.contactId)) unique.set(row.contactId, row);
    }
    return [...unique.values()];
  }, [conversationsQuery.data]);
  useEffect(() => {
    if (!selectedContactId && conversations[0]) setSelectedContactId(conversations[0].contactId);
  }, [conversations, selectedContactId]);

  // No silent fallback to conversations[0]: once a contact has been chosen, losing
  // it from a refreshed page must not swap another client's thread in underneath
  // someone who is reading.
  const selected: WhatsAppConversation | undefined = selectedContactId
    ? conversations.find((entry) => entry.contactId === selectedContactId)
    : conversations[0];
  const selectionDropped = Boolean(selectedContactId) && selected === undefined;
  const activeContactId = selected?.contactId;

  const messagesQuery = useInfiniteQuery({
    queryKey: ["whatsapp-conversation-messages", actorKey, activeContactId],
    initialPageParam: undefined as WhatsAppHistoryCursor | undefined,
    queryFn: ({ pageParam }) => {
      // Guard rather than assert, so the precondition lives with the call it
      // protects instead of being split across `enabled`.
      if (!activeContactId) throw new Error("No WhatsApp conversation is selected.");
      return listWhatsAppConversationMessagePage({
        data: {
          contactId: activeContactId,
          limit: CONVERSATION_MESSAGE_PAGE_SIZE,
          cursor: pageParam,
        },
      });
    },
    enabled: activeContactId !== undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  });

  const messages = useMemo(() => {
    const unique = new Map<string, WhatsAppConversationMessage>();
    for (const page of messagesQuery.data?.pages ?? []) {
      for (const row of page.items) if (!unique.has(row.id)) unique.set(row.id, row);
    }
    return sortConversationMessagesOldestFirst([...unique.values()]);
  }, [messagesQuery.data]);

  useLayoutEffect(() => {
    const anchor = olderAnchor.current;
    if (!anchor || messagesQuery.isFetchingNextPage) return;
    if (transcript.current && anchor.contactId === activeContactId) {
      transcript.current.scrollTop = anchor.top + transcript.current.scrollHeight - anchor.height;
    }
    olderAnchor.current = null;
  }, [activeContactId, messages, messagesQuery.isFetchingNextPage]);

  function loadOlderMessages() {
    if (transcript.current)
      olderAnchor.current = {
        contactId: activeContactId,
        height: transcript.current.scrollHeight,
        top: transcript.current.scrollTop,
      };
    void messagesQuery.fetchNextPage();
  }

  // A blocked provider cannot verify a webhook signature and a simulated one sends
  // nothing, so neither records inbound messages. A failed status check means the
  // screen does not know which case it is in — and "unknown" must not be treated
  // as "connected", or an empty list gets reported as "no client has messaged us".
  const connection: InboxConnection = integrationQuery.isPending
    ? "checking"
    : integrationQuery.isError || integrationQuery.data === undefined
      ? "unknown"
      : integrationQuery.data.deliveryMode === "blocked"
        ? "blocked"
        : integrationQuery.data.deliveryMode === "simulated"
          ? "simulated"
          : "live";

  return (
    <main className="grid min-h-screen lg:grid-cols-[340px_minmax(0,1fr)]">
      <section className="border-r bg-card">
        {/* The conversation rail is this screen's header — an inbox has no room
            for a page title above it, so PageHeader sits inside the rail. */}
        <div className="border-b p-4">
          <PageHeader eyebrow="工作" title="WhatsApp 收件箱" />
          <p className="mt-2 text-xs text-muted-foreground">
            設定狀態只顯示伺服器綁定是否存在，連線健康及實際收訊尚未核實。
          </p>
          <label className="mt-3 block text-xs text-muted-foreground">
            搜尋對話
            <Input
              type="search"
              value={search}
              maxLength={200}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="聯絡人、電話或公司"
              className="mt-1 w-full"
            />
          </label>
        </div>

        {conversationsQuery.isError ? (
          <p role="alert" className="p-4 text-sm text-destructive">
            {errorMessage(conversationsQuery.error)}
            <Button
              variant="link"
              onClick={() =>
                void (conversationsQuery.isFetchNextPageError
                  ? conversationsQuery.fetchNextPage()
                  : conversationsQuery.refetch())
              }
            >
              {conversationsQuery.isFetchNextPageError ? "重試更多對話" : "重試對話"}
            </Button>
          </p>
        ) : null}

        {connection === "unknown" ? (
          <p role="alert" className="border-b p-4 text-sm text-destructive">
            {errorMessage(integrationQuery.error)}未能檢查 WhatsApp 連線狀態，此列表可能不完整。
          </p>
        ) : null}

        {connection === "blocked" ? (
          <div
            className="border-b bg-status-yellow-soft p-4 text-sm text-status-yellow-text"
            role="status"
          >
            <p className="font-medium">WhatsApp 設定未完成</p>
            <p className="mt-1">
              缺少伺服器綁定：{integrationQuery.data?.missingLiveEnvVars.join(", ")}。
              已記錄的對話仍可查看；已簽署的收訊及實際送達須另行核實。
            </p>
          </div>
        ) : null}

        {connection === "simulated" ? (
          <div
            className="border-b bg-status-blue-soft p-4 text-sm text-status-blue-text"
            role="status"
          >
            <p className="font-medium">示範模擬</p>
            <p className="mt-1">不會發送或接收任何外部 WhatsApp 訊息，因此不會記錄對話。</p>
          </div>
        ) : null}

        {selectionDropped ? (
          <div className="border-b p-4 text-sm text-muted-foreground" role="status">
            <p>該對話已不在收件箱的這一頁。</p>
            {/* Without this the notice is a dead end: selectedContactId is only
                otherwise reassigned by clicking a row, and the list may be empty. */}
            <Button
              type="button"
              variant="link"
              className="mt-1"
              onClick={() => setSelectedContactId(undefined)}
            >
              顯示最新對話
            </Button>
          </div>
        ) : null}

        <div className="divide-y">
          {conversationsQuery.isPending ? <LoadingRows label="對話載入中…" rows={5} /> : null}

          {/* Only a confirmed-live provider licenses this claim. Under checking,
              unknown, blocked or simulated an empty list says nothing about
              whether a client has messaged the firm. */}
          {!conversationsQuery.isPending &&
          !conversationsQuery.isError &&
          connection === "live" &&
          conversations.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{EMPTY_INBOX_MESSAGE}</p>
          ) : null}

          {conversations.map((conversation) => (
            <button
              key={conversation.contactId}
              type="button"
              className={`w-full px-4 py-3 text-left hover:bg-muted ${
                selected?.contactId === conversation.contactId ? "bg-muted" : ""
              }`}
              onClick={() => setSelectedContactId(conversation.contactId)}
            >
              <div className="flex items-center justify-between gap-3">
                <p className="min-w-0 truncate font-medium">
                  {conversationContactLabel(conversation)}
                </p>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatHongKongTimestamp(conversation.lastMessageAt)}
                </span>
              </div>
              <p className="mt-1 max-h-10 overflow-hidden text-sm text-muted-foreground">
                {conversation.lastMessageBody}
              </p>
              {conversation.companyName ? (
                <span className="mt-2 inline-flex rounded-full bg-secondary px-2 py-1 text-xs">
                  {conversation.companyName}
                </span>
              ) : null}
            </button>
          ))}
          {conversationsQuery.hasNextPage && !conversationsQuery.isFetchNextPageError ? (
            <Button
              className="m-4"
              disabled={conversationsQuery.isFetching}
              onClick={() => void conversationsQuery.fetchNextPage()}
            >
              載入更多對話
            </Button>
          ) : null}
        </div>
      </section>

      <section className="flex min-h-screen flex-col">
        {selected ? (
          <>
            <div className="border-b p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="truncate text-xl font-semibold">
                    {conversationContactLabel(selected)}
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {selected.phoneE164 ?? "未有電話號碼記錄"}
                  </p>
                </div>
                {selected.caseId ? (
                  <Button asChild>
                    <Link to="/annual-returns/$id" params={{ id: selected.caseId }}>
                      周年申報
                    </Link>
                  </Button>
                ) : null}
              </div>
            </div>

            <div
              key={activeContactId}
              ref={transcript}
              role="region"
              aria-label="對話訊息"
              tabIndex={0}
              className="max-h-[70vh] flex-1 space-y-3 overflow-y-auto p-6 [overflow-anchor:none]"
            >
              {messagesQuery.isError ? (
                <p role="alert" className="text-sm text-destructive">
                  {errorMessage(messagesQuery.error)}
                  <Button
                    variant="link"
                    onClick={() =>
                      messagesQuery.isFetchNextPageError
                        ? loadOlderMessages()
                        : void messagesQuery.refetch()
                    }
                  >
                    {messagesQuery.isFetchNextPageError ? "重試較舊訊息" : "重試訊息"}
                  </Button>
                </p>
              ) : null}

              {messagesQuery.hasNextPage && !messagesQuery.isFetchNextPageError ? (
                <Button
                  variant="outline"
                  disabled={messagesQuery.isFetching}
                  onClick={loadOlderMessages}
                >
                  載入較舊訊息
                </Button>
              ) : null}

              {messagesQuery.isPending ? (
                <LoadingRows label="對話載入中…" rows={3} className="p-0" />
              ) : null}

              {messages.map((message) => (
                <div
                  key={message.id}
                  className={`max-w-xl rounded-lg p-4 text-sm ${
                    message.direction === "inbound"
                      ? "bg-status-green-soft"
                      : "ml-auto bg-secondary"
                  }`}
                >
                  <p className="whitespace-pre-wrap">{message.body}</p>
                  {/* A file the client actually sent. Until now the only trace
                      was a placeholder word in the body, so a client who typed
                      "[image]" and one who photographed their HKID produced the
                      same row -- and the media id was thrown away.
                      The bytes cannot be fetched: WOZTELL's webhook
                      documentation shows no media-download endpoint
                      (BLOCKED_INTEGRATION: whatsapp-media-download), so this
                      says what arrived and does not offer a download it cannot
                      honour. */}
                  {message.attachments.length > 0 ? (
                    <div className="mt-2 space-y-1">
                      {message.attachments.map((attachment) => (
                        <p
                          key={attachment.providerMediaId}
                          className="flex items-center gap-2 rounded bg-status-yellow-soft px-2 py-1 text-xs text-status-yellow-text"
                        >
                          <Paperclip aria-hidden className="h-3 w-3" />
                          客戶傳送了 {attachment.mediaType.toLowerCase()} 檔案
                          {attachment.hasDocument
                            ? "（已存檔）"
                            : "（待 mapping、受限下載及隔離收件）"}
                        </p>
                      ))}
                    </div>
                  ) : null}
                  {/* The draft is not always what went out. Outside WhatsApp's
                      24-hour window free-form text is forbidden, so a
                      zero-variable template is sent instead -- no company name,
                      no due date. Showing the draft alone let a staff member
                      believe the client had been told something they had not. */}
                  {message.direction === "inbound" ? (
                    <MessageIntake
                      messageId={message.id}
                      canManageMapping={integrationQuery.data?.canManageMapping === true}
                    />
                  ) : null}
                  {message.sentAs === "template" ? (
                    <p className="mt-2 rounded bg-status-yellow-soft px-2 py-1 text-xs text-status-yellow-text">
                      客戶收到的是範本訊息
                      {message.sentTemplateName ? `（${message.sentTemplateName}）` : ""}
                      ，不是上面這段文字。範本不含公司名稱或限期。
                    </p>
                  ) : null}
                  <p className="mt-2 text-xs text-muted-foreground">
                    {formatHongKongTimestamp(conversationMessageOccurredAt(message))} -{" "}
                    {labelValue(message.status)}
                  </p>
                </div>
              ))}
            </div>

            <div className="border-t bg-card p-4 text-sm text-muted-foreground">
              回覆須以已核准的範本經{" "}
              {/* /whatsapp declares validateSearch, so its children must state a
                  search value. `enquiry` addresses a demo fixture and has no
                  production meaning. */}
              <Link className="underline" to="/whatsapp/automation" search={{ enquiry: undefined }}>
                WhatsApp 追件
              </Link>
              發送。
            </div>
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
            選擇對話以閱讀內容。
          </div>
        )}
      </section>
    </main>
  );
}
