// @effect-diagnostics nodeBuiltinImport:off -- Resolve the sibling macOS Helper.app executable for ELECTRON_RUN_AS_NODE child drivers.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const MACOS_APP_EXEC_PATTERN = /^(.+\.app)\/Contents\/MacOS\/([^/]+)$/u;

function isExecutableFile(filePath: string): boolean {
  try {
    if (!NodeFS.statSync(filePath).isFile()) return false;
    NodeFS.accessSync(filePath, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * On macOS, prefer the sibling `<App> Helper.app` (`LSUIElement=true`) when running
 * `ELECTRON_RUN_AS_NODE=1` so LaunchServices keeps processes that set `process.title`
 * out of the Dock.
 */
export function resolveElectronNodeExecPath(
  execPath: string,
  platform: NodeJS.Platform,
  isExecutable: (filePath: string) => boolean = isExecutableFile,
): string {
  if (platform !== "darwin") return execPath;
  const match = MACOS_APP_EXEC_PATTERN.exec(execPath);
  if (!match) return execPath;
  const [, appRoot, appName] = match;
  if (!appRoot || !appName || appName.endsWith(" Helper")) return execPath;
  const helperName = `${appName} Helper`;
  const helperPath = NodePath.posix.join(
    appRoot,
    "Contents",
    "Frameworks",
    `${helperName}.app`,
    "Contents",
    "MacOS",
    helperName,
  );
  return isExecutable(helperPath) ? helperPath : execPath;
}
