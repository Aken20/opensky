const test = require("node:test");
const assert = require("node:assert/strict");
const {
  appChoices,
  appName,
  knownApps,
  knownFor,
  knownKeyFor,
} = require("../app/jev-apps");

test("known apps cover Opensky's launch list, by readable name", () => {
  assert.deepEqual(
    knownFor("win32").map((app) => app.name),
    [
      "Calculator",
      "Notes",
      "Files",
      "Browser",
      "Chrome",
      "Edge",
      "Word",
      "Excel",
      "VS Code",
      "WhatsApp",
      "Teams",
    ],
  );
  // The Windows-only apps aren't promised on other desktops.
  const mac = knownFor("darwin").map((app) => app.name);
  assert.ok(mac.includes("Calculator") && mac.includes("Chrome"));
  assert.ok(!mac.includes("Edge") && !mac.includes("Teams"));
  for (const app of knownFor("linux")) assert.ok(!app.windows);
  assert.equal(knownApps.length, 11);
});

test("an open app is named from its process, never its window title", () => {
  for (const [exe, name] of [
    ["CalculatorApp.exe", "Calculator"],
    ["notepad.exe", "Notes"],
    ["explorer.exe", "Files"],
    ["chrome.exe", "Chrome"],
    ["msedge.exe", "Edge"],
    ["WINWORD.EXE", "Word"],
    ["EXCEL.EXE", "Excel"],
    ["Code.exe", "VS Code"],
    ["WhatsApp.exe", "WhatsApp"],
    ["ms-teams.exe", "Teams"],
    ["WindowsTerminal.exe", "Windows Terminal"],
    ["Docker Desktop.exe", "Docker Desktop"],
    ["MyTool.exe", "My Tool"],
    ["C:\\Users\\Private Name\\Apps\\MyTool.exe", "My Tool"],
  ])
    assert.equal(appName(exe), name, exe);
  for (const exe of [
    "",
    null,
    "ApplicationFrameHost.exe",
    "TextInputHost.exe",
    "NVIDIA Overlay.exe",
    "msedgewebview2.exe",
    "bad\u0000name.exe",
    "x".repeat(120) + ".exe",
  ])
    assert.equal(appName(exe), "", String(exe));
  assert.equal(knownKeyFor("CalculatorApp.exe"), "calculator");
  assert.equal(knownKeyFor("C:\\Apps\\EXCEL.EXE"), "excel");
  assert.equal(knownKeyFor("MyTool.exe"), "");
});

test("open windows and known apps become one list of names", () => {
  const raw = [
    // Opensky's own process is never offered.
    { exe: "electron.exe", pid: 42, handle: 1, front: false },
    // Background hosts are skipped.
    { exe: "ApplicationFrameHost.exe", pid: 7, handle: 2, front: false },
    { exe: "TextInputHost.exe", pid: 8, handle: 3, front: false },
    // Several windows of one app are one option.
    { exe: "chrome.exe", pid: 10, handle: 4, front: true },
    { exe: "chrome.exe", pid: 10, handle: 5, front: false },
    { exe: "CalculatorApp.exe", pid: 11, handle: 6, front: false },
    { exe: "explorer.exe", pid: 12, handle: 7, front: false },
    { exe: "MyTool.exe", pid: 13, handle: 8, front: false },
  ];
  const choices = appChoices(raw, { platform: "win32", ownPid: 42 });
  assert.equal(choices.current, "Chrome");
  assert.deepEqual(choices.options, [
    { id: "open:Calculator", name: "Calculator" },
    { id: "open:Chrome", name: "Chrome" },
    { id: "open:Files", name: "Files" },
    { id: "open:My Tool", name: "My Tool" },
    // Known apps already open aren't offered a second time.
    { id: "known:notes", name: "Notes" },
    { id: "known:browser", name: "Browser" },
    { id: "known:edge", name: "Edge" },
    { id: "known:word", name: "Word" },
    { id: "known:excel", name: "Excel" },
    { id: "known:vscode", name: "VS Code" },
    { id: "known:whatsapp", name: "WhatsApp" },
    { id: "known:teams", name: "Teams" },
  ]);
  // The current app is reported and also offered as an open window.
  assert.ok(choices.options.some((app) => app.id === "open:Chrome"));
  // Only the id and the app name are in an option.
  for (const option of choices.options)
    assert.deepEqual(Object.keys(option).sort(), ["id", "name"]);
  const sent = JSON.stringify(choices);
  assert.ok(
    !/electron\.exe|CalculatorApp\.exe|chrome\.exe|MyTool\.exe/.test(sent),
  );
  assert.ok(!/handle|pid|title|Users|Private/.test(sent));
});

test("the front window names the current app even if its process is odd", () => {
  const choices = appChoices(
    [
      { exe: "CustomViewer.exe", pid: 9, handle: 1, front: true },
      { exe: "notepad.exe", pid: 10, handle: 2, front: false },
    ],
    { platform: "win32", ownPid: 1 },
  );
  assert.equal(choices.current, "Custom Viewer");
  assert.ok(choices.options.some((app) => app.id === "open:Custom Viewer"));
  assert.ok(choices.options.some((app) => app.id === "open:Notes"));
  // When Opensky itself is in front, no app is called current.
  const own = appChoices(
    [{ exe: "electron.exe", pid: 1, handle: 1, front: true }],
    { platform: "win32", ownPid: 1 },
  );
  assert.equal(own.current, "");
  // Other platforms still get their known apps and ignore odd raw entries.
  const mac = appChoices(null, { platform: "darwin", ownPid: 1 });
  assert.equal(mac.current, "");
  assert.ok(mac.options.some((app) => app.id === "known:browser"));
  assert.ok(!mac.options.some((app) => app.id === "known:excel"));
});
