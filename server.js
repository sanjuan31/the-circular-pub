const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const file = path.join(__dirname, "web-test", "index.html");
const html = fs.readFileSync(file);
const server = http.createServer((req, res) => {
  if (req.url !== "/" && !req.url.startsWith("/?")) { res.writeHead(404, {"Content-Type":"text/plain; charset=utf-8"}); return res.end("Not found"); }
  res.writeHead(200, {"Content-Type":"text/html; charset=utf-8", "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"});
  res.end(html);
});
server.listen(Number(process.env.PORT || 3000), "0.0.0.0");
