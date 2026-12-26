// ABOUTME: A mind driven by any model behind an OpenAI-compatible address, such as llama-server.
// ABOUTME: Only small, checked choices come back, so a model can never do more than a person could.

import {
  READ_ON,
  type Decision,
  type Deed,
  type Mind,
  type Situation,
} from "../people/mind.ts";

export interface ModelStats {
  asked: number;
  answered: number;
  /** Answers that named someone or something that wasn't there. */
  confused: number;
  failed: number;
  /** Moments a person just kept reading because the model was busy. */
  skipped: number;
  totalMs: number;
}

export interface ModelOptions {
  /** Such as http://127.0.0.1:8080/v1. */
  baseUrl: string;
  model?: string;
  apiKey?: string;
  /** How many people can be thinking at once. Match the server's slots. */
  concurrency?: number;
  /** Past this many waiting, people with nothing going on just read on. */
  patience?: number;
  temperature?: number;
  timeoutMs?: number;
}

const BESIDE_PX = 400;
const SETTLED_SECONDS = 12;

const DEEDS: Deed[] = [
  "read",
  "link",
  "back",
  "search",
  "visit",
  "say",
  "near",
  "follow",
  "stop",
  "wave",
  "leave",
];

const SYSTEM = `You play one person browsing Wikipedia late in the day. A browser extension shows you the cursors of other people reading the same page, and lets you type short messages they can see. You are not an assistant and nobody needs help. Be exactly the person described: their mood, their habits, their way of typing.

You read, you follow links that catch your eye, and you are quietly aware that other people are here. When someone is beside you, or says something, you usually answer, drift over, or go where they go. If someone is right beside you and nothing has been said yet, say something small. Messages are lowercase and tiny, often half a thought, about something specific on the page or what someone just said: a question, a joke, a small confession. Never greet the same person twice. Never repeat something already said. Don't go back to a page you just left.

Choose ONE thing to do next and answer in JSON:
"thought": what goes through your head, under 12 words
"do": one of
  read - keep reading here
  link - click a link; target is its title from Links
  back - go back a page
  search - look up another page; target is a title from Other pages
  visit - jump to the page someone else is on; target is their name from Elsewhere
  say - type a message; put it in say, under 12 words
  near - drift your cursor over to someone; target is their name
  follow - go wherever someone goes; target is their name
  stop - stop following
  wave - wave at someone; target is their name
  leave - close the tab
"target": a title or name copied exactly, or ""
"say": the message, or ""`;

const SCHEMA = {
  type: "object",
  properties: {
    thought: { type: "string", maxLength: 70 },
    do: { enum: DEEDS },
    target: { type: "string", maxLength: 48 },
    say: { type: "string", maxLength: 80 },
  },
  required: ["thought", "do", "target", "say"],
};

const CUES: Record<Situation["cue"], string> = {
  arrived: "You just got here.",
  "finished a paragraph": "You finished a paragraph.",
  "someone spoke": "Someone just said something.",
  "someone came close": "Someone's cursor just came right up to yours.",
  "someone waved at me": "Someone just waved at you.",
  "someone started following me": "Someone just started following you.",
};

function distanceWord(pixels: number): string {
  if (pixels < 130) return "right beside you";
  if (pixels < BESIDE_PX) return "nearby";
  return "further down the page";
}

function closenessWord(closeness: number): string {
  if (closeness > 0.5) return ", a friend by now";
  if (closeness > 0.18) return ", you've spent time together";
  return "";
}

function clip(text: string, length: number): string {
  if (text.length <= length) return text;
  return `${text.slice(0, text.lastIndexOf(" ", length))}...`;
}

/** The moment, written out the way a person would take it in. */
export function describe(situation: Situation): string {
  const { persona, page, people, chat, following, memory } = situation;
  const present = people
    .slice(0, 5)
    .map(
      (other) =>
        `${other.name} (${distanceWord(other.distance)}, ${other.followsMe ? "following you" : other.doing}${closenessWord(other.closeness)})`,
    );
  if (people.length > 5) present.push(`and ${people.length - 5} more`);
  return [
    `You are ${persona.name}, ${persona.bio}`,
    "",
    `Page: ${page.title}. You've been here ${page.secondsHere} seconds.`,
    `In front of you: "${clip(situation.reading, 300)}"`,
    situation.visited.length
      ? `Already read: ${situation.visited.join(", ")}`
      : "",
    `Links: ${situation.links.slice(0, 7).join(", ") || "none nearby"}`,
    `Other pages: ${situation.searchable.slice(0, 18).join(", ")}`,
    situation.canGoBack ? `Back goes to: ${situation.canGoBack}` : "",
    `People here: ${present.join(", ") || "nobody"}`,
    situation.elsewhere.length
      ? `Elsewhere: ${situation.elsewhere
          .slice(0, 6)
          .map((other) => `${other.name} on ${other.page}`)
          .join(", ")}`
      : "",
    following ? `You are following ${following}.` : "",
    chat.length
      ? `Messages:\n${chat
          .slice(-5)
          .map(
            (line) =>
              `  ${line.name === persona.name ? "you" : line.name}: ${line.text}`,
          )
          .join("\n")}`
      : "Messages: none",
    memory.length ? `Lately: ${memory.slice(-5).join("; ")}` : "",
    "",
    `${CUES[situation.cue]} What do you do?`,
  ]
    .filter((line, index, lines) => line !== "" || lines[index - 1] !== "")
    .join("\n");
}

