const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const { EventEmitter } = require("node:events");
const { setImmediate: tick } = require("node:timers/promises");
// Read before the stand-in below replaces the module.
const { unnamed, planStopped } = require("../app/jev-client");

function loadCommand(t, Client, driver = {}, cursor, options = {}) {
  const ipcMain = new EventEmitter();
  ipcMain.handle = () => {};
  if (driver.gnome) t.after(() => ipcMain.emit("stop", {}));
  // Load the real command handler with no desktop, credentials, or provider.
  function stub(name, exports) {
    const id = require.resolve(name);
    const original = require.cache[id];
    require.cache[id] = { loaded: true, exports };
    t.after(() => {
      if (original) require.cache[id] = original;
      else delete require.cache[id];
    });
  }
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1000, height: 800 },
    scaleFactor: 1,
  };
  stub("electron", {
    ipcMain,
    app: {
      commandLine: { appendSwitch() {} },
      relaunch() {},
      exit() {},
      requestSingleInstanceLock: () => false,
      quit() {},
      on() {},
    },
    globalShortcut: { isRegistered: () => true, unregister() {} },
    screen: {
      getCursorScreenPoint: cursor,
      getPrimaryDisplay: () => display,
      getAllDisplays: () => [display],
      dipToScreenRect: (_, rect) => rect,
    },
    systemPreferences: { isTrustedAccessibilityClient: () => true },
    // A stand-in for the picture the app resizes before it sends one.
    nativeImage: {
      createFromDataURL: () => ({
        getSize: () => ({ width: 1000, height: 800 }),
        toJPEG: () => Buffer.from("resized picture"),
      }),
    },
  });
  stub("../app/updates", { Updates: class {} });
  stub("../app/native", driver);
  stub("../app/linux", { linux: () => driver });
  stub("../app/controls/platform", {
    platformAccess: () => options.access ?? { close() {} },
  });
  if (options.approve) {
    stub("../app/controls/review", {
      approve: options.approve,
      reviewing: () => false,
      patchMatches: () => true,
    });
    stub("../app/controls/front", {
      frontApp: () => ({ name: "Editor", pid: 42 }),
      keepFront: () => ({ stop() {} }),
    });
  }
  stub("../app/providers", {
    takeProviderEnvironment: () => ({}),
    // The TypeSafe key, when the app was started for Jev.
    jevLaunch: () => options.jev ?? "",
    jevSight: () => options.sight === true,
    availableKey: () => (options.nothingSaved ? undefined : "chatgpt"),
    readKey: (id) => options.keys?.[id] ?? options.savedKey ?? "",
    modelSettings: () => options.models ?? {},
    slots: options.slots ?? {},
  });
  stub("../app/codex", { Subscription: Client });
  if (options.JevClient)
    stub("../app/jev-client", {
      JevClient: options.JevClient,
      unnamed,
      planStopped,
    });
  const main = require.resolve("../app/main");
  // A real command must come from the bar's main frame.
  const ends = new EventEmitter();
  const webContents = {
    mainFrame: {},
    send(_channel, name, data) {
      (webContents.sent ??= []).push([name, data]);
      if (name === "end") {
        webContents.last = data;
        ends.emit("end", data);
      }
    },
  };
  const fakeBar = {
    webContents,
    isDestroyed: () => false,
    isFocused: () => false,
  };
  compileFunction(
    fs.readFileSync(main, "utf8") +
      `
      bar=fakeBar;
      visibility={park(){},restore(){}};
      guard.read=async()=>"same";
      if (saved) config={...config,...saved};
    `,
    ["require", "__dirname", "fakeBar", "saved"],
    { filename: main },
  )(createRequire(main), path.dirname(main), fakeBar, options.config);
  const [command] = ipcMain.listeners("command");
  const submit = (event, input) =>
    command(
      { sender: webContents, senderFrame: webContents.mainFrame, ...event },
      input,
    );
  const [next] = ipcMain.listeners("next");
  submit.last = () => webContents.last;
  submit.sent = () => webContents.sent ?? [];
  submit.next = (act) =>
    new Promise((resolve) => {
      ends.once("end", resolve);
      next({ sender: webContents }, act);
    });
  submit.stop = () => ipcMain.emit("stop", {});
  return submit;
}

