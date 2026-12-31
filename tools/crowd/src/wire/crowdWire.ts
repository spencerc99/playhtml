// ABOUTME: Puts a crowd into real sync rooms, where browsers with the extension see them as people.
// ABOUTME: Also carries the other way: visitors' cursors, words and waves reach the crowd.

import { getYjsDoc, syncedStore } from "@syncedstore/core";
import YProvider from "y-partyserver/provider";
import type { PlayerIdentity } from "@playhtml/common";
import { RealtimePresenceTransport } from "../../../../packages/playhtml/src/presence-transport.ts";
import type { Crowd, Person, TimedEvent } from "../people/crowd.ts";
import { pageUrl, type PageLink, type Town } from "../town/town.ts";
import { PresenceLine } from "./presenceLine.ts";
import { assertLocal, lobbyRoom, pageRoom } from "./rooms.ts";

const CURSOR_INTERVAL_MS = 50;
const LISTEN_INTERVAL_MS = 200;
const LOBBY_REFRESH_MS = 60_000;
const NAVIGATING_MS = 200;
const HIGHLIGHT_MS = 9_000;
const MAX_GLOW_COLORS = 8;

interface Lines {
  page: PresenceLine | null;
  pageSlug: string | null;
  lobby: PresenceLine;
  sentX: number;
  sentY: number;
  sentAt: number;
}

interface Glows {
  provider: YProvider;
  store: { play: Record<string, any> };
}

export function identityOf(
  person: Pick<Person, "id" | "persona">,
): PlayerIdentity {
  return {
    publicKey: person.id,
    name: person.persona.name,
    playerStyle: { colorPalette: [person.persona.color] },
  };
}

export class CrowdWire {
  private readonly lines = new Map<Person, Lines>();
  private readonly watchers = new Map<string, RealtimePresenceTransport>();
  private readonly glows = new Map<string, Glows>();
  private readonly heardMessages = new Set<string>();
  private readonly seenFollowers = new Map<string, string>();
  private readonly timers: Array<ReturnType<typeof setInterval>> = [];
  private readonly wikiHost: string;
  private messageCount = 0;

  constructor(
    private crowd: Crowd,
    private town: Town,
    private syncHost: string,
  ) {
    assertLocal(syncHost);
    this.wikiHost = new URL(town.origin).host;
    for (const slug of Object.keys(town.pages)) {
      this.watchers.set(
        slug,
        new RealtimePresenceTransport({
          host: syncHost,
          room: pageRoom(this.wikiHost, slug),
        }),
      );
    }
    crowd.onLinkClick = (person, link) => this.leaveGlow(person, link);
    this.timers.push(setInterval(() => this.listen(), LISTEN_INTERVAL_MS));
    this.timers.push(setInterval(() => this.refreshLobby(), LOBBY_REFRESH_MS));
  }

  /** Call after every crowd tick. */
  publish(): void {
    const now = Date.now();
    for (const person of this.crowd.people) {
      if (person.browserDriven) continue;
      const lines = this.linesOf(person);
      if (!lines.page || lines.pageSlug !== person.page) continue;
      const { x, pageY } = person.body;
      const moved =
        Math.abs(x - lines.sentX) + Math.abs(pageY - lines.sentY) >= 1;
      if (!moved || now - lines.sentAt < CURSOR_INTERVAL_MS) continue;
      lines.page.point(x, pageY);
      lines.sentX = x;
      lines.sentY = pageY;
      lines.sentAt = now;
    }
  }

