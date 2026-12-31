// @effect-diagnostics nodeBuiltinImport:off -- Uses temporary macOS bundle directories to verify executable detection.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { resolveElectronNodeExecPath } from "./electronNode.ts";

describe("resolveElectronNodeExecPath", () => {
  it("resolves a packaged macOS Electron app binary to its sibling Helper executable", () => {
    const execPath = "/Applications/Tianshu.app/Contents/MacOS/Tianshu";
    const expected =
      "/Applications/Tianshu.app/Contents/Frameworks/Tianshu Helper.app/Contents/MacOS/Tianshu Helper";
    expect(resolveElectronNodeExecPath(execPath, "darwin", (file) => file === expected)).toBe(
      expected,
    );
  });

  it("handles macOS app bundle paths containing spaces", () => {
    const execPath = "/Users/example/My Apps/Tianshu.app/Contents/MacOS/Tianshu";
    const expected =
      "/Users/example/My Apps/Tianshu.app/Contents/Frameworks/Tianshu Helper.app/Contents/MacOS/Tianshu Helper";
    expect(resolveElectronNodeExecPath(execPath, "darwin", (file) => file === expected)).toBe(
      expected,
    );
  });

  it("falls back to execPath when the Helper binary is missing or not executable", () => {
    const execPath = "/Applications/Tianshu.app/Contents/MacOS/Tianshu";
    expect(resolveElectronNodeExecPath(execPath, "darwin", () => false)).toBe(execPath);
  });

  it("leaves Helper binaries, standalone node, and non-darwin platforms unchanged", () => {
    const helperPath =
      "/Applications/Tianshu.app/Contents/Frameworks/Tianshu Helper.app/Contents/MacOS/Tianshu Helper";
    const nodePath = "/opt/homebrew/bin/node";
    const appPath = "/Applications/Tianshu.app/Contents/MacOS/Tianshu";

    expect(resolveElectronNodeExecPath(helperPath, "darwin", () => true)).toBe(helperPath);
    expect(resolveElectronNodeExecPath(nodePath, "darwin", () => true)).toBe(nodePath);
    expect(resolveElectronNodeExecPath(appPath, "linux", () => true)).toBe(appPath);
    expect(resolveElectronNodeExecPath(appPath, "win32", () => true)).toBe(appPath);
  });

  it("checks executable permission on the real filesystem when no predicate is passed", () => {
    if (NodePath.sep === "\\") return;
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "tianshu-helper-test-"));
    try {
      const appExec = NodePath.join(tmp, "Demo.app", "Contents", "MacOS", "Demo");
      const helperExec = NodePath.join(
        tmp,
        "Demo.app",
        "Contents",
        "Frameworks",
        "Demo Helper.app",
        "Contents",
        "MacOS",
        "Demo Helper",
      );
      // Missing helper falls back.
      expect(resolveElectronNodeExecPath(appExec, "darwin")).toBe(appExec);

      // Non-executable helper falls back.
      NodeFS.mkdirSync(NodePath.dirname(helperExec), { recursive: true });
      NodeFS.writeFileSync(helperExec, "#!/bin/sh\n");
      NodeFS.chmodSync(helperExec, 0o644);
      expect(resolveElectronNodeExecPath(appExec, "darwin")).toBe(appExec);

      // Executable helper is selected.
      NodeFS.chmodSync(helperExec, 0o755);
      expect(resolveElectronNodeExecPath(appExec, "darwin")).toBe(helperExec);
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
