import { expect, it } from "vitest";
import { withToast, type Toast, type ToastKind } from "./toasts";

let id = 0;
const toast = (kind: ToastKind, text: string, page = "/settings"): Toast => ({ id: ++id, kind, text, page });
const show = (...toasts: Toast[]) => toasts.reduce<Toast[]>(withToast, []).map((t) => t.text);

it("a retry that works takes the old error away", () => {
  expect(show(toast("error", "failed"), toast("ok", "saved"))).toEqual(["saved"]);
});
it("an error of another page stays", () => {
  expect(show(toast("error", "failed", "/history"), toast("ok", "saved"))).toEqual(["failed", "saved"]);
});
it("the same error again is shown once; another one beside it", () => {
  expect(show(toast("error", "failed"), toast("error", "failed"), toast("error", "other"))).toEqual(["failed", "other"]);
});
it("an error does not take a success away", () => {
  expect(show(toast("ok", "saved"), toast("error", "failed"))).toEqual(["saved", "failed"]);
});
it("three at most, the oldest gives way", () => {
  expect(show(...["1", "2", "3", "4"].map((t) => toast("error", t)))).toEqual(["2", "3", "4"]);
});
