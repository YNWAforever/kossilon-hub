import type { ReactElement, ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

/**
 * Asks before a destructive or hard-to-reverse action runs.
 *
 * `title` names the action and the record (「取消「Aurora Trading」的訂閱？」) and
 * `undoNote` says plainly whether it can be undone, so nobody has to guess what
 * one click will do. The trigger is the button the screen already had; the
 * action only runs from the dialog's confirm button.
 */
export function ConfirmAction({
  trigger,
  title,
  description,
  undoNote,
  confirmLabel,
  cancelLabel = "返回",
  onConfirm,
}: {
  trigger: ReactElement;
  title: string;
  description?: ReactNode;
  undoNote: string;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              {description ? <p>{description}</p> : null}
              <p className="font-medium text-foreground">{undoNote}</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{confirmLabel}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
