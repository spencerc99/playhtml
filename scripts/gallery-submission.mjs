// ABOUTME: Turns a gallery submission issue into the gallery's JSON entry and screenshot, plus the PR text.
// ABOUTME: `capture` visits the submitted site; `write` only touches files, so it can run where the token is.

import {
  appendFile,
  copyFile,
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPublicOnlyProxy } from "./public-only-proxy.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SITES_DIR = "apps/docs/src/components/examples/submittedSites";
const SIGN_OFF = "Added from playhtml.fun/gallery.";
const MAX_TITLE = 100;
const MAX_AUTHOR = 80;
const MAX_DESCRIPTION = 280;
// 4:3, the shape of a gallery tile.
const VIEWPORT = { width: 1280, height: 960 };
const SETTLE_MS = 6000;

// Submissions come from anyone, so keep them to one line of plain text.
export function cleanText(value, maxLength) {
  const text = String(value ?? "")
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

export function parsePublicLink(value) {
  let url;
  try {
    url = new URL(String(value ?? "").trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) || !host.includes(".")) return null;
  if (/\.(local|localhost|internal)$/i.test(host)) return null;
  return url;
}

// The form writes "Link:" and "Made by:" lines. People add their own words
// around those before submitting, which become the description.
export function parseSubmission(issue) {
  const lines = String(issue.body ?? "").split(/\r?\n/);
  let link;
  let author;
  const rest = [];
  for (const line of lines) {
    const linkMatch = /^\s*Link:\s*(\S+)/i.exec(line);
    const authorMatch = /^\s*Made by:\s*(.*)$/i.exec(line);
    if (linkMatch && !link) link = linkMatch[1];
    else if (authorMatch && author === undefined) author = authorMatch[1];
    else if (line.trim() !== SIGN_OFF) rest.push(line);
  }
  link ??= /^Gallery:\s*(\S+)/i.exec(issue.title ?? "")?.[1];

  const url = parsePublicLink(link);
  if (!url) {
    throw new Error("This issue has no link to a public http(s) site.");
  }
  const credit = cleanText(author, MAX_AUTHOR);
  return {
    href: url.href,
    author: /^\(?not given\)?$/i.test(credit) ? "" : credit,
    description: cleanText(rest.join(" "), MAX_DESCRIPTION),
    addedAt: issue.created_at,
  };
}

export function slugFor(href) {
  const url = new URL(href);
  const slug = `${url.hostname.replace(/^www\./, "")}${url.pathname}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug;
}

export function buildEntry(submission, page) {
  const hostname = new URL(submission.href).hostname.replace(/^www\./, "");
  const description =
    submission.description || cleanText(page.description, MAX_DESCRIPTION);
  return {
    title: cleanText(page.title, MAX_TITLE) || hostname,
    ...(submission.author ? { author: submission.author } : {}),
    ...(description ? { description } : {}),
    href: submission.href,
    addedAt: submission.addedAt,
  };
}

// Submitted text only appears inside the code block: there it can't mention
// people, close other issues or add images. JSON keeps it on indented lines,
// so it can't end the block either.
export function prBody({ issueNumber, slug, entry, imageUrl }) {
  const file = `${SITES_DIR}/${slug}.json`;
  return [
    "## Summary",
    "",
    `Adds the site from #${issueNumber} to the gallery.`,
    "",
    "```json",
    JSON.stringify(entry, null, 2),
    "```",
    "",
    imageUrl
      ? `![Screenshot of the submitted site](${imageUrl})`
      : `The site couldn't be captured, so there's no screenshot yet. Add one at \`${SITES_DIR}/${slug}.jpg\` (4:3) before merging.`,
    "",
    "## Before merging",
    "",
    "- Open the site and check that it uses playhtml.",
    `- Fix the title, credit or description in \`${file}\` if they need it.`,
    "",
    `Closes #${issueNumber}`,
    "",
  ].join("\n");
}

// Everything the page loads goes through the proxy, redirects included. If any
// of it aimed at a private address, nothing is kept from the visit.
async function capture(issuePath, outDir) {
  const { href } = parseSubmission(JSON.parse(await readFile(issuePath)));
  const { chromium } = await import("playwright");
  await mkdir(outDir, { recursive: true });
  const proxy = await startPublicOnlyProxy();
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
      // Chromium skips the proxy for loopback addresses unless told not to.
      proxy: { server: proxy.url, bypass: "<-loopback>" },
      // WebRTC is the one thing that would go around it.
      args: ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
    const page = await browser.newPage({ viewport: VIEWPORT });
    // Sites that hold a connection open never go idle, so wait a fixed time.
    await page.goto(href, { waitUntil: "load", timeout: 45_000 });
    await page.waitForTimeout(SETTLE_MS);
    const details = await page.evaluate(() => ({
      title: document.title,
      description:
        document.querySelector('meta[name="description"]')?.content ||
        document.querySelector('meta[property="og:description"]')?.content ||
        "",
    }));
    const screenshot = await page.screenshot({ type: "jpeg", quality: 80 });
    if (proxy.blocked.length > 0) {
      throw new Error("The site tried to reach a private address.");
    }
    await writeFile(join(outDir, "screenshot.jpg"), screenshot);
    await writeFile(join(outDir, "page.json"), JSON.stringify(details));
  } finally {
    await browser?.close();
    proxy.close();
  }
}

async function write(issuePath, captureDir) {
  const issue = JSON.parse(await readFile(issuePath));
  const submission = parseSubmission(issue);
  const slug = slugFor(submission.href);
  const file = join(ROOT, SITES_DIR, `${slug}.json`);
  if (existsSync(file)) {
    throw new Error(`${slug} is already in the gallery.`);
  }

  const pagePath = join(captureDir, "page.json");
  const page = existsSync(pagePath) ? JSON.parse(await readFile(pagePath)) : {};
  const entry = buildEntry(submission, page);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(entry, null, 2)}\n`);

  const screenshot = join(captureDir, "screenshot.jpg");
  const hasScreenshot = existsSync(screenshot);
  if (hasScreenshot) {
    await copyFile(screenshot, file.replace(/\.json$/, ".jpg"));
  }
  if (process.env.GITHUB_OUTPUT) {
    const hostname = new URL(entry.href).hostname.replace(/^www\./, "");
    await appendFile(
      process.env.GITHUB_OUTPUT,
      `slug=${slug}\nhostname=${hostname}\nscreenshot=${hasScreenshot}\n`,
    );
  }
  console.log(`Wrote ${SITES_DIR}/${slug}.json`);
}

async function body(issuePath, slug, imageUrl) {
  const issue = JSON.parse(await readFile(issuePath));
  const entry = JSON.parse(
    await readFile(join(ROOT, SITES_DIR, `${slug}.json`)),
  );
  process.stdout.write(
    prBody({ issueNumber: issue.number, slug, entry, imageUrl }),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  const commands = { capture, write, body };
  if (!commands[command]) {
    console.error(
      "Usage: gallery-submission.mjs capture <issue.json> <dir> | write <issue.json> <dir> | body <issue.json> <slug> [image url]",
    );
    process.exit(1);
  }
  try {
    await commands[command](...args);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
