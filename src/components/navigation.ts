import {
  Activity,
  Building2,
  CalendarClock,
  CreditCard,
  ExternalLink,
  FileText,
  FlaskConical,
  LayoutDashboard,
  ListChecks,
  MessageCircle,
  Repeat2,
  Rocket,
  Settings,
  ShieldCheck,
  Upload,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { AuthRole } from "@/features/auth/types";

export type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  exact?: boolean;
  nested?: boolean;
  roles?: readonly AuthRole[];
};

export type NavGroup = {
  heading: string;
  items: NavItem[];
  collapsible?: boolean;
};

const PRIMARY_ADMIN: NavItem[] = [
  { to: "/today", label: "主頁", icon: CalendarClock, exact: true },
  { to: "/clients", label: "客戶", icon: Building2 },
  { to: "/work-queue", label: "工作", icon: ListChecks },
  { to: "/admin", label: "管理", icon: ShieldCheck },
];

const PRIMARY_STAFF: NavItem[] = [
  { to: "/today", label: "主頁", icon: CalendarClock, exact: true },
  { to: "/clients", label: "客戶", icon: Building2 },
  { to: "/work-queue", label: "工作", icon: ListChecks },
  { to: "/documents", label: "文件", icon: FileText },
];

const TOOL_ITEMS: NavItem[] = [
  {
    to: "/dashboard",
    label: "總覽",
    icon: LayoutDashboard,
    exact: true,
    roles: ["Admin", "Manager"],
  },
  { to: "/annual-returns", label: "周年申報", icon: CalendarClock },
  { to: "/incorporation", label: "公司註冊", icon: Rocket },
  { to: "/corporate-changes", label: "公司變更", icon: Repeat2 },
  { to: "/imports", label: "月表匯入", icon: Upload, roles: ["Admin"] },
  { to: "/documents", label: "文件", icon: FileText, roles: ["Admin"] },
  { to: "/payments", label: "付款", icon: CreditCard },
  { to: "/portal", label: "客戶入口", icon: ExternalLink },
  { to: "/whatsapp", label: "WhatsApp 收件箱", icon: MessageCircle, exact: true },
  { to: "/whatsapp/automation", label: "WhatsApp 追件", icon: Zap, nested: true },
  { to: "/pilot", label: "試行控制中心", icon: FlaskConical, roles: ["Admin"] },
  { to: "/operations", label: "系統運作", icon: Activity },
  { to: "/settings", label: "設定", icon: Settings, roles: ["Admin"] },
];

function groupsForRole(role: AuthRole): NavGroup[] {
  if (role === "Client") {
    return [
      {
        heading: "客戶",
        items: [
          { to: "/documents", label: "文件", icon: FileText },
          { to: "/portal", label: "客戶入口", icon: ExternalLink },
        ],
      },
    ];
  }
  const isAdmin = role === "Admin";
  return [
    {
      heading: "主導覽",
      items: isAdmin ? PRIMARY_ADMIN : PRIMARY_STAFF,
    },
    {
      heading: isAdmin ? "管理工具" : "更多工作",
      collapsible: true,
      items: TOOL_ITEMS.filter((item) => !item.roles || item.roles.includes(role)),
    },
  ];
}

/** Canonical Admin navigation; per-role rendering uses navGroupsForRole. */
export const navGroups: NavGroup[] = groupsForRole("Admin");

export function navGroupsForRole(
  role: AuthRole | undefined,
  options: { hiddenTo?: ReadonlySet<string> } = {},
): NavGroup[] {
  if (!role) return [];
  const hiddenTo = options.hiddenTo ?? new Set<string>();
  return groupsForRole(role)
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => !hiddenTo.has(item.to)),
    }))
    .filter((group) => group.items.length > 0);
}

export function isNavItemActive(item: NavItem, pathname: string): boolean {
  if (item.exact) return pathname === item.to;
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}
