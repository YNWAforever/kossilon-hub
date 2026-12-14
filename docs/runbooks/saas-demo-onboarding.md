# Guided demo, firm onboarding and software plans

From the fixture sign-in page, choose **開始互動產品示範**. The guided route is `/demo?experience=guided`. The existing `/demo` redirect and demo identity picker still work. A standard deployment shows the existing demo information page even when the query parameter is present.

## E1 · See a workday

The sample portfolio has 100 fictional companies, dates relative to the Hong Kong business day, and all reminders paused. The staff role sees its assigned work, the manager sees Team A, and the administrator sees the whole sample portfolio.

1. Search or page through **今日工作**, open a filing or filter to exceptions. Review the outstanding evidence and the paused reminder state.
2. As manager, assign the example follow-up. Change to the staff role and acknowledge it. The handover uses the existing internal follow-up rules in browser memory only.
3. As manager or administrator, open **管理報表**. The six report types use the existing preview and Excel/PDF writers with sample rows and amounts.

The reset button and a full page reload both discard all walkthrough progress. The pilot link navigates to the existing application form. The demo itself never submits a pilot request.

## E2 · Rehearse setup

Review the sample firm and its role assignments. Map three columns in the included portfolio sample. The first sample includes an existing registration, a repeated registration, a missing name and an invalid date. Switch to the corrected sample to continue. Confirm that reminders stay paused, then finish the readiness checklist.

The wizard uses bundled sample rows. It accepts no file uploads, credentials, emails or contact details. Completion creates no workspace and imports no records. Any actual firm provisioning, real import or connection to a provider requires a separate release decision.

## E3 · Compare software plans

In the guided tour, switch the example role to **管理員** and open **方案與用量**. The staff and manager roles cannot open the firm-wide usage view. Starter, Professional and Business are illustrative bands of 100, 500 and 1,500 active companies. There are no prices, charges, plan changes or access restrictions.

Choose a scenario to compare 82, 100 or 108 active companies with any band. The 82-company scenario includes 18 archived companies. The 108-company scenario adds eight companies to the base portfolio. Multiple filings or renewals for a company count once. Archived companies and the three companies in the corrected import preview are excluded. The scenarios leave Today, handover and onboarding records untouched.

## Automated checks

Run from the repository root.

```powershell
node e2e/today-trial/build.mjs --saas-demo
node e2e/saas-demo/check.mjs
```

The standalone test build rejects server dependencies and prohibits network connections and form actions. The browser check exercises both responsive layouts, role boundaries, handover, twelve report files per viewport, import errors, reset and reload. The CI matrix runs this check in both Node jobs. To smoke-test the local Node server build, run `node e2e/saas-demo/check-route.mjs` for the standard build and add `--fixture` for the separately built fixture variant.

The E3 browser checks cover all three Starter usage states, comparison against the other plans, the admin-only navigation, role and session reset, and continued access to the fictional filing workflow above the example limit.

On 14 December 2026, both local route builds, the two offline browser sizes and all 43 focused checks passed. The broader Node 24 unit run passed 3,408 tests and reported two failures. The Today cursor test passed on retry. The incorporation back/forward failure also occurred on the unchanged base and was left outside the scope of E1 and E2.