  /** Call for every crowd event. */
  tell(event: TimedEvent): void {
    const person = this.crowd.personNamed(event.who);
    if (!person || person.browserDriven) return;
    const lines = this.linesOf(person);
    switch (event.type) {
      case "arrive":
        lines.page?.close();
        lines.page = new PresenceLine(
          this.syncHost,
          pageRoom(this.wikiHost, event.page),
          `${person.id}-${++this.messageCount}`,
          identityOf(person),
          `/wiki/${event.page}`,
        );
        lines.pageSlug = event.page;
        lines.sentAt = 0;
        lines.page.say("focused", true);
        lines.page.say(
          "following",
          person.following ? this.pidOf(person.following) : null,
        );
        this.shareWhereabouts(person, lines);
        return;
      case "depart": {
        const { page } = lines;
        lines.page = null;
        lines.pageSlug = null;
        if (event.to) {
          page?.say("navigatingTo", {
            url: pageUrl(this.town, event.to),
            title: this.town.pages[event.to].title,
          });
        }
        setTimeout(() => page?.close(), event.to ? NAVIGATING_MS : 0);
        lines.lobby.say("page", null);
        if (event.to === null) lines.lobby.say("online", null);
        return;
      }
      case "say":
        lines.page?.say("chat", {
          id: `${person.id}-${++this.messageCount}`,
          text: event.text,
          ts: Date.now(),
          name: event.who,
        });
        return;
      case "wave":
        lines.page?.say("emotes", {
          id: `${person.id}-${++this.messageCount}`,
          emoteId: event.gesture,
          ts: Date.now(),
        });
        return;
      case "follow":
        lines.page?.say("following", this.pidOf(event.target));
        return;
      case "unfollow":
        lines.page?.say("following", null);
        return;
      case "select": {
        const block = this.town.pages[event.page].blocks[event.block];
        if (!block.textPath) return;
        const { path, length } = block.textPath;
        const start = Math.floor(Math.random() * length * 0.3);
        const { page } = lines;
        page?.say("selection", {
          start: { path, offset: start },
          end: {
            path,
            offset: Math.min(
              length,
              start + 20 + Math.floor(Math.random() * 90),
            ),
          },
        });
        setTimeout(() => page?.say("selection", null), HIGHLIGHT_MS);
      }
    }
  }

  close(): void {
    for (const timer of this.timers) clearInterval(timer);
    for (const lines of this.lines.values()) {
      lines.page?.close();
      lines.lobby.close();
    }
    for (const watcher of this.watchers.values()) watcher.destroy();
    for (const { provider } of this.glows.values()) provider.destroy();
  }

  private pidOf(name: string): string {
    const person = this.crowd.personNamed(name);
    if (person) return this.browserPids.get(person) ?? person.id;
    return name;
  }

  /** The extension makes its own identity, so browser-driven people are known by that one. */
  readonly browserPids = new Map<Person, string>();
  /** Browsers that only watch; the crowd takes no notice of them. */
  readonly watcherPids = new Set<string>();
  /** Watchers on their way whose ids can't be known until they arrive. */
  watchersExpected = 0;

  private personWithPid(pid: string): Person | undefined {
    return this.crowd.people.find(
      (person) => (this.browserPids.get(person) ?? person.id) === pid,
    );
  }

  private linesOf(person: Person): Lines {
    let lines = this.lines.get(person);
    if (!lines) {
      lines = {
        page: null,
        pageSlug: null,
        lobby: new PresenceLine(
          this.syncHost,
          lobbyRoom(this.wikiHost),
          person.id,
          identityOf(person),
          undefined,
        ),
        sentX: 0,
        sentY: 0,
        sentAt: 0,
      };
      this.lines.set(person, lines);
    }
    return lines;
  }

  private shareWhereabouts(person: Person, lines: Lines): void {
    if (person.page === null) return;
    lines.lobby.say("online", true);
    lines.lobby.say("page", {
      url: pageUrl(this.town, person.page),
      title: this.town.pages[person.page].title,
      color: person.persona.color,
      pid: person.id,
      visible: true,
      lastSeenAt: Date.now(),
    });
  }

  private refreshLobby(): void {
    for (const [person, lines] of this.lines)
      this.shareWhereabouts(person, lines);
  }

  // --- Visitors -------------------------------------------------------------

