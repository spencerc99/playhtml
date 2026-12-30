// ABOUTME: Tests that the public-only proxy refuses private addresses and still passes traffic through.
// ABOUTME: Uses local servers and stubbed name lookups, so it never leaves the machine.

import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import test from "node:test";
import { isPublicAddress, startPublicOnlyProxy } from "./public-only-proxy.mjs";

test("tells public addresses from private ones", () => {
  for (const address of ["1.1.1.1", "64.29.17.1", "2606:4700:4700::1111"]) {
    assert.equal(isPublicAddress(address), true, address);
  }
  for (const address of [
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "168.63.129.16",
    "169.254.169.254",
    "172.20.0.1",
    "192.168.1.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
    "fd00::1",
    "fe80::1",
    "not an address",
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

async function startSite() {
  const seen = [];
  const site = http.createServer((request, response) => {
    seen.push(request.url);
    response.end("hello");
  });
  await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
  return { site, seen, port: site.address().port };
}

function getThrough(proxyUrl, target) {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    http
      .get(
        {
          host: proxy.hostname,
          port: proxy.port,
          path: target,
          headers: { host: new URL(target).host },
        },
        (response) => {
          let body = "";
          response.on("data", (chunk) => (body += chunk));
          response.on("end", () =>
            resolve({ status: response.statusCode, body }),
          );
        },
      )
      .on("error", reject);
  });
}

function connectThrough(proxyUrl, target) {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxy.port, proxy.hostname, () =>
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
    );
    socket.once("data", (data) => {
      socket.destroy();
      resolve(Number(String(data).split(" ")[1]));
    });
    socket.on("error", reject);
  });
}

test("refuses names that point at private addresses", async () => {
  const { site, seen, port } = await startSite();
  // A public-looking name, and one with a private address among its answers.
  const proxy = await startPublicOnlyProxy({
    lookup: async (host) =>
      host === "mixed.example"
        ? [{ address: "1.1.1.1" }, { address: "10.0.0.1" }]
        : [{ address: "127.0.0.1" }],
  });
  try {
    const plain = await getThrough(proxy.url, `http://sneaky.example:${port}/`);
    assert.equal(plain.status, 403);
    assert.equal(await connectThrough(proxy.url, `127.0.0.1:${port}`), 403);
    assert.equal(await connectThrough(proxy.url, "mixed.example:443"), 403);
    assert.deepEqual(proxy.blocked, [
      "sneaky.example",
      "127.0.0.1",
      "mixed.example",
    ]);
    assert.deepEqual(seen, []);
  } finally {
    proxy.close();
    site.close();
  }
});

test("passes allowed traffic through to the address it checked", async () => {
  const { site, port } = await startSite();
  const proxy = await startPublicOnlyProxy({
    isAllowed: (address) => address === "127.0.0.1",
    lookup: async () => [{ address: "127.0.0.1" }],
  });
  try {
    const plain = await getThrough(proxy.url, `http://site.example:${port}/a`);
    assert.deepEqual(plain, { status: 200, body: "hello" });
    assert.equal(await connectThrough(proxy.url, `site.example:${port}`), 200);
    assert.deepEqual(proxy.blocked, []);
  } finally {
    proxy.close();
    site.close();
    site.closeAllConnections();
  }
});

test("answers 502 when a name can't be looked up", async () => {
  const proxy = await startPublicOnlyProxy({
    lookup: async () => {
      throw new Error("ENOTFOUND");
    },
  });
  try {
    assert.equal(
      (await getThrough(proxy.url, "http://gone.example/")).status,
      502,
    );
    assert.deepEqual(proxy.blocked, []);
  } finally {
    proxy.close();
  }
});