test("a late typed command failure cannot stop its replacement", async (t) => {
  const attempts = [];
  const errors = [];
  let restartOnAsk = false;
  class Client {
    constructor(_, callbacks) {
      this.interrupt = callbacks.cancel;
    }
    ask() {
      if (restartOnAsk) this.interrupt();
      const attempt = Promise.withResolvers();
      attempts.push(attempt);
      return attempt.promise;
    }
    fail(message) {
      errors.push(message);
    }
  }
  const command = loadCommand(t, Client);
  const first = command({}, "Describe this picture");
  await tick();
  const second = command({}, "Describe the other picture");
  await tick();
  assert.equal(attempts.length, 2);
  attempts[0].reject(Error("stale"));
  await first;
  assert.deepEqual(errors, []);
  attempts[1].reject(Error("current"));
  await second;
  assert.deepEqual(errors, ["current"]);

  // OpenAI Realtime interrupts synchronously at the start of ask().
  restartOnAsk = true;
  const third = command({}, "Describe the last picture");
  await tick();
  attempts[2].reject(Error("current after restart"));
  await third;
  assert.deepEqual(errors, ["current", "current after restart"]);
});

test("only a held Enter waits and takeover prevents dispatch", async (t) => {
  const attempts = [];
  class Client {
    constructor(_, callbacks) {
      this.interrupt = callbacks.cancel;
    }
    async ask(text) {
      attempts.push(text);
    }
  }
  let active = "first-window";
  let x = 0;
  let held = true;
  let change;
  const checks = [];
  const driver = {
    active: () => active,
    enterHeld: () => held,
    async waitForEnterRelease({ interrupted }) {
      checks.push(interrupted());
      change();
      const paused = interrupted();
      checks.push(paused);
      if (paused) throw Error("Paused · You took control");
    },
  };
  const command = loadCommand(t, Client, driver, () => ({ x, y: 0 }));
  change = () => (active = "replacement-window");
  await command({}, "Describe the first picture");
  assert.deepEqual(attempts, []);
  // Only Linux shares one pointer with the person, so only there a moving
  // mouse takes over.
  const shared = process.platform === "linux";
  change = () => (x += 80);
  await command({}, "Describe the second picture");
  assert.deepEqual(checks, [false, true, false, shared]);
  assert.equal(attempts.length, shared ? 0 : 1);
  attempts.length = 0;

  change = () => (held = false);
  await command({}, "Describe the third picture");
  // A button submit may have no foreground window as the bar blurs.
  active = null;
  await command({}, "Describe the fourth picture");
  assert.deepEqual(checks, [false, true, false, shared, false, false]);
  assert.deepEqual(attempts, [
    "Describe the third picture",
    "Describe the fourth picture",
  ]);
});

test("GNOME asks to share for workflow replay only", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "workflows-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "workflows.json");
  let requests = 0;
  const driver = {
    gnome: true,
    ready: () => true,
    async open() {
      requests++;
      throw Error("Sharing declined");
    },
  };
  const command = loadCommand(t, null, driver);
  const getPath = t.mock.fn(() => directory);
  require("electron").app.getPath = getPath;
  await command({}, 'save workflow demo ["scroll down"]');
  await command({}, "Please list workflows");
  await command({}, "delete workflow");
  assert.equal(requests, 0);
  assert.equal(getPath.mock.callCount(), 3);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {
    demo: ["scroll down"],
  });

  await command({}, "Run workflow demo");
  assert.equal(requests, 1);
  assert.equal(getPath.mock.callCount(), 3);

  await command({}, "delete workflow demo");
  assert.equal(requests, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {});
});

test("a different window or nested frame cannot submit a typed or browser command", async (t) => {
  const attempted = [];
  class Client {
    constructor(_, callbacks) {
      this.interrupt = callbacks.cancel;
    }
    async ask(text) {
      attempted.push(text);
    }
  }
  const command = loadCommand(t, Client);
  for (const event of [
    { sender: {} },
    { senderFrame: {} },
    { sender: null },
    { senderFrame: null },
  ]) {
    await command(event, "Describe the screen");
    await command(event, "browser type Search = test");
  }
  assert.deepEqual(attempted, []);
  await command({}, "Describe the second screen");
  assert.deepEqual(attempted, ["Describe the second screen"]);
});

