// Temporary. Which windows receive a real click on this machine?
const { app, BrowserWindow, screen, systemPreferences } = require("electron");
const path = require("node:path");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const target = path.resolve(process.env.PROBE_TARGET);
app.whenReady().then(async () => {
  const win = process.platform === "win32";
  const driver = require(path.join(target, "app/native.js"));
  console.log(
    "PROBE",
    process.platform,
    process.getSystemVersion(),
    JSON.stringify(app.getGPUFeatureStatus()).slice(0, 200),
  );
  if (!win)
    console.log(
      "PROBE trusted",
      systemPreferences.isTrustedAccessibilityClient(false),
      "screen",
      systemPreferences.getMediaAccessStatus("screen"),
    );
  let user;
  if (win) {
    const lib = require(path.join(target, "node_modules/koffi")).load(
      "user32.dll",
    );
    user = {
      at: lib.func("intptr_t WindowFromPoint(int64_t)"),
      root: lib.func("intptr_t GetAncestor(intptr_t, uint32_t)"),
      style: lib.func("intptr_t GetWindowLongPtrW(intptr_t, int)"),
      affinity: lib.func("int GetWindowDisplayAffinity(intptr_t, void *)"),
    };
  }
  const back = new BrowserWindow({
    x: 100,
    y: 100,
    width: 900,
    height: 600,
    title: "back",
  });
  await back.loadURL(
    "data:text/html,<body style='margin:0;background:white'><script>let n=0;onmousedown=()=>n++</script>",
  );
  for (const transparent of [false, true])
    for (const guarded of [false, true])
      for (const focusable of [true, false])
        for (const grow of [false, true]) {
          const p = new BrowserWindow({
            focusable,
            frame: false,
            transparent,
            resizable: false,
            hasShadow: false,
            show: false,
            skipTaskbar: true,
            alwaysOnTop: true,
            x: 300,
            y: 250,
            width: 352,
            height: 200,
            webPreferences: { backgroundThrottling: false },
          });
          if (guarded) p.setContentProtection(true);
          p.setAlwaysOnTop(true, "floating");
          await p.loadURL(
            "data:text/html,<body style='margin:0;background:transparent'><div style='position:fixed;inset:0;background:%23335'></div><script>let n=0;onmousedown=()=>n++</script>",
          );
          if (grow) p.setBounds({ x: 300, y: 250, width: 352, height: 349 });
          p.showInactive();
          await wait(900);
          const dy = grow ? 265 : 150;
          const dip = { x: 300 + 258, y: 250 + dy };
          const place = win ? screen.dipToScreenPoint(dip) : dip;
          let facts = "";
          if (win) {
            const h = Number(p.getNativeWindowHandle().readBigUInt64LE());
            const hits = [];
            for (let y = 10; y < (grow ? 349 : 200); y += 30) {
              const q = screen.dipToScreenPoint({ x: 558, y: 250 + y });
              hits.push(
                user.root(user.at((BigInt(q.y) << 32n) | BigInt(q.x)), 2) === h
                  ? "#"
                  : ".",
              );
            }
            const b = Buffer.alloc(4);
            user.affinity(h, b);
            facts =
              hits.join("") +
              " exstyle 0x" +
              (Number(user.style(h, -20)) >>> 0).toString(16) +
              " affinity " +
              b.readUInt32LE();
          }
          await driver.move(place);
          await wait(60);
          await driver.click(place, "left", 1);
          await wait(250);
          console.log(
            "PROBE",
            JSON.stringify({ transparent, guarded, focusable, grow }),
            "panel got",
            await p.webContents.executeJavaScript("n"),
            "window behind got",
            await back.webContents
              .executeJavaScript("const k=n;n=0;k")
              .catch(() =>
                back.webContents.executeJavaScript("{const k=n;n=0;k}"),
              ),
            facts,
          );
          p.destroy();
          await wait(150);
        }
  app.exit(0);
});
setTimeout(() => process.exit(1), 90000);
