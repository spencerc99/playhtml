// ABOUTME: Stands in for the internet: real Wikipedia pages from a disk cache, and a local sync server.
// ABOUTME: Crowd browsers send every address here, so nothing they do can reach production.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";

export interface MirrorOptions {
  port: number;
  /** Port of the local sync server that answers for api.playhtml.fun. */
  syncPort: number;
  /** Where pages and the self-signed certificate are kept. */
  cacheDir: string;
}

const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) Chrome/140";
const FETCH_LANES = 4;
const KEPT_HEADERS = [
  "content-type",
  "location",
  "access-control-allow-origin",
];

/** Chromium flags that send every hostname to the mirror. */
export function mirrorBrowserArgs(port: number): string[] {
  return [
    `--host-resolver-rules=MAP * 127.0.0.1:${port}, EXCLUDE localhost, EXCLUDE 127.0.0.1`,
    "--ignore-certificate-errors",
    "--no-proxy-server",
    "--disable-background-networking",
  ];
}

/**
 * The same thing for Firefox, which has no such flag: a proxy that answers
 * every connection with the mirror, whatever address was asked for.
 */
export async function startMirrorProxy(
  mirrorPort: number,
): Promise<{ port: number; close(): void }> {
  const proxy = http.createServer((_, response) =>
    response.writeHead(204).end(),
  );
  proxy.on("connect", (_, client, head) => {
    const mirror = net.connect(mirrorPort, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      mirror.write(head);
      client.pipe(mirror);
      mirror.pipe(client);
    });
    mirror.on("error", () => client.destroy());
    client.on("error", () => mirror.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  return {
    port: (proxy.address() as net.AddressInfo).port,
    close: () => proxy.close(),
  };
}

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve) => execFile(command, args, () => resolve()));
}

async function certificate(
  dir: string,
): Promise<{ key: Buffer; cert: Buffer }> {
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  if (!existsSync(cert)) {
    await run("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "365",
      "-keyout",
      key,
      "-out",
      cert,
      "-subj",
      "/CN=crowd-mirror",
    ]);
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

export async function startMirror(
  options: MirrorOptions,
): Promise<https.Server> {
  const pages = path.join(options.cacheDir, "pages");
  mkdirSync(pages, { recursive: true });
  const inFlight = new Map<string, Promise<string>>();
  const lanes = Array.from({ length: FETCH_LANES }, () => Promise.resolve());
  let nextLane = 0;

  /** Fetches once, then always answers from disk. Asks Wikipedia for a few things at a time. */
  const fetchToDisk = (url: string): Promise<string> => {
    const file = path.join(pages, createHash("sha1").update(url).digest("hex"));
    if (existsSync(`${file}.done`)) return Promise.resolve(file);
    const known = inFlight.get(url);
    if (known) return known;
    const lane = nextLane++ % lanes.length;
    const fetching = lanes[lane]
      .then(() =>
        run("curl", [
          "-sS",
          "--compressed",
          "-m",
          "30",
          "-D",
          `${file}.head`,
          "-o",
          file,
          "-A",
          USER_AGENT,
          url,
        ]),
      )
      .then(() => {
        const status = readStatus(file);
        if (status >= 200 && status < 400) writeFileSync(`${file}.done`, url);
        inFlight.delete(url);
        return file;
      });
    lanes[lane] = fetching.then(() => undefined);
    inFlight.set(url, fetching);
    return fetching;
  };

  const server = https.createServer(
    await certificate(options.cacheDir),
    async (request, response) => {
      const host = request.headers.host ?? "";
      if (
        !/(^|\.)(wikipedia|wikimedia)\.org$/.test(host) ||
        request.method !== "GET"
      ) {
        response.writeHead(204, { "access-control-allow-origin": "*" });
        response.end();
        return;
      }
      const file = await fetchToDisk(`https://${host}${request.url}`);
      const headers: Record<string, string> = {};
      for (const line of lastHeaderBlock(file).split(/\r?\n/)) {
        const [name, ...rest] = line.split(":");
        if (KEPT_HEADERS.includes(name.toLowerCase()))
          headers[name.toLowerCase()] = rest.join(":").trim();
      }
      response.writeHead(readStatus(file), headers);
      response.end(existsSync(file) ? readFileSync(file) : "");
    },
  );

  // The extension's sockets to api.playhtml.fun land on the local sync server.
  server.on("upgrade", (request, client, head) => {
    const upstream = net.connect(options.syncPort, "127.0.0.1", () => {
      let handshake = `${request.method} ${request.url} HTTP/1.1\r\n`;
      for (let index = 0; index < request.rawHeaders.length; index += 2) {
        const name = request.rawHeaders[index];
        const value =
          name.toLowerCase() === "host"
            ? `localhost:${options.syncPort}`
            : request.rawHeaders[index + 1];
        handshake += `${name}: ${value}\r\n`;
      }
      upstream.write(`${handshake}\r\n`);
      upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });

  await new Promise<void>((resolve) =>
    server.listen(options.port, "127.0.0.1", resolve),
  );
  return server;
}

function lastHeaderBlock(file: string): string {
  if (!existsSync(`${file}.head`)) return "";
  return (
    readFileSync(`${file}.head`, "utf8")
      .trim()
      .split(/\r?\n\r?\n/)
      .at(-1) ?? ""
  );
}

function readStatus(file: string): number {
  return Number(/^HTTP\/\S+ (\d+)/.exec(lastHeaderBlock(file))?.[1] ?? 502);
}
