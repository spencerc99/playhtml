# crowd

Simulated people browsing Wikipedia with "we were online": reading, clicking
links, chatting, waving and following each other between pages. Each person has
a name, a color, habits, and a memory of who they've met.

A person's decisions come from either a script (instant, repeatable) or any
open model behind an OpenAI-compatible address. Their body is always the same
code: hand movement, scrolling, reading speed.

**A crowd never reaches real people.** It runs against a sync server on this
computer whose rooms live in memory, and its browsers send every address to a
local stand-in for the internet that serves saved Wikipedia pages.

## Setup

```sh
bun run setup                                                   # from the repo root
VITE_WORKER_URL=http://127.0.0.1:18787 bun run build-extension  # from the repo root
cd tools/crowd && bun install
bun run survey                                                  # once, about 3 minutes
```

`survey` visits 16 articles and records where their text, links and pictures
are. Pass `--pages` for your own list. Set `CROWD_CHROMIUM` to use a Chromium
other than Playwright's.

## Join a crowd

```sh
bun run crowd --join Octopus --people 20 --seconds 600
```

Opens a browser with the extension on a page full of people. They see your
cursor, hear what you type, and notice when you wave or follow them.

## Look for bugs

```sh
bun run crowd --people 14 --windows 3 --seed moss --start Squid --watch Squid
```

Three of the people use real browsers. Once a second each browser is compared
with what the crowd is doing: is everyone drawn, in the right place, once? Is
anyone still drawn after leaving? Is the count right? Did each message show up?
Did a follow land on the right page? Differences that last are printed with a
screenshot, and the command exits with 1.

- `--chain`: the browsers follow each other from page to page.
- `--firefox <path>`: a Firefox watches too. Needs `bun run build:firefox` in `extension/`.
- `--database-down`: rooms can't load, to see what people see then.

A scripted crowd without browsers is repeatable: the same seed gives the same
crowd, and a minute of it takes under a second. With browsers, timing varies a
little between runs.

## Let a model decide

```sh
llama-server -m gemma-4-E4B-it-Q4_K_M.gguf -c 8192 -np 4 --port 8080
bun run crowd --model http://127.0.0.1:8080/v1 --people 9 --seconds 240 --thoughts \
  --pages Octopus,Squid,Cuttlefish,Camouflage,Bioluminescence
```

The model is told what a person could know (the paragraph in front of them,
who is nearby, what was said) and answers with a thought and one thing to do.
Answers naming someone or something that isn't there are dropped. Without
browsers the crowd's clock waits for the model, so a slow computer gives the
same crowd as a fast one, only later.

## Film it

```sh
bun run crowd --replay .crowd/runs/tide/journal.json --watch Octopus --film --scale 2
```

Sends a recorded crowd through real rooms again and saves what one browser
sees as `film.mp4`. Needs `ffmpeg`.

## Watch it in a page

```sh
bun viewer/build.ts --settings .crowd/viewer.json --serve
```

All pages side by side, one page up close, and everyone's thoughts and
history. It also runs a live scripted crowd you can join. Double-tap `d` to
hide the controls. `viewer.json` lists what to play:

```json
{ "recordings": [{ "journal": ".crowd/runs/tide/journal.json", "label": "Recording" }], "bugs": [] }
```

`bun run crowd --help` lists every option.