test("retrying a numbered command stays local after its badges disappear", async (t) => {
  const asked = [],
    prompts = [],
    presses = [];
  let voice,
    onEndReason = "cancel",
    pause = false;
  class Client {
    constructor(_, callbacks) {
      voice = callbacks;
      this.interrupt = callbacks.cancel;
      this.done = callbacks.done;
    }
    async ask(text) {
      asked.push(text);
      this.done("ok");
    }
    close() {}
  }
  const driver = {
    active: () => "editor",
    monitorPixels: (bounds) => bounds,
    cursorPixels: () => ({ x: 0, y: 0 }),
    typing: () => false,
    enterHeld: () => pause,
    async waitForEnterRelease() {
      throw Error("Paused · The target changed. Ask again.");
    },
    click: () => presses.push("click"),
  };
  const access = {
    close() {},
    async run(method) {
      if (method === "snapshot")
        return {
          window: "editor",
          controls: [100, 400].map((x) => ({
            id: String(x),
            role: "button",
            name: "Save",
            x,
            y: 50,
            width: 60,
            height: 30,
          })),
        };
      if (method === "matches") return true;
      presses.push(method);
      return true;
    },
  };
  const submit = loadCommand(t, Client, driver, () => ({ x: 0, y: 0 }), {
    access,
    approve: async (proposal, _, { onEnd }) => {
      prompts.push(proposal.item.number);
      onEnd(onEndReason, "Click Save?");
      return false;
    },
  });
  t.after(submit.stop);
  const missing = {
    kind: "note",
    text: "No matching number. Try “show numbers”.",
  };
  for (const why of ["cancel", "timeout"]) {
    onEndReason = why;
    await submit({}, "show numbers");
    await submit({}, "click 2");
    const { notice } = submit.last();
    assert.equal(notice?.id, why === "cancel" ? "cancelled" : "timeout");
    assert.equal(notice.right.act, "carry");
    await submit.next(notice.right.act);
    assert.deepEqual(asked, []);
    assert.deepEqual(submit.last(), missing);
  }
  assert.deepEqual(prompts, [2, 2]);
  // These mean something else once the badges are gone. An interrupted
  // selection must never turn into a plain click or a model request.
  for (const text of ["click", "click # 2", "click Save"]) {
    await submit({}, "show numbers");
    pause = true;
    await submit({}, text);
    pause = false;
    assert.equal(submit.last().notice?.right.act, "carry");
    for (const retry of ["carry", "retry"]) {
      await submit.next(retry);
      assert.deepEqual(submit.last(), missing);
    }
  }
  assert.deepEqual(asked, []);
  assert.deepEqual(presses, []);
  await submit({}, "Describe this picture");
  await submit.next("carry");
  // Local speech recognition checks workflows before numbered controls.
  // A new spoken selection must replace the earlier model request.
  for (const text of ["show numbers", "click Save"]) {
    assert.equal(voice.workflow(text), undefined);
    await voice.numbers(text);
  }
  await submit.next("carry");
  assert.deepEqual(submit.last(), missing);
  assert.deepEqual(presses, []);
  assert.deepEqual(asked, [
    "Describe this picture",
    "Carry on with this request. Part of it may already be done, so look at the screen first: Describe this picture",
  ]);
});

test("started for Jev, a typed request goes to Jev and not the saved connection", async (t) => {
  const made = [];
  const client = (name) =>
    class {
      constructor(key, callbacks) {
        made.push({ name, key, callbacks });
      }
      ask(text) {
        made.at(-1).asked = text;
        return Promise.resolve();
      }
      fail() {}
    };
  const jev = loadCommand(t, client("saved"), {}, undefined, {
    jev: "k-test",
    JevClient: client("jev"),
    // A saved connection with its own key and model. Neither may reach Jev.
    savedKey: "saved-key",
    models: { chatgpt: "saved-model" },
    slots: { chatgpt: "secret" },
  });
  await jev({}, "Turn on dark mode");
  assert.equal(made.length, 1);
  assert.equal(made[0].name, "jev");
  assert.equal(made[0].key, "k-test");
  assert.equal(made[0].asked, "Turn on dark mode");
  // It gets the guard's controls and no model from the saved connection.
  assert.equal(typeof made[0].callbacks.listed, "function");
  assert.equal(made[0].callbacks.model, undefined);
  assert.deepEqual(await made[0].callbacks.listed("no such picture"), []);
  // Started for names only, it has no way to hand Jev a picture.
  assert.equal(made[0].callbacks.sight, undefined);
});

