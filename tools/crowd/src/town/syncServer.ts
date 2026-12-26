// ABOUTME: Runs playhtml's own sync server on this computer, with rooms kept only in memory.
// ABOUTME: Nothing a crowd does is saved anywhere, and no real account or database is involved.

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const REPOSITORY = path.resolve(import.meta.dirname, "../../../..");
const START_LIMIT_MS = 60_000;

export interface SyncServer {
  close(): void;
}

export async function startSyncServer(
  port: number,
  /** Pretend the database is down, to see what people see when a room can't load. */
  { databaseDown = false } = {},
): Promise<SyncServer> {
  const database = await startMemoryDatabase(databaseDown);
  const { port: databasePort } = database.address() as AddressInfo;
  const variables = {
    SUPABASE_URL: `http://127.0.0.1:${databasePort}`,
    SUPABASE_KEY: "local",
    ADMIN_TOKEN: "local",
    PARTYKIT_BRIDGE_SECRET: "local",
  };
  const server = spawn(
    "bunx",
    [
      "wrangler",
      "dev",
      "--config",
      "partykit/wrangler.jsonc",
      "--port",
      String(port),
      // Lets several crowds run at once.
      "--inspector-port",
      "0",
      "--persist-to",
      mkdtempSync(path.join(tmpdir(), "crowd-rooms-")),
      ...Object.entries(variables).flatMap(([name, value]) => [
        "--var",
        `${name}:${value}`,
      ]),
    ],
    { cwd: REPOSITORY, stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  await ready(server);
  return {
    close() {
      if (server.pid) process.kill(-server.pid, "SIGTERM");
      database.close();
    },
  };
}

function ready(server: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    let said = "";
    const listen = (chunk: Buffer) => {
      said = (said + chunk).slice(-4_000);
      if (/Ready on/.test(said)) resolve();
    };
    server.stdout!.on("data", listen);
    server.stderr!.on("data", listen);
    server.on("exit", () =>
      reject(
        new Error(`The sync server stopped before it was ready.\n${said}`),
      ),
    );
    setTimeout(
      () =>
        reject(new Error(`The sync server took too long to start.\n${said}`)),
      START_LIMIT_MS,
    ).unref();
  });
}

/** Just enough of Supabase's table API for the server to load and save rooms. */
async function startMemoryDatabase(down: boolean): Promise<http.Server> {
  const documents = new Map<string, string>();
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    if (down) {
      response.writeHead(503).end();
      return;
    }
    response.setHeader("content-type", "application/json");
    if (request.method === "POST") {
      const rows = [
        JSON.parse(Buffer.concat(chunks).toString()),
      ].flat() as Array<{ name: string; document: string }>;
      for (const row of rows) documents.set(row.name, row.document);
      response.writeHead(201).end();
      return;
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    const name = (url.searchParams.get("name") ?? "").replace(/^eq\./, "");
    const document = documents.get(name);
    const wantsOne = (request.headers.accept ?? "").includes("pgrst.object");
    if (!wantsOne)
      response.end(
        JSON.stringify(document === undefined ? [] : [{ name, document }]),
      );
    else if (document !== undefined) response.end(JSON.stringify({ document }));
    else
      response
        .writeHead(406)
        .end(
          '{"code":"PGRST116","details":"The result contains 0 rows","message":"no rows"}',
        );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}
