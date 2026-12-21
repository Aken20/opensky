const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { statSync, realpathSync } = require("node:fs");
const { win32: path } = require("node:path");

const office = (exe) => [
  "Microsoft Office/root/Office16/" + exe,
  "Microsoft Office/Office16/" + exe,
];
const chrome = "Google/Chrome/Application/chrome.exe";
const apps = {
  chrome: { label: "Google Chrome", paths: [chrome], user: chrome },
  edge: {
    label: "Microsoft Edge",
    paths: ["Microsoft/Edge/Application/msedge.exe"],
  },
  word: { label: "Word", paths: office("WINWORD.EXE") },
  excel: { label: "Excel", paths: office("EXCEL.EXE") },
  vscode: {
    label: "VS Code",
    paths: ["Microsoft VS Code/Code.exe"],
    user: "Programs/Microsoft VS Code/Code.exe",
  },
  whatsapp: {
    label: "WhatsApp",
    id: "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App",
  },
  teams: { label: "Teams", id: "MSTeams_8wekyb3d8bbwe!MSTeams" },
};
const windowsApps = Object.freeze(Object.keys(apps));

function isFile(file) {
  try {
    // Do not follow an install directory or executable redirected elsewhere.
    return (
      statSync(file).isFile() &&
      realpathSync.native(file).toLowerCase() === file.toLowerCase()
    );
  } catch {
    return false;
  }
}

let getPackages;
function registered(family) {
  // A size query checks registration for this user without listing their apps.
  getPackages ??= require("koffi")
    .load("kernel32.dll")
    .func(
      "int GetPackagesByPackageFamily(const char16_t *, void *, void *, void *, void *)",
    );
  const count = Buffer.alloc(4);
  const result = getPackages(family, count, null, Buffer.alloc(4), null);
  return result === 122 && count.readUInt32LE() > 0; // ERROR_INSUFFICIENT_BUFFER
}

// No PATH search. Only fixed locations or an exact packaged app ID can launch.
async function openWindowsApp(
  name,
  {
    env = process.env,
    exists = isFile,
    installed = registered,
    run = spawn,
  } = {},
) {
  if (!windowsApps.includes(name)) throw Error("Unsupported app");
  const app = apps[name];
  const candidates = [];
  const add = (root, relative) => {
    if (/^[a-z]:[\\/]/i.test(root) && !root.split(/[\\/]/).includes(".."))
      candidates.push(path.join(root, relative));
  };
  const args = [];
  if (app.id) {
    try {
      if (installed(app.id.split("!")[0])) add(env.SystemRoot, "explorer.exe");
    } catch {
      throw Error("Could not check whether " + app.label + " is installed.");
    }
    args.push("shell:AppsFolder\\" + app.id);
  } else {
    for (const root of new Set([
      env.ProgramFiles,
      env.ProgramW6432,
      env["ProgramFiles(x86)"],
    ]))
      for (const relative of app.paths) add(root, relative);
    if (app.user) add(env.LOCALAPPDATA, app.user);
  }
  const file = candidates.find(exists);
  if (!file)
    throw Error(
      app.label + " was not found in a standard Windows installation.",
    );
  try {
    const child = run(file, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
    });
    await once(child, "spawn");
    child.unref();
    // Store apps use Explorer to launch. It isn't the app that should get input.
    if (!app.id) return path.basename(file);
  } catch {
    // A spawn error can contain the user's full installation path.
    throw Error("Could not open " + app.label + ".");
  }
}

// Read-only listing of visible, uncloaked top-level windows that belong to a
// person's app. Only the process executable name is read, never window text,
// so a title can't leave this function. Store apps hosted by
// ApplicationFrameHost are attributed to their real app process.
let win32;
function windowsApi() {
  if (win32) return win32;
  const ffi = require("koffi");
  const user = ffi.load("user32.dll");
  const kernel = ffi.load("kernel32.dll");
  const dwm = ffi.load("dwmapi.dll");
  const proc = ffi.proto("bool __stdcall EnumProc(void *hwnd, intptr lParam)");
  return (win32 = {
    proc,
    EnumWindows: user.func("bool EnumWindows(void *callback, intptr lParam)"),
    EnumChildWindows: user.func(
      "bool EnumChildWindows(void *parent, void *callback, intptr lParam)",
    ),
    IsWindowVisible: user.func("bool IsWindowVisible(void *hwnd)"),
    IsIconic: user.func("bool IsIconic(void *hwnd)"),
    GetWindowTextLengthW: user.func("int GetWindowTextLengthW(void *hwnd)"),
    GetWindow: user.func("void *GetWindow(void *hwnd, uint32 cmd)"),
    GetForegroundWindow: user.func("void *GetForegroundWindow()"),
    SetForegroundWindow: user.func("bool SetForegroundWindow(void *hwnd)"),
    ShowWindow: user.func("bool ShowWindow(void *hwnd, int cmd)"),
    BringWindowToTop: user.func("bool BringWindowToTop(void *hwnd)"),
    AttachThreadInput: user.func(
      "bool AttachThreadInput(uint32 attach, uint32 to, int on)",
    ),
    keybd_event: user.func(
      "void keybd_event(uint8 vk, uint8 scan, uint32 flags, uintptr extra)",
    ),
    GetCurrentThreadId: kernel.func("uint32 GetCurrentThreadId()"),
    GetWindowThreadProcessId: user.func(
      "uint32 GetWindowThreadProcessId(void *hwnd, _Out_ uint32 *pid)",
    ),
    GetClassNameW: user.func("int GetClassNameW(void *hwnd, void *buf, int n)"),
    DwmGetWindowAttribute: dwm.func(
      "int DwmGetWindowAttribute(void *hwnd, uint32 attr, _Out_ uint32 *value, uint32 size)",
    ),
    OpenProcess: kernel.func(
      "void *OpenProcess(uint32 access, int inherit, uint32 pid)",
    ),
    CloseHandle: kernel.func("bool CloseHandle(void *handle)"),
    QueryFullProcessImageNameW: kernel.func(
      "bool QueryFullProcessImageNameW(void *handle, uint32 flags, void *buf, _Inout_ uint32 *size)",
    ),
  });
}