test("only a launch for sight gives Jev a way to get a picture", async (t) => {
  const made = [];
  class Jev {
    constructor(_, callbacks) {
      made.push(callbacks);
    }
    ask() {
      return Promise.resolve();
    }
    fail() {}
  }
  const none = class {
    constructor(_, callbacks) {
      made.push(callbacks);
    }
    ask() {
      return Promise.resolve();
    }
    fail() {}
  };
  const sight = loadCommand(t, none, {}, undefined, {
    jev: "k-test",
    sight: true,
    JevClient: Jev,
  });
  await sight({}, "Press play");
  assert.equal(typeof made[0].sight, "function");
  // The flag for sight without the Jev launch gives no client a picture.
  const saved = loadCommand(t, none, {}, undefined, {
    sight: true,
    JevClient: Jev,
  });
  await saved({}, "Press play");
  assert.equal(made[1].sight, undefined);
});

test("without that launch, the saved connection answers", async (t) => {
  const made = [];
  const client = (name) =>
    class {
      constructor(key) {
        made.push({ name, key });
      }
      ask() {
        return Promise.resolve();
      }
      fail() {}
    };
  const saved = loadCommand(t, client("saved"), {}, undefined, {
    JevClient: client("jev"),
  });
  await saved({}, "Turn on dark mode");
  assert.deepEqual(made, [{ name: "saved", key: "" }]);
});

test("started for Jev with nothing saved, a typed request still reaches Jev", async (t) => {
  const made = [];
  class Jev {
    constructor(key) {
      made.push(key);
    }
    ask() {
      return Promise.resolve();
    }
    fail() {}
  }
  const none = class {
    constructor() {
      made.push("saved");
    }
  };
  // A saved connection that needs a key and has none must not block Jev.
  const command = loadCommand(t, none, {}, undefined, {
    jev: "k-test",
    JevClient: Jev,
    nothingSaved: true,
    slots: { chatgpt: "secret" },
  });
  await command({}, "Turn on dark mode");
  assert.deepEqual(made, ["k-test"]);
});

test("chosen in Settings, Jev answers with its saved key and sees only when allowed", async (t) => {
  const made = [];
  const client = (name) =>
    class {
      constructor(key, callbacks) {
        made.push({ name, key, callbacks });
      }
      ask(text) {
        made.at(-1).asked = text;
        return Promise.resolve();
      }
      fail() {}
    };
  const chosen = (config) =>
    loadCommand(t, client("other"), {}, undefined, {
      JevClient: client("jev"),
      savedKey: "apikey_saved",
      slots: { jev: "typesafeSecret" },
      models: { jev: "jev-1.16.0" },
      config: { provider: "jev", shareControls: true, ...config },
    });
  await chosen()({}, "Turn on dark mode");
  assert.equal(made[0].name, "jev");
  assert.equal(made[0].key, "apikey_saved");
  assert.equal(made[0].asked, "Turn on dark mode");
  assert.equal(made[0].callbacks.model, undefined);
  assert.equal(typeof made[0].callbacks.switchApp, "function");
  // Pictures need their own yes.
  assert.equal(made[0].callbacks.sight, undefined);
  await chosen({ jevSight: true })({}, "Press play");
  assert.equal(typeof made[1].callbacks.sight, "function");
});

test("with Share button names off, Jev is never asked and the bar says why", async (t) => {
  const made = [];
  class Jev {
    constructor() {
      made.push(this);
    }
    ask() {
      return Promise.resolve();
    }
    fail() {}
  }
  const stopped = loadCommand(t, Jev, {}, undefined, {
    JevClient: Jev,
    savedKey: "apikey_saved",
    slots: { jev: "typesafeSecret" },
    config: { provider: "jev", shareControls: false, jevSight: true },
  });
  await stopped({}, "Turn on dark mode");
  assert.equal(made.length, 0);
  const { kind, notice } = stopped.last();
  assert.equal(kind, "notice");
  assert.equal(notice.title, "Jev needs button names");
  // The request is over: the bar was reset after it started working, so
  // it isn't left working behind the notice.
  const names = stopped.sent().map(([name]) => name);
  assert(names.lastIndexOf("reset") > names.lastIndexOf("busy"));
  assert(names.lastIndexOf("end") > names.lastIndexOf("reset"));
  assert.deepEqual(notice.right, {
    label: "Open Settings",
    act: "settings",
    page: "more",
  });
});

