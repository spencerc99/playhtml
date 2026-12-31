// ABOUTME: The side panel: everyone in the crowd, one person up close, what was said, and bugs found.
// ABOUTME: Redraws a few times a second and only touches the page when its content changes.

import type { TimedEvent } from "../src/people/crowd.ts";
import type { Town } from "../src/town/town.ts";
import type { PersonCard, Scene } from "./scene.ts";
import { cursorSvg } from "./stage.ts";

export type Tab = "people" | "talk" | "bugs";

export interface Bug {
  title: string;
  detail: string;
  steps: string;
  picture?: string;
  pictureAlt?: string;
}

export interface PanelState {
  tab: Tab;
  chosen: string | null;
}

export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (character) => `&#${character.charCodeAt(0)};`,
  );
}

export function clock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export class Panel {
  private last = "";

  constructor(
    private body: HTMLElement,
    private town: Town,
    private bugs: Bug[],
  ) {}

  draw(scene: Scene, state: PanelState): void {
    const html =
      state.tab === "bugs"
        ? this.bugsHtml()
        : state.tab === "talk"
          ? this.talkHtml(scene)
          : state.chosen
            ? this.personHtml(
                scene,
                scene.people.find((person) => person.name === state.chosen)!,
              )
            : this.peopleHtml(scene);
    if (html === this.last) return;
    this.last = html;
    this.body.innerHTML = html;
  }

  private title(slug: string): string {
    return this.town.pages[slug].title;
  }

  private peopleHtml(scene: Scene): string {
    const rows = scene.people.map((person) => {
      const spot = scene.spot(person.name);
      return `<li><button data-person="${escapeHtml(person.name)}">${cursorSvg(person.color, 22)}<b>${escapeHtml(person.name)}</b><span>${spot ? escapeHtml(this.title(spot.page)) : "away"}</span></button></li>`;
    });
    return `<ul class="people">${rows.join("")}</ul>`;
  }

  private personHtml(scene: Scene, person: PersonCard): string {
    const spot = scene.spot(person.name);
    const events = scene.events();
    const mine = events.filter((event) => event.who === person.name);
    const following = lastFollow(mine);
    const lines = mine
      .map((event) => this.lineOf(event))
      .filter((line): line is { t: number; html: string } => line !== null)
      .slice(-40)
      .reverse();
    return `
      <button class="back" data-person="">All people</button>
      <div class="who">${cursorSvg(person.color, 30)}<div><h3>${escapeHtml(person.name)}</h3><p>${escapeHtml(person.bio)}</p></div></div>
      <p class="where">${spot ? `On ${escapeHtml(this.title(spot.page))}` : "Away"}${following ? `, following ${this.personLink(following)}` : ""}</p>
      <ol class="log">${lines.map((line) => `<li><time>${clock(line.t)}</time><div>${line.html}</div></li>`).join("")}</ol>`;
  }

  private lineOf(event: TimedEvent): { t: number; html: string } | null {
    const { t } = event;
    switch (event.type) {
      case "arrive":
        return {
          t,
          html: `Went to <b>${escapeHtml(this.title(event.page))}</b>`,
        };
      case "say":
        return { t, html: `Said <q>${escapeHtml(event.text)}</q>` };
      case "wave":
        return {
          t,
          html: `Waved${event.at ? ` at ${this.personLink(event.at)}` : ""}`,
        };
      case "follow":
        return {
          t,
          html: `Started following ${this.personLink(event.target)}`,
        };
      case "unfollow":
        return {
          t,
          html: `Stopped following ${this.personLink(event.target)}`,
        };
      case "decide":
        return event.decision.thought
          ? { t, html: `<i>${escapeHtml(event.decision.thought)}</i>` }
          : null;
      default:
        return null;
    }
  }

  private personLink(name: string): string {
    return `<button class="inline" data-person="${escapeHtml(name)}">${escapeHtml(name)}</button>`;
  }

  private talkHtml(scene: Scene): string {
    const colors = new Map(
      scene.people.map((person) => [person.name, person.color]),
    );
    const said = scene
      .events()
      .filter((event) => event.type === "say")
      .slice(-60)
      .reverse();
    if (said.length === 0)
      return `<p class="empty">Nobody has said anything yet.</p>`;
    return `<ol class="log">${said
      .map((event) =>
        event.type === "say"
          ? `<li><time>${clock(event.t)}</time><div><button class="inline" style="color:${colors.get(event.who) ?? "inherit"}" data-person="${escapeHtml(event.who)}">${escapeHtml(event.who)}</button> on ${escapeHtml(this.title(event.page))}<br />${escapeHtml(event.text)}</div></li>`
          : "",
      )
      .join("")}</ol>`;
  }

  private bugsHtml(): string {
    return this.bugs
      .map(
        (bug) =>
          `<article class="bug"><h3>${escapeHtml(bug.title)}</h3><p>${escapeHtml(bug.detail)}</p>${
            bug.picture
              ? `<a href="${bug.picture}" target="_blank"><img src="${bug.picture}" alt="${escapeHtml(bug.pictureAlt ?? "")}" /></a>`
              : ""
          }<p class="steps">${escapeHtml(bug.steps)}</p></article>`,
      )
      .join("");
  }
}

function lastFollow(events: TimedEvent[]): string | null {
  const last = events.findLast(
    (event) => event.type === "follow" || event.type === "unfollow",
  );
  return last?.type === "follow" ? last.target : null;
}
