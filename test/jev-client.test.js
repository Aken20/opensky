const test = require("node:test");
const assert = require("node:assert/strict");
const jev = require("../app/jev");
const { JevClient } = require("../app/jev-client");
const { effects } = require("../app/controls/cost");
const { selectProvider, providers } = require("../app/headless/cli");
const { takeProviderEnvironment } = require("../app/providers");

const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
const control = (id, name, x = 100, y = 100) => ({
  id,
  role: "button",
  name,
  x,
  y,
  width: 100,
  height: 40,
});
const window = (...controls) => ({ window: "w1", controls });
const settings = window(control("a", "Save"), control("b", "Dark mode", 300));

const ops = Object.keys(
  jev.decisionRequest({ goal: "g", items: [{ role: "button", name: "x" }] })
    .questions.operation.criteria,
);
function pick(ids, chosen, p = 0.95) {
  const rest = (1 - p) / (ids.length - 1 || 1);
  return {
    choice: chosen,
    confidence: p,
    probabilities: Object.fromEntries(
      ids.map((id) => [id, id === chosen ? p : rest]),
    ),
  };
}
// A reply for a list of `count` controls.
function reply(op, { target = "1", effect = "none", count = 2, p } = {}) {
  const rows = Array.from({ length: count }, (_, i) => String(i + 1));
  const offered = count ? ops : ops.filter((o) => o !== "CLICK");
  return {
    answers: {
      operation: pick(offered, op, p),
      ...(count ? { click_target: pick(rows, target) } : {}),
      ...Object.fromEntries(
        rows.map((row) => [`effect_${row}`, pick(effects, effect)]),
      ),
    },
  };
}

// `screens` are the control snapshots in the order they're read. The last one
// repeats. `replies` are Jev's answers in the order they're asked for.
function desk({ screens = [settings], replies = [], act, at, lead } = {}) {
  const log = { sent: [], acts: [], done: [], errors: [], status: [], arms: 0 };
  let reads = 0;
  // `at(n, client)` runs at the start of the nth thing the client waits for.
  let waited = 0;
  const pause = () => {
    log.pauses = ++waited;
    at?.(waited, client);
  };
  const access = {
    closed: 0,
    run: async (method) => {
      assert.equal(method, "snapshot");
      pause();
      return screens[Math.min(reads++, screens.length - 1)];
    },
    close: () => access.closed++,
  };
  const callbacks = {
    model: jev.model,
    bounds: async () => bounds,
    arm: () => log.arms++,
    cancel: () => (log.cancels = (log.cancels ?? 0) + 1),
    status: (text) => log.status.push(text),
    act: async (steps) => {
      log.acts.push(steps);
      pause();
      return act ? act(steps) : "";
    },
    done: (text) => log.done.push(text),
    error: (message) => log.errors.push(message),
  };
  const client = new JevClient("k-test", callbacks, {
    access,
    lead: lead ?? 0,
    delay: async (ms) => {
      (log.delays ??= []).push(ms);
      pause();
    },
    ask: async (body, options) => {
      log.sent.push({ body, options });
      pause();
      const next = replies.shift();
      if (!next) throw Error("No reply was scripted");
      if (next instanceof Error) throw next;
      return typeof next === "function" ? next(client) : next;
    },
  });
  return { client, log, access };
}

test("one click, then done", async () => {
  const { client, log } = desk({
    replies: [reply("CLICK", { target: "2" }), reply("DONE")],
  });
  await client.ask("turn on dark mode");
  assert.deepEqual(log.acts, [
    [{ action: "click", x: 350, y: 120, effect: "none" }],
  ]);
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
  assert.equal(log.sent.length, 2);
  // The terminal's question shows only a position, so name the control first.
  assert.ok(log.status.some((t) => /button · Dark mode/.test(t)));
  assert.ok(log.sent[0].options.signal instanceof AbortSignal);
  assert.equal(log.sent[0].options.key, "k-test");
  assert.equal(log.sent[0].body.model, jev.model);
  assert.equal(
    log.sent[0].body.questions.operation.instructions.goal,
    "turn on dark mode",
  );
  // The second question knows what was just done.
  assert.deepEqual(log.sent[1].body.state.recent_actions, [
    { action: "click", label: "Dark mode" },
  ]);
  assert.ok(log.arms >= 2);
});