test("when names aren’t enough and pictures are off, the bar offers the picture switch", async (t) => {
  const missing =
    "The control for this isn’t in the list Opensky can read. Nothing was done.";
  class Jev {
    constructor(_, callbacks) {
      this.callbacks = callbacks;
    }
    ask() {
      this.callbacks.error(missing);
      return Promise.resolve();
    }
    fail() {}
    close() {}
  }
  const chosen = (config) =>
    loadCommand(t, Jev, {}, undefined, {
      JevClient: Jev,
      savedKey: "apikey_saved",
      slots: { jev: "typesafeSecret" },
      config: { provider: "jev", shareControls: true, ...config },
    });
  const off = chosen();
  await off({}, "Open the first result");
  assert.equal(off.last().notice.title, "Jev can’t find that by name");
  assert.match(
    off.last().notice.text,
    /sends a picture of your screen to TypeSafe/,
  );
  assert.deepEqual(off.last().notice.right, {
    label: "Open Settings",
    act: "settings",
    page: "more",
  });
  // With pictures already allowed there is nothing to offer.
  const on = chosen({ jevSight: true });
  await on({}, "Open the first result");
  assert.equal(on.last().notice.title, "That didn’t work");
  // Started from a terminal, Settings has no switch for it.
  const started = loadCommand(t, Jev, {}, undefined, {
    jev: "k-test",
    JevClient: Jev,
  });
  await started({}, "Open the first result");
  assert.equal(started.last().notice.title, "That didn’t work");
});

// “Plan from a picture”: a vision model on OpenRouter plans, Jev does the steps.
function hybrid(t, { config, keys, ...options } = {}) {
  const made = [];
  class Jev {
    constructor(key, callbacks) {
      made.push({ key, callbacks });
    }
    ask() {
      return Promise.resolve();
    }
    fail() {}
    close() {}
  }
  const command = loadCommand(t, Jev, {}, undefined, {
    JevClient: Jev,
    slots: { jev: "typesafeSecret", openrouter: "routerSecret" },
    keys: { jev: "apikey_typesafe", openrouter: "sk-or-router", ...keys },
    models: { openrouter: "thinkingmachines/inkling-2-mini" },
    config: {
      provider: "jev",
      shareControls: true,
      jevPlanner: true,
      ...config,
    },
    ...options,
  });
  return { command, made };
}

test("Jev gets a planner only with the switch on, Share button names on and Jev as the saved AI", async (t) => {
  const planner = async (options) => {
    const { command, made } = hybrid(t, options);
    await command({}, "Turn on dark mode");
    return made[0].callbacks.planner;
  };
  assert.equal(typeof (await planner()), "function");
  for (const config of [
    { jevPlanner: false },
    { jevPlanner: undefined },
    // Only the switch itself counts, not something that looks like yes.
    { jevPlanner: "true" },
    { jevPlanner: 1 },
    { provider: "chatgpt" },
  ])
    assert.equal(await planner({ config }), undefined, JSON.stringify(config));
  // Started from a terminal, Settings has no switch for it.
  assert.equal(await planner({ jev: "k-test" }), undefined);
  // Pictures to TypeSafe are a separate yes, and neither needs the other.
  const { command, made } = hybrid(t);
  await command({}, "Turn on dark mode");
  assert.equal(made[0].callbacks.sight, undefined);
  assert.equal(typeof made[0].callbacks.planner, "function");
});

test("with Share button names off, nothing is planned and nothing is sent", async (t) => {
  const fetched = t.mock.method(globalThis, "fetch", async () =>
    assert.fail("sent something"),
  );
  const { command, made } = hybrid(t, { config: { shareControls: false } });
  await command({}, "search for 10 lofi beats in youtube");
  assert.equal(made.length, 0);
  assert.equal(command.last().notice.title, "Jev needs button names");
  assert.equal(fetched.mock.callCount(), 0);
});

