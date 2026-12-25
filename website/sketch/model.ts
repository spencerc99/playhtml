// ABOUTME: Asks a model for one small word at a time, from a model on this computer or a stand-in the page provides.
// ABOUTME: Holds the prompt, the reply reader and the request queue; every reply is checked in the sandbox before use.

import type { WordSpec } from "./builtinWords";

export interface ModelReply {
  text: string;
  ms: number;
  firstMs?: number;
  tokens?: number;
}

export interface Model {
  /** Shown to the person, so it must say what is really answering. */
  label: string;
  real: boolean;
  ask(
    messages: ChatMessage[],
    opts: {
      signal: AbortSignal;
      onText?: (text: string) => void;
      maxTokens?: number;
    },
  ): Promise<ModelReply>;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * The prompt is the whole trick for small models: they never write a page or touch an API, only one
 * function whose answer is a pose. It stays word for word the same between calls so a local server
 * can reuse it from memory.
 */
export const WORD_PROMPT = `You write one tiny JavaScript arrow function that moves a paper cutout on a table. Reply with exactly three lines of header and then the function. No markdown, no comments, no explanation.

stays: yes or no   (yes = keeps going until stopped, no = plays once)
lasts: seconds one play takes, 0.3 to 4
says: the one or two words a person would use for it

The function is called every frame. It gets one object with:
t (seconds since it started), frame, amount (0 to 1.5, how strongly, 0.5 is normal), count (times it was touched), hour (0-23), people (how many are here), w, h (the cutout's size in pixels), mouse {x, y, distance} and target {x, y, distance} (pixels from the cutout's middle), memory (an empty object you can keep things in), random(n) (always the same 0-1 number for the same n).

It returns an object with any of:
x, y (pixels, y is down), turn (degrees), size, wide, tall (1 is normal), fade (1 is solid, 0 is gone), glow (0 to 3), light (1 is normal), blur (pixels), hue (degrees), tint (a CSS color), say (short text), note (a MIDI number, plays a sound), drop {x, color} (lets a paper dot fall).

Rules: use amount so more is more. Do only what the words ask, nothing extra. Start from rest at t = 0. Keep it under 8 lines.`;

export const WORD_EXAMPLES: [string, string][] = [
  [
    "the ball: bounces like it's made of rubber",
    `stays: no
lasts: 1.8
says: rubber bounce
({ t, amount }) => {
  const up = Math.abs(Math.sin(t * 7)) * Math.exp(-t * 1.8);
  return { y: -240 * amount * up, tall: 1 + 0.3 * up, wide: 1 - 0.15 * up };
}`,
  ],
  [
    "the sign: flickers like a broken neon light",
    `stays: yes
lasts: 2
says: flickers
({ t, amount, random }) => {
  const on = random(Math.floor(t * 14)) > 0.35 * (amount + 0.5);
  return { glow: on ? 1.2 : 0, light: on ? 1.15 : 0.45 };
}`,
  ],
  [
    "the bird: hops toward the lamp",
    `stays: no
lasts: 1.6
says: hops over
({ t, amount, target }) => {
  const p = Math.min(1, t / 1.6);
  return { x: target.x * p * Math.min(1, amount * 1.6), y: target.y * p - Math.abs(Math.sin(p * Math.PI * 4)) * 40 };
}`,
  ],
];

export function wordMessages(
  thing: string,
  phrase: string,
  retry?: { reply: string; why: string },
): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: WORD_PROMPT }];
  for (const [q, a] of WORD_EXAMPLES) {
    messages.push(
      { role: "user", content: q },
      { role: "assistant", content: a },
    );
  }
  messages.push({ role: "user", content: `the ${thing}: ${phrase}` });
  if (retry) {
    messages.push(
      { role: "assistant", content: retry.reply },
      {
        role: "user",
        content: `That didn't work: ${retry.why}. Reply again in the same format.`,
      },
    );
  }
  return messages;
}

export function takesMessages(
  thing: string,
  phrase: string,
  already: string[],
): ChatMessage[] {
  const messages = wordMessages(thing, phrase);
  const last = messages[messages.length - 1];
  last.content += `\n(Do it in a clearly different way from: ${already.join("; ")})`;
  return messages;
}

const CHANGE =
  'Start with one extra line, "line:", the new words for what it does, two to eight words. Then the same format.';

const reply = (w: Pick<WordSpec, "stays" | "lasts" | "source">, says: string) =>
  `stays: ${w.stays ? "yes" : "no"}\nlasts: ${w.lasts}\nsays: ${says}\n${w.source}`;

