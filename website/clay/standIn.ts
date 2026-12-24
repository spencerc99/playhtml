// ABOUTME: Lets a published review page answer unknown words with Claude, since that page can't reach a local model.
// ABOUTME: Always labelled as a stand-in; it gets exactly the same prompt a local model gets.

import type { Model } from "./model";

type Sample = (
  input: { role: "user" | "assistant"; content: string }[],
  opts: {
    onText?: (e: { text: string }) => void;
    signal?: AbortSignal;
    modelTier?: string;
    cache?: boolean;
  },
) => Promise<{ text: string }>;

export async function standInModel(): Promise<Model | null> {
  const host = (
    window as { claude?: { use?: (name: string) => Promise<unknown> } }
  ).claude;
  if (!host?.use) return null;
  const sample = (await host.use("sample")) as Sample | null;
  if (!sample) return null;
  return {
    label: "Claude, standing in for a local model",
    real: false,
    async ask(messages, { signal, onText }) {
      const began = performance.now();
      const [system, ...rest] = messages;
      const input = rest.map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));
      input[0] = {
        ...input[0],
        content: `${system.content}\n\n${input[0].content}`,
      };
      const { text } = await sample(input, {
        signal,
        modelTier: "default",
        cache: false,
        onText: (e) => onText?.(e.text),
      });
      return { text, ms: performance.now() - began };
    },
  };
}
