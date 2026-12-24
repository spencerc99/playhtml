// ABOUTME: Moves a simulated person's hand and page: reaching, resting, reading along, scrolling.
// ABOUTME: Positions are in the window; the page position follows from how far it is scrolled.

import type { Habit } from "./personas.ts";
import type { SeededRandom } from "./random.ts";

interface Reach {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  /** Sideways bow of the path, in pixels at its middle. */
  bow: number;
  startedAt: number;
  duration: number;
}

export interface BodyOptions {
  random: SeededRandom;
  tempo: number;
  habit: Habit;
  windowWidth: number;
  windowHeight: number;
}

const WHEEL_NOTCH_PX = 100;
const WHEEL_NOTCH_MS = 130;
const EDGE_PX = 12;

/** Position along a natural reach: slow start, quick middle, slow landing. */
export function minimumJerk(progress: number): number {
  const t = Math.min(1, Math.max(0, progress));
  return t * t * t * (10 - 15 * t + 6 * t * t);
}

/** Fitts's law: far or small targets take longer to reach. */
export function reachDuration(
  distance: number,
  targetSize: number,
  tempo: number,
): number {
  const difficulty = Math.log2(distance / Math.max(8, targetSize) + 1);
  return (180 + 150 * difficulty) / tempo;
}

export class Body {
  x: number;
  y: number;
  scrollY = 0;
  private reaches: Reach[] = [];
  private scrollFrom = 0;
  private scrollTarget = 0;
  private scrollStartedAt = 0;
  private scrollDuration = 0;

  constructor(private options: BodyOptions) {
    this.x = options.random.float(200, options.windowWidth - 200);
    this.y = options.random.float(150, options.windowHeight - 150);
  }

  get pageY(): number {
    return this.y + this.scrollY;
  }

  get isMoving(): boolean {
    return this.reaches.length > 0;
  }

  get isScrolling(): boolean {
    return this.scrollY !== this.scrollTarget;
  }

  get isBusy(): boolean {
    return this.isMoving || this.isScrolling;
  }

  /** Opens at the top of a page, or wherever the person was scrolled to. */
  land(scrollY = 0): void {
    this.reaches = [];
    this.scrollY = scrollY;
    this.scrollTarget = scrollY;
  }

  /** Sets the cursor down at a point on the page, with no reach to get there. */
  put(x: number, pageY: number): void {
    this.reaches = [];
    this.x = x;
    this.y = pageY;
    this.scrolledTo(0);
  }

  /** Accepts where a real page is scrolled to. */
  scrolledTo(scrollY: number): void {
    this.scrollY = scrollY;
    this.scrollTarget = scrollY;
  }

  /** Reaches for a point in the window, sometimes overshooting and correcting. */
  reach(now: number, x: number, y: number, targetSize = 40): number {
    const { random, tempo } = this.options;
    const toX = this.clampX(x);
    const toY = this.clampY(y);
    const fromX = this.x;
    const fromY = this.y;
    const distance = Math.hypot(toX - fromX, toY - fromY);
    this.reaches = [];
    if (distance < 2) return 0;

    const duration =
      reachDuration(distance, targetSize, tempo) * random.float(0.85, 1.25);
    const bow = distance * random.float(-0.09, 0.09);
    const overshoots = distance > 260 && random.bool(0.35);
    if (!overshoots) {
      this.reaches.push({
        fromX,
        fromY,
        toX,
        toY,
        bow,
        startedAt: now,
        duration,
      });
      return duration;
    }
    const past = random.float(0.03, 0.08);
    const midX = this.clampX(toX + (toX - fromX) * past + random.float(-8, 8));
    const midY = this.clampY(toY + (toY - fromY) * past + random.float(-8, 8));
    const correction = random.float(140, 260) / tempo;
    this.reaches.push(
      { fromX, fromY, toX: midX, toY: midY, bow, startedAt: now, duration },
      {
        fromX: midX,
        fromY: midY,
        toX,
        toY,
        bow: 0,
        startedAt: now + duration + random.float(30, 90),
        duration: correction,
      },
    );
    return this.reaches[1].startedAt + correction - now;
  }

