import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { AdminLoginForm } from "@/app/admin/login/AdminLoginForm";
import { navigateTo } from "@/lib/navigate";

jest.mock("@/lib/navigate", () => ({
  navigateTo: jest.fn(),
}));

const navigateToMock = navigateTo as jest.MockedFunction<typeof navigateTo>;

beforeEach(() => {
  navigateToMock.mockReset();
});

afterEach(() => {
  jest.clearAllMocks();
});

function submit(password: string) {
  fireEvent.change(screen.getByLabelText("รหัสผ่านผู้ดูแล"), {
    target: { value: password },
  });
  fireEvent.click(screen.getByRole("button", { name: "เข้าสู่ระบบ" }));
}

describe("AdminLoginForm", () => {
  it("shows a redirecting state and navigates after a successful login", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
    }) as unknown as typeof fetch;

    render(<AdminLoginForm nextPath="/admin/radar" />);
    submit("correct-password");

    await waitFor(() =>
      expect(navigateToMock).toHaveBeenCalledWith("/admin/radar"),
    );
    expect(screen.getByRole("status")).toHaveTextContent("เข้าสู่ระบบสำเร็จ");
    expect(
      screen.getByRole("button", { name: "กำลังพาไปหน้าแดชบอร์ด…" }),
    ).toBeDisabled();
  });

  it("shows an error and stays on the page for a wrong password", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
    }) as unknown as typeof fetch;

    render(<AdminLoginForm nextPath="/admin/radar" />);
    submit("wrong-password");

    expect(await screen.findByRole("alert")).toHaveTextContent("รหัสผ่านไม่ถูกต้อง");
    expect(navigateToMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "เข้าสู่ระบบ" })).toBeEnabled();
  });

  it("shows a connection error when the request fails", async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error("offline")) as unknown as typeof fetch;

    render(<AdminLoginForm nextPath="/admin/radar" />);
    submit("any-password");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้",
    );
    expect(navigateToMock).not.toHaveBeenCalled();
  });
});
