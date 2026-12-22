// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ControllerFormDialog } from "./controller-form-dialog";
import { InspectionRequestFormDialog } from "./inspection-request-form-dialog";
import { OfficerFormDialog } from "./officer-form-dialog";
import { ResolveInspectionRequestDialog } from "./resolve-inspection-request-dialog";
import { ShareholdingFormDialog } from "./shareholding-form-dialog";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/features/clients/server-fns", () => ({
  appointClientOfficer: vi.fn().mockResolvedValue({}),
  recordClientShareholding: vi.fn().mockResolvedValue({}),
  recordClientController: vi.fn().mockResolvedValue({}),
  updateClientControllerParticulars: vi.fn().mockResolvedValue({}),
  recordClientInspectionRequest: vi.fn().mockResolvedValue({}),
  resolveClientInspectionRequest: vi.fn().mockResolvedValue({}),
}));

beforeEach(() => vi.mocked(toast.success).mockReset());
afterEach(cleanup);

const props = { open: true, onOpenChange: () => {}, companyId: "company-1", onSaved: () => {} };
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

// Contacts and subscriptions said they had saved; these five just closed.
it.each([
  [
    "委任高級人員",
    <OfficerFormDialog {...props} />,
    () => type("姓名", "Jane"),
    "已委任高級人員。",
  ],
  [
    "記錄股權",
    <ShareholdingFormDialog {...props} />,
    () => {
      type("股東名稱", "Jane");
      type("股數", "10");
    },
    "已記錄股權。",
  ],
  [
    "記錄重要控制人",
    <ControllerFormDialog {...props} />,
    () => {
      type("重要控制人名稱", "Jane");
      fireEvent.click(screen.getByLabelText("持有超過 25% 股份"));
    },
    "已記錄重要控制人。",
  ],
  [
    "記錄查閱要求",
    <InspectionRequestFormDialog {...props} />,
    () => {
      type("要求人名稱", "Wong");
      type("要求人身分／機構", "Companies Registry");
    },
    "已記錄查閱要求。",
  ],
  [
    "完成處理",
    <ResolveInspectionRequestDialog {...props} inspectionRequestId="request-1" />,
    () => type("處理備註", "Done"),
    "已處理查閱要求。",
  ],
])("%s confirms the save", async (button, dialog, fill, message) => {
  render(dialog);
  fill();
  fireEvent.click(screen.getByRole("button", { name: button }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith(message));
});