test("a click uses where the control is now, not where it was", async () => {
  const moved = window(
    control("a", "Save"),
    control("b", "Dark mode", 300, 500),
  );
  const { client, log } = desk({
    screens: [settings, moved],
    replies: [reply("CLICK", { target: "2" }), reply("DONE")],
  });
  await client.ask("turn on dark mode");
  assert.deepEqual(log.acts[0], [
    { action: "click", x: 350, y: 520, effect: "none" },
  ]);
});

test("controls that change while Jev decides stop the click", async () => {
  const other = window(control("c", "Delete"), control("d", "Cancel", 300));
  const { client, log } = desk({
    screens: [settings, other],
    replies: [reply("CLICK", { target: "2" })],
  });
  await client.ask("turn on dark mode");
  assert.deepEqual(log.acts, []);
  assert.deepEqual(log.done, []);
  assert.match(log.errors[0], /changed/);
});

test("an unsure or unlisted answer stops without input or another model", async () => {
  for (const [answer, message] of [
    [reply("CLICK", { p: 0.3 }), /wasn’t sure/],
    [reply("LOOK"), /isn’t in the list/],
    [reply("BLOCKED"), /can’t/],
    [{ answers: {} }, /didn’t make sense/],
  ]) {
    const { client, log } = desk({ replies: [answer] });
    await client.ask("play the next song");
    assert.deepEqual(log.acts, []);
    assert.deepEqual(log.done, []);
    assert.equal(log.errors.length, 1);
    assert.match(log.errors[0], message);
    assert.equal(log.sent.length, 1);
  }
});

test("no readable controls means nothing is sent", async () => {
  for (const screens of [[null], [window()]]) {
    const { client, log } = desk({ screens });
    await client.ask("turn on dark mode");
    assert.deepEqual(log.sent, []);
    assert.deepEqual(log.acts, []);
    assert.match(log.errors[0], /can’t read any controls/);
  }
});

test("a failed request or a refused action ends the request once", async () => {
  const down = desk({ replies: [Error("The request to Jev failed.")] });
  await down.client.ask("save");
  assert.deepEqual(down.log.errors, ["The request to Jev failed."]);
  assert.deepEqual(down.log.acts, []);
  const refused = desk({
    replies: [reply("CLICK"), reply("DONE")],
    act: () => {
      throw Error("Paused · You took control");
    },
  });
  await refused.client.ask("save");
  assert.deepEqual(refused.log.errors, ["Paused · You took control"]);
  assert.deepEqual(refused.log.done, []);
  assert.equal(refused.log.sent.length, 1);
  assert.equal(refused.access.closed, 0);
});

// One click on a long list, a wait, then done: every kind of pause there is.
function everyPause(at) {
  const many = window(
    ...Array.from({ length: 40 }, (_, i) =>
      control("c" + i, "Item " + i, (i % 8) * 120, Math.floor(i / 8) * 60),
    ),
  );
  const rows = Array.from({ length: 40 }, (_, i) => String(i + 1));
  const click = {
    answers: { operation: pick(ops, "CLICK"), click_target: pick(rows, "40") },
  };
  return desk({
    screens: [many],
    at,
    lead: 3000,
    replies: [
      click,
      { answers: { effect: pick(effects, "none") } },
      { answers: { operation: pick(ops, "WAIT") } },
      { answers: { operation: pick(ops, "DONE") } },
    ],
  });
}

test("an interrupt or a close at any pause ends the turn silently", async () => {
  const whole = everyPause();
  await whole.client.ask("buy item 39");
  assert.deepEqual(whole.log.done, ["Done"]);
  // The lead-in, two reads and two requests for the click, the click, then
  // a read, a request and a wait, and a last read and request.
  const pauses = 11;
  for (const stop of ["interrupt", "close"])
    for (let n = 1; n <= pauses; n++) {
      let acted;
      const { client, log } = everyPause((count, c) => {
        if (count !== n) return;
        acted = log.acts.length;
        c[stop]();
      });
      await client.ask("buy item 39");
      const where = stop + " at pause " + n;
      assert.equal(log.acts.length, acted, where);
      // Nothing else is started either: no read, no request to Jev, no wait.
      assert.equal(log.pauses, n, where);
      if (stop === "interrupt") assert.equal(log.cancels, 1, where);
      assert.deepEqual(log.done, [], where);
      assert.deepEqual(log.errors, [], where);
    }
  // One more pause than there is would never fire, so the count is exact.
  let fired = false;
  const beyond = everyPause((count) => {
    if (count === pauses + 1) fired = true;
  });
  await beyond.client.ask("buy item 39");
  assert.equal(fired, false);
});

