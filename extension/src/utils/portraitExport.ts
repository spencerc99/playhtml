// ABOUTME: Shared utilities for exporting page and domain portrait images
// ABOUTME: Handles compositing page screenshots with trails SVG, and html2canvas capture

/**
 * Render an SVG element to ImageBitmap at given dimensions.
 */
export async function svgToImageBitmap(
  svgEl: SVGSVGElement,
  width: number,
  height: number,
): Promise<ImageBitmap> {
  // Clone SVG and set explicit dimensions so it renders correctly as a standalone image
  // (percentage width/height are unresolvable outside the DOM)
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  if (!clone.getAttribute("viewBox")) {
    clone.setAttribute("viewBox", `0 0 ${width} ${height}`);
  }

  const serialized = new XMLSerializer().serializeToString(clone);
  const blob = new Blob([serialized], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = reject;
      img.src = url;
    });
    return await createImageBitmap(img);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Composite page PNG data URL + trails (an SVG or a canvas) → download as PNG.
 */
export async function compositePagePortrait(
  pagePngDataUrl: string,
  trails: SVGSVGElement | HTMLCanvasElement,
  filename: string,
): Promise<void> {
  const canvas = document.createElement("canvas");
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not get 2D context");

  // Draw page screenshot
  const pageImg = new Image();
  await new Promise<void>((resolve, reject) => {
    pageImg.onload = () => resolve();
    pageImg.onerror = reject;
    pageImg.src = pagePngDataUrl;
  });
  ctx.drawImage(pageImg, 0, 0, canvas.width, canvas.height);

  // Draw trails on top
  if (trails instanceof HTMLCanvasElement) {
    ctx.drawImage(trails, 0, 0, canvas.width, canvas.height);
  } else {
    const bitmap = await svgToImageBitmap(trails, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
  }

  // Download
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) {
        resolve(result);
      } else {
        reject(new Error("Could not encode portrait image"));
      }
    }, "image/png");
  });
  triggerDownload(blob, filename);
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
  const date = new Date().toISOString().slice(0, 10);
  return `we-were-online-${domain}-${date}.png`;
}

/**
 * Filename for domain portrait exports.
 */
export function domainPortraitFilename(domain: string): string {
  const date = new Date().toISOString().slice(0, 10);
  return `we-were-online-${domain}-portrait-${date}.png`;
}
