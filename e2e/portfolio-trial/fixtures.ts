// Only this in-memory stand-in is bundled into the offline exercise.
import {
  matchContacts,
  readContactRows,
  type ContactSource,
  type ContactCompany,
} from "@/features/portfolio/contact-import";

export const example = [
  "CR\tName\tRole\tEmail",
  "0012345\t陳欣\t董事\tyan@example.test",
  "F0123456\t王敏\t公司秘書\tman@example.test",
  "F0123456\t葉明\t董事\tming@example.test",
  "0012399\t鄭怡\t經理\tyi@example.test",
  "0012347\t劉晴\t董事\tmissing-email",
].join("\n");
export const portfolio: ContactCompany[] = [
  "海嶺貿易有限公司",
  "青灣設計有限公司",
  "山庭發展有限公司",
].map((name, i) => ({
  name,
  id: String(i + 1),
  cr: ["0012345", "F0123456", "0012347"][i],
  contacts: [],
  available: true,
  revision: "0",
}));
export async function previewPortfolioContacts({ data }: { data: { source: ContactSource } }) {
  const items = matchContacts(await readContactRows(data.source), portfolio);
  return { items, token: JSON.stringify(items) };
}
export async function applyPortfolioContacts({
  data,
}: {
  data: { source: ContactSource; selected: number[]; token: string };
}) {
  const fresh = await previewPortfolioContacts({ data });
  if (fresh.token !== data.token) throw new Error("Stale");
  return fresh.items
    .filter((row) => row.status === "ready" && data.selected.includes(row.line))
    .map((row) => {
      const company = portfolio.find((c) => c.id === row.companyId)!;
      company.contacts.push({ id: company.id, email: row.email, primary: true });
      return { companyId: company.id, companyName: company.name };
    });
}
type CompanyInput = { data: { companyId: string } };
export function previewCompanyReminders({ data }: CompanyInput) {
  const c = portfolio.find((company) => company.id === data.companyId)!;
  return {
    companyId: c.id,
    companyName: c.name,
    recipient: c.contacts[0]?.email,
    active: !c.available,
    annual: 1,
    renewals: 1,
    reviewCount: 0,
    businessDate: "2026-12-13",
    blocked: null,
    token: c.revision,
  };
}
export function activateCompanyReminders({
  data,
}: CompanyInput & { data: { token: string; confirmed: boolean } }) {
  const company = portfolio.find((c) => c.id === data.companyId)!;
  if (!data.confirmed || !company.contacts.length || data.token !== company.revision)
    throw new Error("Changed");
  company.available = false;
  company.revision = String(Number(company.revision) + 1);
}
export function pauseCompanyReminders({ data }: CompanyInput) {
  const company = portfolio.find((c) => c.id === data.companyId)!;
  company.available = true;
  company.revision = String(Number(company.revision) + 1);
}
