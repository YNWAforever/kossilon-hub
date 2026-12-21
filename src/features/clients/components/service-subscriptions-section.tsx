import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { hongKongBusinessDate } from "@/lib/hong-kong-time";
import { oneYearLater } from "@/lib/date-math";
import { DeadlinePill } from "@/components/deadline-pill";
import { ConfirmAction } from "@/components/confirm-action";
import { formatDate } from "@/lib/format-date";
import {
  SERVICE_TYPE_DEFAULT_FEES,
  SERVICE_TYPE_LABELS,
} from "@/features/service-subscriptions/constants";
import { SERVICE_TYPES, type ServiceType } from "@/features/service-subscriptions/types";
import {
  addServiceSubscription,
  cancelServiceSubscription,
  listServiceSubscriptions,
  renewServiceSubscription,
} from "@/features/service-subscriptions/server-fns";
import { userErrorMessage } from "@/lib/user-error-message";
import { formatHKD } from "@/lib/format-money";

type Props = { companyId: string };

function defaultRenewalDate(): string {
  return oneYearLater(hongKongBusinessDate());
}

export function ServiceSubscriptionsSection({ companyId }: Props) {
  const queryClient = useQueryClient();
  const queryKey = ["service-subscriptions", companyId];
  const [isAddOpen, setIsAddOpen] = useState(false);

  const subscriptionsQuery = useQuery({
    queryKey,
    queryFn: () => listServiceSubscriptions({ data: { companyId } }),
    retry: false,
  });

  const renewMutation = useMutation({
    mutationFn: (period: { subscriptionId: string; expectedRenewalDate: string }) =>
      renewServiceSubscription({ data: { ...period, companyId } }),
    onSuccess: () => {
      toast.success("已更新續期。");
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: () => {
      toast.error("未能為訂閱續期，請核對最新續期日期。");
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (subscriptionId: string) =>
      cancelServiceSubscription({ data: { subscriptionId, companyId } }),
    onSuccess: () => {
      toast.success("已取消訂閱。");
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: () => toast.error("未能取消訂閱，請再試一次。"),
  });

  const subscriptions = subscriptionsQuery.data ?? [];
  const activeTypes = new Set(
    subscriptions.filter((row) => row.status === "Active").map((row) => row.serviceType),
  );
  const offeredTypes = SERVICE_TYPES.filter((type) => !activeTypes.has(type));

  return (
    <section className="rounded-lg border bg-card p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">服務訂閱</h2>
        {subscriptionsQuery.isSuccess && offeredTypes.length > 0 ? (
          <Button size="sm" onClick={() => setIsAddOpen(true)}>
            新增訂閱
          </Button>
        ) : null}
      </div>

      {subscriptionsQuery.isError ? (
        <p role="alert" className="mb-3 text-sm text-destructive">
          服務訂閱暫時無法載入，請稍後再試。
        </p>
      ) : null}

      {subscriptionsQuery.isPending ? (
        <p role="status" className="py-3 text-sm text-muted-foreground">
          正在載入服務訂閱…
        </p>
      ) : null}

      <div className="divide-y">
        {subscriptions.map((subscription) => (
          <div
            key={subscription.id}
            className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
          >
            <span className="min-w-0 truncate font-medium">
              {SERVICE_TYPE_LABELS[subscription.serviceType]}
            </span>
            <span className="text-muted-foreground">{formatHKD(subscription.fee)}</span>
            {subscription.status === "Active" ? (
              <DeadlinePill dueDate={subscription.renewalDate} />
            ) : (
              <span className="text-xs text-muted-foreground">已取消</span>
            )}
            {subscription.status === "Active" ? (
              <div className="flex shrink-0 gap-2">
                <ConfirmAction
                  title={`將「${SERVICE_TYPE_LABELS[subscription.serviceType]}」標記為已續期？`}
                  description={`續期日會由 ${formatDate(subscription.renewalDate)} 順延一年至 ${formatDate(oneYearLater(subscription.renewalDate))}。`}
                  undoNote="此操作不能在系統內復原；如標記錯誤，需要管理員人手更正。"
                  confirmLabel="確認已續期"
                  onConfirm={() =>
                    renewMutation.mutate({
                      subscriptionId: subscription.id,
                      expectedRenewalDate: subscription.renewalDate,
                    })
                  }
                  trigger={
                    <Button
                      size="sm"
                      disabled={
                        renewMutation.isPending &&
                        renewMutation.variables?.subscriptionId === subscription.id
                      }
                    >
                      標記已續期
                    </Button>
                  }
                />
                <ConfirmAction
                  title={`取消「${SERVICE_TYPE_LABELS[subscription.serviceType]}」訂閱？`}
                  description="訂閱會即時停止，之後不再提示續期。"
                  undoNote="取消後不能復原；如需再次提供此服務，要重新新增訂閱。"
                  confirmLabel="確認取消訂閱"
                  onConfirm={() => cancelMutation.mutate(subscription.id)}
                  trigger={
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={
                        cancelMutation.isPending && cancelMutation.variables === subscription.id
                      }
                    >
                      取消訂閱
                    </Button>
                  }
                />
              </div>
            ) : null}
          </div>
        ))}
        {subscriptionsQuery.isSuccess && subscriptions.length === 0 ? (
          <p className="py-3 text-sm text-muted-foreground">未有服務訂閱紀錄。</p>
        ) : null}
      </div>

      <AddSubscriptionDialog
        open={isAddOpen}
        onOpenChange={setIsAddOpen}
        companyId={companyId}
        offeredTypes={offeredTypes}
        onAdded={() => void queryClient.invalidateQueries({ queryKey })}
      />
    </section>
  );
}

function AddSubscriptionDialog({
  open,
  onOpenChange,
  companyId,
  offeredTypes,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  companyId: string;
  offeredTypes: readonly ServiceType[];
  onAdded: () => void;
}) {
  const [serviceType, setServiceType] = useState<ServiceType | "">("");
  const [fee, setFee] = useState("");
  const [renewalDate, setRenewalDate] = useState(defaultRenewalDate);
  const [saving, setSaving] = useState(false);

  // Resets on every open, not just after a successful submit — otherwise
  // dismissing without submitting (Cancel, Escape, overlay click) leaves a
  // stale fee/renewal-date pre-filled the next time the dialog opens, which
  // may now be for a different service type entirely.
  useEffect(() => {
    if (!open) return;
    setServiceType("");
    setFee("");
    setRenewalDate(defaultRenewalDate());
  }, [open]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!serviceType) return;
    setSaving(true);

    try {
      await addServiceSubscription({
        data: {
          companyId,
          serviceType,
          fee: Number(fee),
          renewalDate,
        },
      });
      toast.success("已新增訂閱。");
      onAdded();
      onOpenChange(false);
    } catch (error) {
      toast.error(userErrorMessage(error, "未能新增訂閱。"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新增訂閱</DialogTitle>
          <DialogDescription>開始追蹤此公司的定期服務。</DialogDescription>
        </DialogHeader>

        {offeredTypes.length === 0 ? (
          <p className="text-sm text-muted-foreground">所有服務均已有有效訂閱。</p>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div>
              <label
                className="text-[10px] uppercase tracking-wider text-muted-foreground"
                htmlFor="subscription-type"
              >
                服務
              </label>
              <Select
                id="subscription-type"
                size="sm"
                className="w-full"
                value={serviceType}
                onChange={(event) => {
                  const nextType = event.target.value as ServiceType;
                  setServiceType(nextType);
                  setFee(String(SERVICE_TYPE_DEFAULT_FEES[nextType]));
                }}
                required
              >
                <option value="" disabled>
                  選擇服務
                </option>
                {offeredTypes.map((type) => (
                  <option key={type} value={type}>
                    {SERVICE_TYPE_LABELS[type]}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label
                className="text-[10px] uppercase tracking-wider text-muted-foreground"
                htmlFor="subscription-fee"
              >
                費用（HKD）
              </label>
              <Input
                id="subscription-fee"
                type="number"
                min="1"
                step="1"
                size="sm"
                className="w-full"
                value={fee}
                onChange={(event) => setFee(event.target.value)}
                required
              />
            </div>
            <div>
              <label
                className="text-[10px] uppercase tracking-wider text-muted-foreground"
                htmlFor="subscription-renewal"
              >
                續期日期
              </label>
              <Input
                id="subscription-renewal"
                type="date"
                size="sm"
                className="w-full"
                value={renewalDate}
                onChange={(event) => setRenewalDate(event.target.value)}
                required
              />
            </div>
            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={saving}>
                {saving ? "新增中…" : "新增訂閱"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
