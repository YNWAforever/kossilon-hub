import { COMPANY_STATUS_LABELS, PAYMENT_STATUS_LABELS } from "@/features/clients/labels";
import {
  CORPORATE_CHANGE_STATUS_LABELS,
  CORPORATE_CHANGE_TYPE_LABELS,
} from "@/features/corporate-changes/labels";
import {
  buildCorporateChangeGuidance,
  primaryCorporateChangeValue,
} from "@/features/corporate-changes/presentation";
import { INCORPORATION_STATUS_LABELS } from "@/features/incorporation/labels";
import { buildIncorporationGuidance } from "@/features/incorporation/presentation";
import type { IncorporationCase } from "@/features/incorporation/types";
import {
  buildDocumentSearchHref,
  buildQuickSearchHref,
} from "@/features/quick-search/search-links";
import type { QuickSearchRecentEntry } from "@/features/quick-search/recents";
import {
  QUICK_SEARCH_RECORD_KINDS,
  quickSearchMatches,
  quickSearchTokens,
  type QuickSearchContext,
  type QuickSearchRecordKind,
  type QuickSearchResult,
} from "@/features/quick-search/types";
import { labelValue } from "@/lib/format-label";

import {
  DEMO_ANNUAL_STATUS_LABELS,
  demoAnnualReturnCaseView,
  demoClient,
  demoClients,
  demoCorporateChange,
  demoCorporateChanges,
  demoDocumentSearchEntries,
  demoIncorporationCase,
  demoIncorporationCases,
  type DemoAnnualReturnCaseView,
  type DemoClientRecord,
  type DemoCorporateChange,
  type DemoDocumentSearchEntry,
} from "./local-workspace";

export type DemoQuickSearchGroups = Record<QuickSearchRecordKind, QuickSearchResult[]>;

const GROUP_LIMIT = 6;

function emptyGroups(): DemoQuickSearchGroups {
  return {
    company: [],
    "annual-return": [],
    incorporation: [],
    "corporate-change": [],
    document: [],
  };
}

function clientPaymentStep(client: DemoClientRecord) {
  if (
    client.paymentStatus &&
    ["Overdue", "Payment pending", "Not invoiced"].includes(client.paymentStatus)
  ) {
    return `付款待跟進：${PAYMENT_STATUS_LABELS[client.paymentStatus]}`;
  }
  return "查看公司檔案及最新工作";
}

function demoCompanyResult(
  client: DemoClientRecord,
  annual: DemoAnnualReturnCaseView | undefined,
  context: QuickSearchContext,
): QuickSearchResult {
  return {
    key: `company:${client.id}`,
    kind: "company",
    id: client.id,
    title: client.companyName,
    subtitle: `CR ${client.crNumber} · BR ${client.brNumber}`,
    status: COMPANY_STATUS_LABELS[client.status],
    ownerName: client.ownerName,
    dueDate: client.dueDate,
    nextStep: annual?.nextAction ?? clientPaymentStep(client),
    href: buildQuickSearchHref("company", client.id, context),
  };
}

function demoAnnualResult(
  client: DemoClientRecord,
  annual: DemoAnnualReturnCaseView,
  context: QuickSearchContext,
): QuickSearchResult {
  const year = annual.dueDate.slice(0, 4);
  return {
    key: `annual-return:${annual.id}`,
    kind: "annual-return",
    id: annual.id,
    title: annual.companyName,
    subtitle: /^\d{4}$/.test(year) ? `${year} 周年申報` : "周年申報",
    status: DEMO_ANNUAL_STATUS_LABELS[annual.status],
    ownerName: client.ownerName,
    dueDate: annual.dueDate,
    nextStep: annual.nextAction,
    href: buildQuickSearchHref("annual-return", annual.id, context),
  };
}

function demoIncorporationResult(
  caseItem: IncorporationCase,
  context: QuickSearchContext,
): QuickSearchResult {
  return {
    key: `incorporation:${caseItem.id}`,
    kind: "incorporation",
    id: caseItem.id,
    title: caseItem.proposedCompanyNameEn,
    subtitle: caseItem.proposedCompanyNameZh ?? "公司註冊",
    status: INCORPORATION_STATUS_LABELS[caseItem.status],
    ownerName: caseItem.ownerName,
    dueDate: caseItem.targetCompletionDate,
    nextStep: buildIncorporationGuidance(caseItem).title,
    href: buildQuickSearchHref("incorporation", caseItem.id, context),
  };
}

function demoCorporateChangeResult(
  change: DemoCorporateChange,
  context: QuickSearchContext,
): QuickSearchResult {
  return {
    key: `corporate-change:${change.id}`,
    kind: "corporate-change",
    id: change.id,
    title: change.companyName,
    subtitle: CORPORATE_CHANGE_TYPE_LABELS[change.changeType],
    status: CORPORATE_CHANGE_STATUS_LABELS[change.status],
    ownerName: change.ownerName,
    dueDate: change.dueDate,
    nextStep: buildCorporateChangeGuidance(change).title,
    href: buildQuickSearchHref("corporate-change", change.id, context),
  };
}

