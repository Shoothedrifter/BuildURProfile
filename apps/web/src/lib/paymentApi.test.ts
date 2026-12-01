import { afterEach, describe, expect, it, vi } from "vitest";
import { paymentApi, submitAlipayForm } from "./paymentApi";
import { generationApi } from "./generationApi";

afterEach(() => {
  document.querySelectorAll("form[data-test-payment]").forEach((form) => form.remove());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shares initial session creation across project and generation requests, then refreshes for recovery", async () => {
  let sessions = 0;
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/session") return Response.json({ csrfToken: `token-${++sessions}` });
    if (path === "/api/projects") return Response.json([]);
    if (path === "/api/avatar-styles") return Response.json({ styles: [] });
    if (path === "/api/projects/restore") {
      expect(init?.headers).toHaveProperty("x-csrf-token", "token-2");
      return Response.json({ id: "restored" });
    }
    throw new Error("Unexpected request");
  }));
  await Promise.all([paymentApi.projects(), generationApi.pixelAvatarEnabled()]);
  expect(sessions).toBe(1);
  expect(await paymentApi.restoreProject("fixture-credential")).toMatchObject({ id: "restored" });
  expect(sessions).toBe(2);
});

describe("Alipay form handoff", () => {
  it("submits only a POST to the configured sandbox gateway", () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});
    submitAlipayForm('<form data-test-payment method="post" action="https://openapi-sandbox.dl.alipaydev.com/gateway.do"><input name="biz_content" value="{}"></form>', "sandbox");
    expect(submit).toHaveBeenCalledOnce();
  });

  it("rejects production gateway or GET forms during a sandbox run", () => {
    expect(() => submitAlipayForm('<form method="post" action="https://openapi.alipay.com/gateway.do"></form>', "sandbox"))
      .toThrow(/地址无效/);
    expect(() => submitAlipayForm('<form method="get" action="https://openapi-sandbox.dl.alipaydev.com/gateway.do"></form>', "sandbox"))
      .toThrow(/地址无效/);
  });
});
