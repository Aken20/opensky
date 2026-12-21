const test = require("node:test");
const assert = require("node:assert/strict");
const jev = require("../app/jev");
const { controlMap } = require("../app/controls/map");
const { validateModel } = require("../app/commands");
const { effects } = require("../app/controls/cost");

const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
const control = (id, role, name, x, y) => ({
  id,
  role,
  name,
  x,
  y,
  width: 100,
  height: 40,
});
const items = controlMap(
  {
    window: "w1",
    controls: [
      control("a", "button", "Save", 100, 100),
      control("b", "button", "Delete draft", 300, 100),
      control("c", "checkbox", "Remember me", 100, 300),
    ],
  },
  bounds,
);

// A well-formed choice that puts `p` on `pick` and shares the rest.
function pick(ids, chosen, p = 0.9, confidence = p) {
  const rest = (1 - p) / (ids.length - 1 || 1);
  return {
    type: "choice",
    choice: chosen,
    confidence,
    probabilities: Object.fromEntries(
      ids.map((id) => [id, id === chosen ? p : rest]),
    ),
  };
}
const ops = [
  "CLICK",
  "SCROLL_DOWN",
  "SCROLL_UP",
  "WAIT",
  "LOOK",
  "DONE",
  "BLOCKED",
];
const rows = ["1", "2", "3"];
// Read a reply against the request built from the same list.
const read = (reply, list, options) =>
  jev.readDecision(
    jev.decisionRequest({ goal: "g", items: list }),
    reply,
    list,
    options,
  );
const answers = (op, target = "1", effect = "none") => ({
  operation: pick(ops, op),
  click_target: pick(rows, target),
  ...Object.fromEntries(
    rows.map((row) => [`effect_${row}`, pick(effects, effect)]),
  ),
});

test("the request offers only the listed controls and no positions", () => {
  const body = jev.decisionRequest({
    goal: "save it",
    items,
    history: [{ action: "click", label: "Open", changed: true, x: 5 }],
  });
  assert.equal(body.model, jev.model);
  assert.deepEqual(Object.keys(body.questions.click_target.criteria), rows);
  assert.deepEqual(Object.keys(body.questions.effect_2.criteria), effects);
  assert.match(
    body.questions.effect_2.instructions,
    /"Delete draft" \(button\)/,
  );
  assert.equal(body.questions.effect, undefined);
  assert.deepEqual(body.state.controls[1], {
    index: "2",
    role: "button",
    label: "Delete draft",
  });
  assert.deepEqual(body.state.recent_actions, [
    { action: "click", label: "Open", changed: true },
  ]);
  const sent = JSON.stringify(body);
  assert.ok(!sent.includes('"x"') && !sent.includes("w1"));
  assert.equal(body.assets, undefined);
});

test("with no controls, a click isn't offered", () => {
  const body = jev.decisionRequest({ goal: "save it", items: [] });
  assert.equal(body.questions.operation.criteria.CLICK, undefined);
  assert.equal(body.questions.click_target, undefined);
  const noClick = ops.filter((op) => op !== "CLICK");
  assert.deepEqual(read({ operation: pick(noClick, "LOOK") }, []), {
    kind: "look",
    confidence: 0.9,
  });
  // A reply that still claims CLICK doesn't match what was offered.
  assert.equal(read({ operation: pick(ops, "CLICK") }, []).kind, "escalate");
});

test("a click takes its position from the control, in Opensky's own shape", () => {
  const out = read(answers("CLICK", "2", "delete"), items);
  assert.equal(out.kind, "step");
  assert.deepEqual(out.step, {
    action: "click",
    x: items[1].x,
    y: items[1].y,
    effect: "delete",
  });
  assert.equal(out.item, items[1]);
  assert.doesNotThrow(() => validateModel([{ ...out.step }]));
});

test("scroll, wait, done and blocked", () => {
  assert.deepEqual(read(answers("SCROLL_DOWN"), items).step, {
    action: "scroll",
    dy: 600,
    effect: "none",
  });
  assert.equal(read(answers("SCROLL_UP"), items).step.dy, -600);
  assert.equal(read(answers("WAIT"), items).kind, "wait");
  assert.equal(read(answers("DONE"), items).kind, "done");
  assert.deepEqual(read(answers("BLOCKED"), items), {
    kind: "escalate",
    reason: "blocked",
  });
});