  /** Slides steadily across a line of text, the way some people read with the pointer. */
  trace(
    now: number,
    fromX: number,
    toX: number,
    y: number,
    duration: number,
  ): number {
    const settle = this.reach(now, fromX, y);
    const startedAt = now + settle;
    this.reaches.push({
      fromX: this.clampX(fromX),
      fromY: this.clampY(y),
      toX: this.clampX(toX),
      toY: this.clampY(y + this.options.random.float(-5, 5)),
      bow: this.options.random.float(-4, 4),
      startedAt,
      duration,
    });
    return settle + duration;
  }

  /** A few small loops in place. */
  fidget(now: number): number {
    const { random, tempo } = this.options;
    const centerX = this.x;
    const centerY = this.y;
    const radius = random.float(10, 38);
    const direction = random.bool(0.5) ? 1 : -1;
    const turns = random.int(1, 3);
    const steps = turns * 6;
    let at = now;
    let fromX = this.x;
    let fromY = this.y;
    this.reaches = [];
    for (let step = 1; step <= steps; step++) {
      const angle = (direction * step * Math.PI * 2) / 6;
      const toX = this.clampX(centerX + Math.sin(angle) * radius);
      const toY = this.clampY(centerY + (1 - Math.cos(angle)) * radius * 0.7);
      const duration = random.float(70, 120) / tempo;
      this.reaches.push({
        fromX,
        fromY,
        toX,
        toY,
        bow: 0,
        startedAt: at,
        duration,
      });
      at += duration;
      fromX = toX;
      fromY = toY;
    }
    return at - now;
  }

  /** Rolls the wheel until the page is scrolled to `scrollY`. */
  scrollTo(now: number, scrollY: number): number {
    const target = Math.max(0, Math.round(scrollY));
    const distance = Math.abs(target - this.scrollY);
    if (distance < 2) return 0;
    this.scrollFrom = this.scrollY;
    this.scrollTarget = target;
    this.scrollStartedAt = now;
    // Long jumps flick: each extra notch costs less than the one before.
    const notches = distance / WHEEL_NOTCH_PX;
    this.scrollDuration =
      (WHEEL_NOTCH_MS * Math.pow(notches, 0.72) + 80) / this.options.tempo;
    return this.scrollDuration;
  }

  tick(now: number): void {
    this.tickReach(now);
    this.tickScroll(now);
  }

  private tickReach(now: number): void {
    while (this.reaches.length > 0) {
      const reach = this.reaches[0];
      if (now < reach.startedAt) return;
      const progress = (now - reach.startedAt) / reach.duration;
      if (progress < 1) {
        const along = minimumJerk(progress);
        const deltaX = reach.toX - reach.fromX;
        const deltaY = reach.toY - reach.fromY;
        const length = Math.hypot(deltaX, deltaY) || 1;
        const side = Math.sin(Math.PI * along) * reach.bow;
        this.x = this.clampX(
          reach.fromX + deltaX * along - (deltaY / length) * side,
        );
        this.y = this.clampY(
          reach.fromY + deltaY * along + (deltaX / length) * side,
        );
        return;
      }
      this.x = reach.toX;
      this.y = reach.toY;
      this.reaches.shift();
    }
  }

  private tickScroll(now: number): void {
    if (!this.isScrolling) return;
    const progress = (now - this.scrollStartedAt) / this.scrollDuration;
    if (progress >= 1) {
      this.scrollY = this.scrollTarget;
      return;
    }
    // Wheels move in notches, so the page advances in small eased steps.
    const distance = this.scrollTarget - this.scrollFrom;
    const notches = Math.max(
      1,
      Math.round(Math.abs(distance) / WHEEL_NOTCH_PX),
    );
    const position = progress * notches;
    const whole = Math.floor(position);
    this.scrollY =
      this.scrollFrom +
      (distance * (whole + minimumJerk(position - whole))) / notches;
  }

  private clampX(x: number): number {
    return Math.min(this.options.windowWidth - EDGE_PX, Math.max(EDGE_PX, x));
  }

  private clampY(y: number): number {
    return Math.min(this.options.windowHeight - EDGE_PX, Math.max(EDGE_PX, y));
  }
}
