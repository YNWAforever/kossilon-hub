import { navGroupsForRole } from "@/components/navigation";
import type { AuthRole } from "@/features/auth/types";
import { quickSearchMatches, quickSearchTokens, type QuickSearchResult } from "./types";

type PageDetail = {
  title: string;
  description: string;
  keywords: string;
};

const PAGE_DETAILS: Record<string, PageDetail> = {
  "/today": {
    title: "主頁",
    description: "先處理今天需要你的事，查看等待客戶及可準備交件的工作。",
    keywords: "主頁 首頁 today home 待辦 工作 今日",
  },
  "/clients": {
    title: "客戶",
    description: "搜尋公司名冊、CR/BR、負責同事及聯絡資料。",
    keywords: "客戶 公司 名冊 clients companies register",
  },
  "/work-queue": {
    title: "工作",
    description: "工作隊列：分配及跟進團隊工作、SLA 及升級事項。",
    keywords: "工作 工作隊列 隊列 分配 SLA work queue",
  },
  "/admin": {
    title: "管理",
    description: "用戶管理：管理工作空間用戶、角色及權限。",
    keywords: "管理 用戶管理 用戶 角色 權限 admin users",
  },
  "/dashboard": {
    title: "總覽",
    description: "管理層總覽及整體營運狀況。",
    keywords: "總覽 儀表板 管理 dashboard overview",
  },
  "/annual-returns": {
    title: "周年申報",
    description: "查看周年申報案件、到期日及交件進度。",
    keywords: "周年申報 NAR1 年報 annual returns filing",
  },
  "/incorporation": {
    title: "公司註冊",
    description: "跟進新公司成立及註冊處遞交。",
    keywords: "公司註冊 成立 新公司 NNC1 incorporation",
  },
  "/corporate-changes": {
    title: "公司變更",
    description: "處理改名、股份轉讓、高級人員及地址變更。",
    keywords: "公司變更 改名 股份轉讓 董事 地址 corporate changes",
  },
  "/imports": {
    title: "月表匯入",
    description: "預覽及套用月表匯入。",
    keywords: "月表 匯入 匯入資料 imports",
  },
  "/documents": {
    title: "文件",
    description: "查看私人文件、掃描狀態及覆核紀錄。",
    keywords: "文件 檔案 上載 掃描 documents files",
  },
  "/payments": {
    title: "付款",
    description: "查看付款、收款及憑證覆核。",
    keywords: "付款 收款 付款憑證 payments",
  },
  "/portal": {
    title: "客戶入口",
    description: "查看客戶入口及所需操作。",
    keywords: "客戶入口 客戶專區 portal client",
  },
  "/whatsapp": {
    title: "WhatsApp 收件箱",
    description: "查看客戶 WhatsApp 訊息。",
    keywords: "WhatsApp 收件箱 訊息 whatsapp inbox",
  },
  "/whatsapp/automation": {
    title: "WhatsApp 追件",
    description: "查看自動化追件草稿及結果。",
    keywords: "WhatsApp 追件 自動化 提醒 automation",
  },
  "/pilot": {
    title: "試行控制中心",
    description: "查看試行狀態及控制。",
    keywords: "試行 控制中心 pilot",
  },
  "/operations": {
    title: "系統運作",
    description: "查看系統健康、排程及維護。",
    keywords: "系統 運作 排程 健康 維護 operations",
  },
  "/settings": {
    title: "設定",
    description: "管理模板及工作空間設定。",
    keywords: "設定 模板 settings templates",
  },
};

type IndexedPage = { result: QuickSearchResult; searchText: string };

function indexedPages(role: AuthRole | undefined, hiddenTo?: ReadonlySet<string>): IndexedPage[] {
  const seen = new Set<string>();
  return navGroupsForRole(role, { hiddenTo })
    .flatMap((group) => group.items)
    .filter((item) => {
      if (seen.has(item.to)) return false;
      seen.add(item.to);
      return true;
    })
    .map((item) => {
      const detail = PAGE_DETAILS[item.to] ?? {
        title: item.label,
        description: "",
        keywords: "",
      };
      return {
        result: {
          key: `page:${item.to}`,
          kind: "page",
          id: item.to,
          title: detail.title || item.label,
          subtitle: detail.description || undefined,
          href: item.to,
        },
        searchText: `${item.label} ${detail.title} ${detail.description} ${detail.keywords} ${item.to}`,
      };
    });
}

export function allowedQuickPages(
  role: AuthRole | undefined,
  hiddenTo?: ReadonlySet<string>,
): QuickSearchResult[] {
  return indexedPages(role, hiddenTo).map((page) => page.result);
}

export function searchQuickPages(
  query: string,
  role: AuthRole | undefined,
  options: { hiddenTo?: ReadonlySet<string>; limit?: number } = {},
): QuickSearchResult[] {
  const tokens = quickSearchTokens(query);
  return indexedPages(role, options.hiddenTo)
    .filter((page) => quickSearchMatches(page.searchText, tokens))
    .slice(0, options.limit ?? 6)
    .map((page) => page.result);
}