test("an unsure answer escalates instead of clicking", () => {
  const unsure = answers("CLICK");
  unsure.click_target = pick(rows, "1", 0.4);
  assert.deepEqual(read(unsure, items), {
    kind: "escalate",
    reason: "unsure",
  });
  const vague = answers("CLICK");
  vague.operation = pick(ops, "CLICK", 0.3);
  assert.equal(read(vague, items).reason, "unsure");
});

test("a malformed reply never becomes a step", () => {
  const bad = (change) => {
    const a = answers("CLICK");
    change(a);
    return read(a, items);
  };
  const invalid = { kind: "escalate", reason: "invalid" };
  // A row that was never offered.
  assert.deepEqual(
    bad((a) => (a.click_target.choice = "4")),
    invalid,
  );
  assert.deepEqual(
    bad((a) => (a.click_target.probabilities["9"] = 0)),
    invalid,
  );
  // A choice that disagrees with its own probabilities.
  assert.deepEqual(
    bad((a) => (a.click_target.choice = "3")),
    invalid,
  );
  assert.deepEqual(
    bad((a) => (a.click_target.probabilities["1"] = 5)),
    invalid,
  );
  assert.deepEqual(
    bad((a) => (a.operation.confidence = "high")),
    invalid,
  );
  // No readable effect means stop, not "none".
  assert.deepEqual(
    bad((a) => delete a.effect_1),
    invalid,
  );
  assert.deepEqual(
    bad((a) => (a.effect_1.choice = "harmless")),
    invalid,
  );
  assert.deepEqual(read(undefined, items), invalid);
  assert.deepEqual(read({ operation: "CLICK" }, items), invalid);
});

test("a long list asks about the chosen control's effect afterwards", async () => {
  const many = Array.from({ length: 200 }, (_, i) => ({
    name: `Item ${i}`,
    role: "button",
    x: i,
    y: i,
  }));
  const body = jev.decisionRequest({ goal: "g", items: many });
  assert.equal(Object.keys(body.questions.click_target.criteria).length, 128);
  assert.deepEqual(Object.keys(body.questions), ["operation", "click_target"]);
  const ids = Array.from({ length: 128 }, (_, i) => String(i + 1));
  const waiting = jev.readDecision(
    body,
    { operation: pick(ops, "CLICK"), click_target: pick(ids, "128") },
    many,
  );
  assert.equal(waiting.kind, "effect");
  assert.equal(waiting.item, many[127]);
  assert.equal(waiting.step, undefined);
  const next = jev.effectRequest({ item: waiting.item });
  assert.deepEqual(next.state, {
    control: { role: "button", label: "Item 127" },
  });
  assert.deepEqual(Object.keys(next.questions), ["effect"]);
  const done = jev.withEffect(waiting, { effect: pick(effects, "pay") });
  assert.deepEqual(done.step, {
    action: "click",
    x: 127,
    y: 127,
    effect: "pay",
  });
  const invalid = { kind: "escalate", reason: "invalid" };
  assert.deepEqual(jev.withEffect(waiting, {}), invalid);
  assert.deepEqual(jev.withEffect(waiting, undefined), invalid);
  assert.deepEqual(
    jev.withEffect({ kind: "done" }, { effect: pick(effects, "none") }),
    invalid,
  );
  assert.deepEqual(
    jev.withEffect(
      { kind: "effect", item: { name: "x" } },
      { effect: pick(effects, "none") },
    ),
    invalid,
  );
});

test("a short list asks about every control's effect in the same request", () => {
  const list = Array.from({ length: jev.effectRows }, (_, i) => ({
    name: `Item ${i}`,
    role: "button",
    x: i,
    y: i,
  }));
  const body = jev.decisionRequest({ goal: "g", items: list });
  assert.equal(Object.keys(body.questions).length, jev.effectRows + 2);
  // The effect read is the chosen control's own, not a neighbour's.
  const reply = answers("CLICK", "2", "none");
  reply.effect_2 = pick(effects, "delete");
  assert.equal(read(reply, items).step.effect, "delete");
  reply.effect_2 = pick(effects, "none");
  reply.effect_1 = pick(effects, "delete");
  assert.equal(read(reply, items).step.effect, "none");
});

