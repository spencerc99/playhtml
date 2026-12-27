// ABOUTME: Shared utilities for exporting page and domain portrait images
// ABOUTME: Saves screenshots of a page with its trails, and handles html2canvas capture

import { localDayKey } from "@movement/utils/timeOfDay";

/**
 * Saves a screenshot of the tab as it is. The trails and the portrait card are
 * already on it, at the screen's full resolution.
 */
export function savePagePortrait(pngDataUrl: string, filename: string): void {
  // Decoded by hand: a page's content security policy can refuse a fetch of
  // the data URL.
  const bytes = atob(pngDataUrl.slice(pngDataUrl.indexOf(",") + 1));
  const png = Uint8Array.from(bytes, (byte) => byte.charCodeAt(0));
  triggerDownload(new Blob([png], { type: "image/png" }), filename);
}

/**
 * Capture a DOM element via html2canvas → download as PNG.
 * Imports html2canvas lazily to avoid bloating content script bundle.
 */
export async function captureDomPortrait(
  el: HTMLElement,
  filename: string,
): Promise<void> {
  const { default: html2canvas } = await import("html2canvas");
  const canvas = await html2canvas(el, {
    useCORS: true,
    allowTaint: true,
    backgroundColor: null,
    scale: 1,
  });
  canvas.toBlob((blob) => {
    if (blob) triggerDownload(blob, filename);
  }, "image/png");
}

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Filename for page portrait exports.
 */
export function pagePortraitFilename(domain: string): string {
  const date = localDayKey(Date.now());
  return `we-were-online-${domain}-${date}.png`;
}

/**
 * Filename for domain portrait exports.
 */
export function domainPortraitFilename(domain: string): string {
  const date = localDayKey(Date.now());
  return `we-were-online-${domain}-portrait-${date}.png`;
}
