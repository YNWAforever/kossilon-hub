import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import postgres from "postgres";

test("a pilot enquiry reaches the review queue once, without granting access", async ({ page }) => {
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, "requires the CI database (DATABASE_URL)");
  const email = `pilot-${randomUUID()}@example.test`;
  const sql = postgres(databaseUrl!, {
    ssl: process.env.DATABASE_SSL === "disable" ? false : "require",
    max: 1,
    connect_timeout: 15,
  });
  const rows = () => sql`
    select id, status, message, reviewed_at from request_access_requests where email = ${email}
  `;
  const submit = async (goal: string) => {
    await page.goto("/en/request-access?intent=pilot", { waitUntil: "networkidle" });
    await page.getByLabel("Name", { exact: true }).fill("Pilot Tester");
    await page.getByLabel("Work email").fill(email);
    await page.getByLabel("Firm", { exact: true }).fill("Sample Pilot Ltd");
    await page.getByRole("combobox").selectOption(goal);
    await page.getByLabel("Anything else? (optional)").fill("Test handover");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Send request" }).click();
  };
  try {
    expect(await rows()).toHaveLength(0);
    await submit("documents");
    const confirmation = page.getByRole("status");
    await expect(confirmation).toContainText("separate invitation");
    const firstConfirmation = await confirmation.innerText();
    const pending = await rows();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      status: "pending",
      message: "試行查詢 · 文件追收\nTest handover",
      reviewed_at: null,
    });
    await submit("review");
    // The page is public, so a repeat must read exactly like the first request.
    await expect(confirmation).toContainText("separate invitation");
    expect(await confirmation.innerText()).toBe(firstConfirmation);
    expect(await rows()).toEqual(pending);
  } finally {
    await sql`delete from request_access_requests where email = ${email} and firm = 'Sample Pilot Ltd'`;
    await sql.end({ timeout: 5 });
  }
});

/**
 * End-to-end proof for the applied request-access migration:
 * fill the real public form -> server function -> Postgres row -> cleanup.
 *
 * Runs only when DATABASE_URL is present (CI applies migrations first). The
 * local demo page is public, but the server function writes to the real database.
 */
test("persists a public request and can be reviewed", async ({ page }, info) => {
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, "requires the CI database (DATABASE_URL)");
  const email = `e2e-request-${info.project.name}-${Date.now()}@example.test`;
  const ssl = process.env.DATABASE_SSL === "disable" ? false : "require";
  const sql = postgres(databaseUrl!, { ssl, max: 1, connect_timeout: 15 });

  page.on("response", (response) => {
    if (response.url().includes("/_serverFn") && response.status() >= 400)
      console.log("server-fn response", response.status(), response.url());
  });
  page.on("console", (message) => {
    if (message.type() === "error") console.log("browser console error", message.text());
  });

  try {
    await page.goto("/request-access", { waitUntil: "networkidle" });
    // The form is server-rendered; give React time to attach the submit handler
    // before typing (a native submit would reload the page and lose the success state).
    await page.waitForTimeout(1000);
    await page.locator("#request-access-name").fill("E2E Request");
    await page.locator("#request-access-email").fill(email);
    await page.locator("#request-access-firm").fill("E2E Firm Limited");
    await page.locator("#request-access-team").fill("E2E Team");
    await page.locator("#request-access-message").fill("Created by the browser persistence test.");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "送出申請" }).click();

    await expect(page.getByText("已收到申請")).toBeVisible();
    const firstConfirmation = await page.getByRole("status").innerText();

    const rows = await sql<
      { name: string; email: string; firm: string; team: string | null; status: string }[]
    >`select name, email, firm, team, status from request_access_requests where email = ${email}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "E2E Request",
      email,
      firm: "E2E Firm Limited",
      team: "E2E Team",
      status: "pending",
    });

    // A second submission for the same pending address is a duplicate, not a
    // second row. The public page must not say so: it reads the same both times.
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(500);
    await page.locator("#request-access-name").fill("E2E Request Duplicate");
    await page.locator("#request-access-email").fill(email);
    await page.locator("#request-access-firm").fill("E2E Firm Limited");
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "送出申請" }).click();
    await expect(page.getByText("已收到申請")).toBeVisible();
    expect(await page.getByRole("status").innerText()).toBe(firstConfirmation);
    const [count] = await sql<{ n: number }[]>`
      select count(*)::int n from request_access_requests where email = ${email}
    `;
    expect(count.n).toBe(1);
  } finally {
    await sql`delete from request_access_requests where email = ${email}`;
    await sql.end({ timeout: 5 });
  }
});

/**
 * Keyboard-only proof for the same public form: focus moves to the consent box,
 * Space checks it, focus moves to submit, Enter submits. No pointer input is used
 * after the initial navigation.
 */
test("is operable with the keyboard only", async ({ page }, info) => {
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, "requires the CI database (DATABASE_URL)");
  const email = `e2e-keyboard-${info.project.name}-${Date.now()}@example.test`;
  const ssl = process.env.DATABASE_SSL === "disable" ? false : "require";
  const sql = postgres(databaseUrl!, { ssl, max: 1, connect_timeout: 15 });

  try {
    await page.goto("/request-access", { waitUntil: "networkidle" });
    await page.waitForTimeout(1000);
    await page.locator("#request-access-name").fill("Keyboard Request");
    await page.locator("#request-access-email").fill(email);
    await page.locator("#request-access-firm").fill("Keyboard Firm Limited");

    const consent = page.getByRole("checkbox");
    await consent.focus();
    await page.keyboard.press("Space");
    await expect(consent).toBeChecked();

    const submit = page.locator('button[type="submit"]');
    await submit.focus();
    await page.keyboard.press("Enter");

    await expect(page.getByRole("status")).toContainText("\u5df2\u6536\u5230\u7533\u8acb");
    const rows = await sql<{ name: string; email: string }[]>`
      select name, email from request_access_requests where email = ${email}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "Keyboard Request", email });
  } finally {
    await sql`delete from request_access_requests where email = ${email}`;
    await sql.end({ timeout: 5 });
  }
});
