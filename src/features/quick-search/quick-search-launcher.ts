import { createContext } from "react";

/** Provided by the protected app shell for staff roles; null keeps the trigger hidden. */
export const QuickSearchLauncherContext = createContext<(() => void) | null>(null);