  private listen(): void {
    const present = new Set<string>();
    for (const [slug, watcher] of this.watchers) {
      for (const channels of watcher.peers.getPeers().values()) {
        const identity = channels.identity as PlayerIdentity | undefined;
        if (
          !identity ||
          identity.publicKey.startsWith("crowd-") ||
          this.watcherPids.has(identity.publicKey)
        )
          continue;
        const known = this.personWithPid(identity.publicKey);
        if (
          !known &&
          this.watchersExpected > 0 &&
          !this.crowd.outsiders.has(identity.publicKey)
        ) {
          this.watchersExpected -= 1;
          this.watcherPids.add(identity.publicKey);
          continue;
        }
        const read = (channel: string) =>
          (channels[`presence:${channel}`] as { value?: any } | undefined)
            ?.value;
        const chat = read("chat");
        const name =
          known?.persona.name ?? chat?.name ?? identity.name ?? "someone new";
        if (!known) {
          const cursor = (
            channels.cursor as { cursor?: { x: number; y: number } } | undefined
          )?.cursor;
          this.crowd.outsiders.set(identity.publicKey, {
            name,
            page: slug,
            x: cursor?.x ?? -9_999,
            y: cursor?.y ?? -9_999,
          });
          present.add(identity.publicKey);
          if (chat && this.isNew(chat.id))
            this.crowd.hear(slug, name, String(chat.text));
        }
        const wave = read("emotes");
        if (!known && wave && this.isNew(wave.id))
          this.passOnWave(slug, name, identity.publicKey);
        const following = read("following") ?? null;
        if (
          following !== (this.seenFollowers.get(identity.publicKey) ?? null)
        ) {
          if (following) this.seenFollowers.set(identity.publicKey, following);
          else this.seenFollowers.delete(identity.publicKey);
          const target = following ? this.personWithPid(following) : undefined;
          if (target && !known)
            this.crowd.feelFollowed(target.persona.name, name);
        }
      }
    }
    for (const pid of this.crowd.outsiders.keys()) {
      if (!present.has(pid)) this.crowd.outsiders.delete(pid);
    }
  }

  private isNew(id: string): boolean {
    if (this.heardMessages.has(id)) return false;
    this.heardMessages.add(id);
    return true;
  }

  /** Waves aren't addressed to anyone, so the nearest person feels it. */
  private passOnWave(slug: string, name: string, pid: string): void {
    const from = this.crowd.outsiders.get(pid);
    if (!from) return;
    const [nearest] = this.crowd
      .peopleOn(slug)
      .map((person) => ({
        person,
        distance: Math.hypot(
          person.body.x - from.x,
          person.body.pageY - from.y,
        ),
      }))
      .sort((a, b) => a.distance - b.distance);
    if (nearest && nearest.distance < 500)
      this.crowd.feelWave(nearest.person.persona.name, name);
  }

  // --- Worn paths -------------------------------------------------------------

  /** Counts a click the way the extension does, so links people take begin to glow. */
  private leaveGlow(person: Person, link: PageLink): void {
    if (person.browserDriven || person.page === null) return;
    const slug = person.page;
    let glows = this.glows.get(slug);
    if (!glows) {
      const store = syncedStore<{ play: Record<string, any> }>({ play: {} });
      const provider = new YProvider(
        this.syncHost,
        pageRoom(this.wikiHost, slug),
        getYjsDoc(store),
        {
          disableBc: true,
        },
      );
      glows = { provider, store: store as Glows["store"] };
      this.glows.set(slug, glows);
    }
    const { provider, store } = glows;
    const count = () => {
      const channel = `link-glows:/wiki/${slug}`;
      store.play.__page__ ??= {};
      store.play.__page__[channel] ??= { links: {}, totalClicks: 0 };
      const data = store.play.__page__[channel];
      const path = `/wiki/${link.to}`;
      data.links[path] ??= { count: 0, recentColors: [] };
      const entry = data.links[path];
      entry.count += 1;
      if (!entry.recentColors.includes(person.persona.color)) {
        entry.recentColors.push(person.persona.color);
        if (entry.recentColors.length > MAX_GLOW_COLORS)
          entry.recentColors.splice(0, 1);
      }
      data.totalClicks += 1;
    };
    if (provider.synced) count();
    else provider.once("sync", count);
  }
}
