// ABOUTME: Where the archive scripts read and write files: a local folder (tests, dry runs) or R2 through wrangler.
// ABOUTME: Wrangler always runs with extension/worker's config, never a bare `wrangler` that could find another project.

import { execFile } from "node:child_process";
import { copyFile, mkdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const WORKER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const ARCHIVE_BUCKET = "wwo-events-archive";

export interface ArchiveStore {
  readonly name: string;
  /** Copies `key` to `path`. Returns false if the object does not exist. */
  download(key: string, path: string): Promise<boolean>;
  upload(key: string, path: string): Promise<void>;
}

export class DirStore implements ArchiveStore {
  readonly name: string;

  constructor(private readonly root: string) {
    this.name = `dir:${root}`;
  }

  async download(key: string, path: string): Promise<boolean> {
    try {
      await stat(join(this.root, key));
    } catch {
      return false;
    }
    await mkdir(dirname(path), { recursive: true });
    await copyFile(join(this.root, key), path);
    return true;
  }

  async upload(key: string, path: string): Promise<void> {
    await mkdir(dirname(join(this.root, key)), { recursive: true });
    await copyFile(path, join(this.root, key));
  }
}

/** R2 through wrangler: `remote` is production, `local` is wrangler dev's local storage. */
export class WranglerStore implements ArchiveStore {
  readonly name: string;

  constructor(
    private readonly mode: "remote" | "local",
    private readonly bucket = ARCHIVE_BUCKET,
    private readonly persistTo?: string,
  ) {
    this.name = `r2:${mode}:${bucket}`;
  }

  private args(): string[] {
    return [
      `--${this.mode}`,
      ...(this.persistTo ? ["--persist-to", this.persistTo] : []),
      "--config",
      join(WORKER_DIR, "wrangler.toml"),
    ];
  }

  async download(key: string, path: string): Promise<boolean> {
    await mkdir(dirname(path), { recursive: true });
    try {
      await run(
        "bunx",
        [
          "wrangler",
          "r2",
          "object",
          "get",
          `${this.bucket}/${key}`,
          "--file",
          path,
          ...this.args(),
        ],
        {
          cwd: WORKER_DIR,
          maxBuffer: 16 * 1024 * 1024,
        },
      );
      return true;
    } catch (error) {
      if (
        /not found|does not exist|NoSuchKey|10007/i.test(
          String((error as { stderr?: string }).stderr ?? error),
        )
      )
        return false;
      throw error;
    }
  }

  async upload(key: string, path: string): Promise<void> {
    const contentType = key.endsWith(".json")
      ? "application/json"
      : "application/vnd.apache.parquet";
    await run(
      "bunx",
      [
        "wrangler",
        "r2",
        "object",
        "put",
        `${this.bucket}/${key}`,
        "--file",
        path,
        "--content-type",
        contentType,
        ...this.args(),
      ],
      { cwd: WORKER_DIR, maxBuffer: 16 * 1024 * 1024 },
    );
  }
}

/** `dir:<path>`, `local[:<persist dir>]` or `remote`. */
export function storeFromArg(value: string): ArchiveStore {
  if (value.startsWith("dir:")) return new DirStore(value.slice(4));
  if (value === "remote") return new WranglerStore("remote");
  if (value === "local") return new WranglerStore("local");
  if (value.startsWith("local:"))
    return new WranglerStore("local", ARCHIVE_BUCKET, value.slice(6));
  throw new Error(
    `Unknown store ${value} (expected dir:<path>, local[:<persist dir>] or remote)`,
  );
}
