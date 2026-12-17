// Use the same URL for the settings preview, credential lookup and requests.
function normalizeBaseUrl(value) {
  const input = typeof value === "string" ? value.trim() : "";
  const url = URL.parse(input);
  if (
    !url ||
    !/^https?:\/\/[^/]/i.test(input) ||
    /[\s\\?#]/.test(input) ||
    url.username ||
    url.password
  )
    throw Error(
      "Enter a base URL like https://gateway.example.com/v1 without credentials, a query or a fragment.",
    );
  if (
    url.protocol === "http:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  )
    throw Error(
      "Use HTTPS for remote gateways. HTTP is only allowed on this computer.",
    );

  // Accept a pasted Chat Completions URL without duplicating the route.
  const path = url.pathname
    .replace(/\/+$/, "")
    .replace(/\/+chat\/completions$/, "");
  if (path.endsWith("/chat/completions"))
    throw Error("Enter the base URL without repeated /chat/completions paths.");
  return url.origin + path;
}

// Keep the configured root unchanged for credential binding.
function chatCompletionsPath(root) {
  return /^https:\/\/[a-z0-9-]+\.openai\.azure\.com$/.test(root)
    ? "/openai/v1/chat/completions"
    : "/chat/completions";
}

if (typeof module !== "undefined")
  module.exports = { normalizeBaseUrl, chatCompletionsPath };