test("the plan is asked of OpenRouter alone, with its own key, the saved model and one resized picture", async (t) => {
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    sent.push({ url: String(url), init });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                possible: true,
                steps: [
                  "Open Chrome",
                  "Click the search box",
                  'Type "10 lofi beats"',
                  "Press Enter",
                ],
              }),
            },
          },
        ],
      }),
    };
  });
  const { command, made } = hybrid(t);
  await command({}, "Turn on dark mode");
  const plan = await made[0].callbacks.planner(
    "search for 10 lofi beats in youtube",
    { frame: "data:image/jpeg;base64,c2NyZWVu" },
  );
  assert.deepEqual(plan.steps, [
    "Open Chrome",
    "Click the search box",
    'Type "10 lofi beats"',
    "Press Enter",
  ]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(sent[0].init.redirect, "error");
  assert.equal(sent[0].init.headers.Authorization, "Bearer sk-or-router");
  const text = sent[0].init.body;
  // Jev’s own key belongs to TypeSafe and goes nowhere else.
  assert.ok(!text.includes("apikey_typesafe"));
  assert.ok(!JSON.stringify(sent[0].init.headers).includes("apikey_typesafe"));
  const body = JSON.parse(text);
  assert.equal(body.model, "thinkingmachines/inkling-2-mini");
  assert.deepEqual(body.provider, { only: ["deepinfra"] });
  const pictures = body.messages
    .flatMap((message) =>
      Array.isArray(message.content) ? message.content : [],
    )
    .filter((part) => part.type === "image_url");
  assert.equal(pictures.length, 1);
  // The copy sized for the model, not the picture the app keeps.
  assert.equal(
    pictures[0].image_url.url,
    "data:image/jpeg;base64," +
      Buffer.from("resized picture").toString("base64"),
  );
  assert.ok(!text.includes("c2NyZWVu"));
});

test("without an OpenRouter key the planner sends nothing", async (t) => {
  const fetched = t.mock.method(globalThis, "fetch", async () =>
    assert.fail("sent something"),
  );
  const { command, made } = hybrid(t, { keys: { openrouter: "" } });
  await command({}, "Turn on dark mode");
  await assert.rejects(
    made[0].callbacks.planner("search for cats", {
      frame: "data:image/jpeg;base64,c2NyZWVu",
    }),
    /OpenRouter key/,
  );
  assert.equal(fetched.mock.callCount(), 0);
});

test("when a planned step fails, the bar says which step and that nothing more was done", async (t) => {
  const failing = (message, config) => {
    class Jev {
      constructor(_, callbacks) {
        this.callbacks = callbacks;
      }
      ask() {
        this.callbacks.error(message);
        return Promise.resolve();
      }
      fail() {}
      close() {}
    }
    return loadCommand(t, Jev, {}, undefined, {
      JevClient: Jev,
      savedKey: "apikey_saved",
      slots: { jev: "typesafeSecret" },
      config: {
        provider: "jev",
        shareControls: true,
        jevPlanner: true,
        ...config,
      },
    });
  };
  const unsure = failing(
    "Plan step 2 of 4 didn’t work: Click the search box\nJev wasn’t sure what to do next. Nothing more was done.",
  );
  await unsure({}, "search for 10 lofi beats in youtube");
  const { kind, notice } = unsure.last();
  assert.equal(kind, "notice");
  assert.equal(notice.title, "Stopped at step 2 of 4");
  assert.match(notice.text, /“Click the search box” didn’t work/);
  assert.match(notice.text, /nothing more was done/);
  assert.match(notice.text, /Jev wasn’t sure what to do next\.$/);
  assert.deepEqual(notice.right, { label: "Try again", act: "retry" });
  assert.deepEqual(notice.left, { label: "OK", act: "dismiss" });
  // Names weren’t enough for that step: the picture switch is the way on.
  const byName =
    "Plan step 2 of 4 didn’t work: Click the search box\nThe control for this isn’t in the list Opensky can read. Nothing more was done.";
  const names = failing(byName);
  await names({}, "search for 10 lofi beats in youtube");
  assert.equal(names.last().notice.title, "Stopped at step 2 of 4");
  assert.match(names.last().notice.text, /picture of your screen to TypeSafe/);
  assert.deepEqual(names.last().notice.right, {
    label: "Open Settings",
    act: "settings",
    page: "more",
  });
  // With pictures already allowed there is nothing more to offer.
  const seeing = failing(byName, { jevSight: true });
  await seeing({}, "search for 10 lofi beats in youtube");
  assert.deepEqual(seeing.last().notice.right, {
    label: "Try again",
    act: "retry",
  });
});
