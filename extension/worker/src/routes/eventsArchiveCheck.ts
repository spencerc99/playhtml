// ABOUTME: Admin check that an archived month's files are all in R2 at the sizes its manifest lists.
// ABOUTME: Lets the upload script verify production without downloading every file back.

import { getAdminAuthError } from "../lib/adminAuth";
import {
  monthManifestKey,
  type ArchiveMonthManifest,
} from "../lib/eventsArchiveLayout";
import type { Env } from "../lib/supabase";

const HEADS_IN_FLIGHT = 16;

/** GET /admin/events-archive/check?month=YYYY-MM */
export async function handleEventsArchiveCheck(
  request: Request,
  env: Env,
): Promise<Response> {
  const authError = getAdminAuthError(request, env.ADMIN_KEY);
  if (authError) return authError;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  if (!env.EVENTS_ARCHIVE)
    return json({ error: "No archive bucket configured" }, 503);
  const month = new URL(request.url).searchParams.get("month") ?? "";
  if (!/^\d{4}-\d{2}$/.test(month))
    return json({ error: "month must be YYYY-MM" }, 400);

  const manifestObject = await env.EVENTS_ARCHIVE.get(monthManifestKey(month));
  if (!manifestObject)
    return json({ month, ok: false, problems: ["no manifest"] });
  const manifest = (await manifestObject.json()) as ArchiveMonthManifest;

  const problems: string[] = [];
  const queue = [...manifest.files];
  await Promise.all(
    Array.from({ length: HEADS_IN_FLIGHT }, async () => {
      for (let file = queue.shift(); file; file = queue.shift()) {
        const head = await env.EVENTS_ARCHIVE!.head(file.key);
        if (!head) problems.push(`${file.key}: missing`);
        else if (head.size !== file.bytes)
          problems.push(
            `${file.key}: ${head.size} bytes, expected ${file.bytes}`,
          );
      }
    }),
  );
  const rows = manifest.files
    .filter((file) => file.key.startsWith("v1/day/"))
    .reduce((sum, file) => sum + file.rows, 0);
  return json({
    month,
    ok: problems.length === 0,
    files: manifest.files.length,
    rows,
    problems: problems.sort(),
  });
}
