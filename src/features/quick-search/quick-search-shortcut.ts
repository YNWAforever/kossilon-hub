type NavigatorPlatform = {
  platform?: string;
  userAgentData?: { platform?: string };
};

/**
 * The shortcut hint for this device. The launcher accepts both Ctrl+K and ⌘K,
 * but Mac users read "Ctrl K" as the wrong key, so Apple platforms see ⌘K.
 */
export function quickSearchShortcut(
  nav: NavigatorPlatform | undefined = typeof navigator === "undefined"
    ? undefined
    : (navigator as NavigatorPlatform),
): { keys: string; title: string } {
  const platform = nav?.userAgentData?.platform || nav?.platform || "";
  return /mac|iphone|ipad|ipod/i.test(platform)
    ? { keys: "⌘K", title: "⌘K" }
    : { keys: "Ctrl K", title: "Ctrl+K" };
}
