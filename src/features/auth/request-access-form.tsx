import { useRef, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/field";
import { pilotGoals, pilotMessage, pilotNoteLimit } from "@/features/onboarding/pilot";
import { submitRequestAccessRequest } from "@/features/onboarding/server-fns";
import { useEarlyInput } from "@/lib/use-early-input";
import { administratorMailto } from "./administrator-contact";

type Locale = "zh-HK" | "en";
type FormState = "idle" | "submitting" | "success" | "error";

/**
 * Persisted request-access form.
 *
 * Only rendered when the availability check confirms migration 0083 is applied
 * on the serving database. It stores contact details in the review queue; it
 * never creates an auth account and never sends documents.
 */
export function RequestAccessForm({ locale, pilot = false }: { locale: Locale; pilot?: boolean }) {
  const en = locale === "en";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [firm, setFirm] = useState("");
  const [team, setTeam] = useState("");
  const [note, setNote] = useState("");
  const [goal, setGoal] = useState("");
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState("");
  const [state, setState] = useState<FormState>("idle");
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  useEarlyInput(formRef, ({ text, checked }) => {
    setName((current) => text("request-access-name") ?? current);
    setEmail((current) => text("request-access-email") ?? current);
    setFirm((current) => text("request-access-firm") ?? current);
    setTeam((current) => text("request-access-team") ?? current);
    setNote((current) => text("request-access-message") ?? current);
    setGoal((current) => text("pilot-goal") ?? current);
    setConsent((current) => checked("request-access-consent") || current);
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state === "submitting") return;
    setState("submitting");
    setError(null);

    if (!consent) {
      setState("error");
      setError(
        en
          ? "Please confirm the contact-details consent before sending."
          : "請先確認聯絡資料的使用同意。",
      );
      return;
    }

    try {
      const result = await submitRequestAccessRequest({
        data: {
          name,
          email,
          firm,
          team,
          message: pilot ? pilotMessage(goal, note) : note,
          consent: true,
          website,
        },
      });
      if (result.ok) {
        setState("success");
        return;
      }
      setState("error");
      setError(
        result.code === "rate-limited"
          ? en
            ? "Too many requests from this address. Try again later, or email the administrator."
            : "此電郵提交次數過多，請稍後再試，或直接電郵公司管理員。"
          : result.code === "unavailable"
            ? en
              ? "The request form is not available right now. Please email the administrator."
              : "申請表單暫時未能使用，請直接電郵公司管理員。"
            : en
              ? "The request could not be saved. Please try again or email the administrator."
              : "未能儲存申請，請重試或直接電郵公司管理員。",
      );
    } catch {
      setState("error");
      setError(
        en
          ? "The request could not be saved. Please try again or email the administrator."
          : "未能儲存申請，請重試或直接電郵公司管理員。",
      );
    }
  }

  if (state === "success") {
    return (
      <div
        role="status"
        className="mt-8 rounded-lg border border-status-green/30 bg-status-green-soft p-6 text-sm leading-6 text-status-green-text"
      >
        <p className="font-semibold">{en ? "Request received" : "已收到申請"}</p>
        <p className="mt-1">
          {pilot
            ? en
              ? "An administrator will review your pilot scope. Access requires a separate invitation."
              : "管理員會審核試行範圍。你需要另行收到邀請才可登入。"
            : en
              ? "An administrator will review it and invite you through the sign-in email if approved."
              : "管理員會審核申請，如獲批准會以登入電郵邀請你。"}
        </p>
        {/* Shown to everyone: a wording that differed for a repeat request would
            tell a stranger which addresses have already applied. */}
        <p className="mt-1">
          {en
            ? "We keep one open request per address. If you have already asked, the earlier request stands."
            : "每個電郵只保留一份待處理申請；如你早前已提交，會以原有申請為準。"}
        </p>
        <p className="mt-2 text-xs opacity-80">
          {en
            ? "No documents or passwords are needed for this request."
            : "此申請毋須提交文件或密碼。"}
        </p>
      </div>
    );
  }

  return (
    <form
      ref={formRef}
      onSubmit={submit}
      className="mt-8 space-y-4"
      aria-busy={state === "submitting"}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="request-access-name"
            className="text-xs font-medium text-muted-foreground"
          >
            {en ? "Name" : "姓名"}
          </label>
          <Input
            id="request-access-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="name"
            required
            maxLength={120}
            className="mt-1.5 w-full"
          />
        </div>
        <div>
          <label
            htmlFor="request-access-email"
            className="text-xs font-medium text-muted-foreground"
          >
            {en ? "Work email" : "工作電郵"}
          </label>
          <Input
            id="request-access-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
            inputMode="email"
            required
            maxLength={254}
            className="mt-1.5 w-full"
          />
        </div>
      </div>

      <div>
        <label htmlFor="request-access-firm" className="text-xs font-medium text-muted-foreground">
          {en ? "Firm" : "公司"}
        </label>
        <Input
          id="request-access-firm"
          value={firm}
          onChange={(event) => setFirm(event.target.value)}
          autoComplete="organization"
          required
          maxLength={160}
          className="mt-1.5 w-full"
        />
      </div>

      <div>
        <label htmlFor="request-access-team" className="text-xs font-medium text-muted-foreground">
          {en ? "Team (optional)" : "團隊（選填）"}
        </label>
        <Input
          id="request-access-team"
          value={team}
          onChange={(event) => setTeam(event.target.value)}
          maxLength={160}
          className="mt-1.5 w-full"
        />
      </div>

      {pilot && (
        <div>
          <label htmlFor="pilot-goal" className="text-xs font-medium text-muted-foreground">
            {en ? "What would you like to try? (optional)" : "想試行哪個流程？（選填）"}
          </label>
          <Select
            id="pilot-goal"
            className="mt-1.5 w-full"
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
          >
            <option value="">{en ? "Choose a workflow" : "選擇工作流程"}</option>
            {pilotGoals.map((item) => (
              <option key={item.id} value={item.id}>
                {en ? item.en : item.zh}
              </option>
            ))}
          </Select>
        </div>
      )}

      <div>
        <label
          htmlFor="request-access-message"
          className="text-xs font-medium text-muted-foreground"
        >
          {en ? "Anything else? (optional)" : "其他補充（選填）"}
        </label>
        <Textarea
          id="request-access-message"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={pilot ? pilotNoteLimit : 2000}
          rows={3}
          className="mt-1.5 w-full"
        />
      </div>

      {/* Honeypot: hidden from real users and assistive tech. Uses the shared
          field component because every text input in the app must. */}
      <div aria-hidden="true" className="hidden">
        <label htmlFor="request-access-website">Website</label>
        <Input
          id="request-access-website"
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(event) => setWebsite(event.target.value)}
        />
      </div>

      <label className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
        <input
          id="request-access-consent"
          type="checkbox"
          checked={consent}
          onChange={(event) => setConsent(event.target.checked)}
          required
          className="mt-0.5 h-4 w-4 rounded border-input"
        />
        <span>
          {en
            ? "I agree that the firm administrator may store these details to review this request."
            : "本人同意公司管理員儲存以上資料以處理開通申請。"}
        </span>
      </label>

      {error && (
        <div className="text-xs leading-5 text-status-red-text">
          <p role="alert">{error}</p>
          <a className="underline" href={administratorMailto(locale, pilot ? "pilot" : "access")}>
            {en ? "Email the administrator" : "電郵公司管理員"}
          </a>
        </div>
      )}

      <Button
        type="submit"
        variant="primary"
        disabled={state === "submitting"}
        className="h-11 w-full"
      >
        {state === "submitting"
          ? en
            ? "Sending…"
            : "正在送出…"
          : en
            ? "Send request"
            : "送出申請"}
      </Button>

      <p className="text-center text-[11px] leading-5 text-muted-foreground">
        {en
          ? "Requests are reviewed manually. No documents or passwords are collected."
          : "申請由人手審核，不會收集文件或密碼。"}
      </p>
    </form>
  );
}
