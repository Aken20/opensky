// The hands and eyes of the live test. This runs in its own process and only
// uses what any Windows program can: SendInput, the pointer and window titles.
// Nothing here talks to Opensky.
const { setTimeout: wait } = require("node:timers/promises");
const { execFileSync } = require("node:child_process");

module.exports = function windows(ffi) {
  const user = ffi.load("user32.dll");
  const f = (signature) => user.func(signature);
  // Must come first, or Windows reports scaled coordinates to this process.
  f("int SetProcessDpiAwarenessContext(intptr_t)")(-4);

  const send = f("uint32_t SendInput(uint32_t, const void *, int)");
  const foreground = f("intptr_t GetForegroundWindow()");
  const held = f("int16_t GetAsyncKeyState(int)");
  const findNext = f(
    "intptr_t FindWindowExW(intptr_t, intptr_t, const char16_t *, const char16_t *)",
  );
  const className = f("int GetClassNameW(intptr_t, void *, int)");
  const titleOf = f("int GetWindowTextW(intptr_t, void *, int)");
  const rectOf = f("int GetWindowRect(intptr_t, void *)");
  const pidOf = f("uint32_t GetWindowThreadProcessId(intptr_t, void *)");
  const visible = f("int IsWindowVisible(intptr_t)");
  const exists = f("int IsWindow(intptr_t)");
  const zoomed = f("int IsZoomed(intptr_t)");
  const place = f(
    "int SetWindowPos(intptr_t, intptr_t, int, int, int, int, uint32_t)",
  );
  const fromPoint = f("intptr_t WindowFromPoint(int64_t)");
  const topOf = f("intptr_t GetAncestor(intptr_t, uint32_t)");
  const cursor = f("int GetCursorPos(void *)");
  const metric = f("int GetSystemMetrics(int)");
  const post = f("int PostMessageW(intptr_t, uint32_t, uintptr_t, intptr_t)");
  const ask = f(
    "intptr_t SendMessageTimeoutW(intptr_t, uint32_t, uintptr_t, void *, uint32_t, uint32_t, void *)",
  );
  const hitTest = f(
    "intptr_t SendMessageTimeoutW(intptr_t, uint32_t, uintptr_t, intptr_t, uint32_t, uint32_t, void *)",
  );
  const parameters = f(
    "int SystemParametersInfoW(uint32_t, uint32_t, intptr_t, uint32_t)",
  );
  const displayMode = f(
    "int ChangeDisplaySettingsExW(const char16_t *, void *, intptr_t, uint32_t, intptr_t)",
  );
  const currentMode = f(
    "int EnumDisplaySettingsW(const char16_t *, uint32_t, void *)",
  );
  const dpi = f("uint32_t GetDpiForWindow(intptr_t)");
  const systemDpi = f("uint32_t GetDpiForSystem()");

  const text = (call, window) => {
    const buffer = Buffer.alloc(1024);
    return buffer.toString("utf16le", 0, call(window, buffer, 512) * 2);
  };
  const rect = (window) => {
    const b = Buffer.alloc(16);
    if (!rectOf(window, b)) return null;
    const [left, top, right, bottom] = [0, 4, 8, 12].map((i) =>
      b.readInt32LE(i),
    );
    return { left, top, right, bottom };
  };
  function describe(window) {
    if (!window) return null;
    const pid = Buffer.alloc(4);
    pidOf(window, pid);
    return {
      window,
      pid: pid.readUInt32LE(),
      class: text(className, window),
      title: text(titleOf, window),
    };
  }
  function windowsOpen() {
    const list = [];
    for (let w = 0, i = 0; i < 2000; i++) {
      w = findNext(0, w, null, null);
      if (!w) break;
      if (visible(w)) list.push(describe(w));
    }
    return list;
  }

  const longOf = f("intptr_t GetWindowLongPtrW(intptr_t, int)");
  function own(pid) {
    const list = [];
    for (let w = 0, i = 0; i < 3000; i++) {
      w = findNext(0, w, null, null);
      if (!w) break;
      const d = describe(w);
      if (d.pid !== pid || !/Chrome_Widget/.test(d.class)) continue;
      const r = rect(w);
      const hits = [];
      for (let y = r.top + 10; y < r.bottom; y += 30)
        hits.push(
          topOf(fromPoint((BigInt(y) << 32n) | BigInt(r.left + 258)), 2) === w
            ? "#"
            : ".",
        );
      list.push(
        `${w} ${d.title} visible=${visible(w)} style=${(Number(longOf(w, -16)) >>> 0).toString(16)} ex=${(Number(longOf(w, -20)) >>> 0).toString(16)} ${Object.values(r)} ${hits.join("").slice(0, 40)}`,
      );
    }
    return list;
  }

  // Temporary: every change of a program's newest window, as it happens.
  function history(pid, known) {
    const seen = [];
    const start = performance.now();
    let last = "";
    return {
      seen,
      look() {
        for (let w = 0, i = 0; i < 3000; i++) {
          w = findNext(0, w, null, null);
          if (!w) return;
          if (known.has(w)) continue;
          const d = describe(w);
          if (d.pid !== pid || !/Chrome_Widget/.test(d.class)) continue;
          const now = `${w} top=${!!(Number(longOf(w, -20)) & 8)} shown=${visible(w)} ${Object.values(rect(w))} front=${describe(foreground())?.title}`;
          if (now !== last)
            seen.push(Math.round(performance.now() - start) + " " + now);
          last = now;
        }
      },
      all: () => {
        const set = new Set();
        for (let w = 0, i = 0; i < 3000; i++) {
          w = findNext(0, w, null, null);
          if (!w) break;
          set.add(w);
        }
        return set;
      },
    };
  }

  const extended = new Set([33, 34, 35, 36, 37, 38, 39, 40, 46]);
  function key(code, down) {
    const b = Buffer.alloc(40);
    b.writeUInt32LE(1);
    b.writeUInt16LE(code, 8);
    b.writeUInt32LE((extended.has(code) ? 1 : 0) | (down ? 0 : 2), 12);
    if (!send(1, b, 40)) throw Error("SendInput refused a key");
  }
  async function press(codes, hold = 60) {
    for (const code of codes) key(code, true);
    await wait(hold);
    for (const code of [...codes].reverse()) key(code, false);
  }
  // Letters, digits and spaces, at the pace of a quick typist.
  async function type(words) {
    for (const c of words) {
      const code = c.toUpperCase().charCodeAt(0);
      const capital = c !== c.toLowerCase();
      if (capital) key(16, true);
      key(code, true);
      await wait(8);
      key(code, false);
      if (capital) key(16, false);
      await wait(8);
    }
  }
  function mouse(flags, x = 0, y = 0) {
    const b = Buffer.alloc(40);
    b.writeInt32LE(x, 8);
    b.writeInt32LE(y, 12);
    b.writeUInt32LE(flags, 20);
    if (!send(1, b, 40)) throw Error("SendInput refused the mouse");
  }
  function moveTo(x, y) {
    const width = metric(0),
      height = metric(1);
    mouse(
      0x8001,
      Math.ceil((x * 65536) / width),
      Math.ceil((y * 65536) / height),
    );
  }
  async function click(x, y, hold = 60) {
    moveTo(x, y);
    await wait(40);
    mouse(2);
    await wait(hold);
    mouse(4);
  }
  const pointer = () => {
    const b = Buffer.alloc(8);
    cursor(b);
    return { x: b.readInt32LE(0), y: b.readInt32LE(4) };
  };

  // What is in front, read as fast as Windows answers, for a short time. This
  // shows the moments in which Windows reports no window at all.
  function watchForeground(ms) {
    const start = performance.now();
    const seen = [];
    let now;
    while ((now = performance.now() - start) < ms) {
      const window = foreground();
      if (seen.at(-1)?.window !== window)
        seen.push({ at: +now.toFixed(2), window });
      const until = performance.now() + 0.2;
      while (performance.now() < until);
    }
    return seen;
  }

  function content(window) {
    const buffer = Buffer.alloc(8192),
      result = Buffer.alloc(8);
    ask(window, 0x000d, 4096, buffer, 2, 1000, result);
    return buffer.toString("utf16le", 0, Number(result.readBigUInt64LE()) * 2);
  }
  // Which part of a window Windows sees at a point: 9 is Maximize, 20 is Close.
  function partAt(window, x, y) {
    const result = Buffer.alloc(8);
    const point = ((y & 0xffff) << 16) | (x & 0xffff);
    hitTest(window, 0x0084, 0, point, 2, 1000, result);
    return Number(result.readBigInt64LE());
  }
  function closeButton(window) {
    const { left, right, top } = rect(window);
    const y = top + Math.round((16 * dpi(window)) / 96);
    const xs = [];
    for (let x = left; x < right; x++)
      if (partAt(window, x, y) === 20) xs.push(x);
    if (!xs.length) return null;
    return { x: Math.round((xs[0] + xs.at(-1)) / 2), y, from: xs[0] };
  }
  function child(window, ...classes) {
    for (const name of classes) {
      const direct = findNext(window, 0, name, null);
      if (direct) return direct;
    }
    for (let w = 0; (w = findNext(window, w, null, null));) {
      const deeper = child(w, ...classes);
      if (deeper) return deeper;
    }
    return 0;
  }

  function resolution(width, height) {
    const mode = Buffer.alloc(220); // DEVMODEW
    mode.writeUInt16LE(220, 68);
    currentMode(null, 0xffffffff, mode);
    mode.writeUInt32LE(0x180000, 72); // Width and height.
    mode.writeUInt32LE(width, 172);
    mode.writeUInt32LE(height, 176);
    return displayMode(null, mode, 0, 0, 0);
  }
  // The same step that the Scale list in Windows Settings takes.
  const scaleSteps = (steps) => parameters(0x009f, steps >>> 0, 0, 1);

  function screenshot(file) {
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `Add-Type -AssemblyName System.Drawing
         Add-Type '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();' -Name Dpi -Namespace Live
         [void][Live.Dpi]::SetProcessDPIAware()
         $b = New-Object Drawing.Bitmap ${metric(0)}, ${metric(1)}
         [Drawing.Graphics]::FromImage($b).CopyFromScreen(0, 0, 0, 0, $b.Size)
         $b.Save($env:LIVE_SHOT)`,
      ],
      { env: { ...process.env, LIVE_SHOT: file }, stdio: "ignore" },
    );
  }

  return {
    wait,
    key,
    press,
    type,
    click,
    moveTo,
    nudge: (x, y) => mouse(1, x, y),
    pointer,
    held: (code) => held(code) < 0,
    foreground,
    describe,
    windowsOpen,
    watchForeground,
    content,
    own,
    history,
    child,
    closeButton,
    rect,
    exists: (w) => !!exists(w),
    visible: (w) => !!visible(w),
    zoomed: (w) => !!zoomed(w),
    // Stays above the browser, so there's something to click on.
    place: (w, x, y, width, height) => place(w, -1, x, y, width, height, 0x40),
    // The window a click at this point goes to.
    windowAt: (x, y) => {
      const point = (BigInt(y) << 32n) | BigInt(x);
      return describe(topOf(fromPoint(point), 2));
    },
    close: (w) => post(w, 0x0010, 0, 0),
    dpi,
    systemDpi,
    size: () => ({ width: metric(0), height: metric(1) }),
    resolution,
    scaleSteps,
    screenshot,
  };
};
