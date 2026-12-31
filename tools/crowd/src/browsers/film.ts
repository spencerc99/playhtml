// ABOUTME: Films what a real browser shows and saves it as an mp4.
// ABOUTME: Keeps each frame's own time, so the film plays at the speed things happened.

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { CDPSession } from "@playwright/test";
import type { CrowdWindow } from "./window.ts";

export class Film {
  private stopped = false;
  private readonly frames: Array<{ file: string; at: number }> = [];

  private constructor(
    private session: CDPSession,
    private folder: string,
  ) {}

  static async start(window: CrowdWindow, folder: string): Promise<Film> {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    const session = await window.context.newCDPSession(window.page);
    const film = new Film(session, folder);
    session.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
      if (film.stopped) return;
      void session.send("Page.screencastFrameAck", { sessionId });
      const file = path.join(
        folder,
        `${String(film.frames.length).padStart(5, "0")}.jpg`,
      );
      writeFileSync(file, Buffer.from(data, "base64"));
      film.frames.push({ file, at: metadata.timestamp ?? Date.now() / 1000 });
    });
    await session.send("Page.startScreencast", {
      format: "jpeg",
      quality: 88,
      maxWidth: 3840,
      maxHeight: 2160,
    });
    return film;
  }

  async save(output: string): Promise<number> {
    this.stopped = true;
    await this.session.send("Page.stopScreencast").catch(() => undefined);
    const { frames, folder } = this;
    const list = frames
      .map(
        ({ file, at }, index) =>
          `file '${path.resolve(file)}'\nduration ${((frames[index + 1]?.at ?? at + 0.04) - at).toFixed(4)}`,
      )
      .join("\n");
    writeFileSync(path.join(folder, "frames.txt"), list);
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      path.join(folder, "frames.txt"),
      "-vf",
      "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-c:v",
      "libx264",
      "-crf",
      "20",
      "-preset",
      "medium",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      output,
    ]);
    rmSync(folder, { recursive: true, force: true });
    return frames.length;
  }
}
