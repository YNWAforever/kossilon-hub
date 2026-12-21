# UI language

Kossilon's interface is written in **Traditional Chinese (Hong Kong)**. The navigation
was already Chinese while page titles, tables and buttons were English, so a single
screen often mixed both ("待核對文件（份）" beside "Payment pending"). Every
user-facing string now follows the rules below.

## Rules

- **All UI copy is 繁體中文（香港）**: page titles and eyebrows, subtitles, table
  headers, buttons, links, filters and their options, placeholders, empty and loading
  states, notices, toasts, `aria-label`s and `title`s. Use full-width punctuation
  （，。：；「」） in Chinese sentences.
- **Keep in English**: proper nouns and product names (WhatsApp, Google, Neon, R2),
  statutory form codes (NAR1, ND2A, NNC1, BR), the abbreviation SLA, file names, email
  addresses, phone numbers, and all data values (company and person names come from
  records).
- **Do not translate code contracts**: error prefixes `Forbidden:` / `Unauthorized:`,
  enum values, query keys, URL paths, test ids, log lines, server-function error text
  that is matched in code.
- Dates use `formatDate` / `formatDateTime` / `formatDueDate` from `src/lib/format-date.ts`;
  money uses `formatHKD` from `src/lib/format-money.ts` (`HK$1,000`, never `HKD 1,000`).
- Errors shown to a user go through `userErrorMessage()` (`src/lib/user-error-message.ts`),
  never `error.message`: server errors are English and some are matched in code.
- Destructive or hard-to-reverse actions ask first with `ConfirmAction`
  (`src/components/confirm-action.tsx`), naming the record and saying whether it can be undone.

## Structure (information architecture)

The staff sidebar (`src/components/navigation.ts`) has four primary sections and a
collapsible tool list:

| Sidebar item | Route         | Page title | Notes                                                |
| ------------ | ------------- | ---------- | ---------------------------------------------------- |
| 主頁         | `/today`      | 主頁       | What needs the signed-in user today                  |
| 客戶         | `/clients`    | 客戶       | Client register and client workspaces                |
| 工作         | `/work-queue` | 工作       | Team work queue (subtitle names it 工作隊列)         |
| 管理         | `/admin`      | 管理       | Admin only; Staff and Managers see 文件 here instead |

The second group is headed 管理工具 for Admins and 更多工作 for everyone else. It lists
總覽, 周年申報, 公司註冊, 公司變更, 月表匯入, 文件, 付款, 客戶入口, WhatsApp 收件箱,
WhatsApp 追件, 試行控制中心, 系統運作 and 設定, filtered by role. The client portal
sidebar is 客戶 → 文件 · 客戶入口.

- **Page titles match the sidebar label** exactly, in the browser tab (`pageTitle()`) and
  the `<h1>`. `src/routes/-page-title.convention.test.ts` checks every sidebar item.
- **Eyebrows name the primary section** a screen sits under: 客戶 for client records,
  工作 for cases, documents, payments, WhatsApp and the other work tools, 管理 for
  admin-only configuration (設定, 試行控制中心). The client portal uses 客戶入口. The
  section pages themselves (主頁, 客戶, 工作, 管理) have no eyebrow, since it would repeat
  the title. `src/components/page-header.convention.test.ts` rejects any other eyebrow.
- **Back links say where they go** (返回主頁, 返回客戶, 返回工作, 返回文件…), derived from
  the `returnTo` path, not a fixed 「返回工作列表」.

- Dates use `formatDate` / `formatDueDate` from `src/lib/format-date.ts`.

## Glossary

| English                          | 繁中                       |
| -------------------------------- | -------------------------- |
| Dashboard                        | 總覽                       |
| Annual return (case)             | 周年申報（案件）           |
| Case                             | 案件                       |
| Filing / file (verb)             | 遞交                       |
| Filed                            | 已遞交                     |
| Ready to file                    | 可遞交                     |
| Due date / due                   | 到期日 / 到期              |
| Overdue                          | 已逾期                     |
| Due soon                         | 即將到期                   |
| Blocked / blocker                | 受阻 / 阻礙事項            |
| Packet (filing packet)           | 交件套件                   |
| Readiness                        | 完成度                     |
| Owner                            | 負責同事                   |
| Reviewer / review                | 覆核人 / 覆核              |
| Verify / check                   | 核對                       |
| Accept / accepted                | 接納 / 已接納              |
| Reject / rejected                | 退回 / 已退回              |
| Follow-up                        | 跟進                       |
| Next action                      | 下一步                     |
| Payment / payment proof          | 付款 / 付款證明            |
| Paid / pending / overdue (pay)   | 已付款 / 待付款 / 逾期未付 |
| Client / contact                 | 客戶 / 聯絡人              |
| Director / shareholder           | 董事 / 股東                |
| Company secretary                | 公司秘書                   |
| Significant controllers register | 重要控制人登記冊           |
| Companies Registry               | 公司註冊處                 |
| Incorporation                    | 公司註冊                   |
| Corporate change                 | 公司變更                   |
| Work queue / work item           | 工作隊列 / 工作項目        |
| Assign / unassigned              | 分配 / 未分配              |
| At risk / breached (SLA)         | 有風險 / 已逾時            |
| Escalate / acknowledge           | 升級處理 / 確認知悉        |
| Priority                         | 優先次序                   |
| Status                           | 狀態                       |
| Template                         | 模板                       |
| Settings                         | 設定                       |
| Search / filter / all            | 搜尋 / 篩選 / 全部         |
| Open (a record)                  | 開啟                       |
| Save / cancel / confirm          | 儲存 / 取消 / 確認         |
| Upload / download / preview      | 上載 / 下載 / 預覽         |
| Loading…                         | 載入中…                    |
| Sign in / sign out               | 登入 / 登出                |
| Read-only demo                   | 唯讀示範                   |
| Team / staff                     | 團隊 / 同事                |
| Activate / deactivate            | 啟用 / 停用                |
| Timeline / events                | 時間線 / 事件              |
| Unavailable                      | 無法使用 / 無法載入        |
