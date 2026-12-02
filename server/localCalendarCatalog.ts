import { createServer, type IncomingHttpHeaders } from "node:http";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { handleCalendarCatalog } from "./calendarCatalog.ts";

export function localCatalogResponse(target: string, method: string, incoming: IncomingHttpHeaders) {
  if (target.split("?", 1)[0] !== "/api/calendar/catalog") {
    return new Response(null, { status: 404, headers: { "Cache-Control": "private, no-store" } });
  }
  const headers = new Headers();
  for (const key of ["authorization", "if-none-match"]) {
    const value = incoming[key];
    if (typeof value === "string") headers.set(key, value);
  }
  return handleCalendarCatalog({ method, headers }, "local");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values } = parseArgs({ options: { port: { type: "string", default: "4174" } } });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Choose a port between 1 and 65535.");
  const server = createServer(async (request, reply) => {
    try {
      const result = await localCatalogResponse(request.url ?? "", request.method ?? "", request.headers);
      reply.writeHead(result.status, Object.fromEntries(result.headers));
      reply.end(await result.text());
    } catch {
      if (!reply.headersSent) reply.writeHead(503, { "Cache-Control": "private, no-store" });
      reply.end();
    }
  });
  server.on("error", (error: NodeJS.ErrnoException) => {
    console.error("Could not serve the local catalogue (" + error.code + ").");
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => console.log(`Catalogue listening on http://127.0.0.1:${port}/api/calendar/catalog`));
}
