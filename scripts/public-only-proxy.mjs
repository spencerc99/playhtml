// ABOUTME: A local forward proxy that only connects to public internet addresses.
// ABOUTME: Lets CI open a stranger's site without the page reaching the runner or its private network.

import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import net from "node:net";

const notPublic = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
  // Azure's host services, reachable from GitHub's runners.
  ["168.63.129.16", 32],
]) {
  notPublic.addSubnet(address, prefix, "ipv4");
}
// Only 2000::/3 is public IPv6. These are the parts of it that aren't, or
// that wrap an IPv4 address.
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
]) {
  notPublic.addSubnet(address, prefix, "ipv6");
}
const publicIPv6 = new net.BlockList();
publicIPv6.addSubnet("2000::", 3, "ipv6");

export function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !notPublic.check(address, "ipv4");
  if (family === 6) {
    return (
      publicIPv6.check(address, "ipv6") && !notPublic.check(address, "ipv6")
    );
  }
  return false;
}

/**
 * Starts the proxy on a loopback port. `blocked` lists the hosts it refused.
 * Each name is looked up here and the connection goes to the address that was
 * checked, so a name can't change where it points in between.
 */
export async function startPublicOnlyProxy({
  isAllowed = isPublicAddress,
  lookup = dnsLookup,
} = {}) {
  const blocked = [];

  async function resolvePublic(hostname) {
    const host = hostname.replace(/^\[|\]$/g, "");
    const addresses = await lookup(host, { all: true });
    if (!addresses.length || !addresses.every((a) => isAllowed(a.address))) {
      blocked.push(host);
      return null;
    }
    return addresses[0].address;
  }

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url);
      if (url.protocol !== "http:") throw new Error("Unsupported protocol");
      const address = await resolvePublic(url.hostname);
      if (!address) {
        response.writeHead(403).end();
        return;
      }
      const headers = { ...request.headers };
      delete headers["proxy-connection"];
      const upstream = http.request(
        {
          host: address,
          port: url.port || 80,
          method: request.method,
          path: `${url.pathname}${url.search}`,
          headers,
        },
        (reply) => {
          response.writeHead(reply.statusCode, reply.headers);
          reply.pipe(response);
          reply.on("error", () => response.destroy());
        },
      );
      upstream.on("error", () => {
        if (response.headersSent) response.destroy();
        else response.writeHead(502).end();
      });
      response.on("close", () => upstream.destroy());
      request.pipe(upstream);
    } catch {
      response.writeHead(502).end();
    }
  });

  // https and websockets arrive as CONNECT tunnels.
  server.on("connect", async (request, client, head) => {
    client.on("error", () => client.destroy());
    try {
      const url = new URL(`http://${request.url}`);
      const port = Number(/:(\d+)$/.exec(request.url)?.[1] ?? 443);
      const address = await resolvePublic(url.hostname);
      if (!address) {
        client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      const upstream = net.connect(port, address, () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on("error", () => client.destroy());
      client.on("close", () => upstream.destroy());
    } catch {
      client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    blocked,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