test("an action that fails after an interrupt reports nothing", async () => {
  const { client, log } = desk({
    replies: [reply("CLICK")],
    act: () => {
      client.interrupt();
      throw Error("Cancelled");
    },
  });
  await client.ask("save");
  assert.deepEqual(log.errors, []);
  assert.deepEqual(log.done, []);
});

test("a new request ends the one before it", async () => {
  let second;
  const { client, log } = desk({
    replies: [
      (c) => {
        second = c.ask("save again");
        return reply("CLICK");
      },
      reply("DONE"),
    ],
  });
  await client.ask("save");
  await second;
  assert.deepEqual(log.acts, []);
  assert.deepEqual(log.done, ["Done"]);
  assert.deepEqual(log.errors, []);
});

test("the person gets a moment to bring the right window forward", async () => {
  const { client, log } = desk({ lead: 3000, replies: [reply("DONE")] });
  await client.ask("save");
  assert.equal(log.delays[0], 3000);
  assert.match(log.status[0], /3 seconds/);
  // Nothing is read or watched until that moment has passed.
  let early;
  const waiting = desk({
    lead: 3000,
    replies: [reply("DONE")],
    at: (count) => {
      if (count === 1) early = waiting.log.arms + waiting.log.sent.length;
    },
  });
  await waiting.client.ask("save");
  assert.equal(early, 0);
});

// A list that changes after every scroll, as a page that moves would.
const pages = (count) =>
  Array.from({ length: count * 2 + 2 }, (_, i) =>
    window(control("a", "Row " + Math.floor(i / 2)), control("b", "More", 300)),
  );

test("a scroll is placed inside the window that was read", async () => {
  const { client, log } = desk({
    screens: pages(1),
    replies: [reply("SCROLL_DOWN"), reply("DONE")],
  });
  await client.ask("go down");
  // Controls span x 100–400 and y 100–140 on the 0–1000 grid.
  assert.deepEqual(log.acts, [
    [{ action: "scroll", x: 250, y: 120, dy: 600, effect: "none" }],
  ]);
  assert.deepEqual(log.done, ["Done"]);
});

test("a scroll isn't sent if the list changed, or repeated if it did nothing", async () => {
  const other = window(control("c", "Delete"), control("d", "Cancel", 300));
  const changed = desk({
    screens: [settings, other],
    replies: [reply("SCROLL_DOWN")],
  });
  await changed.client.ask("go down");
  assert.deepEqual(changed.log.acts, []);
  assert.match(changed.log.errors[0], /changed/);
  // The same list after a scroll means the scroll moved nothing.
  const still = desk({
    replies: Array.from({ length: 20 }, () => reply("SCROLL_DOWN")),
  });
  await still.client.ask("go down");
  assert.equal(still.log.acts.length, 1);
  assert.match(still.log.errors[0], /Scrolling didn’t change/);
});

test("eight steps are allowed, and a ninth is refused", async () => {
  const exact = desk({
    screens: pages(8),
    replies: [
      ...Array.from({ length: 8 }, () => reply("SCROLL_DOWN")),
      reply("DONE"),
    ],
  });
  await exact.client.ask("find the end");
  assert.equal(exact.log.acts.length, 8);
  assert.deepEqual(exact.log.done, ["Done"]);
  assert.deepEqual(exact.log.errors, []);
  const more = desk({
    screens: pages(20),
    replies: Array.from({ length: 20 }, () => reply("SCROLL_DOWN")),
  });
  await more.client.ask("find the end");
  assert.equal(more.log.acts.length, 8);
  assert.match(more.log.errors[0], /eight steps/);
});