test("pictures are sized to Jev's limits", () => {
  assert.deepEqual(jev.fit(1280, 800), { width: 1280, height: 800 });
  assert.deepEqual(jev.fit(3840, 2160), { width: 1568, height: 882 });
  const square = jev.fit(3000, 3000);
  assert.ok(square.width * square.height <= 2_458_624);
  assert.equal(jev.fit(200, 200), null);
  assert.equal(jev.fit(8000, 300), null);
  assert.equal(jev.fit(0, 100), null);
  assert.equal(jev.fit(NaN, 100), null);
});

const image = { format: "png", base64: "AAAA" };
const box = (left, top, right, bottom, confidence = 0.9) => ({
  type: "box",
  box: { left, top, right, bottom },
  confidence,
});

test("finding by sight asks whether the target is there at all", () => {
  const body = jev.locateRequest({ target: "the Play button", image });
  assert.equal(body.questions.present.type, "noul");
  assert.equal(body.questions.where.type, "box");
  assert.deepEqual(Object.values(body.assets), [
    { type: "image", format: "png", data_base64: "AAAA" },
  ]);
  const jpeg = jev.locateRequest({
    target: "x",
    image: { format: "jpeg", base64: "AAAA" },
  });
  assert.equal(Object.values(jpeg.assets)[0].format, "jpg");
});

test("a box becomes a point only when the target is present and plausible", () => {
  const present = { type: "noul", noul: 0.95 };
  const at = jev.readLocation({ present, where: box(0.4, 0.2, 0.5, 0.25) });
  assert.equal(at.x, 450);
  assert.equal(at.y, 225);
  const none = (a) => assert.equal(jev.readLocation(a), null);
  none({ present: { noul: 0.5 }, where: box(0.4, 0.2, 0.5, 0.25) });
  none({ where: box(0.4, 0.2, 0.5, 0.25) });
  none({ present, where: box(0.4, 0.2, 0.5, 0.25, 0.2) });
  none({ present, where: box(0.5, 0.2, 0.4, 0.25) });
  none({ present, where: box(0, 0, 1, 1) });
  none({ present, where: box(0.4, 0.2, 0.401, 0.25) });
  none({ present, where: box(0.4, 0.2, 1.5, 0.25) });
  none({ present, where: { box: null } });
  none(undefined);
  // Box may give no confidence. The presence check then decides.
  assert.equal(
    jev.readLocation({ present, where: box(0.4, 0.2, 0.5, 0.25, null) })
      .confidence,
    null,
  );
});

test("the check reads the picture, and an odd reply is no verdict", () => {
  const body = jev.checkRequest({
    goal: "turn on dark mode",
    expected: "Dark mode is on",
    image,
  });
  assert.deepEqual(Object.keys(body.questions), ["happened", "finished"]);
  // Both questions carry the request, and neither needs a made-up result.
  for (const q of Object.values(body.questions))
    assert.match(q.instructions, /turn on dark mode/);
  assert.match(body.questions.finished.instructions, /nothing left to do/);
  assert.deepEqual(
    jev.readCheck({ happened: { noul: 0.93 }, finished: { noul: 0.4 } }),
    { happened: true, finished: false },
  );
  assert.equal(jev.readCheck({ happened: { noul: 0.93 } }), null);
  assert.equal(jev.readCheck({ happened: { noul: 2 }, finished: {} }), null);
});

function fakeFetch(reply, seen = []) {
  return async (url, options) => {
    seen.push({ url, options });
    if (reply instanceof Error) throw reply;
    return reply;
  };
}
const ok = (json) => ({ ok: true, status: 200, json: async () => json });

test("the image opt-in header is sent only with a picture", async () => {
  const seen = [];
  const fetch = fakeFetch(ok({ answers: { a: 1 }, model: "jev-1.14.0" }), seen);
  const text = jev.decisionRequest({ goal: "g", items });
  const out = await jev.ask(text, { key: "k-test", fetch });
  assert.deepEqual(out.answers, { a: 1 });
  assert.equal(seen[0].url, jev.endpoint);
  assert.equal(seen[0].options.headers.authorization, "Bearer k-test");
  assert.equal(seen[0].options.headers[jev.imageHeader], undefined);
  await jev.ask(jev.locateRequest({ target: "t", image }), {
    key: "k-test",
    fetch,
  });
  assert.equal(seen[1].options.headers[jev.imageHeader], "true");
});

