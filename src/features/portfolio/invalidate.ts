import type { QueryClient } from "@tanstack/react-query";

export async function refreshReminderViews(client: QueryClient) {
  await Promise.all(
    [
      ["clients"],
      ["operations", "reminder-preview"],
      ["operations", "portfolio"],
      ["annual-return", "work-views"],
      ["annual-return", "today-reminders"],
    ].map((queryKey) => client.invalidateQueries({ queryKey })),
  );
}
