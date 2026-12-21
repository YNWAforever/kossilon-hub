/**
 * The words on a Back link, from where it goes.
 *
 * Every detail page used to say 「返回工作列表」 whatever its `returnTo` was, so a
 * case opened from a client's workspace or from 主頁 promised a list it did not
 * return to. The label now names the destination's sidebar label.
 */
const LIST_LABELS: Record<string, string> = {
  "/today": "返回主頁",
  "/work-queue": "返回工作",
  "/clients": "返回客戶清單",
  "/annual-returns": "返回周年申報",
  "/incorporation": "返回公司註冊",
  "/corporate-changes": "返回公司變更",
  "/documents": "返回文件",
  "/payments": "返回付款",
  "/dashboard": "返回總覽",
  "/imports": "返回月表匯入",
  "/operations": "返回系統運作",
  "/whatsapp": "返回 WhatsApp 收件箱",
  "/whatsapp/automation": "返回 WhatsApp 追件",
  "/admin": "返回管理",
  "/portal": "返回客戶入口",
};

const DETAIL_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["/clients/", "返回客戶"],
  ["/annual-returns/", "返回周年申報案件"],
  ["/incorporation/", "返回公司註冊案件"],
  ["/corporate-changes/", "返回公司變更申請"],
];

export function returnLabel(returnTo: string, fallback = "返回"): string {
  const [pathname = "", search = ""] = returnTo.split(/[?#]/, 2);
  // The client portfolio view on 系統運作 is reached with a query string.
  if (pathname === "/operations" && search) return "返回客戶組合";
  const listLabel = LIST_LABELS[pathname];
  if (listLabel) return listLabel;
  const detail = DETAIL_LABELS.find(([prefix]) => pathname.startsWith(prefix));
  return detail ? detail[1] : fallback;
}
