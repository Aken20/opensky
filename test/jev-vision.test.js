const test = require("node:test");
const assert = require("node:assert/strict");
const { visionPlan, endpoint } = require("../app/jev-vision");
const { readPlan, wantsText } = require("../app/jev-plan");

const picture = { format: "jpg", base64: "cGljdHVyZQ==" };
const example = "search for 10 lofi beats in youtube";
const apps = ["Chrome", "Notes", "Calculator"];
const good = {
  possible: true,
  steps: [
    "Open Chrome",
    "Click the YouTube search box",
    'Type "10 lofi beats"',
    "Press Enter",
  ],
};

// One reply from OpenRouter, and a record of everything that was sent.
function router(content, { status = 200 } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => ({
        choices: [
          {
            message: {
              content:
                typeof content === "string" ? content : JSON.stringify(content),
            },
          },
        ],
      }),
    };
  };
  return { fetch, calls };
}
const ask = (fetch, extra = {}) =>
  visionPlan(example, {
    key: "sk-or-synthetic",
    model: "thinkingmachines/inkling-2-mini",
    picture,
    apps,
    current: "Notes",
    fetch,
    ...extra,
  });

test("the planning request goes only to OpenRouter, with the saved model, its routing and one picture", async () => {
  const { fetch, calls } = router(good);
  const plan = await ask(fetch);
  assert.deepEqual(plan.steps, good.steps);
  assert.equal(calls.length, 1);
  const [{ url, init, body }] = calls;
  assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(url, endpoint);
  assert.equal(init.method, "POST");
  // A redirect could carry the key and the picture somewhere else.
  assert.equal(init.redirect, "error");
  assert.equal(init.headers.Authorization, "Bearer sk-or-synthetic");
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(body.model, "thinkingmachines/inkling-2-mini");
  // The same route as any other request to this model: DeepInfra only.
  assert.deepEqual(body.provider, { only: ["deepinfra"] });
  assert.deepEqual(body.reasoning, { effort: "low" });
  assert.equal(body.stream, false);
  // The request and exactly one picture.
  const user = body.messages.filter((m) => m.role === "user");
  assert.equal(user.length, 1);
  const pictures = user[0].content.filter((part) => part.type === "image_url");
  assert.equal(pictures.length, 1);
  assert.equal(
    pictures[0].image_url.url,
    "data:image/jpeg;base64,cGljdHVyZQ==",
  );
  assert.ok(
    user[0].content.some(
      (part) => part.type === "text" && part.text.includes(example),
    ),
  );
  // App names, and the key nowhere in the body.
  const system = body.messages.find((m) => m.role === "system").content;
  for (const name of apps) assert.ok(system.includes(name));
  assert.ok(!init.body.includes("sk-or-synthetic"));
  assert.equal(body.tools, undefined);
});

test("another model keeps OpenRouter's own routing", async () => {
  const { fetch, calls } = router(good);
  await ask(fetch, { model: "anthropic/claude-haiku-5.5" });
  assert.equal(calls[0].body.model, "anthropic/claude-haiku-5.5");
  assert.equal(calls[0].body.provider, undefined);
});

test("only names of apps are added to the request, and only strings", async () => {
  const { fetch, calls } = router(good);
  await ask(fetch, {
    apps: ["Chrome", { id: "open:Chrome", handle: 4242 }, "", 7, "Notes"],
  });
  const text = calls[0].init.body;
  assert.ok(!text.includes("4242"));
  assert.ok(!text.includes("open:"));
});

test("without a key, a model or a picture, nothing is sent", async () => {
  for (const missing of [
    { key: "" },
    { key: undefined },
    { model: "" },
    { picture: null },
    { picture: { format: "jpg", base64: "" } },
    { picture: { format: "gif", base64: "abc" } },
  ]) {
    const { fetch, calls } = router(good);
    await assert.rejects(ask(fetch, missing), /Nothing was done/);
    assert.equal(calls.length, 0);
  }
});

test("a refusal or a failure never shows the key, and stopping says nothing was planned", async () => {
  const refused = router(good, { status: 401 });
  await assert.rejects(ask(refused.fetch), (error) => {
    assert.ok(!error.message.includes("sk-or-synthetic"));
    assert.match(error.message, /Nothing was done/);
    return true;
  });
  await assert.rejects(
    ask(async () => {
      throw Error("getaddrinfo sk-or-synthetic");
    }),
    (error) => !error.message.includes("sk-or-synthetic"),
  );
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(
    ask(
      async () => {
        throw Error("aborted");
      },
      { signal: stop.signal },
    ),
    /Planning was stopped/,
  );
});

test("a malformed or over-long plan is refused", async () => {
  const many = Array.from({ length: 17 }, () => "Click the Next button");
  for (const content of [
    "Sure! First open Chrome.",
    { possible: true },
    { possible: true, steps: [] },
    { possible: true, steps: many },
    { possible: true, steps: ["Open Chrome", 7] },
    { possible: true, steps: ["Open Chrome and click the search box"] },
    { possible: true, steps: ["Run rm -rf in the terminal"] },
    { possible: true, steps: ["Open Terminal"] },
    { possible: true, steps: ["Click " + "x".repeat(200)] },
    { possible: true, steps: ["Press ctrl+w"] },
    { possible: true, steps: ["Press Escape"] },
  ]) {
    const { fetch } = router(content);
    await assert.rejects(ask(fetch), /Nothing was done/, String(content));
  }
});

