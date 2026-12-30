// Minimal static file server for the tests and for `npm run serve`.
// The app itself works from any static server on localhost.
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = await realpath(fileURLToPath(new URL("..", import.meta.url)));
const port = Number(process.env.PORT ?? 8000);
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

async function findFile(url) {
  const path = decodeURIComponent(new URL(url, "http://localhost").pathname);
  if (path.includes("\0")) return null;
  // Check the real name: on Windows a short name such as GIT~1 can stand for .git.
  const file = await realpath(resolve(join(root, path === "/" ? "index.html" : path)));
  const inside = relative(root, file);
  // A leading dot covers both ".." (outside the root) and dot files.
  if (isAbsolute(inside) || inside.split(sep).some((part) => part.startsWith("."))) return null;
  return (await stat(file)).isFile() ? file : null;
}

const server = createServer(async (request, response) => {
  const file = await findFile(request.url).catch(() => null);
  if (!file) {
    response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
    return;
  }
  response.writeHead(200, {
    "Content-Type": types[extname(file)] ?? "application/octet-stream",
    "Cache-Control": "no-store",
  });
  createReadStream(file).pipe(response);
});

server.listen(port, "localhost", () => {
  console.log(`Study Partner: http://localhost:${port}`);
});
