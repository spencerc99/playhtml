// ABOUTME: Asks the page a scrap was collected on for the picture it already loaded.
// ABOUTME: Remembers which tab each new picture came from, only while the background runs.

import browser from "webextension-polyfill";
import type { CollectionEvent, ImageScrapData } from "../collectors/types";
import type { DownloadedBytes } from "./imageCopyMaking";

export const READ_LOADED_PICTURE = "READ_LOADED_PICTURE";

/** The site's own file, or the picture drawn again from the page. */
export type LoadedPictureForm = "original" | "redrawn";

export interface ReadLoadedPictureMessage {
  type: typeof READ_LOADED_PICTURE;
  src: string;
  form: LoadedPictureForm;
  maxBytes: number;
}

const MAX_REMEMBERED = 500;
/** A page that is busy or frozen is not waited for longer than this. */
const ANSWER_TIMEOUT_MS = 3_000;

function parseDataUrl(url: string): DownloadedBytes | undefined {
  const comma = url.indexOf(",");
  const [mimeType] = url.slice("data:".length, comma).split(";");
  if (!url.startsWith("data:image/") || comma < 0) return undefined;
  const binary = atob(url.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1)
    bytes[index] = binary.charCodeAt(index);
  return { bytes, mimeType: mimeType.toLowerCase() };
}

export class PagePictures {
  private tabs = new Map<string, number>();

  noteCollected(events: readonly CollectionEvent[], tabId?: number): void {
    if (tabId === undefined) return;
    for (const event of events) {
      const data = event.data as Partial<ImageScrapData> | null;
      if (event.type !== "element" || data?.kind !== "image" || !data.src)
        continue;
      this.tabs.delete(data.src);
      this.tabs.set(data.src, tabId);
    }
    for (const oldest of this.tabs.keys()) {
      if (this.tabs.size <= MAX_REMEMBERED) break;
      this.tabs.delete(oldest);
    }
  }

  /** The loaded picture, or undefined when its page is gone or can't give it. */
  async read(
    src: string,
    form: LoadedPictureForm,
    maxBytes: number,
  ): Promise<DownloadedBytes | undefined> {
    const tabId = this.tabs.get(src);
    if (tabId === undefined) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        browser.tabs.sendMessage(
          tabId,
          {
            type: READ_LOADED_PICTURE,
            src,
            form,
            maxBytes,
          } satisfies ReadLoadedPictureMessage,
          { frameId: 0 },
        ),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), ANSWER_TIMEOUT_MS);
        }),
      ]);
      return typeof answer === "string" ? parseDataUrl(answer) : undefined;
    } catch {
      // The tab closed or moved on; the picture is downloaded instead.
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
}
