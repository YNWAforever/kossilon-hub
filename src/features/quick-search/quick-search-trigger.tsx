import { Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function QuickSearchTrigger({
  variant,
  onClick,
}: {
  variant: "sidebar" | "mobile";
  onClick: () => void;
}) {
  if (variant === "mobile") {
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="快速搜尋"
        aria-haspopup="dialog"
        aria-keyshortcuts="Control+K Meta+K"
        title="快速搜尋（Ctrl+K）"
        className="ml-auto h-11 w-11 text-foreground"
        onClick={onClick}
      >
        <Search aria-hidden="true" className="h-5 w-5" />
      </Button>
    );
  }
  return (
    <Button
      type="button"
      variant="outline"
      aria-label="快速搜尋"
      aria-haspopup="dialog"
      aria-keyshortcuts="Control+K Meta+K"
      title="快速搜尋（Ctrl+K）"
      className={cn("min-h-11 w-full justify-start gap-2 px-3 font-normal text-muted-foreground")}
      onClick={onClick}
    >
      <Search aria-hidden="true" className="size-4" />
      <span className="flex-1 text-left">快速搜尋</span>
      <kbd
        aria-hidden="true"
        className="rounded border border-border bg-muted px-1.5 py-0.5 font-sans text-[10px] font-medium"
      >
        Ctrl K
      </kbd>
    </Button>
  );
}
