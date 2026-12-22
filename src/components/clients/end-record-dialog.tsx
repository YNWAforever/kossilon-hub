import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { hongKongBusinessDate } from "@/lib/hong-kong-time";

/**
 * Ends an entry in a statutory register. The entry cannot be reopened and the
 * date is what gets filed, so it asks for the day it took effect instead of
 * assuming today. Mount it only while open: each record starts afresh.
 */
export function EndRecordDialog({
  title,
  startDate,
  onClose,
  onConfirm,
}: {
  title: string;
  /** The entry's own start date; it cannot end before it began. */
  startDate: string;
  onClose: () => void;
  /** Resolves true once saved; false keeps the dialog open to try again. */
  onConfirm: (cessationDate: string) => Promise<boolean>;
}) {
  const today = hongKongBusinessDate();
  const [date, setDate] = useState(today);
  const [saving, setSaving] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    const saved = await onConfirm(date);
    setSaving(false);
    if (saved) onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => (open || saving ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            終止後不能在系統內復原，紀錄會保留在登記冊內。請填寫實際生效日期。
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          <label className="block space-y-1 text-sm">
            <span>終止日期</span>
            <Input
              type="date"
              required
              className="w-full"
              min={startDate}
              max={today}
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              返回
            </Button>
            <Button type="submit" variant="destructive" disabled={saving}>
              確認終止
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
