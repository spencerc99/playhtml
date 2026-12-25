// ABOUTME: The words the sketch table knows without asking a model, each one a small function kept as source text.
// ABOUTME: Source text is what the back of a thing shows and what the sandbox runs, so editing it is always real.

export interface WordSpec {
  id: string;
  /** Ways a person might write it. Longest match wins. */
  says: string[];
  /** Turns on until the next time, instead of playing once. */
  stays: boolean;
  /** Seconds one play takes. */
  lasts: number;
  source: string;
  /** Written by a model or by hand, not shipped with the table. */
  made?: "model" | "hand" | "acted";
}

const word = (
  id: string,
  says: string[],
  stays: boolean,
  lasts: number,
  source: string,
): WordSpec => ({ id, says, stays, lasts, source: source.trim() });

export const BUILTIN_WORDS: WordSpec[] = [
  word(
    "jump",
    ["jumps", "jump", "hops", "hop", "bounces", "bounce", "leaps"],
    false,
    0.7,
    `
({ t, amount }) => {
  const p = Math.min(1, t / 0.6);
  const up = Math.sin(p * Math.PI);
  return { y: -160 * amount * up, tall: 1 + 0.12 * up, wide: 1 - 0.08 * up };
}`,
  ),
  word(
    "shake",
    ["shakes", "shake", "shivers", "shiver", "trembles", "rattles", "vibrates"],
    false,
    0.6,
    `
({ t, amount }) => {
  const fade = Math.max(0, 1 - t / 0.6);
  return { x: Math.sin(t * 60) * 20 * amount * fade };
}`,
  ),
  word(
    "wobble",
    ["wobbles", "wobble", "wiggles", "wiggle", "jiggles", "jiggle"],
    false,
    0.9,
    `
({ t, amount }) => {
  const fade = Math.max(0, 1 - t / 0.9);
  return { turn: Math.sin(t * 22) * 28 * amount * fade };
}`,
  ),
  word(
    "spin",
    ["spins", "spin", "twirls", "twirl", "rotates", "rotate", "turns around"],
    false,
    0.8,
    `
({ t, amount, always }) => {
  if (always) return { turn: t * 180 * amount };
  const p = Math.min(1, t / 0.8);
  const ease = 1 - (1 - p) ** 3;
  return { turn: 720 * amount * ease };
}`,
  ),
  word(
    "grow",
    [
      "grows",
      "grow",
      "gets bigger",
      "gets big",
      "swells",
      "inflates",
      "puffs up",
    ],
    true,
    0.6,
    `
({ amount }) => ({ size: 1 + 1.2 * amount })`,
  ),
  word(
    "shrink",
    ["shrinks", "shrink", "gets smaller", "gets small", "deflates"],
    true,
    0.6,
    `
({ amount }) => ({ size: 1 / (1 + 1.6 * amount) })`,
  ),
  word(
    "squash",
    ["squashes", "squash", "squishes", "squish", "flattens", "is squeezed"],
    false,
    0.6,
    `
({ t, amount }) => {
  const p = Math.exp(-t * 6) * Math.cos(t * 24);
  return { tall: 1 - 0.8 * amount * p, wide: 1 + 0.6 * amount * p };
}`,
  ),
  word(
    "breathe",
    ["breathes", "breathe", "pulses", "pulse", "beats", "throbs"],
    true,
    1.6,
    `
({ t, amount }) => ({ size: 1 + 0.3 * amount * Math.sin(t * 2.4) })`,
  ),
  word(
    "float",
    ["floats", "float", "bobs", "bob", "hovers in the air", "drifts", "drift"],
    true,
    1.6,
    `
({ t, amount }) => ({
  y: Math.sin(t * 1.6) * 40 * amount,
  x: Math.sin(t * 0.9) * 16 * amount,
})`,
  ),
  word(
    "sway",
    ["sways", "sway", "swings", "swing", "rocks", "dangles"],
    true,
    1.6,
    `
({ t, amount }) => ({ turn: Math.sin(t * 2) * 30 * amount })`,
  ),
  word(
    "fall",
    ["falls over", "falls down", "falls", "fall", "tips over", "topples"],
    true,
    0.6,
    `
({ amount, h }) => ({ turn: 180 * amount, y: h * 0.25 })`,
  ),
  word(
    "fly",
    ["flies away", "flies off", "flies", "takes off", "leaves"],
    true,
    1.2,
    `
({ t, amount }) => ({ y: -900 * amount * t * t, x: 220 * amount * t, turn: 20 * t })`,
  ),
  word(
    "glow",
    [
      "lights up",
      "light up",
      "glows",
      "glow",
      "turns on",
      "shines",
      "gets brighter",
    ],
    true,
    0.4,
    `
({ amount }) => ({ glow: amount * 1.4, light: 1 + 0.3 * amount })`,
  ),
  word(
    "dim",
    ["dims", "dim", "goes dark", "gets darker", "darkens", "turns off"],
    true,
    0.4,
    `
({ amount }) => ({ light: 1 - 0.85 * Math.min(1, amount * 1.4) })`,
  ),
  word(
    "fade",
    [
      "fades away",
      "fades",
      "fade",
      "disappears",
      "vanishes",
      "hides",
      "hide",
      "becomes invisible",
    ],
    true,
    0.6,
    `
({ amount }) => ({ fade: 1 - Math.min(1, amount * 1.9) })`,
  ),
  word(
    "blur",
    ["blurs", "blur", "gets blurry", "goes out of focus"],
    true,
    0.4,
    `
({ amount }) => ({ blur: 16 * amount })`,
  ),
  word(
    "tint",
    ["blushes", "blush", "changes color", "changes colour", "turns"],
    true,
    0.4,
    `
({ color }) => ({ tint: color || "#e2574c" })`,
  ),
  word(
    "rainbow",
    ["goes rainbow", "rainbows", "cycles colors", "changes colors"],
    true,
    2,
    `
({ t, amount }) => ({ hue: (t * 240 * amount) % 360 })`,
  ),
  word(
    "say",
    ["says", "say", "whispers", "shouts", "asks"],
    true,
    1.6,
    `
({ text }) => ({ say: text || "hello" })`,
  ),
  word(
    "count",
    ["counts", "count", "keeps count", "keeps score", "shows how many"],
    true,
    1,
    `
({ count }) => ({ say: String(count) })`,
  ),
  word(
    "chime",
    [
      "chimes",
      "chime",
      "rings",
      "ring",
      "sings",
      "makes a sound",
      "plays a note",
      "beeps",
    ],
    false,
    0.5,
    `
({ count, amount }) => {
  const scale = [0, 2, 4, 7, 9, 12];
  return { note: 60 + scale[count % 6] + Math.round(12 * (amount - 0.5)), turn: 4 };
}`,
  ),
  word(
    "follow",
    [
      "follows the mouse",
      "follows me",
      "follows the cursor",
      "follows",
      "follow",
      "comes closer",
    ],
    true,
    1,
    `
({ mouse, amount, memory }) => {
  memory.x = (memory.x || 0) + (mouse.x - (memory.x || 0)) * 0.12 * amount;
  memory.y = (memory.y || 0) + (mouse.y - (memory.y || 0)) * 0.12 * amount;
  return { x: memory.x, y: memory.y };
}`,
  ),
  word(
    "flee",
    [
      "runs away",
      "run away",
      "is shy",
      "gets shy",
      "avoids me",
      "backs away",
      "flees",
      "hides from me",
    ],
    true,
    1,
    `
({ mouse, amount, memory }) => {
  const close = Math.max(0, 1 - mouse.distance / 260);
  const push = (close * 260 * amount) / (mouse.distance || 1);
  memory.x = (memory.x || 0) + (-mouse.x * push - (memory.x || 0)) * 0.15;
  memory.y = (memory.y || 0) + (-mouse.y * push - (memory.y || 0)) * 0.15;
  return { x: memory.x, y: memory.y };
}`,
  ),
  word(
    "look",
    [
      "looks at me",
      "looks at the mouse",
      "watches me",
      "watches",
      "stares",
      "looks at",
    ],
    true,
    1,
    `
({ mouse, amount }) => ({
  turn: Math.max(-1, Math.min(1, mouse.x / 300)) * 50 * amount,
  x: Math.max(-1, Math.min(1, mouse.x / 300)) * 16 * amount,
})`,
  ),
  word(
    "rain",
    ["rains", "drips", "sprinkles", "throws confetti", "sheds", "sparkles"],
    false,
    1.2,
    `
({ frame, amount, random, w }) => {
  if (frame % Math.max(1, Math.round(5 / (amount + 0.1)))) return {};
  return { drop: { x: (random(frame) - 0.5) * w, color: ["#274b9e", "#e8a63a", "#c0373c", "#7a9574"][frame % 4] } };
}`,
  ),
  word(
    "flip",
    ["flips over", "flips", "flip", "does a flip", "somersaults"],
    false,
    0.8,
    `
({ t, amount }) => {
  const p = Math.min(1, t / 0.75);
  return { turn: 360 * p, y: -120 * amount * Math.sin(p * Math.PI) };
}`,
  ),
];
