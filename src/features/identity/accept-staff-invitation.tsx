import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { acceptPilotInvitation } from "@/features/pilot/controls-server";
import { useRuntimeCapabilities } from "@/features/operations/use-runtime-capabilities";

export function StaffInvitationEntry(props: { onAccepted: () => void; english: boolean }) {
  const { operatingProfile } = useRuntimeCapabilities();
  return operatingProfile?.id === "email-first-pilot" ? <AcceptStaffInvitation {...props} /> : null;
}

export function AcceptStaffInvitation({
  onAccepted,
  english = false,
}: {
  onAccepted: () => void;
  english?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [code, setCode] = useState("");
  return (
    <form
      className="mt-4 space-y-2 rounded-lg border p-3 text-sm"
      onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        setPending(true);
        setFailed(false);
        setCode("");
        try {
          if (await acceptPilotInvitation({ data: { token: code } })) onAccepted();
          else setFailed(true);
        } catch {
          setFailed(true);
        } finally {
          setPending(false);
        }
      }}
    >
      <label>
        {english ? "Staff invitation code" : "職員邀請碼"}
        <Input
          type="password"
          autoComplete="off"
          value={code}
          minLength={43}
          maxLength={43}
          required
          onChange={(event) => setCode(event.target.value.trim())}
        />
      </label>
      <Button type="submit" variant="outline" disabled={pending}>
        {english ? "Accept invitation" : "接受邀請"}
      </Button>
      {failed ? (
        <p role="alert">
          {english ? "Check your code and verified account." : "請核對邀請碼及已驗證的帳戶。"}
        </p>
      ) : null}
    </form>
  );
}