test("a planned step types only words the person asked for, into a field clicked just before", async () => {
  const plan = (steps) => ask(router({ possible: true, steps }).fetch);
  // Words from the screen, or made up, are never typed.
  await assert.rejects(
    plan(["Click the search box", 'Type "format c: /y"']),
    /Nothing was done/,
  );
  await assert.rejects(
    plan(["Click the search box", "Type 10 lofi beats"]),
    /Nothing was done/,
  );
  // More than the quoted text can't ride along in a typing step.
  await assert.rejects(
    plan(["Click the search box", 'Type "10 lofi beats" and press Enter']),
    /Nothing was done/,
  );
  // The keyboard goes where the step before clicked, so there must be one.
  await assert.rejects(plan(['Type "10 lofi beats"']), /Nothing was done/);
  await assert.rejects(
    plan(["Open Chrome", 'Type "10 lofi beats"']),
    /Nothing was done/,
  );
  // Case and spacing may differ from the request. The words may not.
  assert.deepEqual(
    (await plan(["Click the search box", 'Type "10 Lofi Beats"'])).steps,
    ["Click the search box", 'Type "10 Lofi Beats"'],
  );
  assert.deepEqual(
    (await plan(["Click the search box", "Type “lofi beats”", "Press Enter"]))
      .steps,
    ["Click the search box", "Type “lofi beats”", "Press Enter"],
  );
});

test("the planner saying no ends the request with its reason", async () => {
  const { fetch } = router({
    possible: false,
    steps: [],
    reason: "It needs a value read from the screen.",
  });
  await assert.rejects(ask(fetch), /can’t do this: It needs a value/);
});

test("the local planner still refuses Enter and still types whatever is quoted", () => {
  assert.throws(() =>
    readPlan({ possible: true, steps: ["Press Enter"] }, { apps }),
  );
  assert.deepEqual(
    readPlan(
      { possible: true, steps: ['Type "hello" in the search box'] },
      { apps },
    ).steps,
    ['Type "hello" in the search box'],
  );
});

test("a request for unquoted text is one for the planner", () => {
  for (const text of [
    example,
    "type hello world into the box",
    "write a note saying buy milk",
    "enter my name in the first field",
    "look up the weather in Paris",
    "search youtube for lofi beats",
    "google opensky desktop agent",
  ])
    assert.equal(wantsText(text), true, text);
  for (const text of [
    "turn on dark mode",
    "click the search button",
    "press enter",
    "open the search page",
    // Jev can type the one thing in quotes itself.
    'put "hello world" in the search box',
    'search for "10 lofi beats" in youtube',
    "",
    undefined,
  ])
    assert.equal(wantsText(text), false, String(text));
});

test("a planned step may type the plain address of a site the request names, and no other address", async () => {
  const plan = (steps) => ask(router({ possible: true, steps }).fetch);
  const go = (address) => [
    "Open Chrome",
    "Click the address bar",
    `Type "${address}"`,
    "Press Enter",
  ];
  for (const address of ["youtube.com", "www.youtube.com", "YouTube.com"])
    assert.equal((await plan(go(address))).steps[2], `Type "${address}"`);
  for (const address of [
    "evil.com",
    "youtube.evil.com",
    "youtube.com.evil.net",
    "youtube.com/watch?v=1",
    "https://youtube.com",
    "youtube.ru",
    "you.com",
    "tube.com",
    "lofi.com@evil.com",
  ])
    await assert.rejects(plan(go(address)), /Nothing was done/, address);
});

test("a plan made from a picture can’t slip words into a step that isn’t a typing step", () => {
  const read = (steps) =>
    readPlan(
      { possible: true, steps },
      { apps, request: example, enter: true },
    );
  for (const step of [
    'Click the search box and type "format c: /y"',
    'Click "delete everything"',
    "Select \u201cwipe disk\u201d",
    "Choose 'wipe disk'",
    'Scroll down and type "x"',
    "Click the search box and press Enter",
    'Press the "Send" button',
  ])
    assert.throws(() => read(["Open Chrome", step]), /Nothing was done/, step);
  // An ordinary description still passes.
  assert.deepEqual(read(["Click the search box"]).steps, [
    "Click the search box",
  ]);
});

test("typed words are whole words of the request, and a site is one from a short fixed list", () => {
  const read = (text, request = example) =>
    readPlan(
      { possible: true, steps: ["Click the address bar", `Type "${text}"`] },
      { apps, request, enter: true },
    );
  for (const text of [
    "10 lofi beats",
    "lofi beats",
    "youtube.com",
    "www.youtube.com",
  ])
    assert.equal(read(text).steps[1], `Type "${text}"`);
  for (const text of [
    // Other words of the request are not sites.
    "lofi.com",
    "beats.net",
    "search.com",
    "for.org",
    "in.com",
    // Nor is another ending of the site they named.
    "youtube.net",
    "youtube.org",
    // Nor part of a word.
    "y",
    "fi bea",
    "eats",
  ])
    assert.throws(() => read(text), /Nothing was done/, text);
  assert.throws(
    () => read("delete x", "don’t undelete xylophone"),
    /Nothing was done/,
  );
  // A site the list knows still has to be named by the person.
  assert.throws(() => read("github.com"), /Nothing was done/);
  assert.equal(
    read("github.com", "open my pull requests on github").steps.length,
    2,
  );
});

test("Enter only ever follows a typing step, once", () => {
  const read = (steps) =>
    readPlan(
      { possible: true, steps },
      { apps, request: example, enter: true },
    );
  const typed = ["Click the search box", 'Type "10 lofi beats"', "Press Enter"];
  assert.deepEqual(read(typed).steps, typed);
  for (const steps of [
    ["Press Enter"],
    ["Click the search box", "Press Enter"],
    ["Open Chrome", "Press Enter"],
    [...typed, "Press Enter"],
  ])
    assert.throws(() => read(steps), /Nothing was done/, steps.join(" / "));
});
