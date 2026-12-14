import { createRoot } from "react-dom/client";
import { Dashboard } from "./dashboard";
import "./style.css";

const root = createRoot(document.getElementById("root")!);
async function enter() {
  const code = window.location.hash.slice(1);
  history.replaceState(null, "", "/");
  if (code) {
    const res = await fetch("/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) throw Error();
    sessionStorage.setItem("operator", (await res.json()).token);
  }
  const token = sessionStorage.getItem("operator");
  if (!token) throw Error();
  root.render(<Dashboard token={token} />);
}
void enter().catch(() =>
  root.render(
    <main>
      <h1>需要平台管理員連結</h1>
      <p>請使用本機服務啟動時提供的一次性連結。</p>
    </main>,
  ),
);
