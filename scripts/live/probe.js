// Temporary. When does a window stop being on top?
const { app, BrowserWindow } = require("electron");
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
  for (const foreign of [false, true]) {
    const back = new BrowserWindow({
      x: 100,
      y: 100,
      width: 900,
      height: 600,
      title: "back",
    });
    back.focus();
    if (foreign) {
      spawn("notepad.exe", [], { stdio: "ignore" });
      await wait(3000);
    }
    for (const everywhere of [false, true])
      for (const focusable of [true, false])
        for (const grow of [false, true])
          for (const transparent of [true, false]) {
            const p = new BrowserWindow({
              focusable,
              frame: false,
              transparent,
              resizable: false,
              show: false,
              skipTaskbar: true,
              alwaysOnTop: true,
              x: 300,
              y: 250,
              width: 352,
              height: 200,
            });
            const h = Number(p.getNativeWindowHandle().readBigUInt64LE());
            const top = () => (Number(style(h, -20)) & 8 ? "T" : "-");
            let s = top();
            p.setContentProtection(true);
            s += top();
            p.setAlwaysOnTop(true, "floating");
            s += top();
            if (everywhere)
              p.setVisibleOnAllWorkspaces(true, {
                visibleOnFullScreen: true,
                skipTransformProcessType: true,
              });
            s += top();
            await p.loadURL("data:text/html,<body style='background:%23335'>");
            s += top();
            if (grow) p.setBounds({ x: 300, y: 250, width: 352, height: 349 });
            s += top();
            p.showInactive();
            s += top();
            await wait(500);
            s += top();
            console.log(
              "PROBE",
              JSON.stringify({
                foreign,
                front:
                  front() !==
                  Number(back.getNativeWindowHandle().readBigUInt64LE())
                    ? "other"
                    : "ours",
                everywhere,
                focusable,
                grow,
                transparent,
              }),
              "top after create/protect/top/everywhere/load/bounds/show/wait:",
              s,
            );
            p.destroy();
            await wait(100);
          }
  }
  app.exit(0);
});
setTimeout(() => process.exit(1), 120000);
