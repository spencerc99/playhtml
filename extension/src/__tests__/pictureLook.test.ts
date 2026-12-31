// ABOUTME: Tests which pictures count as the same one: resized, watermarked and cropped copies against look-alikes.
// ABOUTME: Pictures are painted from formulas at the size a real one would be drawn at before being described.

import { describe, expect, it } from "vitest";
import {
  LOOK_RASTER_EDGE,
  coarseLook,
  couldBeSamePicture,
  lookFromPixels,
  samePictureScore,
} from "../storage/pictureLook";

type Color = [number, number, number];
/** Color at a point of a picture, both coordinates from 0 to 1. */
type Scene = (x: number, y: number) => Color;

/** A made-up photo: soft light, a few round shapes and some fine texture, different for each seed. */
function scene(seed: number): Scene {
  const at = (step: number) => {
    const value = Math.sin(seed * 127.1 + step * 311.7) * 43758.5453;
    return value - Math.floor(value);
  };
  const shapes = Array.from({ length: 9 }, (_, index) => ({
    x: at(index * 5),
    y: at(index * 5 + 1),
    size: 0.06 + at(index * 5 + 2) * 0.16,
    shade: at(index * 5 + 3) * 220,
  }));
  return (x, y) => {
    let tone =
      60 + 90 * (at(90) > 0.5 ? x : y) + 14 * Math.sin(x * 40 + y * 23);
    for (const shape of shapes) {
      if (Math.hypot(x - shape.x, y - shape.y) < shape.size) tone = shape.shade;
    }
    return [tone, tone * 0.9 + 10, tone * 0.8 + 15];
  };
}

function look(paint: Scene, aspect: number) {
  const pixels = new Uint8ClampedArray(LOOK_RASTER_EDGE ** 2 * 4);
  for (let y = 0; y < LOOK_RASTER_EDGE; y++) {
    for (let x = 0; x < LOOK_RASTER_EDGE; x++) {
      const color = paint(
        (x + 0.5) / LOOK_RASTER_EDGE,
        (y + 0.5) / LOOK_RASTER_EDGE,
      );
      pixels.set([...color, 255], (y * LOOK_RASTER_EDGE + x) * 4);
    }
  }
  return lookFromPixels(pixels, aspect)!;
}

function same(
  first: ReturnType<typeof look>,
  second: ReturnType<typeof look>,
  allowCrop = true,
): boolean {
  const score = samePictureScore(first, second, allowCrop);
  // The quick check may only rule out pairs the full one would too.
  if (score > 0)
    expect(
      couldBeSamePicture(coarseLook(first), coarseLook(second), allowCrop),
    ).toBe(true);
  return score > 0;
}

const photo = scene(1);
const original = look(photo, 1.5);

describe("the same picture", () => {
  it("is recognized blurred by a small thumbnail and slightly brighter", () => {
    const steps = 90;
    const thumbnail = look((x, y) => {
      const [r, g, b] = photo(
        (Math.floor(x * steps) + 0.5) / steps,
        (Math.floor(y * steps) + 0.5) / steps,
      );
      return [r + 6, g + 6, b + 6];
    }, 1.49);
    expect(same(original, thumbnail)).toBe(true);
    expect(same(thumbnail, original, false)).toBe(true);
  });

  it("is recognized with a strip added under it, as stock photo sites do", () => {
    const kept = 0.92;
    const marked = look(
      (x, y) => (y > kept ? [0, 0, 0] : photo(x, y / kept)),
      1.5 * kept,
    );
    expect(same(original, marked)).toBe(true);
    expect(same(marked, original)).toBe(true);
    expect(same(original, marked, false)).toBe(false);
  });

  it("is recognized cropped to a square, from the middle or an edge", () => {
    const kept = 1.15 / 1.5;
    for (const start of [0, (1 - kept) / 2, 1 - kept]) {
      const cropped = look((x, y) => photo(start + x * kept, y), 1.15);
      expect(same(original, cropped)).toBe(true);
    }
  });
});

describe("different pictures", () => {
  it("stay apart", () => {
    for (let seed = 2; seed < 30; seed++)
      expect(same(original, look(scene(seed), 1.5))).toBe(false);
  });

  it("stay apart when only a caption differs", () => {
    const captioned = (word: number) =>
      look((x, y) => {
        const inCaption = y > 0.75 && y < 0.9 && x > 0.1 && x < 0.9;
        const stroke = Math.sin((x + word * 7.3) * (60 + word * 25)) > 0;
        return inCaption && stroke ? [255, 255, 255] : photo(x, y);
      }, 1.5);
    expect(same(captioned(1), captioned(2))).toBe(false);
  });

  it("keep a colorized photo apart from the black and white one", () => {
    const gray = look((x, y) => {
      const tone = photo(x, y)[1];
      return [tone, tone, tone];
    }, 1.5);
    const colorized = look((x, y) => {
      const tone = photo(x, y)[1];
      return [tone + 35, tone, tone - 30];
    }, 1.5);
    expect(same(gray, colorized)).toBe(false);
  });

  it("include a much longer picture that starts the same way", () => {
    const tall = look((x, y) => photo(x, Math.min(1, y * 2)), 0.75);
    expect(same(original, tall)).toBe(false);
  });
});

it("does not describe a picture that is nearly one flat color", () => {
  expect(look(() => [250, 250, 250], 1)).toBeUndefined();
  expect(look((x) => [200 + x * 8, 200, 200], 1)).toBeUndefined();
});
