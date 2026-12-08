const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const file = path.join(__dirname, "index.html");
let html;
try { html = fs.readFileSync(file); console.log("Loaded HTML:", file, html.length, "bytes"); }
catch (error) { console.error("Cannot load index.html:", error); process.exit(1); }
const server = http.createServer((req, res) => {
  if (req.method !== "GET" || (req.url !== "/" && !req.url.startsWith("/?"))) { res.writeHead(404, {"Content-Type":"text/plain; charset=utf-8"}); return res.end("Not found"); }
  res.writeHead(200, {"Content-Type":"text/html; charset=utf-8", "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"});
  res.end(html);
});
const port = Number(process.env.PORT || 3000);
server.listen(port, "0.0.0.0", () => console.log("HTTP server listening on", port));
server.on("error", error => { console.error("HTTP server error:", error); process.exit(1); });