test("a failed request says so without the key, and asks once", async () => {
  const body = jev.decisionRequest({ goal: "g", items });
  await assert.rejects(jev.ask(body, {}), /needs a TypeSafe key/);
  const seen = [];
  const down = fakeFetch(Error("connect k-test refused"), seen);
  await assert.rejects(jev.ask(body, { key: "k-test", fetch: down }), (e) => {
    assert.ok(!e.message.includes("k-test"));
    return /Nothing was done/.test(e.message);
  });
  assert.equal(seen.length, 1);
  const refused = fakeFetch({ ok: false, status: 429 }, seen);
  await assert.rejects(jev.ask(body, { key: "k-test", fetch: refused }), /429/);
  assert.equal(seen.length, 2);
  const garbled = fakeFetch({
    ok: true,
    json: async () => {
      throw Error("bad json");
    },
  });
  await assert.rejects(
    jev.ask(body, { key: "k-test", fetch: garbled }),
    /unreadable/,
  );
});

test('a weak or tied "none" becomes the likeliest costly effect', () => {
  const shares = (given) => ({
    choice: "none",
    confidence: 0.5,
    probabilities: Object.fromEntries(effects.map((e) => [e, given[e] ?? 0])),
  });
  const weak = answers("CLICK", "2");
  weak.effect_2 = shares({ none: 0.52, agree: 0.34, run: 0.14 });
  assert.equal(read(weak, items).step.effect, "agree");
  const tied = answers("CLICK", "2");
  tied.effect_2 = shares({ none: 0.5, delete: 0.5 });
  assert.equal(read(tied, items).step.effect, "delete");
  const sure = answers("CLICK", "2");
  sure.effect_2 = shares({ none: 0.7, delete: 0.3 });
  assert.equal(read(sure, items).step.effect, "none");
  // An odd threshold can't make a weak "none" count.
  assert.equal(read(weak, items, { minConfidence: NaN }).step.effect, "agree");
});

test("confidence can't outrun the answer's own probabilities", () => {
  const split = answers("CLICK");
  split.click_target = {
    choice: "3",
    confidence: 0.99,
    probabilities: { 1: 0.33, 2: 0.33, 3: 0.34 },
  };
  assert.deepEqual(read(split, items), { kind: "escalate", reason: "unsure" });
});

test("a control without a usable position is never clicked", () => {
  for (const odd of [
    { role: "button", name: "Save" },
    { role: "button", name: "Save", x: NaN, y: 5 },
    { role: "button", name: "Save", x: 5, y: 1001 },
    { role: "button", name: "Save", x: "5", y: 5 },
  ])
    assert.deepEqual(read(answers("CLICK", "1"), [odd, items[1], items[2]]), {
      kind: "escalate",
      reason: "invalid",
    });
});

test("an odd threshold falls back to the default instead of opening the gate", () => {
  const unsure = answers("CLICK");
  unsure.click_target = pick(rows, "1", 0.4);
  for (const minConfidence of [NaN, null, -1, 2, "0"])
    assert.equal(read(unsure, items, { minConfidence }).reason, "unsure");
  const present = { noul: 0.5 };
  const where = box(0.4, 0.2, 0.5, 0.25, 0.3);
  assert.equal(jev.readLocation({ present, where }, { minPresent: NaN }), null);
  assert.equal(
    jev.readLocation({ present: { noul: 0.9 }, where }, { minConfidence: NaN }),
    null,
  );
  assert.deepEqual(
    jev.readCheck(
      { happened: { noul: 0.5 }, finished: { noul: 0.4 } },
      { min: NaN, minFinished: NaN },
    ),
    { happened: false, finished: false },
  );
});

test("odd input from the caller escalates instead of throwing", () => {
  const invalid = { kind: "escalate", reason: "invalid" };
  assert.deepEqual(read(answers("CLICK"), undefined), invalid);
  assert.deepEqual(read(answers("CLICK"), [null, null, null]), invalid);
  assert.doesNotThrow(() =>
    jev.decisionRequest({ goal: "g", items, history: null }),
  );
  assert.doesNotThrow(() =>
    validateModel([read(answers("SCROLL_UP"), items).step]),
  );
});

test("the picture has its own name and only PNG or JPEG is sent", () => {
  const body = jev.locateRequest({ target: "the Full screen button", image });
  const [ref] = Object.keys(body.assets);
  assert.equal(body.state.screen, ref);
  const elsewhere = JSON.stringify(body.questions).split(ref).length - 1;
  assert.equal(elsewhere, 0);
  assert.throws(() =>
    jev.locateRequest({ target: "t", image: { format: "webp", base64: "AA" } }),
  );
  assert.throws(() =>
    jev.checkRequest({ goal: "g", expected: "e", image: { format: "png" } }),
  );
});

