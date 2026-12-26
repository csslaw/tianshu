// @effect-diagnostics nodeBuiltinImport:off -- Electron menu callbacks launch a fixed macOS helper outside the backend lifetime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Electron from "electron";

let panel: Electron.BrowserWindow | undefined;
let opening: Promise<boolean> | undefined;
const launch = async (auto: boolean) => {
  const root = NodePath.join(NodeOS.homedir(), "dev", "tianshu-pocket");
  if (auto) {
    const preference = NodePath.join(
      NodeOS.homedir(),
      "Library",
      "Application Support",
      "Tianshu Pocket",
      "connection",
      "start.json",
    );
    const saved: unknown = JSON.parse(await NodeFSP.readFile(preference, "utf8"));
    if (
      typeof saved !== "object" ||
      saved === null ||
      !("enabled" in saved) ||
      saved.enabled !== true
    )
      return "";
  }
  const { stdout } = await NodeUtil.promisify(NodeChildProcess.execFile)(
    "/opt/homebrew/bin/node",
    [NodePath.join(root, "bridge", "launch-panel.mjs"), ...(auto ? ["--auto"] : [])],
    { cwd: root, timeout: 15000, encoding: "utf8", maxBuffer: 4096 },
  );
  return stdout;
};

export function autoStartPocket() {
  void launch(true).catch(() => {});
}

async function showPanel(): Promise<boolean> {
  const url = await launch(false);
  if (!/^http:\/\/127\.0\.0\.1:43775\/#[-_a-zA-Z0-9]{43}$/.test(url)) throw new Error("连接页无效");
  let win = panel;
  if (!win || win.isDestroyed()) {
    win = new Electron.BrowserWindow({
      width: 960,
      height: 824,
      minWidth: 660,
      minHeight: 580,
      title: "手机连接 · 天枢随行",
      backgroundColor: "#f1f5f5",
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        partition: "tianshu-phone-panel",
        devTools: false,
        webviewTag: false,
      },
    });
    panel = win;
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.webContents.on("will-redirect", (event) => event.preventDefault());
    win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) =>
      callback(false),
    );
    win.on("closed", () => {
      if (panel === win) panel = undefined;
    });
  }
  try {
    await win.loadURL(url);
  } catch (err) {
    if (!win.isDestroyed()) win.close();
    throw err;
  }
  if (win.isDestroyed()) return false;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return true;
}
export function openPocketPanel(): Promise<boolean> {
  opening ??= showPanel()
    .catch(() => {
      Electron.dialog.showErrorBox(
        "无法打开手机连接",
        "请确认天枢本机服务正在运行，并按随行说明将连接程序安装到主目录的 dev/tianshu-pocket。",
      );
      return false;
    })
    .finally(() => {
      opening = undefined;
    });
  return opening;
}