function processExe(pid, api = windowsApi()) {
  if (!pid) return "";
  const handle = api.OpenProcess(0x1000, 0, pid);
  if (!handle) return "";
  try {
    const path = Buffer.alloc(2048);
    const size = [1024];
    if (!api.QueryFullProcessImageNameW(handle, 0, path, size)) return "";
    return path
      .toString("utf16le", 0, size[0] * 2)
      .split(/[\\/]/)
      .pop();
  } finally {
    api.CloseHandle(handle);
  }
}

function className(hwnd, api = windowsApi()) {
  const buf = Buffer.alloc(512);
  const length = api.GetClassNameW(hwnd, buf, 256);
  return buf.toString("utf16le", 0, length * 2);
}

// Visible top-level windows of apps, with an opaque native handle kept local.
// `front` marks the window that has the foreground. No window title is read.
function openWindows(api = process.platform === "win32" ? windowsApi() : null) {
  if (!api) return [];
  const rows = [];
  const front = api.GetForegroundWindow();
  const visit = (hwnd) => {
    if (!hwnd || !api.IsWindowVisible(hwnd)) return true;
    if (api.GetWindowTextLengthW(hwnd) <= 0) return true;
    if (api.GetWindow(hwnd, 4)) return true; // GW_OWNER: a dialog or popup
    const cloaked = [0];
    if (
      api.DwmGetWindowAttribute(hwnd, 14, cloaked, 4) === 0 &&
      cloaked[0] !== 0
    )
      return true;
    const pid = [0];
    api.GetWindowThreadProcessId(hwnd, pid);
    let owner = pid[0];
    let exe = processExe(owner, api);
    if (/^applicationframehost\.exe$/i.test(exe)) {
      // The visible frame belongs to the host. Its CoreWindow child belongs
      // to the real packaged app.
      let real = "";
      const children = [];
      const collect = require("koffi").register((child) => {
        children.push(child);
        return true;
      }, require("koffi").pointer(api.proc));
      try {
        api.EnumChildWindows(hwnd, collect, 0);
      } finally {
        require("koffi").unregister(collect);
      }
      for (const child of children) {
        if (className(child, api) !== "Windows.UI.Core.CoreWindow") continue;
        const childPid = [0];
        api.GetWindowThreadProcessId(child, childPid);
        const name = processExe(childPid[0], api);
        if (name && !/^applicationframehost\.exe$/i.test(name)) {
          real = name;
          owner = childPid[0];
          break;
        }
      }
      if (!real) return true;
      exe = real;
    }
    if (exe)
      rows.push({ handle: hwnd, pid: owner, exe, front: hwnd === front });
    return true;
  };
  const handler = require("koffi").register(
    (hwnd) => visit(hwnd),
    require("koffi").pointer(api.proc),
  );
  try {
    api.EnumWindows(handler, 0);
  } finally {
    require("koffi").unregister(handler);
  }
  return rows;
}

// Bring one existing window to the foreground. Windows only lets the process
// with the foreground or recent input hand focus over, so briefly attach this
// thread to the foreground thread while asking. This sends no keys or clicks.
function focusWindow(handle, api = windowsApi()) {
  if (!handle) return false;
  if (api.IsIconic(handle)) api.ShowWindow(handle, 9); // SW_RESTORE
  const front = api.GetForegroundWindow();
  if (front === handle) return true;
  if (api.SetForegroundWindow(handle)) return true;
  const current = api.GetCurrentThreadId();
  const owner = front ? api.GetWindowThreadProcessId(front, [0]) : 0;
  const attached =
    !!owner && owner !== current && !!api.AttachThreadInput(current, owner, 1);
  let ok = false;
  try {
    if (attached) {
      ok = !!api.SetForegroundWindow(handle);
      if (!ok) {
        api.BringWindowToTop(handle);
        ok = !!api.SetForegroundWindow(handle);
      }
    }
  } finally {
    if (attached) api.AttachThreadInput(current, owner, 0);
  }
  if (ok || api.GetForegroundWindow() === handle) return true;
  // Windows may still refuse a background process. A tap of Alt is the
  // documented way to release that foreground lock; it clicks and types
  // nothing. Release it even if the call fails.
  api.keybd_event(0x12, 0, 0, 0);
  try {
    return (
      !!api.SetForegroundWindow(handle) || api.GetForegroundWindow() === handle
    );
  } finally {
    api.keybd_event(0x12, 0, 2, 0);
  }
}

module.exports = {
  className,
  focusWindow,
  openWindows,
  openWindowsApp,
  processExe,
  windowsApi,
  windowsApps,
};
