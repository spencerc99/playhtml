// ABOUTME: Minds for rehearsing one thing over and over: a chain of people following each other.
// ABOUTME: The first wanders by links; everyone after follows the person before them.

import { READ_ON, type Decision, type Mind, type Situation } from "./mind.ts";

const LEADER_STAYS_SECONDS = 11;

export class Leader implements Mind {
  readonly label = "leader";
  private turn = 0;

  decide(situation: Situation): Decision {
    if (situation.page.secondsHere < LEADER_STAYS_SECONDS) return READ_ON;
    const fresh = situation.links.filter(
      (title) => !situation.visited.includes(title),
    );
    const options = fresh.length > 0 ? fresh : situation.links;
    if (options.length === 0)
      return situation.canGoBack ? { ...READ_ON, do: "back" } : READ_ON;
    return {
      ...READ_ON,
      do: "link",
      target: options[this.turn++ % options.length],
    };
  }
}

export class Follower implements Mind {
  readonly label = "follower";

  constructor(private leader: string) {}

  decide(situation: Situation): Decision {
    if (situation.following) return READ_ON;
    if (situation.people.some((other) => other.name === this.leader)) {
      return { ...READ_ON, do: "follow", target: this.leader };
    }
    const elsewhere = situation.elsewhere.some(
      (other) => other.name === this.leader,
    );
    return elsewhere
      ? { ...READ_ON, do: "visit", target: this.leader }
      : READ_ON;
  }
}
