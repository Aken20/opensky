// Temporary. Does a full-screen overlay take the taskbar, and so a "floating"
// window, off the top?
const { app, BrowserWindow, screen } = require("electron");
const path = require("node:path");
const { spawn } = require("node:child_process");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const target = path.resolve(process.env.PROBE_TARGET);
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  const user = require(path.join(target, "node_modules/koffi")).load(
    "user32.dll",
  );
  const style = user.func("intptr_t GetWindowLongPtrW(intptr_t, int)");
  const find = user.func(
    "intptr_t FindWindowW(const char16_t *, const char16_t *)",
  );
  const is = (h) => (Number(style(h, -20)) & 8 ? "top" : "NOT top");
  const handle = (w) => Number(w.getNativeWindowHandle().readBigUInt64LE());
  const say = (name) => {
    for (const level of ["floating", "pop-up-menu", "screen-saver"]) {
      const p = new BrowserWindow({
        focusable: false,
        frame: false,
        transparent: true,
        show: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        x: 300,
        y: 100,
        width: 352,
        height: 200,
      });
      p.setAlwaysOnTop(true, level);
      p.showInactive();
      console.log(
        "PROBE",
        name,
        "| taskbar",
        is(find("Shell_TrayWnd", null)),
        "|",
        level,
        "panel",
        is(handle(p)),
        p.isAlwaysOnTop(),
      );
      p.destroy();
    }
  };
  spawn("notepad.exe", [], { stdio: "ignore" });
  await wait(2500);
  say("no overlay");
  const overlay = new BrowserWindow({
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    ...screen.getPrimaryDisplay().bounds,
  });
  overlay.setAlwaysOnTop(true, "floating");
  overlay.setIgnoreMouseEvents(true);
  await wait(500);
  say("overlay made, hidden");
  overlay.showInactive();
  await wait(600);
  say("overlay shown");
  overlay.hide();
  await wait(600);
  say("overlay hidden again");
  overlay.setBounds({
    ...overlay.getBounds(),
    height: overlay.getBounds().height - 2,
  });
  overlay.showInactive();
  await wait(600);
  say("overlay shown, two pixels short");
  app.exit(0);
});
setTimeout(() => process.exit(1), 60000);