/** Asks for the same word again with one thing different about it. */
export function changeMessages(
  thing: string,
  phrase: string,
  word: WordSpec | null,
  want: string,
  retry?: { reply: string; why: string },
): ChatMessage[] {
  const messages = wordMessages(thing, phrase, retry);
  const tail = messages.splice(1 + WORD_EXAMPLES.length * 2);
  messages.push(
    { role: "user", content: `Change it: sleepier. ${CHANGE}` },
    {
      role: "assistant",
      content: `line: shuffles sleepily toward the lamp
stays: no
lasts: 3
says: shuffles over
({ t, amount, target }) => {
  const p = Math.min(1, t / 3);
  const drag = p + Math.sin(p * Math.PI * 6) * 0.03;
  return { x: target.x * drag * Math.min(1, amount * 1.6), y: target.y * drag, turn: Math.sin(t * 3) * 6 * (1 - p) };
}`,
    },
    tail[0],
  );
  if (word)
    messages.push({
      role: "assistant",
      content: reply(word, phrase.toLowerCase().slice(0, 40)),
    });
  const ask = `Change it: ${want}. ${CHANGE}`;
  if (word) messages.push({ role: "user", content: ask });
  else tail[0].content += `\n${ask}`;
  messages.push(...tail.slice(1));
  return messages;
}

/** The new words for a phrase. One phrase only, or the sentence would read as two things. */
export function readLine(reply: string, otherwise: string): string {
  const line = /^\W*line:\s*(.+)$/im
    .exec(reply)?.[1]
    .toLowerCase()
    .replace(/["“”`*]/g, "")
    .replace(/[\s.,;!]+$/, "")
    .trim();
  const several = /[,.;]|\b(?:and|then|when|whenever|if|while|every)\b/;
  return line && line.length > 2 && line.length < 70 && !several.test(line)
    ? line
    : otherwise.toLowerCase();
}

/** Reads a reply into a word. Tolerates fences and a missing header, which small models slip into. */
export function readWord(
  reply: string,
  phrase: string,
): WordSpec | { error: string } {
  const text = reply
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/```[a-z]*\n?/gi, "")
    .trim();
  const start = text.search(/(?:\([^()]*\)|\b[a-z_]\w*)[ \t]*=>/i);
  if (start < 0) return { error: "there was no arrow function" };
  let source = text.slice(start).trim().replace(/;\s*$/, "");
  source = cutAtEnd(source);
  if (source.length > 2400) return { error: "it was far too long" };
  const header = text.slice(0, start);
  const lasts = Number(/lasts:\s*([\d.]+)/i.exec(header)?.[1]);
  const says = /says:\s*(.+)/i
    .exec(header)?.[1]
    ?.trim()
    .toLowerCase()
    .slice(0, 40);
  return {
    id: `made-${hash(phrase + source)}`,
    says: [
      phrase.toLowerCase().trim(),
      ...(says && says.length > 3 ? [says] : []),
    ],
    stays: /stays:\s*yes/i.test(header),
    lasts: Number.isFinite(lasts) ? Math.max(0.2, Math.min(6, lasts)) : 1.2,
    source,
    made: "model",
  };
}

/** Keeps the first complete function and drops anything a model says after it. */
function cutAtEnd(source: string): string {
  const arrow = source.indexOf("=>");
  let depth = 0;
  let quote = "";
  let opened = false;
  for (let i = arrow + 2; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("({[".includes(c)) {
      depth++;
      opened = true;
    } else if (")}]".includes(c)) {
      depth--;
      if (depth === 0 && opened) return source.slice(0, i + 1);
    }
  }
  return source;
}

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Any server on this computer that speaks the OpenAI chat format: Ollama, llama-server, LM Studio, mlx_lm. */
export function localModel(url: string, name: string): Model {
  const base = url.replace(/\/+$/, "").replace(/\/v1$/, "");
  return {
    label: `${name || "a model"} on this computer`,
    real: true,
    async ask(messages, { signal, onText, maxTokens = 260 }) {
      const began = performance.now();
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: "POST",
        signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: name,
          messages,
          stream: true,
          temperature: 0.4,
          max_tokens: maxTokens,
          // Thinking first would cost seconds per word. Each server spells "off" its own way.
          think: false,
          reasoning_effort: "none",
          chat_template_kwargs: { enable_thinking: false },
        }),
      });
      if (!res.ok || !res.body) throw new Error(`the model said ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let text = "";
      let firstMs: number | undefined;
      let tokens = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
          let piece = "";
          try {
            piece =
              JSON.parse(line.slice(5))?.choices?.[0]?.delta?.content ?? "";
          } catch {
            continue;
          }
          if (!piece) continue;
          firstMs ??= performance.now() - began;
          tokens++;
          text += piece;
          onText?.(text);
        }
      }
      return { text, ms: performance.now() - began, firstMs, tokens };
    },
  };
}

export async function listLocalModels(url: string): Promise<string[]> {
  const base = url.replace(/\/+$/, "").replace(/\/v1$/, "");
  const res = await fetch(`${base}/v1/models`, {
    signal: AbortSignal.timeout(2500),
  });
  const body = await res.json();
  return (body?.data ?? [])
    .map((m: { id?: unknown }) => String(m?.id ?? ""))
    .filter(Boolean);
}
