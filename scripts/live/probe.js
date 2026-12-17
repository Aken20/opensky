// Temporary. Can a program that isn't in front put a new window on top?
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
  const front = user.func("intptr_t GetForegroundWindow()");
  const focus = user.func("int SetForegroundWindow(intptr_t)");
  const driver = require(path.join(target, "app/native.js"));
  const handle = (w) => Number(w.getNativeWindowHandle().readBigUInt64LE());
  const make = () => {
    const p = new BrowserWindow({
      focusable: false,
      frame: false,
      transparent: true,
      show: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      x: 700,
      y: 300,
      width: 352,
      height: 200,
    });
    const s = Number(style(handle(p), -20)) & 8 ? "top" : "NOT top";
    p.showInactive();
    return [
      p,
      s + " then " + (Number(style(handle(p), -20)) & 8 ? "top" : "NOT top"),
    ];
  };
  const back = new BrowserWindow({
    x: 60,
    y: 60,
    width: 500,
    height: 400,
    title: "back",
  });
  const say = (name) => {
    const [p, s] = make();
    console.log("PROBE", name, "front is ours:", front() === handle(back), s);
    p.destroy();
  };
  back.focus();
  await wait(500);
  say("own window in front");
  spawn("notepad.exe", [], { stdio: "ignore" });
  await wait(2500);
  const note = front();
  say("started Notepad");
  const at = (x, y) => screen.dipToScreenPoint({ x, y });
  driver.move(at(300, 300));
  driver.click(at(300, 300), "left", 1);
  await wait(500);
  say("clicked back on ours");
  focus(note);
  await wait(500);
  say("handed over with SetForegroundWindow");
  for (const s of [1, 3]) {
    await wait(s * 1000);
    say("waited " + s + " s more");
  }
  const first = new BrowserWindow({
    focusable: false,
    frame: false,
    transparent: true,
    show: false,
    alwaysOnTop: true,
    x: 900,
    y: 500,
    width: 60,
    height: 60,
  });
  first.showInactive();
  await wait(200);
  say("with another topmost window of ours shown");
  app.exit(0);
});
setTimeout(() => process.exit(1), 60000);
