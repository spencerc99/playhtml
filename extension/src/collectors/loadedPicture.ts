// ABOUTME: Reads a picture the page has already loaded, so keeping a copy need not download it again.
// ABOUTME: Runs in the content script and answers the background, which cannot see the page's cache.

import { STILL_COPY_MAX_EDGE } from "../storage/imageCopyPolicy";
import type { LoadedPictureForm } from "../storage/PagePictures";

const REDRAWN_QUALITY = 0.92;

/**
 * Asks as the page does, so its cache answers. Firefox's own `fetch` in a
 * content script has a separate cache, and `content.fetch` is the page's. It is
 * read here, at load, because the bundle later reuses the name `content`.
 */
const firefoxPage = (globalThis as { content?: { fetch?: typeof fetch } })
  .content;
const pageFetch: typeof fetch =
  typeof firefoxPage?.fetch === "function"
    ? firefoxPage.fetch.bind(firefoxPage)
    : (...request) => fetch(...request);

/**
 * The file as the site sent it, out of the page's cache and never the network.
 * Browsers allow this only for pictures on the page's own origin.
 */
async function readOriginal(
  src: string,
  maxBytes: number,
): Promise<Blob | undefined> {
  if (new URL(src).origin !== window.location.origin) return undefined;
  const response = await pageFetch(src, {
    cache: "only-if-cached",
    mode: "same-origin",
    redirect: "error",
  });
  if (!response.ok) return undefined;
  const type = response.headers.get("content-type");
  if (!type?.trim().toLowerCase().startsWith("image/")) return undefined;
  if (Number(response.headers.get("content-length")) > maxBytes)
    return undefined;
  const blob = await response.blob();
  return new Blob([blob], { type });
}

/**
 * The picture as it is drawn on the page. Firefox allows this for any picture;
 * Chromium refuses one from another site.
 */
async function readRedrawn(src: string): Promise<Blob | undefined> {
  const image = Array.from(document.images).find(
    (each) => each.currentSrc === src || each.src === src,
  );
  if (!image?.complete || !image.naturalWidth || !image.naturalHeight)
    return undefined;
  const scale = Math.min(
    1,
    STILL_COPY_MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) return undefined;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) =>
    canvas.toBlob(
      (blob) => resolve(blob ?? undefined),
      "image/webp",
      REDRAWN_QUALITY,
    ),
  );
}

/** The picture as a data URL, which is what a message can carry. */
export async function readLoadedPicture(
  src: string,
  form: LoadedPictureForm,
  maxBytes: number,
): Promise<string | undefined> {
  try {
    const blob =
      form === "original"
        ? await readOriginal(src, maxBytes)
        : await readRedrawn(src);
    if (!blob || blob.size === 0 || blob.size > maxBytes) return undefined;
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    // Not in the cache, or the browser keeps this picture from extensions.
    return undefined;
  }
}
