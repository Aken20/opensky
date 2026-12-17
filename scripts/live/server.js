// One local server plays two parts: the pretend AI that Opensky is connected
// to, and the website in the browser. Nothing leaves this computer.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

module.exports = async function serve() {
  const page = fs.readFileSync(path.join(__dirname, "page.html"));
  const state = {
    turns: [], // What the AI answers, one batch of steps per request.
    delay: 0, // How long it thinks.
    asked: 0,
    heldBack: false, // Opensky told the AI that it kept the rest of a batch.
    picture: null, // The last screen that Opensky sent.
    visits: [],
  };
  const server = http.createServer(async (request, response) => {
    if (request.method === "GET") {
      state.visits.push(request.url);
      response.setHeader("content-type", "text/html");
      return response.end(request.url === "/favicon.ico" ? "" : page);
    }
    let body = "";
    for await (const part of request) body += part;
    const pictures = body.match(/data:image\/jpeg;base64,[^"]+/g);
    if (pictures) state.picture = pictures.at(-1).split(",")[1];
    state.asked++;
    state.heldBack = body.includes("Remaining actions were skipped");
    const mine = state.turns;
    if (state.delay) await wait(state.delay);
    const steps = mine.shift();
    const message = steps
      ? {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call-" + state.asked,
              type: "function",
              function: {
                name: "desktop",
                arguments: JSON.stringify({ steps }),
              },
            },
          ],
        }
      : { role: "assistant", content: "All finished." };
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        choices: [
          {
            index: 0,
            finish_reason: steps ? "tool_calls" : "stop",
            message,
          },
        ],
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return Object.assign(state, { port, url: `http://127.0.0.1:${port}` });
};
