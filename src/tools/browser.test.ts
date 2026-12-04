import { describe, it, expect, afterEach } from "vitest";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  getBrowser,
  __setBrowserForTests,
  __resetBrowserForTests,
  type Browser,
  discoverBrowsers,
  selectBrowser,
  kindFromExecutable,
  fromRemoteValue,
  BROWSER_ENV,
  NO_BROWSER_MESSAGE,
  noBrowserMessage,
  killProfileProcesses,
} from "./browser.js";

describe("killProfileProcesses", () => {
  it("on win32 runs PowerShell with the profile in the environment, not in the script", async () => {
    const calls: { file: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    await killProfileProcesses("C:\\Users\\me\\artisign-browser-profiles\\1-abc", "win32", async (file, args, options) => {
      calls.push({ file, args, env: options.env });
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.file).toBe("powershell.exe");
    expect(calls[0]!.env.ARTISIGN_KILL_PROFILE).toBe("C:\\Users\\me\\artisign-browser-profiles\\1-abc");
    expect(calls[0]!.args.join(" ")).not.toContain("artisign-browser-profiles");
    expect(calls[0]!.args.join(" ")).toContain("Stop-Process");
  });

  it("swallows a failing PowerShell call", async () => {
    await expect(
      killProfileProcesses("p", "win32", () => Promise.reject(new Error("boom"))),
    ).resolves.toBeUndefined();
  });

  it("does nothing off Windows", async () => {
    let called = false;
    await killProfileProcesses("p", "linux", async () => {
      called = true;
    });
    expect(called).toBe(false);
  });
});

const has =
  (...paths: string[]) =>
  (path: string): boolean =>
    paths.includes(path);

describe("discoverBrowsers", () => {
  it("finds macOS app bundles in /Applications and ~/Applications, in preference order", () => {
    const found = discoverBrowsers({
      platform: "darwin",
      home: "/Users/me",
      exists: has(
        "/Applications/Firefox.app/Contents/MacOS/firefox",
        "/Users/me/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      ),
    });
    expect(found).toEqual([
      {
        kind: "chrome",
        executable: "/Users/me/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      },
      { kind: "firefox", executable: "/Applications/Firefox.app/Contents/MacOS/firefox" },
    ]);
  });

  it("finds Linux executables on PATH, including their alternative names", () => {
    const found = discoverBrowsers({
      platform: "linux",
      env: { PATH: "/usr/local/bin:/usr/bin" },
      exists: has("/usr/bin/chromium-browser", "/usr/bin/firefox-esr"),
    });
    expect(found).toEqual([
      { kind: "chromium", executable: "/usr/bin/chromium-browser" },
      { kind: "firefox", executable: "/usr/bin/firefox-esr" },
    ]);
  });

  it("finds nothing without a PATH on Linux", () => {
    expect(discoverBrowsers({ platform: "linux", env: {}, exists: () => true })).toEqual([]);
  });
});

describe("Windows discovery", () => {
  const env = {
    ProgramFiles: "C:\\Program Files",
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
    LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
  };
  const win = { platform: "win32" as const, env };

  it("finds browsers under Program Files, Program Files (x86) and LocalAppData, in ADR-007 order", () => {
    const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
    const chrome = "C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
    const brave = "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe";
    const firefox = "C:\\Program Files\\Mozilla Firefox\\firefox.exe";
    expect(discoverBrowsers({ ...win, exists: has(firefox, brave, edge, chrome) })).toEqual([
      { kind: "chrome", executable: chrome },
      { kind: "edge", executable: edge },
      { kind: "brave", executable: brave },
      { kind: "firefox", executable: firefox },
    ]);
  });

  it("finds nothing when no standard location has a browser", () => {
    expect(discoverBrowsers({ ...win, exists: () => false })).toEqual([]);
  });

  it("honours ARTISIGN_BROWSER with spaces and backslashes, and infers the kind from it", () => {
    const path = "D:\\My Tools\\Mozilla Firefox\\firefox.exe";
    expect(
      selectBrowser(undefined, { ...win, env: { ...env, [BROWSER_ENV]: path }, exists: has(path) }),
    ).toEqual({ kind: "firefox", executable: path });
    expect(
      selectBrowser(undefined, {
        ...win,
        env: { ...env, [BROWSER_ENV]: `"${path}"` },
        exists: has(path),
      }),
    ).toEqual({ kind: "firefox", executable: path });
    expect(kindFromExecutable("C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe")).toBe(
      "edge",
    );
  });

  it("names the checked Windows locations and the override when nothing is installed", () => {
    expect(() => selectBrowser(undefined, { ...win, exists: () => false })).toThrowError(
      expect.objectContaining({
        code: "io_error",
        message: expect.stringContaining("C:\\Program Files (x86)"),
      }),
    );
    const message = noBrowserMessage({ ...win, exists: () => false });
    expect(message).toContain(BROWSER_ENV);
    expect(message).toContain("C:\\Users\\me\\AppData\\Local");
    expect(noBrowserMessage({ platform: "win32", env: {} })).toContain("%ProgramFiles%");
  });
});

describe("kindFromExecutable", () => {
  it.each([
    ["/Applications/Firefox.app/Contents/MacOS/firefox", "firefox"],
    ["/usr/bin/firefox-esr", "firefox"],
    ["/usr/bin/microsoft-edge-stable", "edge"],
    ["/usr/bin/brave-browser", "brave"],
    ["/snap/bin/chromium", "chromium"],
    ["/opt/google/chrome/chrome", "chrome"],
    ["/somewhere/custom-browser", "chrome"],
  ])("%s -> %s", (path, kind) => {
    expect(kindFromExecutable(path)).toBe(kind);
  });
});

describe("selectBrowser", () => {
  const linux = { platform: "linux" as const, env: { PATH: "/usr/bin" } };

  it("defaults to the first discovered browser", () => {
    expect(
      selectBrowser(undefined, {
        ...linux,
        exists: has("/usr/bin/firefox", "/usr/bin/google-chrome"),
      }),
    ).toEqual({
      kind: "chrome",
      executable: "/usr/bin/google-chrome",
    });
  });

  it("honours an explicit kind", () => {
    expect(
      selectBrowser("firefox", {
        ...linux,
        exists: has("/usr/bin/firefox", "/usr/bin/google-chrome"),
      }),
    ).toEqual({
      kind: "firefox",
      executable: "/usr/bin/firefox",
    });
  });

  it("lists the installed browsers when the requested one is missing", () => {
    expect(() =>
      selectBrowser("edge", {
        ...linux,
        exists: has("/usr/bin/firefox", "/usr/bin/google-chrome"),
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "not_found",
        message: expect.stringContaining("available: chrome, firefox"),
      }),
    );
  });

  it("throws the no-browser message when nothing is installed", () => {
    expect(() => selectBrowser(undefined, { ...linux, exists: () => false })).toThrowError(
      expect.objectContaining({ code: "io_error", message: NO_BROWSER_MESSAGE }),
    );
  });

  it("prefers ARTISIGN_BROWSER over discovery and infers its protocol from the name", () => {
    const env = { ...linux.env, [BROWSER_ENV]: "/opt/ff/firefox" };
    expect(
      selectBrowser(undefined, {
        ...linux,
        env,
        exists: has("/opt/ff/firefox", "/usr/bin/google-chrome"),
      }),
    ).toEqual({
      kind: "firefox",
      executable: "/opt/ff/firefox",
    });
    // An explicit other kind still uses discovery.
    expect(
      selectBrowser("chrome", {
        ...linux,
        env,
        exists: has("/opt/ff/firefox", "/usr/bin/google-chrome"),
      }),
    ).toEqual({
      kind: "chrome",
      executable: "/usr/bin/google-chrome",
    });
  });

  it("names a missing ARTISIGN_BROWSER path instead of silently falling back", () => {
    const env = { ...linux.env, [BROWSER_ENV]: "/nope/chrome" };
    expect(() =>
      selectBrowser(undefined, { ...linux, env, exists: has("/usr/bin/google-chrome") }),
    ).toThrowError(
      expect.objectContaining({
        code: "io_error",
        message: expect.stringContaining("/nope/chrome does not exist"),
      }),
    );
  });
});

describe("fromRemoteValue (WebDriver BiDi)", () => {
  it("decodes the shapes the tools' scripts return", () => {
    expect(fromRemoteValue({ type: "null" })).toBeNull();
    expect(fromRemoteValue({ type: "undefined" })).toBeUndefined();
    expect(fromRemoteValue({ type: "number", value: 211.5 })).toBe(211.5);
    expect(fromRemoteValue({ type: "number", value: "NaN" })).toBeNaN();
    expect(
      fromRemoteValue({
        type: "object",
        value: [
          ["box", { type: "object", value: [["x", { type: "number", value: 40 }]] }],
          [
            "list",
            {
              type: "array",
              value: [
                { type: "string", value: "a" },
                { type: "boolean", value: true },
              ],
            },
          ],
        ],
      }),
    ).toEqual({ box: { x: 40 }, list: ["a", true] });
  });
});

describe("getBrowser — cached browser lifecycle", () => {
  afterEach(async () => {
    __setBrowserForTests(undefined);
    await __resetBrowserForTests();
  });

  it("reuses a running browser, and launches a fresh one once it has died", async () => {
    const kills: (() => void)[] = [];
    let launches = 0;
    __setBrowserForTests({
      select: () => ({ kind: "chrome", executable: "/fake/chrome" }),
      launch: async (): Promise<Browser> => {
        launches += 1;
        const disconnected = new Promise<void>((resolve) => kills.push(resolve));
        return {
          name: `Fake ${launches}`,
          newContext: () => Promise.reject(new Error("unused")),
          close: async () => {},
          disconnected,
        };
      },
    });

    const first = await getBrowser();
    expect(await getBrowser()).toBe(first);
    expect(launches).toBe(1);

    kills[0]!(); // the browser crashes or is killed
    await new Promise((resolve) => setTimeout(resolve, 0));

    const second = await getBrowser();
    expect(second).not.toBe(first);
    expect(launches).toBe(2);
  });

  // CHR-1355: a browser whose control socket is gone but whose process lives on must not stay cached.
  it.skipIf(process.platform === "win32")(
    "drops a browser whose connection closed while its process lives on, and kills it",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "artisign-fake-browser-"));
      try {
        const fake = join(dir, "chrome");
        const pidFile = join(dir, "pid");
        const wsModule = JSON.stringify(new URL("../../node_modules/ws/index.js", import.meta.url).pathname);
        await writeFile(
          fake,
          `#!${process.execPath}\nconst fs = require("node:fs");\nfs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n` +
            `const { WebSocketServer } = require(${wsModule});\nconst wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });\n` +
            `wss.on("listening", () => console.error("DevTools listening on ws://127.0.0.1:" + wss.address().port + "/devtools/browser/x"));\n` +
            `wss.on("connection", (ws) => ws.on("message", (m) => { const { id } = JSON.parse(String(m)); ws.send(JSON.stringify({ id, result: { product: "Chrome/1.0" } })); setTimeout(() => ws.close(), 100); }));\n` +
            `setInterval(() => {}, 1000);\n`,
        );
        await chmod(fake, 0o755);
        __setBrowserForTests({ select: () => ({ kind: "chrome", executable: fake }) });

        const first = await getBrowser();
        await first.disconnected; // resolves on the socket closing, the process is still alive here
        const pid = Number(await readFile(pidFile, "utf8"));
        const deadline = Date.now() + 5000;
        const alive = (): boolean => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        };
        while (alive() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
        expect(alive()).toBe(false);

        const second = await getBrowser();
        expect(second).not.toBe(first);
        await second.disconnected;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  // The fake browser is a shebang script, which Windows cannot execute.
  it.skipIf(process.platform === "win32")(
    "kills a browser whose launch fails after it was spawned",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "artisign-fake-browser-"));
      try {
        // Prints a DevTools endpoint nobody listens on, then stays alive — the
        // connect step fails after the spawn succeeded.
        const fake = join(dir, "chrome");
        const pidFile = join(dir, "pid");
        await writeFile(
          fake,
          `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n` +
            `process.stderr.write("DevTools listening on ws://127.0.0.1:9/devtools/browser/x\\n");\nsetInterval(() => {}, 1000);\n`,
        );
        await chmod(fake, 0o755);
        __setBrowserForTests({ select: () => ({ kind: "chrome", executable: fake }) });

        await expect(getBrowser()).rejects.toMatchObject({
          code: "io_error",
          message: expect.stringContaining("Could not start Chrome"),
        });

        const pid = Number(await readFile(pidFile, "utf8"));
        expect(() => process.kill(pid, 0)).toThrow();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});

function browserInstalled(): boolean {
  try {
    selectBrowser(undefined);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!browserInstalled())("owner killed (installed browser)", () => {
  it("the watchdog removes the temp profile after the owning process is killed", async () => {
    const root = join(homedir(), "artisign-browser-profiles");
    const script = `import { getBrowser } from ${JSON.stringify(new URL("./browser.ts", import.meta.url).href)};
      await getBrowser(); console.log("READY"); setInterval(() => {}, 1000);`;
    const owner = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        owner.stdout!.on("data", (d: Buffer) => d.toString().includes("READY") && resolve());
        owner.on("exit", () => reject(new Error("owner exited before launching a browser")));
      });
      const mine = async (): Promise<string[]> =>
        (await readdir(root).catch(() => [] as string[])).filter((e) =>
          e.startsWith(`${owner.pid}-`),
        );
      expect(await mine()).toHaveLength(1);

      owner.removeAllListeners("exit");
      owner.kill("SIGKILL"); // no exit handler runs — only the watchdog can clean up
      const deadline = Date.now() + 20_000;
      while ((await mine()).length > 0 && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 250));
      expect(await mine()).toEqual([]);
    } finally {
      owner.kill("SIGKILL");
    }
  }, 60_000);
});