function demoDocumentResult(
  entry: DemoDocumentSearchEntry,
  _context: QuickSearchContext,
): QuickSearchResult {
  return {
    key: `document:${entry.id}`,
    kind: "document",
    id: entry.id,
    title: entry.filename,
    subtitle: `${entry.companyName} · ${entry.title}`,
    status: labelValue(entry.status),
    ownerName: null,
    dueDate: null,
    nextStep: "開啟文件夾核對檔案",
    href: buildDocumentSearchHref({ caseId: entry.caseId, fileName: entry.filename }),
  };
}

export function searchDemoRecords(
  query: string,
  context: QuickSearchContext,
): DemoQuickSearchGroups {
  const tokens = quickSearchTokens(query);
  const groups = emptyGroups();
  if (tokens.length === 0) return groups;

  for (const client of demoClients()) {
    const annual = demoAnnualReturnCaseView(client.caseId);
    const blockers = annual?.blockers.map((blocker) => blocker.label).join(" ") ?? "";
    const annualText = annual
      ? `${annual.nextAction} ${DEMO_ANNUAL_STATUS_LABELS[annual.status]} ${blockers}`
      : "";
    const companyText = [
      client.companyName,
      client.crNumber,
      client.brNumber,
      client.contactName,
      client.phone,
      client.ownerName,
      client.teamName,
      COMPANY_STATUS_LABELS[client.status],
      PAYMENT_STATUS_LABELS[client.paymentStatus],
      annualText,
    ].join(" ");
    if (quickSearchMatches(companyText, tokens)) {
      groups.company.push(demoCompanyResult(client, annual, context));
    }
    if (!annual) continue;
    const annualHaystack = [
      client.companyName,
      client.contactName,
      client.ownerName,
      annual.dueDate,
      DEMO_ANNUAL_STATUS_LABELS[annual.status],
      annual.nextAction,
      blockers,
      "周年申報",
    ].join(" ");
    if (quickSearchMatches(annualHaystack, tokens)) {
      groups["annual-return"].push(demoAnnualResult(client, annual, context));
    }
  }

  for (const caseItem of demoIncorporationCases()) {
    const nextStep = buildIncorporationGuidance(caseItem).title;
    const haystack = [
      caseItem.proposedCompanyNameEn,
      caseItem.proposedCompanyNameZh ?? "",
      caseItem.ownerName,
      caseItem.teamName,
      caseItem.businessNature,
      caseItem.proposedRegisteredOffice,
      INCORPORATION_STATUS_LABELS[caseItem.status],
      nextStep,
      "公司註冊",
    ].join(" ");
    if (quickSearchMatches(haystack, tokens)) {
      groups.incorporation.push(demoIncorporationResult(caseItem, context));
    }
  }

  for (const change of demoCorporateChanges()) {
    const haystack = [
      change.companyName,
      change.ownerName,
      change.dueDate,
      CORPORATE_CHANGE_TYPE_LABELS[change.changeType],
      CORPORATE_CHANGE_STATUS_LABELS[change.status],
      primaryCorporateChangeValue(change) ?? "",
      buildCorporateChangeGuidance(change).title,
      "公司變更",
    ].join(" ");
    if (quickSearchMatches(haystack, tokens)) {
      groups["corporate-change"].push(demoCorporateChangeResult(change, context));
    }
  }

  for (const entry of demoDocumentSearchEntries()) {
    const haystack = [
      entry.companyName,
      entry.title,
      entry.filename,
      labelValue(entry.category),
      labelValue(entry.status),
      entry.actor,
      "文件",
    ].join(" ");
    if (quickSearchMatches(haystack, tokens)) {
      groups.document.push(demoDocumentResult(entry, context));
    }
  }

  for (const kind of QUICK_SEARCH_RECORD_KINDS) {
    groups[kind] = groups[kind]
      .sort((left, right) => left.title.localeCompare(right.title, "zh-HK"))
      .slice(0, GROUP_LIMIT);
  }
  return groups;
}

export function resolveDemoQuickSearchRecent(
  entry: QuickSearchRecentEntry,
  context: QuickSearchContext,
): QuickSearchResult | null {
  switch (entry.kind) {
    case "company": {
      const client = demoClient(entry.id);
      if (!client) return null;
      return demoCompanyResult(client, demoAnnualReturnCaseView(client.caseId), context);
    }
    case "annual-return": {
      const client = demoClients().find((candidate) => candidate.caseId === entry.id);
      if (!client) return null;
      const annual = demoAnnualReturnCaseView(entry.id);
      return annual ? demoAnnualResult(client, annual, context) : null;
    }
    case "incorporation": {
      const caseItem = demoIncorporationCase(entry.id);
      return caseItem ? demoIncorporationResult(caseItem, context) : null;
    }
    case "corporate-change": {
      const change = demoCorporateChange(entry.id);
      return change ? demoCorporateChangeResult(change, context) : null;
    }
    case "page":
      return null;
  }
}