/**
 * Turns whatever a model wrote into something this person could actually do,
 * or null when it named someone or somewhere that isn't there.
 */
export function readDecision(
  raw: string,
  situation: Situation,
): Decision | null {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
  } catch {
    return null;
  }
  const text = (field: unknown) =>
    typeof field === "string" ? field.replace(/\s+/g, " ").trim() : "";
  const deed = text(value.do) as Deed;
  if (!DEEDS.includes(deed)) return null;
  const decision: Decision = {
    thought: text(value.thought).slice(0, 120),
    do: deed,
    target: text(value.target),
    say: text(value.say)
      .replace(/^["']|["']$/g, "")
      .slice(0, 120),
  };
  const match = (options: string[]) =>
    options.find(
      (option) => option.toLowerCase() === decision.target.toLowerCase(),
    ) ??
    options.find((option) =>
      decision.target.toLowerCase().startsWith(`${option.toLowerCase()} `),
    );

  switch (deed) {
    case "link":
    case "search": {
      const link = match(situation.links);
      const page = link ?? match(situation.searchable);
      return page
        ? { ...decision, do: link ? "link" : "search", target: page }
        : null;
    }
    case "visit": {
      const host = match(situation.elsewhere.map((other) => other.name));
      return host ? { ...decision, target: host } : null;
    }
    case "near":
    case "follow":
    case "wave": {
      const person = match(situation.people.map((other) => other.name));
      return person ? { ...decision, target: person } : null;
    }
    case "say":
      return decision.say && situation.people.length > 0 ? decision : null;
    case "back":
      return situation.canGoBack ? decision : null;
    case "stop":
      return situation.following ? decision : null;
    default:
      return decision;
  }
}

export class ModelMind implements Mind {
  readonly label: string;
  readonly stats: ModelStats = {
    asked: 0,
    answered: 0,
    confused: 0,
    failed: 0,
    skipped: 0,
    totalMs: 0,
  };
  private active = 0;
  private waiting: Array<() => void> = [];

  constructor(private options: ModelOptions) {
    this.label = options.model ?? "model";
  }

  decide(situation: Situation): Decision | Promise<Decision> {
    // Nobody decides anything in the first second of an empty page; they start reading.
    if (
      situation.cue === "arrived" &&
      !situation.people.some((other) => other.distance < BESIDE_PX)
    )
      return READ_ON;
    const quiet = situation.cue === "finished a paragraph";
    // A page holds people for a little while before they look up from it.
    if (
      quiet &&
      (situation.page.secondsHere < SETTLED_SECONDS ||
        situation.page.paragraphsRead % 2 === 1)
    )
      return READ_ON;
    if (quiet && this.waiting.length >= (this.options.patience ?? 8)) {
      this.stats.skipped += 1;
      return READ_ON;
    }
    return this.ask(situation);
  }

  private async ask(situation: Situation): Promise<Decision> {
    if (this.active >= (this.options.concurrency ?? 4)) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active += 1;
    this.stats.asked += 1;
    const startedAt = performance.now();
    try {
      const decision = readDecision(await this.complete(situation), situation);
      if (!decision) this.stats.confused += 1;
      else this.stats.answered += 1;
      return decision ?? READ_ON;
    } catch (error) {
      this.stats.failed += 1;
      if (this.stats.failed === 1)
        console.warn("[crowd] the model did not answer:", error);
      return READ_ON;
    } finally {
      this.stats.totalMs += performance.now() - startedAt;
      this.active -= 1;
      this.waiting.shift()?.();
    }
  }

  private async complete(situation: Situation): Promise<string> {
    const {
      baseUrl,
      model,
      apiKey,
      temperature = 0.9,
      timeoutMs = 120_000,
    } = this.options;
    const response = await fetch(
      `${baseUrl.replace(/\/+$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          ...(model ? { model } : {}),
          messages: [
            { role: "system", content: SYSTEM },
            { role: "user", content: describe(situation) },
          ],
          temperature,
          max_tokens: 100,
          cache_prompt: true,
          chat_template_kwargs: { enable_thinking: false },
          response_format: {
            type: "json_schema",
            json_schema: { name: "decision", schema: SCHEMA },
          },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!response.ok)
      throw new Error(`${response.status} ${await response.text()}`);
    const body = (await response.json()) as {
      choices: Array<{ message: { content: string } }>;
    };
    return body.choices[0].message.content;
  }
}
