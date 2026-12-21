// Jev as a way to choose steps: read the controls the front app reports, ask
// Jev which one comes next, and hand at most one step at a time to the caller,
// which asks the person and sends the input. See docs/jev.md.
//
// When Jev is unsure, or the control isn't in the list, the request ends with
// a message. This never moves on to another model or sends a picture.
//
// The command line has it read the controls itself. The desktop app gives it
// `listed`, the controls its guard read for a picture of the screen. A step
// then goes through that picture's one-use binding, so the guard checks the
// click against the very list Jev chose from. The picture stays on this
// computer.
const { setTimeout: sleep } = require("node:timers/promises");
const jev = require("./jev");
const { controlMap, hit } = require("./controls/map");
const { View } = require("./zoom");

const maxSteps = 8;
const maxWaits = 3;
const reasons = {
  unsure: "Jev wasn’t sure what to do next. Nothing was done.",
  blocked: "Jev can’t do this with the controls it was given.",
  invalid: "Jev’s answer didn’t make sense. Nothing was done.",
  changed: "The controls changed while Jev was deciding. Ask again.",
  overlap:
    "The control Jev chose overlaps another one, so the click can’t be checked. Nothing was done.",
};

// Where each control is, to tell whether a scroll moved anything.
const layout = (items) =>
  JSON.stringify(items.map(({ role, name, x, y }) => [role, name, x, y]));

// The middle of the area the listed controls cover. A wheel turn lands under
// the pointer, so a scroll has to be placed inside the window that was read.
function middle(items) {
  const edge = (pick, side) => pick(...items.map(side));
  const left = edge(Math.min, (i) => i.left),
    right = edge(Math.max, (i) => i.left + i.w),
    top = edge(Math.min, (i) => i.top),
    bottom = edge(Math.max, (i) => i.top + i.h);
  const at = (a, b) => Math.min(1000, Math.max(0, Math.round((a + b) / 2)));
  return [left, right, top, bottom].every(Number.isFinite)
    ? { x: at(left, right), y: at(top, bottom) }
    : null;
}

class JevClient {
  static label = "Jev";
  constructor(
    key,
    callbacks,
    { access, ask = jev.ask, delay = sleep, lead = 3000 } = {},
  ) {
    Object.assign(this, callbacks);
    this.key = key;
    this.send = ask;
    this.delay = delay;
    this.lead = lead;
    this.access = access;
    // Close only what this client opened.
    this.owned = !access;
  }
  // What can be chosen from now, and how to act on it. `again` says whether
  // to read once more before input, which the app's guard does by itself.
  async see(view, alive) {
    if (typeof this.listed !== "function")
      return {
        items: await this.controls(),
        act: (steps) => this.act(steps),
        again: true,
      };
    const shot = await view.read(alive);
    if (!shot || !alive()) return null;
    const items = await this.listed(shot.image);
    return { items, act: (steps) => view.act(steps), again: false };
  }
  // The app sends what the microphone hears to every client. This one takes
  // typed requests only.
  audio() {}
  // The controls of the front window, placed on the 0–1000 grid.
  async controls() {
    this.access ??= require("./controls/platform").platformAccess();
    const snapshot = await this.access.run("snapshot", {});
    const bounds = snapshot && (await this.bounds?.());
    return bounds ? controlMap(snapshot, bounds) : [];
  }
  async ask(text) {
    if (this.closed) return;
    this.turn?.abort();
    const turn = (this.turn = new AbortController());
    const stopped = () => turn.signal.aborted;
    const alive = () => !stopped();
    const options = { key: this.key, signal: turn.signal };
    const history = [];
    const view = new View(this);
    let steps = 0,
      waits = 0,
      scrolled;
    try {
      // A request is typed in a terminal, which is then the front window.
      // Moving the pointer or typing isn't watched until arm() below. The
      // app's bar steps aside by itself.
      if (this.lead > 0 && typeof this.listed !== "function") {
        const seconds = Math.round(this.lead / 1000);
        this.status(
          `Bring the window you want to the front. Reading its controls in ${seconds} seconds…`,
        );
        await this.delay(this.lead);
        if (stopped()) return;
      }
      for (;;) {
        this.arm();
        this.status("Reading the controls…");
        const seen = await this.see(view, alive);
        if (stopped() || !seen) return;
        const { items } = seen;
        if (!items.length)
          return this.fail(
            "Opensky can’t read any controls in this window, so Jev has nothing to choose from.",
          );
        this.status("Asking Jev…");
        const request = jev.decisionRequest({
          goal: text,
          items,
          history,
          model: this.model,
        });
        const { answers } = await this.send(request, options);
        if (stopped()) return;
        let effect;
        const read = (list) => {
          const decision = jev.readDecision(request, answers, list);
          return decision.kind === "effect" && effect
            ? jev.withEffect(decision, effect)
            : decision;
        };
        let decision = read(items);
        if (decision.kind === "effect") {
          effect = (
            await this.send(
              jev.effectRequest({ item: decision.item, model: this.model }),
              options,
            )
          ).answers;
          if (stopped()) return;
          decision = read(items);
        }
        let now = items;
        if (decision.kind === "step" && seen.again) {
          // Deciding took a moment. Act on where things are now, and only if
          // the list still reads the same.
          now = await this.controls();
          if (stopped()) return;
          decision = read(now);
        }
        if (decision.kind === "done") return this.done("Done");
        if (decision.kind === "look")
          return this.fail(
            "The control for this isn’t in the list Opensky can read. Nothing was done.",
          );
        if (decision.kind === "wait") {
          if (++waits > maxWaits)
            return this.fail("The screen is still loading. Ask again.");
          await this.delay(400);
          if (stopped()) return;
          continue;
        }
        if (decision.kind !== "step")
          return this.fail(reasons[decision.reason] ?? reasons.invalid);
        if (steps >= maxSteps)
          return this.fail("Jev didn’t finish in eight steps. Stopped.");
        const { item } = decision;
        // Jev chooses by name and can't see what else is at that spot. Where
        // two controls share it, nothing can tell which one a click reaches,
        // and the app's guard couldn't name it to ask about it.
        if (item && hit(now, item.x, item.y) !== item)
          return this.fail(reasons.overlap);
        let { step } = decision;
        const label = item?.name;
        if (step.action === "scroll") {
          const at = middle(now);
          if (!at) return this.fail(reasons.invalid);
          if (scrolled === layout(now))
            return this.fail("Scrolling didn’t change anything. Stopped.");
          scrolled = layout(now);
          step = { ...step, ...at };
          this.status("Jev chose: scroll " + (step.dy > 0 ? "down" : "up"));
        } else {
          const same = (h) => h.action === step.action && h.label === label;
          if (history.length > 1 && history.slice(-2).every(same))
            return this.fail(
              "Jev chose the same control three times in a row. Stopped.",
            );
          scrolled = undefined;
          // The terminal's question shows only a position.
          this.status(
            `Jev chose: ${item.role} · ${label}` +
              (step.effect === "none" ? "" : ` (${step.effect})`),
          );
        }
        waits = 0;
        steps++;
        await seen.act([step]);
        if (stopped()) return;
        history.push({ action: step.action, ...(label ? { label } : {}) });
      }
    } catch (e) {
      if (!stopped()) this.fail(e.message);
    }
  }
  interrupt() {
    this.turn?.abort();
    this.cancel();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.turn?.abort();
    if (this.owned) this.access?.close?.();
  }
  fail(message) {
    if (this.closed) return;
    this.close();
    this.error(message);
  }
}

module.exports = { JevClient, maxSteps };
