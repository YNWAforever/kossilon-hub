# Interactive SaaS Demo and Guided Firm Onboarding Implementation Plan

**Goal** — Let a prospective firm experience a workday and rehearse onboarding without a real account or portfolio.

**Architecture** — Add a guided experience to the existing `/demo` route, gated by the fixture deployment. Keep scenarios in React memory and share the existing report and handover logic. The onboarding wizard only accepts bundled sample rows.

**Tech stack** — React, TanStack Start, Vitest, Playwright and the existing Excel and PDF writers.

## Scope and checks

- [x] E1. Generate 100 companies with Hong Kong dates and simulated role scope. Search and page through the portfolio, inspect filing evidence, hand off a filing and acknowledge it as the recipient. Show six reports for managers and administrators. Reset the demo without leaving the page.
- [x] E2. Walk through firm profile, role setup, import mapping, workflow settings and readiness. Show invalid, repeated and existing rows separately. Keep the completion step unavailable until the required checks pass. Offer corrected data for a second dry run.
- [x] Integration. Keep `/demo` and member logins compatible. Link the guided experience from the fixture picker and link to existing pilot intake without submitting anything.
- [x] Verification. Use automated fixture tests and headless Chrome on desktop and mobile. Check download contents, role and reset behavior, and network isolation. Validate the build and keep the work local.

No hosted resource provisioning, real uploads, production reads or writes, deployment, contact changes or communications. Reminders stay paused. Scanner and WhatsApp bindings stay untouched.