test("the same control isn't clicked a third time in a row", async () => {
  const stuck = desk({
    replies: Array.from({ length: 20 }, () => reply("CLICK")),
  });
  await stuck.client.ask("save");
  assert.equal(stuck.log.acts.length, 2);
  assert.match(stuck.log.errors[0], /same control/);
});

test("waiting is bounded and sends no input", async () => {
  const { client, log } = desk({
    replies: Array.from({ length: 20 }, () => reply("WAIT")),
  });
  await client.ask("save");
  assert.deepEqual(log.acts, []);
  assert.equal(log.sent.length, 4);
  assert.match(log.errors[0], /still loading/);
});

test("a long list asks about the chosen control before clicking it", async () => {
  const many = window(
    ...Array.from({ length: 40 }, (_, i) =>
      control("c" + i, "Item " + i, (i % 8) * 120, Math.floor(i / 8) * 60),
    ),
  );
  const rows = Array.from({ length: 40 }, (_, i) => String(i + 1));
  const first = {
    answers: {
      operation: pick(ops, "CLICK"),
      click_target: pick(rows, "40"),
    },
  };
  const { client, log } = desk({
    screens: [many],
    replies: [
      first,
      { answers: { effect: pick(effects, "pay") } },
      { answers: { operation: pick(ops, "DONE") } },
    ],
  });
  await client.ask("buy item 39");
  assert.deepEqual(Object.keys(log.sent[1].body.questions), ["effect"]);
  assert.deepEqual(log.sent[1].body.state, {
    control: { role: "button", label: "Item 39" },
  });
  assert.equal(log.acts[0][0].effect, "pay");
  assert.equal(log.acts.length, 1);
});

test("a closed client does nothing, and closes only the access it made", async () => {
  const { client, log, access } = desk({ replies: [reply("CLICK")] });
  client.close();
  await client.ask("save");
  assert.deepEqual(log.sent, []);
  assert.equal(access.closed, 0);
  // Made by the client itself: closed with it, and on a failure.
  for (const end of ["close", "fail"]) {
    const errors = [];
    const own = new JevClient("k-test", { error: (m) => errors.push(m) });
    const made = { closed: 0, close: () => made.closed++ };
    own.access = made;
    own[end]("Stopped");
    assert.equal(made.closed, 1);
    own[end]("Stopped");
    assert.deepEqual(errors, end === "fail" ? ["Stopped"] : []);
  }
});

test("Jev runs only when asked for by name, and only with its key", () => {
  const env = { TYPESAFE_API_KEY: "k-test" };
  // The key alone never selects it.
  assert.throws(
    () => selectProvider({}, env, providers),
    (e) => e.unconfigured && !/\bjev\b/.test(e.message),
  );
  const chosen = selectProvider({ provider: "jev" }, env, providers);
  assert.equal(chosen.id, "jev");
  assert.equal(chosen.key, "k-test");
  assert.equal(chosen.model, jev.model);
  assert.equal(chosen.Client, JevClient);
  assert.throws(
    () => selectProvider({ provider: "jev" }, {}, providers),
    /Set TYPESAFE_API_KEY to use jev/,
  );
  // Another provider's key doesn't stand in for it.
  assert.throws(
    () =>
      selectProvider(
        { provider: "jev" },
        { OPENROUTER_API_KEY: "x" },
        providers,
      ),
    /TYPESAFE_API_KEY/,
  );
});

test("the key is read once and kept from helpers", () => {
  const env = { TYPESAFE_API_KEY: "k-test", PATH: "p" };
  const kept = takeProviderEnvironment(env);
  assert.equal(kept.TYPESAFE_API_KEY, "k-test");
  assert.deepEqual(env, { PATH: "p" });
});

test("a control that shares its spot with another is never clicked", async () => {
  // A wide row with a small button sitting on its middle.
  const row = { ...control("r", "Invoice 12", 100, 100), width: 400 };
  const inner = control("d", "Delete item", 250, 100);
  const { client, log } = desk({
    screens: [window(row, inner)],
    replies: [reply("CLICK", { target: "1" })],
  });
  await client.ask("open invoice 12");
  assert.deepEqual(log.acts, []);
  assert.deepEqual(log.done, []);
  assert.match(log.errors[0], /overlaps/);
});