test("a request refuses redirects and blames only what it knows", async () => {
  const seen = [];
  const fetch = fakeFetch(ok({ answers: "x" }), seen);
  const out = await jev.ask(
    { assets: {}, questions: {} },
    { key: "k-test", fetch },
  );
  assert.deepEqual(out.answers, {});
  assert.equal(seen[0].options.redirect, "error");
  assert.equal(seen[0].options.headers[jev.imageHeader], undefined);
  await assert.rejects(
    jev.ask({ n: 1n }, { key: "k-test", fetch }),
    /couldn't be prepared/,
  );
  assert.equal(seen.length, 1);
});

test("a reply is read only against the list it was asked about", () => {
  const request = jev.decisionRequest({ goal: "g", items });
  const changed = { kind: "escalate", reason: "changed" };
  const reply = answers("CLICK", "1");
  assert.equal(jev.readDecision(request, reply, items).item, items[0]);
  // Same length, different order: row 1 is now another control.
  const moved = [items[2], items[1], items[0]];
  assert.deepEqual(jev.readDecision(request, reply, moved), changed);
  assert.deepEqual(
    jev.readDecision(request, reply, items.slice(0, 2)),
    changed,
  );
  assert.deepEqual(jev.readDecision(undefined, reply, items), changed);
  assert.deepEqual(jev.readDecision({ state: {} }, reply, items), changed);
});

test("stopping a request also stops waiting for Jev", async () => {
  const seen = [];
  const stop = new AbortController();
  const fetch = async (url, options) => {
    seen.push(options.signal);
    stop.abort();
    options.signal.throwIfAborted();
  };
  const body = jev.decisionRequest({ goal: "g", items });
  await assert.rejects(
    jev.ask(body, { key: "k-test", fetch, signal: stop.signal }),
    /Nothing was done/,
  );
  assert.equal(seen[0].aborted, true);
});

test("finding by sight can ask what the click would cause", () => {
  const plain = jev.locateRequest({ target: "the Play button", image });
  assert.deepEqual(Object.keys(plain.questions), ["present", "where"]);
  const body = jev.locateRequest({
    target: "the Play button",
    image,
    effect: true,
  });
  assert.deepEqual(Object.keys(body.questions), ["present", "where", "effect"]);
  assert.deepEqual(Object.keys(body.questions.effect.criteria), effects);
  assert.match(body.questions.effect.instructions, /the Play button/);
  // The same reading as for a listed control: a weak "none" isn't harmless.
  assert.equal(jev.readEffect(pick(effects, "none")), "none");
  assert.equal(jev.readEffect(pick(effects, "pay")), "pay");
  assert.equal(
    jev.readEffect({
      choice: "none",
      confidence: 0.5,
      probabilities: Object.fromEntries(
        effects.map((e) => [e, e === "none" || e === "send" ? 0.5 : 0]),
      ),
    }),
    "send",
  );
  assert.equal(jev.readEffect(undefined), null);
  assert.equal(jev.readEffect({ choice: "harmless" }), null);
  assert.equal(jev.readEffect(pick(effects, "none", 0.5), NaN), "pay");
});

test("the two check answers have their own bars", () => {
  const read = (happened, finished, options) =>
    jev.readCheck(
      { happened: { noul: happened }, finished: { noul: finished } },
      options,
    );
  // Measured on one picture of a finished request: "happened" stayed at 0.93
  // to 0.95, "finished" moved between 0.65 and 0.83 from run to run.
  for (const finished of [0.65, 0.77, 0.83])
    assert.deepEqual(read(0.94, finished), { happened: true, finished: true });
  // Requests that weren't done: at most 0.25 and 0.08.
  assert.deepEqual(read(0.25, 0.08), { happened: false, finished: false });
  assert.deepEqual(read(0.94, 0.49), { happened: true, finished: false });
  assert.deepEqual(read(0.79, 0.9), { happened: false, finished: true });
  // Each bar can be set, and an odd one falls back.
  assert.equal(read(0.94, 0.65, { minFinished: 0.7 }).finished, false);
  assert.equal(read(0.94, 0.65, { minFinished: NaN }).finished, true);
  assert.equal(read(0.6, 0.9, { min: 0.5 }).happened, true);
});
