import { useEffect, useState } from "react";
import { hongKongBusinessDate } from "./hong-kong-time";

// The server decides eligibility. Change the cache key at Hong Kong midnight
// so an open tab never pairs yesterday's deadlines with a new reminder read.
export function useWorkDay() {
  const [day, setDay] = useState(() => hongKongBusinessDate());
  useEffect(() => {
    let timer: number;
    function sync() {
      window.clearTimeout(timer);
      const current = hongKongBusinessDate();
      setDay(current);
      const midnight = Date.parse(`${current}T16:00:00Z`);
      timer = window.setTimeout(sync, Math.max(1, midnight - Date.now()));
    }
    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("pageshow", sync);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("pageshow", sync);
    };
  }, []);
  return day;
}
