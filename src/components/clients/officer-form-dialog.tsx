import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { appointClientOfficer } from "@/features/clients/server-fns";
import { IDENTIFICATION_TYPE_LABELS, OFFICER_TYPE_LABELS } from "@/features/clients/labels";
import type { IdentificationType, OfficerType } from "@/features/clients/types";
import { userErrorMessage } from "@/lib/user-error-message";
import { hongKongBusinessDate } from "@/lib/hong-kong-time";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  companyId: string;
  onSaved: () => void;
};

const labelClass = "text-[10px] uppercase tracking-wider text-muted-foreground";

/** The Hong Kong business date, as the default for a new record. */
const today = () => hongKongBusinessDate();

export function OfficerFormDialog({ open, onOpenChange, companyId, onSaved }: Props) {
  const [officerType, setOfficerType] = useState<OfficerType>("director");
  const [name, setName] = useState("");
  const [identificationType, setIdentificationType] = useState<IdentificationType | "">("");
  const [identificationNumber, setIdentificationNumber] = useState("");
  const [address, setAddress] = useState("");
  const [appointmentDate, setAppointmentDate] = useState(today());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;

    setOfficerType("director");
    setName("");
    setIdentificationType("");
    setIdentificationNumber("");
    setAddress("");
    setAppointmentDate(today());
    setError(null);
  }, [open]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSaving(true);

    try {
      await appointClientOfficer({
        data: {
          companyId,
          officerType,
          name,
          identificationType: identificationType || null,
          identificationNumber: identificationNumber.trim() || null,
          address: address.trim() || null,
          appointmentDate,
        },
      });

      toast.success("已委任高級人員。");
      onSaved();
      onOpenChange(false);
    } catch (caught) {
      setError(userErrorMessage(caught, "未能委任高級人員。"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>委任高級人員</DialogTitle>
          <DialogDescription>
            委任新的公司秘書或指定代表後，會自動取代現任的同類人員。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className={labelClass} htmlFor="officer-form-type">
              類別
            </label>
            <Select
              id="officer-form-type"
              size="sm"
              className="w-full"
              value={officerType}
              onChange={(event) => setOfficerType(event.target.value as OfficerType)}
            >
              <option value="director">{OFFICER_TYPE_LABELS.director}</option>
              <option value="secretary">{OFFICER_TYPE_LABELS.secretary}</option>
              <option value="designated_representative">
                {OFFICER_TYPE_LABELS.designated_representative}
              </option>
            </Select>
          </div>

          <div>
            <label className={labelClass} htmlFor="officer-form-name">
              姓名
            </label>
            <Input
              id="officer-form-name"
              size="sm"
              className="w-full"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="officer-form-id-type">
                身份證明類別
              </label>
              <Select
                id="officer-form-id-type"
                size="sm"
                className="w-full"
                value={identificationType}
                onChange={(event) =>
                  setIdentificationType(event.target.value as IdentificationType | "")
                }
              >
                <option value="">未有紀錄</option>
                <option value="hkid">{IDENTIFICATION_TYPE_LABELS.hkid}</option>
                <option value="passport">{IDENTIFICATION_TYPE_LABELS.passport}</option>
                <option value="br_number">{IDENTIFICATION_TYPE_LABELS.br_number}</option>
              </Select>
            </div>
            <div>
              <label className={labelClass} htmlFor="officer-form-id-number">
                身份證明號碼
              </label>
              <Input
                id="officer-form-id-number"
                size="sm"
                className="w-full"
                value={identificationNumber}
                onChange={(event) => setIdentificationNumber(event.target.value)}
              />
            </div>
          </div>

          <div>
            <label className={labelClass} htmlFor="officer-form-address">
              地址
            </label>
            <Input
              id="officer-form-address"
              size="sm"
              className="w-full"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
          </div>

          <div>
            <label className={labelClass} htmlFor="officer-form-appointment-date">
              委任日期
            </label>
            <Input
              id="officer-form-appointment-date"
              type="date"
              size="sm"
              className="w-full"
              value={appointmentDate}
              onChange={(event) => setAppointmentDate(event.target.value)}
              required
            />
          </div>

          {error && (
            <p id="officer-form-error" role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={saving}>
              {saving ? "儲存中…" : "委任高級人員"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
