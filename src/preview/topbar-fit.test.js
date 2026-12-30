// CHR-1569 — what gives way in the top bar's left pill, in the order of tag note `chr-1570`.
import { describe, it, expect } from "vitest";
import { fitTopbar, middleCut } from "./topbar-fit.js";

const LONG = "lib-231-fines-page-says-when-the-payment-service-cant-be-reached";
// Widths in px: one character 7, everything that never goes 200, repository 70, project name 130, branch icon 22.
const base = { charWidth: 7, fixed: 200, repo: 70, project: 130, icon: 22 };
const fit = (room, over = {}) => fitTopbar({ ...base, branch: LONG, leaf: LONG, room, ...over });
const whole = 200 + 70 + 130 + 22;

describe("middleCut", () => {
  it("keeps the last 7 characters and fills the rest from the start", () => {
    expect(middleCut(LONG, 16)).toBe("lib-231-…reached");
    expect(middleCut(LONG, 20)).toBe("lib-231-fine…reached");
    expect(middleCut(LONG, 20)).toHaveLength(20);
  });

  it("leaves a name that fits", () => {
    expect(middleCut("main", 16)).toBe("main");
    expect(middleCut(LONG, LONG.length)).toBe(LONG);
  });

  it("counts characters, not UTF-16 units", () => {
    expect(middleCut("aa-😀😀😀-members", 10)).toBe("aa…members");
  });
});

describe("fitTopbar", () => {
  it("shows everything whole when it fits and reserves nothing", () => {
    expect(fit(2000)).toEqual({ repo: true, project: 130, icon: true, branch: LONG });
    expect(fit(2000, { branch: "main", leaf: "main" })).toEqual({ repo: true, project: 130, icon: true, branch: "main" });
  });

  it("step 1: drops the path up to the last slash before cutting", () => {
    const branch = "feature/loan-reminders";
    expect(fit(whole + branch.length * 7, { branch, leaf: "loan-reminders" }).branch).toBe(branch);
    expect(fit(whole + branch.length * 7 - 1, { branch, leaf: "loan-reminders" })).toEqual({ repo: true, project: 130, icon: true, branch: "loan-reminders" });
  });

  it("step 2: cuts the branch in the middle, down to 16 characters", () => {
    expect(fit(whole + 20 * 7 + 6).branch).toBe("lib-231-fine…reached");
    expect(fit(whole + 16 * 7)).toEqual({ repo: true, project: 130, icon: true, branch: "lib-231-…reached" });
  });

  it("step 3: drops the repository name, and the branch takes the room", () => {
    expect(fit(whole + 16 * 7 - 1)).toEqual({ repo: false, project: 130, icon: true, branch: middleCut(LONG, 25) });
  });

  it("step 4: cuts the project name only as far as needed, down to 64px", () => {
    const noRepo = whole - 70 + 16 * 7;
    expect(fit(noRepo - 30)).toEqual({ repo: false, project: 100, icon: true, branch: "lib-231-…reached" });
    expect(fit(noRepo - 66).project).toBe(64);
  });

  it("step 4: never widens a short project name", () => {
    expect(fit(200 + 40 + 22 + 16 * 7 - 1, { project: 40 })).toMatchObject({ project: 40, icon: false });
  });

  it("step 5: drops the branch icon and keeps the project name at its minimum", () => {
    expect(fit(200 + 64 + 22 + 16 * 7 - 1)).toEqual({ repo: false, project: 64, icon: false, branch: middleCut(LONG, 19) });
  });

  it("step 6: drops the project name", () => {
    expect(fit(200 + 64 + 16 * 7 - 1)).toEqual({ repo: false, project: null, icon: false, branch: middleCut(LONG, 25) });
  });

  it("cuts further below that, but keeps the end", () => {
    expect(fit(200 + 10 * 7).branch).toBe("li…reached");
    expect(fit(100).branch).toBe("…reached");
  });

  it("never cuts a name of up to 16 characters", () => {
    expect(fit(200 + 16 * 7, { branch: "release-2026-q1x", leaf: "release-2026-q1x" }).branch).toBe("release-2026-q1x");
  });

  it("works without a branch", () => {
    const none = { branch: "", leaf: "", icon: 0 };
    expect(fit(400, none)).toEqual({ repo: true, project: 130, icon: true, branch: "" });
    expect(fit(380, none)).toEqual({ repo: false, project: 130, icon: true, branch: "" });
    expect(fit(300, none)).toEqual({ repo: false, project: 100, icon: true, branch: "" });
    expect(fit(250, none)).toEqual({ repo: false, project: null, icon: false, branch: "" });
  });
});
