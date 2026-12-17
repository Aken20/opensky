// Each scenario is one thing people reported, done the way they did it.
// `run` returns what Opensky said, plus `right` when the window got exactly
// what was asked. For `must: "stop"`, `leaked` means input got through.
const sentence = "Please water the plants today";

module.exports = function scenarios({ site, browser, page, hands, until, wait }) {
  const log = () => page.read("log");
  const at = (id, dx, dy) => page.read(`at("${id}", ${dx || 0}, ${dy || 0})`);
  async function fresh() {
    await page.read("reset()");
    if (hands.foreground() !== browser.window) await focusPage();
    await page.read("reset()");
    await wait(250);
  }
  async function focusPage() {
    const box = hands.rect(browser.window);
    await hands.click(box.left + 30, box.bottom - 60);
    await until(() => hands.foreground() === browser.window, 2000);
  }
  const click = (p) => ({ action: "click", x: p.x, y: p.y, effect: "none" });
  const type = (text) => ({ action: "type", text, effect: "none" });
  const press = (text) => ({ action: "press", text, effect: "none" });

  // A: a built-in command that never reaches an AI.
  const label = (hold) => ({
    id: "A" + hold,
    name: `label test, Enter held ${hold} ms`,
    prepare: () => page.read("1"),
    async run(app) {
      await fresh();
      const end = await app.ask("label test", { hold });
      return { ...end, right: /^Done/.test(end.done) };
    },
  });
  return [label(90), label(30), label(200)];
};
