// Read-only windows into Opensky and the browser through their debug ports.
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

async function connect(port, find, tries = 120) {
  for (let i = 0; i < tries; i++) {
    const list = await fetch(`http://127.0.0.1:${port}/json`)
      .then((r) => r.json())
      .catch(() => []);
    const target = list.find(find);
    if (target) return open(target.webSocketDebuggerUrl);
    await wait(250);
  }
  throw Error(`Nothing to read on port ${port}`);
}
async function open(address) {
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(Error("The debug port refused"));
  });
  let id = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  };
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const mine = ++id;
      const timer = setTimeout(() => {
        waiting.delete(mine);
        reject(Error("No answer to " + method));
      }, 10000);
      waiting.set(mine, (message) => {
        clearTimeout(timer);
        if (message.error) reject(Error(message.error.message));
        else resolve(message.result);
      });
      socket.send(JSON.stringify({ id: mine, method, params }));
    });
  const read = async (expression) => {
    const { result, exceptionDetails } = await call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails)
      throw Error(
        exceptionDetails.exception?.description || exceptionDetails.text,
      );
    return result.value;
  };
  return { call, read, close: () => socket.close() };
}

// Several checks share one message. Note which line paused, without stopping
// there or changing anything: each note is the condition of a breakpoint that
// is never true. The notes only run once Opensky has already decided to pause.
async function explain(port, directory) {
  const main = await connect(port, () => true);
  await main.call("Debugger.enable", {});
  const note = (facts) =>
    `((globalThis.liveNotes ||= []).push({
      stack: new Error().stack.split("\\n").slice(2, 7).map((l) => l.trim().replace(/^at /, "").replace(/\\(?(?:file:\\/+)?\\S*[\\\\/]app[\\\\/]/, "(")),
      ...(() => { try { return ${facts} } catch (e) { return { unread: e.message } } })(),
    }), false)`;
  const places = [];
  const thrown = /(?:throw|finish|stop).*Paused/;
  const look = (file, facts, find = thrown) => {
    const name = path.join(directory, "app", file);
    if (!fs.existsSync(name)) return;
    fs.readFileSync(name, "utf8")
      .split("\n")
      .forEach((text, line) => {
        const match = find.exec(text);
        if (match) places.push({ file, line, column: match.index, facts });
      });
  };
  look(
    "main.js",
    "({ typing: driver.typing(), barFocused: bar.isFocused(), noWindow: !driver.active() })",
  );
  look("main.js", "({ snapshotEmpty: !window })", /await driver.waitForEnter/);
  look(
    "input-guard.js",
    "({ keys: typeof down === 'undefined' ? undefined : down, late: typeof deadline === 'undefined' ? undefined : now() >= deadline })",
  );
  look("pointer.js", "({})");
  // Both pictures of a failed comparison.
  look(
    "controls/guard.js",
    "({ step: step.action, before: frame, after: now, area: typeof area === 'undefined' ? undefined : area, seen: typeof seen === 'undefined' ? undefined : seen, aimed: this.aimed })",
    /stale\(\);/,
  );
  look("controls/guard.js", "({})", /throw Error\("Paused/);
  for (const { file, line, column, facts } of places)
    await main
      .call("Debugger.setBreakpointByUrl", {
        lineNumber: line,
        columnNumber: column,
        urlRegex: ".*/app/" + file.replaceAll(".", "\\.") + "$",
        condition: note(facts),
      })
      .catch((e) => console.log("No note at", file, line + 1, e.message));
  return () =>
    main
      .read("JSON.stringify((globalThis.liveNotes || []).splice(0))")
      .then(JSON.parse)
      .catch((e) => [{ unread: e.message }]);
}

module.exports = { connect, explain };
