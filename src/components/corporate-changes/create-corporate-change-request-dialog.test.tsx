// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateCorporateChangeRequestDialog } from "./create-corporate-change-request-dialog";

const serverFns = vi.hoisted(() => ({
  createCorporateChangeRequest: vi.fn(),
}));

const clientServerFns = vi.hoisted(() => ({
  getClient: vi.fn(),
}));

vi.mock("@/features/corporate-changes/server-fns", () => ({
  createCorporateChangeRequest: serverFns.createCorporateChangeRequest,
}));

vi.mock("@/features/clients/server-fns", () => ({
  getClient: clientServerFns.getClient,
}));

const companies = [{ id: "f7337fb9-0166-4166-8166-000000000001", companyName: "Test Co Ltd" }];

describe("CreateCorporateChangeRequestDialog", () => {
  beforeEach(() => {
    serverFns.createCorporateChangeRequest.mockReset();
    clientServerFns.getClient.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("submits an address_change request with the entered fields", async () => {
    serverFns.createCorporateChangeRequest.mockResolvedValue({ id: "new-request-id" });
    const onCreated = vi.fn();

    render(
      <CreateCorporateChangeRequestDialog
        open
        onOpenChange={() => {}}
        companies={companies}
        isLoading={false}
        hasError={false}
        onCreated={onCreated}
      />,
    );

    fireEvent.change(screen.getByLabelText("公司"), {
      target: { value: "f7337fb9-0166-4166-8166-000000000001" },
    });
    fireEvent.change(screen.getByLabelText("變更類別"), {
      target: { value: "address_change" },
    });
    fireEvent.change(screen.getByLabelText("報價（HKD）"), { target: { value: "2800" } });
    fireEvent.change(screen.getByLabelText("新註冊辦事處地址"), {
      target: { value: "88 New Road, Hong Kong" },
    });
    fireEvent.click(screen.getByRole("button", { name: "建立申請" }));

    await waitFor(() => {
      expect(serverFns.createCorporateChangeRequest).toHaveBeenCalledWith({
        data: expect.objectContaining({
          changeType: "address_change",
          companyId: "f7337fb9-0166-4166-8166-000000000001",
          quotedFee: 2800,
          newRegisteredOffice: "88 New Road, Hong Kong",
        }),
      });
    });
    expect(onCreated).toHaveBeenCalledWith("new-request-id");
  });
});

describe("CreateCorporateChangeRequestDialog — share_transfer and officer_change", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    serverFns.createCorporateChangeRequest.mockReset();
    clientServerFns.getClient.mockReset();
    clientServerFns.getClient.mockResolvedValue({
      id: "f7337fb9-0166-4166-8166-000000000001",
      officers: [
        {
          id: "f7337fb9-0166-4166-8166-000000000005",
          name: "Existing Director",
          officerType: "director",
          cessationDate: null,
        },
      ],
      shareholdings: [
        {
          id: "f7337fb9-0166-4166-8166-000000000002",
          shareholderName: "Existing Holder",
          numberOfShares: 1000,
          cessationDate: null,
        },
      ],
    });
  });

  it("submits a share_transfer to an existing shareholding, picked from the company's real register", async () => {
    serverFns.createCorporateChangeRequest.mockResolvedValue({ id: "new-request-id" });
    const onCreated = vi.fn();

    render(
      <CreateCorporateChangeRequestDialog
        open
        onOpenChange={() => {}}
        companies={companies}
        isLoading={false}
        hasError={false}
        onCreated={onCreated}
      />,
    );

    fireEvent.change(screen.getByLabelText("公司"), {
      target: { value: "f7337fb9-0166-4166-8166-000000000001" },
    });
    fireEvent.change(screen.getByLabelText("變更類別"), {
      target: { value: "share_transfer" },
    });

    await waitFor(() => {
      expect(clientServerFns.getClient).toHaveBeenCalledWith({
        data: { id: "f7337fb9-0166-4166-8166-000000000001" },
      });
    });
    await screen.findByRole("option", { name: /existing holder/i, hidden: true });

    fireEvent.change(screen.getByLabelText("報價（HKD）"), { target: { value: "2500" } });
    fireEvent.change(screen.getByLabelText("轉讓人股權"), {
      target: { value: "f7337fb9-0166-4166-8166-000000000002" },
    });
    fireEvent.click(screen.getByLabelText("新股東"));
    fireEvent.change(screen.getByLabelText("新股東名稱"), {
      target: { value: "New Holder" },
    });
    fireEvent.change(screen.getByLabelText("轉讓股數"), { target: { value: "400" } });
    fireEvent.change(screen.getByLabelText("代價（HKD）"), { target: { value: "400000" } });
    fireEvent.change(screen.getByLabelText("印花稅（HKD）"), { target: { value: "800" } });
    fireEvent.click(screen.getByRole("button", { name: "建立申請" }));

    await waitFor(() => {
      expect(serverFns.createCorporateChangeRequest).toHaveBeenCalledWith({
        data: expect.objectContaining({
          changeType: "share_transfer",
          transferorShareholdingId: "f7337fb9-0166-4166-8166-000000000002",
          transfereeShareholdingId: null,
          transfereeNewShareholderName: "New Holder",
          sharesTransferred: 400,
          consideration: 400000,
          stampDutyAmount: 800,
        }),
      });
    });
    expect(onCreated).toHaveBeenCalledWith("new-request-id");
  });

  it("submits an officer_change resign request against a real officer from the register", async () => {
    serverFns.createCorporateChangeRequest.mockResolvedValue({ id: "new-request-id" });
    const onCreated = vi.fn();

    render(
      <CreateCorporateChangeRequestDialog
        open
        onOpenChange={() => {}}
        companies={companies}
        isLoading={false}
        hasError={false}
        onCreated={onCreated}
      />,
    );

    fireEvent.change(screen.getByLabelText("公司"), {
      target: { value: "f7337fb9-0166-4166-8166-000000000001" },
    });
    fireEvent.change(screen.getByLabelText("變更類別"), {
      target: { value: "officer_change" },
    });

    await waitFor(() => {
      expect(clientServerFns.getClient).toHaveBeenCalledWith({
        data: { id: "f7337fb9-0166-4166-8166-000000000001" },
      });
    });

    fireEvent.change(screen.getByLabelText("報價（HKD）"), { target: { value: "1200" } });
    fireEvent.change(screen.getByLabelText("高級人員變更事項"), { target: { value: "resign" } });
    await screen.findByRole("option", { name: /existing director/i, hidden: true });
    fireEvent.change(screen.getByLabelText("高級人員"), {
      target: { value: "f7337fb9-0166-4166-8166-000000000005" },
    });
    fireEvent.change(screen.getByLabelText("生效日期"), {
      target: { value: "2026-09-01" },
    });
    fireEvent.click(screen.getByRole("button", { name: "建立申請" }));

    await waitFor(() => {
      expect(serverFns.createCorporateChangeRequest).toHaveBeenCalledWith({
        data: expect.objectContaining({
          changeType: "officer_change",
          officerAction: "resign",
          officerId: "f7337fb9-0166-4166-8166-000000000005",
          effectiveDate: "2026-09-01",
        }),
      });
    });
    expect(onCreated).toHaveBeenCalledWith("new-request-id");
  });

  it("M12: shows an invalid HKID at its field and sends the normalised number once corrected", async () => {
    serverFns.createCorporateChangeRequest.mockResolvedValue({ id: "new-request-id" });
    render(
      <CreateCorporateChangeRequestDialog
        open
        onOpenChange={() => {}}
        companies={companies}
        isLoading={false}
        hasError={false}
        onCreated={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("公司"), {
      target: { value: "f7337fb9-0166-4166-8166-000000000001" },
    });
    fireEvent.change(screen.getByLabelText("變更類別"), { target: { value: "officer_change" } });
    await waitFor(() => expect(clientServerFns.getClient).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText("報價（HKD）"), { target: { value: "1200" } });
    fireEvent.change(screen.getByLabelText("新高級人員姓名"), {
      target: { value: "Chan Tai Man" },
    });
    fireEvent.change(screen.getByLabelText("身份證明類別"), { target: { value: "hkid" } });
    fireEvent.change(screen.getByLabelText("身份證明號碼"), { target: { value: "A123456(4)" } });
    fireEvent.change(screen.getByLabelText("生效日期"), { target: { value: "2026-09-01" } });
    fireEvent.click(screen.getByRole("button", { name: "建立申請" }));
    expect(await screen.findByText(/香港身份證號碼無效/)).toBeTruthy();
    expect(serverFns.createCorporateChangeRequest).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("身份證明號碼"), { target: { value: "a123456(3)" } });
    fireEvent.click(screen.getByRole("button", { name: "建立申請" }));
    await waitFor(() =>
      expect(serverFns.createCorporateChangeRequest).toHaveBeenCalledWith({
        data: expect.objectContaining({
          officerAction: "appoint",
          newOfficerIdentificationType: "hkid",
          newOfficerIdentificationNumber: "A1234563",
        }),
      }),
    );
  });

  it("clears the previously selected transferor shareholding when the company is switched", async () => {
    const onCreated = vi.fn();
    const twoCompanies = [
      { id: "f7337fb9-0166-4166-8166-000000000001", companyName: "Test Co Ltd" },
      { id: "f7337fb9-0166-4166-8166-000000000004", companyName: "Second Co Ltd" },
    ];

    render(
      <CreateCorporateChangeRequestDialog
        open
        onOpenChange={() => {}}
        companies={twoCompanies}
        isLoading={false}
        hasError={false}
        onCreated={onCreated}
      />,
    );

    fireEvent.change(screen.getByLabelText("公司"), {
      target: { value: "f7337fb9-0166-4166-8166-000000000001" },
    });
    fireEvent.change(screen.getByLabelText("變更類別"), {
      target: { value: "share_transfer" },
    });

    await waitFor(() => {
      expect(clientServerFns.getClient).toHaveBeenCalledWith({
        data: { id: "f7337fb9-0166-4166-8166-000000000001" },
      });
    });
    await screen.findByRole("option", { name: /existing holder/i, hidden: true });

    fireEvent.change(screen.getByLabelText("報價（HKD）"), { target: { value: "2500" } });
    fireEvent.change(screen.getByLabelText("轉讓人股權"), {
      target: { value: "f7337fb9-0166-4166-8166-000000000002" },
    });
    fireEvent.change(screen.getByLabelText("新股東名稱"), {
      target: { value: "New Holder" },
    });
    fireEvent.change(screen.getByLabelText("轉讓股數"), { target: { value: "400" } });
    fireEvent.change(screen.getByLabelText("代價（HKD）"), { target: { value: "400000" } });
    fireEvent.change(screen.getByLabelText("印花稅（HKD）"), { target: { value: "800" } });

    expect((screen.getByRole("button", { name: "建立申請" }) as HTMLButtonElement).disabled).toBe(
      false,
    );

    // Switching companies must clear the shareholding selected against the previous company's
    // register — otherwise the form could submit companyId: f7337fb9-0166-4166-8166-000000000004 paired with a
    // shareholding id that actually belongs to f7337fb9-0166-4166-8166-000000000001.
    fireEvent.change(screen.getByLabelText("公司"), {
      target: { value: "f7337fb9-0166-4166-8166-000000000004" },
    });

    await waitFor(() => {
      expect((screen.getByLabelText("轉讓人股權") as HTMLSelectElement).value).toBe("");
    });
    expect((screen.getByRole("button", { name: "建立申請" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(serverFns.createCorporateChangeRequest).not.toHaveBeenCalled();
  });

  it("keeps Create request disabled for an officer_change detail_change with no updated name entered", async () => {
    const onCreated = vi.fn();

    render(
      <CreateCorporateChangeRequestDialog
        open
        onOpenChange={() => {}}
        companies={companies}
        isLoading={false}
        hasError={false}
        onCreated={onCreated}
      />,
    );

    fireEvent.change(screen.getByLabelText("公司"), {
      target: { value: "f7337fb9-0166-4166-8166-000000000001" },
    });
    fireEvent.change(screen.getByLabelText("變更類別"), {
      target: { value: "officer_change" },
    });

    await waitFor(() => {
      expect(clientServerFns.getClient).toHaveBeenCalledWith({
        data: { id: "f7337fb9-0166-4166-8166-000000000001" },
      });
    });

    fireEvent.change(screen.getByLabelText("報價（HKD）"), { target: { value: "1200" } });
    fireEvent.change(screen.getByLabelText("高級人員變更事項"), {
      target: { value: "detail_change" },
    });
    await screen.findByRole("option", { name: /existing director/i, hidden: true });
    fireEvent.change(screen.getByLabelText("高級人員"), {
      target: { value: "f7337fb9-0166-4166-8166-000000000005" },
    });
    fireEvent.change(screen.getByLabelText("生效日期"), {
      target: { value: "2026-09-01" },
    });

    // An officer is selected and the effective date is filled, but the "Updated name" field
    // (required by the JSX for both appoint and detail_change) is still empty.
    expect((screen.getByRole("button", { name: "建立申請" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(serverFns.createCorporateChangeRequest).not.toHaveBeenCalled();
  });
});
