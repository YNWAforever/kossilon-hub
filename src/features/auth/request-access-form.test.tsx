// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const submitRequestAccessRequest = vi.hoisted(() => vi.fn());

vi.mock("@/features/onboarding/server-fns", () => ({ submitRequestAccessRequest }));

import { RequestAccessForm } from "./request-access-form";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function fillRequiredFields() {
  fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "Amy Chan" } });
  fireEvent.change(screen.getByLabelText("工作電郵"), {
    target: { value: "amy@example.test" },
  });
  fireEvent.change(screen.getByLabelText("公司"), {
    target: { value: "Example Secretarial Ltd" },
  });
  fireEvent.click(screen.getByRole("checkbox"));
}

describe("RequestAccessForm", () => {
  it("passes the chosen pilot workflow and note to the existing review queue", async () => {
    submitRequestAccessRequest.mockResolvedValue({ ok: true });
    render(<RequestAccessForm locale="zh-HK" pilot />);
    fillRequiredFields();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "documents" } });
    fireEvent.change(screen.getByLabelText("其他補充（選填）"), {
      target: { value: "需要兩位同事覆核" },
    });
    fireEvent.click(screen.getByRole("button", { name: "送出申請" }));
    await screen.findByText("已收到申請");
    expect(submitRequestAccessRequest).toHaveBeenCalledWith({
      data: expect.objectContaining({
        message: "試行查詢 · 文件追收\n需要兩位同事覆核",
        consent: true,
      }),
    });
    expect(screen.getByRole("status").textContent).toContain("試行範圍");
  });

  it("labels a pilot without a selected goal, fits the note limit and keeps it on retry", async () => {
    submitRequestAccessRequest
      .mockResolvedValueOnce({ ok: false, code: "error" })
      .mockResolvedValueOnce({ ok: true });
    render(<RequestAccessForm locale="en" pilot />);
    for (const [label, value] of [
      ["Name", "Tester"],
      ["Work email", "pilot@example.test"],
      ["Firm", "Test firm"],
    ]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    const note = screen.getByLabelText("Anything else? (optional)") as HTMLTextAreaElement;
    const message = "a".repeat(note.maxLength);
    fireEvent.change(note, { target: { value: message } });
    fireEvent.click(screen.getByRole("checkbox"));
    const send = screen.getByRole("button", { name: "Send request" });
    fireEvent.click(send);
    await screen.findByRole("alert");
    expect(note.value).toBe(message);
    fireEvent.click(send);
    expect((await screen.findByRole("status")).textContent).toContain("separate invitation");
    const savedNote = submitRequestAccessRequest.mock.calls[1][0].data.message;
    expect(savedNote).toBe("試行查詢\n" + message);
    expect(savedNote.length).toBeLessThanOrEqual(2000);
  });

  it("submits the normalized request and confirms", async () => {
    submitRequestAccessRequest.mockResolvedValue({ ok: true });
    render(<RequestAccessForm locale="zh-HK" />);

    fillRequiredFields();
    fireEvent.click(screen.getByRole("button", { name: "送出申請" }));

    await screen.findByText("已收到申請");
    expect(submitRequestAccessRequest).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: "Amy Chan",
        message: "",
        email: "amy@example.test",
        firm: "Example Secretarial Ltd",
        consent: true,
        website: "",
      }),
    });
  });

  // A build still answering with `duplicate` must not make the page say so: the
  // confirmation is public and would reveal who has already asked for access.
  it.each([
    ["zh-HK", false, "送出申請", "以原有申請為準"],
    ["zh-HK", true, "送出申請", "以原有申請為準"],
    ["en", false, "Send request", "the earlier request stands"],
    ["en", true, "Send request", "the earlier request stands"],
  ] as const)(
    "shows one confirmation for new and repeated requests (%s, pilot %s)",
    async (locale, pilot, button, note) => {
      const shown: string[] = [];
      for (const answer of [{ ok: true }, { ok: true, duplicate: true }]) {
        submitRequestAccessRequest.mockResolvedValue(answer);
        const view = render(<RequestAccessForm locale={locale} pilot={pilot} />);
        fireEvent.click(screen.getByRole("checkbox"));
        fireEvent.submit(screen.getByRole("button", { name: button }).closest("form")!);
        shown.push((await screen.findByRole("status")).innerHTML);
        view.unmount();
      }
      expect(shown[1]).toBe(shown[0]);
      expect(shown[0]).toContain(note);
    },
  );

  it("maps rate-limit and unavailable results to actionable messages", async () => {
    submitRequestAccessRequest.mockResolvedValue({ ok: false, code: "rate-limited" });
    render(<RequestAccessForm locale="zh-HK" />);
    fillRequiredFields();
    fireEvent.click(screen.getByRole("button", { name: "送出申請" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("提交次數過多"));

    cleanup();
    submitRequestAccessRequest.mockResolvedValue({ ok: false, code: "unavailable" });
    render(<RequestAccessForm locale="zh-HK" />);
    fillRequiredFields();
    fireEvent.click(screen.getByRole("button", { name: "送出申請" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("暫時未能使用"));
    expect(screen.getByRole("link", { name: "電郵公司管理員" }).getAttribute("href")).toMatch(
      /^mailto:/,
    );
  });

  it("renders in English", () => {
    render(<RequestAccessForm locale="en" />);

    expect(screen.getByLabelText("Name")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByLabelText("Work email")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send request" })).toBeTruthy();
  });
});

describe("details entered before the page finishes loading", () => {
  it("are kept and sent", async () => {
    submitRequestAccessRequest.mockResolvedValue({ ok: true, duplicate: false });
    const container = document.body.appendChild(document.createElement("div"));
    container.innerHTML = renderToString(<RequestAccessForm locale="zh-HK" pilot />);
    const field = <T extends HTMLElement>(id: string) => container.querySelector<T>(`#${id}`)!;
    field<HTMLInputElement>("request-access-name").value = "Amy Chan";
    field<HTMLInputElement>("request-access-email").value = "amy@example.test";
    field<HTMLInputElement>("request-access-firm").value = "Example Ltd";
    field<HTMLInputElement>("request-access-team").value = "Filing";
    field<HTMLSelectElement>("pilot-goal").value = "documents";
    field<HTMLTextAreaElement>("request-access-message").value = "early note";
    container.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked = true;

    let root: Root | undefined;
    await act(async () => {
      root = hydrateRoot(container, <RequestAccessForm locale="zh-HK" pilot />);
    });
    fireEvent.submit(container.querySelector("form")!);

    await waitFor(() =>
      expect(submitRequestAccessRequest).toHaveBeenCalledWith({
        data: expect.objectContaining({
          name: "Amy Chan",
          email: "amy@example.test",
          firm: "Example Ltd",
          team: "Filing",
          message: "試行查詢 · 文件追收\nearly note",
          consent: true,
        }),
      }),
    );
    await act(async () => root?.unmount());
    container.remove();
  });
});
