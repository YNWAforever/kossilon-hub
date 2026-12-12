// The workspace is zh-HK. Remember only the language of the public entry page
// in this tab so a visitor can return to the matching pilot application.
const key = "comsec.demo.locale";

export function rememberDemoLocale(locale: "en" | "zh-HK") {
  try {
    sessionStorage.setItem(key, locale);
  } catch {
    // Optional preference. Storage restrictions must not block the demo.
  }
}

export function readDemoLocale(): "en" | "zh-HK" {
  try {
    if (sessionStorage.getItem(key) === "en") return "en";
  } catch {
    // Use the workspace language if browser storage is unavailable.
  }
  return "zh-HK";
}
