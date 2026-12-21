// Apps Jev may switch to or start, and the names it is given for open windows.
// Only human-readable app names are offered. Process names, paths, window
// handles and window titles stay on this computer.

// Opensky's existing open allowlist, limited to the apps people use across
// apps. Windows-only names are offered only there.
const knownApps = Object.freeze([
  { id: "calculator", name: "Calculator" },
  { id: "notes", name: "Notes" },
  { id: "files", name: "Files" },
  { id: "browser", name: "Browser" },
  { id: "chrome", name: "Chrome" },
  { id: "edge", name: "Edge", windows: true },
  { id: "word", name: "Word", windows: true },
  { id: "excel", name: "Excel", windows: true },
  { id: "vscode", name: "VS Code", windows: true },
  { id: "whatsapp", name: "WhatsApp", windows: true },
  { id: "teams", name: "Teams", windows: true },
]);

function knownFor(platform = process.platform) {
  return knownApps
    .filter((app) => platform === "win32" || !app.windows)
    .map(({ id, name }) => ({ id, name }));
}

// A process that is the visible app people know it as. Only the last path
// component is ever looked at, and a full path is never returned.
const processes = Object.freeze({
  "calculatorapp.exe": "calculator",
  "calculator.exe": "calculator",
  "calc.exe": "calculator",
  "windowscalculator.exe": "calculator",
  "notepad.exe": "notes",
  "explorer.exe": "files",
  "chrome.exe": "chrome",
  "msedge.exe": "edge",
  "winword.exe": "word",
  "excel.exe": "excel",
  "code.exe": "vscode",
  "whatsapp.exe": "whatsapp",
  "ms-teams.exe": "teams",
  "teams.exe": "teams",
});

const displayNames = Object.freeze({
  "windowsterminal.exe": "Windows Terminal",
  "wt.exe": "Windows Terminal",
  "powershell.exe": "PowerShell",
  "pwsh.exe": "PowerShell",
  "cmd.exe": "Command Prompt",
  "snippingtool.exe": "Snipping Tool",
  "docker desktop.exe": "Docker Desktop",
  "virtualbox.exe": "VirtualBox",
  "deepseek harness.exe": "DeepSeek Harness",
  "electron.exe": "Electron",
  "firefox.exe": "Firefox",
  "brave.exe": "Brave",
  "opera.exe": "Opera",
  "slack.exe": "Slack",
  "discord.exe": "Discord",
  "telegram.exe": "Telegram",
  "spotify.exe": "Spotify",
  "notion.exe": "Notion",
  "obsidian.exe": "Obsidian",
  "vlc.exe": "VLC",
  "zoom.exe": "Zoom",
  "skype.exe": "Skype",
  "outlook.exe": "Outlook",
  "olk.exe": "Outlook",
  "acrord32.exe": "Adobe Acrobat",
  "photoshop.exe": "Photoshop",
  "illustrator.exe": "Illustrator",
  "figma.exe": "Figma",
  "paintdotnet.exe": "Paint.NET",
  "mspaint.exe": "Paint",
  "winrar.exe": "WinRAR",
  "7zfm.exe": "7-Zip",
  "taskmgr.exe": "Task Manager",
  "regedit.exe": "Registry Editor",
  "microsoft.photos.exe": "Photos",
  "systemsettings.exe": "Settings",
  "windowsmediaplayer.exe": "Media Player",
});

// Windows shell and input hosts that are not an app a person chose to open.
const background = new Set([
  "applicationframehost.exe",
  "textinputhost.exe",
  "searchhost.exe",
  "startmenuexperiencehost.exe",
  "shellexperiencehost.exe",
  "lockapp.exe",
  "dwm.exe",
  "sihost.exe",
  "ctfmon.exe",
  "nvidia overlay.exe",
  "rtkuwp.exe",
  "msedgewebview2.exe",
  "backgroundtaskhost.exe",
  "runtimebroker.exe",
]);

const clean = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 100 &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);

const basename = (exe) =>
  typeof exe === "string" ? exe.split(/[\\/]/).pop().trim() : "";

// The app name for a process, from its executable's base name only.
function appName(exe) {
  const file = basename(exe);
  const lower = file.toLowerCase();
  if (!file || background.has(lower)) return "";
  const known = processes[lower];
  if (known) return knownApps.find((app) => app.id === known)?.name ?? "";
  if (Object.hasOwn(displayNames, lower)) return displayNames[lower];
  const stem = file
    .replace(/\.exe$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  if (!stem) return "";
  const name = stem.replace(/^./, (c) => c.toUpperCase());
  return clean(name) ? name : "";
}

function knownKeyFor(exe) {
  const file = basename(exe).toLowerCase();
  return Object.hasOwn(processes, file) ? processes[file] : "";
}

// Turn the local list of visible windows into the options Jev may choose from.
// `raw` is [{ exe, pid, handle, front }]. Only { id, name } leaves this module.
// Every open app is offered once, as its open window, including the current
// one. Known apps already open aren't offered a second time. Unknown open apps
// are kept by name. Anything odd is skipped instead of guessing.
function appChoices(raw, { platform = process.platform, ownPid } = {}) {
  const open = [];
  const names = new Set();
  const openKnown = new Set();
  let current = "";
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== "object") continue;
    if (ownPid != null && item.pid === ownPid) continue;
    const known = knownKeyFor(item.exe);
    const name = appName(item.exe);
    if (!clean(name)) continue;
    const key = name.toLowerCase();
    if (names.has(key)) {
      if (item.front === true && !current) current = name;
      continue;
    }
    names.add(key);
    if (known) openKnown.add(known);
    if (item.front === true) current = name;
    open.push({ id: "open:" + name, name });
  }
  open.sort((a, b) => a.name.localeCompare(b.name));
  const known = knownFor(platform)
    .filter(
      (app) => !openKnown.has(app.id) && !names.has(app.name.toLowerCase()),
    )
    .map((app) => ({ id: "known:" + app.id, name: app.name }));
  // Every open app is offered, including the one in front. The current app is
  // named separately so Jev can prefer staying when the next step is here.
  return { current, options: [...open, ...known] };
}

module.exports = {
  appChoices,
  appName,
  knownApps,
  knownFor,
  knownKeyFor,
};
