import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/field";
import { PRODUCT_NAME } from "@/lib/brand";
import {
  allowedClientResponseChoices,
  clientResponseChoiceLabels,
  clientResponseKindLabels,
  clientResponseTokenSchema,
  type ClientResponseChoice,
  type PublicClientResponseState,
} from "./client-requests";
import { getPublicClientRequest, submitPublicClientResponse } from "./client-request-server";

type View =
  | { phase: "loading" }
  | { phase: "unavailable" }
  | { phase: "submitted" }
  | { phase: "open"; request: Extract<PublicClientResponseState, { state: "open" }>["request"] };

export function ClientResponsePage() {
  const token = useRef("");
  const [view, setView] = useState<View>({ phase: "loading" });
  const [name, setName] = useState("");
  const [choice, setChoice] = useState<ClientResponseChoice | "">("");
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);

  async function load() {
    if (!token.current) {
      setView({ phase: "unavailable" });
      return;
    }
    try {
      const result = await getPublicClientRequest({ data: { token: token.current } });
      if (result.state === "open") {
        setView({ phase: "open", request: result.request });
        setChoice(allowedClientResponseChoices(result.request.kind)[0]);
      } else setView({ phase: result.state });
    } catch {
      setView({ phase: "unavailable" });
    }
  }

  useEffect(() => {
    let cancelled = false;
    const raw = window.location.hash.slice(1);
    window.history.replaceState(null, "", window.location.pathname);
    token.current = raw;
    if (!clientResponseTokenSchema.safeParse(raw).success) {
      setView({ phase: "unavailable" });
      return;
    }
    void getPublicClientRequest({ data: { token: raw } })
      .then((result) => {
        if (cancelled) return;
        if (result.state === "open") {
          setView({ phase: "open", request: result.request });
          setChoice(allowedClientResponseChoices(result.request.kind)[0]);
        } else setView({ phase: result.state });
      })
      .catch(() => {
        if (!cancelled) setView({ phase: "unavailable" });
      });
    return () => {
      cancelled = true;
      token.current = "";
    };
    // The fragment is consumed once on entry and never persisted elsewhere.
  }, []);

  async function submit() {
    if (pending || view.phase !== "open" || !choice) return;
    setPending(true);
    setError(false);
    try {
      const result = await submitPublicClientResponse({
        data: { token: token.current, respondentName: name, choice, note },
      });
      if (result.ok) {
        setView({ phase: "submitted" });
        setName("");
        setNote("");
        return;
      }
      await load();
      setError(true);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col p-6">
      <PageHeader eyebrow={PRODUCT_NAME} title="客戶資料回覆" />
      {view.phase === "loading" ? (
        <p className="mt-5 text-sm text-muted-foreground">正在核對連結…</p>
      ) : null}
      {view.phase === "unavailable" ? (
        <p role="alert" className="mt-5 rounded-md border bg-card p-4">
          此連結無效、已過期或已撤銷。請聯絡事務所重新發送連結。
        </p>
      ) : null}
      {view.phase === "submitted" ? (
        <p role="status" className="mt-5 rounded-md border bg-card p-4">
          回覆已提交。事務所會另行跟進，你現在可以關閉此頁。
        </p>
      ) : null}
      {view.phase === "open" ? (
        <section className="mt-5 space-y-4 rounded-lg border bg-card p-4 text-sm">
          <div>
            <h2 className="text-base font-semibold">{view.request.title}</h2>
            <p className="mt-1 text-muted-foreground">
              {clientResponseKindLabels[view.request.kind]} · 連結有效期至{" "}
              {view.request.expiresAt.slice(0, 10)}
            </p>
          </div>
          <dl className="grid gap-2 rounded-md border p-3">
            <div>
              <dt className="text-muted-foreground">公司名稱</dt>
              <dd>{String(view.request.snapshot.companyName)}</dd>
            </div>
            {"registeredOffice" in view.request.snapshot ? (
              <>
                <div>
                  <dt className="text-muted-foreground">註冊地址</dt>
                  <dd>{String(view.request.snapshot.registeredOffice)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">公司秘書</dt>
                  <dd>{String(view.request.snapshot.companySecretary)}</dd>
                </div>
              </>
            ) : (
              <div>
                <dt className="text-muted-foreground">周年申報期限</dt>
                <dd>
                  {String(view.request.snapshot.returnYear)} 年度 ·{" "}
                  {String(view.request.snapshot.filingDueDate)}
                </dd>
              </div>
            )}
          </dl>
          <fieldset disabled={pending} className="space-y-4">
            <legend className="font-medium">請選擇回覆</legend>
            <div className="grid gap-2">
              {allowedClientResponseChoices(view.request.kind).map((value) => (
                <label key={value} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="client-response-choice"
                    value={value}
                    checked={choice === value}
                    onChange={() => setChoice(value)}
                  />
                  {clientResponseChoiceLabels[value]}
                </label>
              ))}
            </div>
            <label className="grid gap-1">
              回覆人姓名
              <Input
                value={name}
                maxLength={120}
                autoComplete="name"
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label className="grid gap-1">
              補充說明（更正或延期時必填）
              <Textarea
                value={note}
                maxLength={1000}
                rows={4}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
            {error ? (
              <p role="alert" className="text-status-red-text">
                未能提交。連結可能已失效或已提交，請重新載入或聯絡事務所。
              </p>
            ) : null}
            <Button disabled={pending || !name.trim() || !choice} onClick={() => void submit()}>
              提交回覆
            </Button>
          </fieldset>
          <p className="text-muted-foreground">
            提交會記錄你的回覆，不會直接修改公司登記資料，也不會自動寄出電郵。
          </p>
        </section>
      ) : null}
    </main>
  );
}
