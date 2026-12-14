export function guidedDemoPath(locale: "zh-HK" | "en") {
  return "/demo?experience=guided" + (locale === "en" ? "&lang=en" : "");
}

export function guidedDemoEnabled(experience: unknown, fixtureBuild: boolean) {
  return fixtureBuild && experience === "guided";
}
