// ABOUTME: The small player that goes inside a page copied from the sketch table. Written out as is, so keep it readable.
// ABOUTME: Expects `playhtml`, `words` and `things` to be in scope.
const mouse = { x: -9999, y: -9999 };
addEventListener("pointermove", (e) => {
  mouse.x = e.clientX;
  mouse.y = e.clientY;
});
const random = (n) => {
  const s = Math.sin((n + 1) * 12.9898) * 43758.5453;
  return s - Math.floor(s);
};
const live = {};
let audio;

function sing(note) {
  audio ??= new AudioContext();
  const osc = audio.createOscillator(),
    gain = audio.createGain(),
    at = audio.currentTime;
  osc.type = "triangle";
  osc.frequency.value = 440 * 2 ** ((note - 69) / 12);
  gain.gain.setValueAtTime(0.16, at);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.8);
  osc.connect(gain).connect(audio.destination);
  osc.start(at);
  osc.stop(at + 0.85);
}

function start(play, on = true) {
  let wait = 0;
  for (let p = play; p.then && p.before; p = p.before)
    wait += (p.before.stays ? 0.5 : p.before.lasts) / p.before.pace;
  play.now = {
    from: performance.now() + wait * 1000,
    frame: 0,
    level: play.stays ? 0 : 1,
    on,
    memory: {},
  };
}
const begin = (thing, when) =>
  thing.plays.forEach((p) => p.when === when && start(p));
const hold = (thing, when, on) =>
  thing.plays.forEach((p) => {
    if (p.when !== when) return;
    if (on && !p.now?.on) start(p);
    else if (!on && p.now && p.stays) p.now.on = false;
  });

/** Shared touch counts are the only thing everyone needs to agree on. */
function touched(id, count, first) {
  for (const [otherId, thing] of Object.entries(live)) {
    for (const p of thing.plays) {
      const mine = p.when === "touched" && otherId === id;
      if (!mine && !(p.when === "thing" && p.thing === id)) continue;
      if (p.times && count % p.times) continue;
      const turns = p.times ? count / p.times : count;
      if (p.stays && p.word !== "count") {
        if (turns % 2) {
          if (!p.now?.on) start(p);
        } else if (p.now) p.now.on = false;
      } else if (!first || p.stays) start(p);
    }
  }
}

for (const [id, spec] of Object.entries(things)) {
  const el = document.getElementById(id);
  const thing = (live[id] = {
    ...spec,
    el,
    face: el.firstElementChild,
    says: el.lastElementChild,
    count: 0,
    x: 0,
    y: 0,
  });
  thing.plays.forEach((p, i) => (p.before = thing.plays[i - 1]));
  let seen = null,
    moved = false;
  playhtml.register(el, {
    defaultData: { touches: 0, x: 0, y: 0 },
    update: ({ data }) => {
      thing.x = data.x;
      thing.y = data.y;
      thing.count = data.touches;
      if (seen !== data.touches) touched(id, data.touches, seen === null);
      seen = data.touches;
    },
    onDragStart: (e, { setLocalData, data }) => {
      moved = false;
      setLocalData({
        fromX: e.clientX - data.x,
        fromY: e.clientY - data.y,
        sx: e.clientX,
        sy: e.clientY,
      });
    },
    defaultLocalData: { fromX: 0, fromY: 0, sx: 0, sy: 0 },
    onDrag: (e, { setData, localData }) => {
      if (
        !moved &&
        Math.hypot(e.clientX - localData.sx, e.clientY - localData.sy) < 5
      )
        return;
      if (!moved) hold(thing, "held", true);
      moved = true;
      setData((draft) => {
        draft.x = e.clientX - localData.fromX;
        draft.y = e.clientY - localData.fromY;
      });
    },
    onDragEnd: () => {
      if (moved) {
        hold(thing, "held", false);
        begin(thing, "dropped");
      }
    },
    onClick: (e, { setData }) => {
      if (!moved)
        setData((draft) => {
          draft.touches += 1;
        });
      moved = false;
    },
  });
  el.addEventListener("pointerenter", () => hold(thing, "hovered", true));
  el.addEventListener("pointerleave", () => hold(thing, "hovered", false));
  for (const p of thing.plays)
    if (p.when === "every") setInterval(() => start(p), p.seconds * 1000);
}

playhtml.init({ cursors: { enabled: true } });
let people = 1;
playhtml.ready.then(() => {
  people = playhtml.people.everyone.length;
  playhtml.people.onChange((everyone) => {
    if (everyone.length > people)
      Object.values(live).forEach((t) => begin(t, "arrives"));
    people = everyone.length;
  });
});

function middle(thing) {
  const r = thing.el.getBoundingClientRect();
  return [r.left + r.width / 2 + thing.x, r.top + r.height / 2 + thing.y];
}
const away = (x, y) => ({ x, y, distance: Math.hypot(x, y) });

let last = performance.now();
requestAnimationFrame(function tick(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const hour = new Date().getHours();
  for (const thing of Object.values(live)) {
    const [cx, cy] = middle(thing);
    const hand = away(mouse.x - cx, mouse.y - cy);
    const sum = {
      x: 0,
      y: 0,
      turn: thing.turn,
      size: 1,
      wide: 1,
      tall: 1,
      fade: 1,
      light: 1,
      glow: 0,
      blur: 0,
      hue: 0,
    };
    for (const p of thing.plays) {
      let on = null;
      if (p.when === "always") on = true;
      if (p.when === "near") on = hand.distance < 230;
      if (p.when === "hours")
        on =
          p.hours[0] < p.hours[1]
            ? hour >= p.hours[0] && hour < p.hours[1]
            : hour >= p.hours[0] || hour < p.hours[1];
      if (on && (!p.now || (p.stays && !p.now.on))) start(p);
      if (on === false && p.now) {
        if (p.stays) p.now.on = false;
        else p.now = null;
      }
      if (!p.now) continue;
      const word = words[p.word];
      const t = ((now - p.now.from) / 1000) * p.pace;
      if (t < 0) continue;
      if (p.stays) {
        p.now.level = Math.max(
          0,
          Math.min(1, p.now.level + (p.now.on ? dt : -dt) / 0.32),
        );
        if (!p.now.on && !p.now.level) {
          p.now = null;
          continue;
        }
      } else if (
        t > p.lasts &&
        !(p.when === "always" && /\balways\b/.test(word))
      ) {
        if (p.when !== "always") p.now = null;
        else if (t > p.lasts + 0.5) start(p);
        continue;
      }
      const goal =
        live[p.target ?? p.thing] ??
        Object.values(live).find((o) => o !== thing);
      const [gx, gy] = goal ? middle(goal) : [cx, cy];
      const pose =
        word({
          t,
          frame: p.now.frame++,
          amount: p.amount,
          always: p.when === "always",
          count: thing.count,
          hour,
          people,
          w: thing.el.offsetWidth,
          h: thing.el.offsetHeight,
          mouse: hand,
          target: away(gx - cx, gy - cy),
          text: p.text,
          color: p.color,
          memory: p.now.memory,
          random,
        }) ?? {};
      const k = p.now.level;
      for (const key of ["x", "y", "turn", "hue"])
        sum[key] += (pose[key] ?? 0) * k;
      for (const key of ["size", "wide", "tall", "fade", "light"])
        sum[key] *= 1 + ((pose[key] ?? 1) - 1) * k;
      for (const key of ["glow", "blur"])
        sum[key] = Math.max(sum[key], (pose[key] ?? 0) * k);
      if (k > 0.3) {
        sum.tint = pose.tint ?? sum.tint;
        sum.say = pose.say ?? sum.say;
      }
      if (pose.note && !p.now.sang) {
        p.now.sang = true;
        sing(pose.note);
      }
      if (pose.drop) fall(thing, pose.drop);
    }
    thing.el.style.translate = `${thing.x}px ${thing.y}px`;
    thing.face.style.transform = `translate(${sum.x}px, ${sum.y}px) rotate(${sum.turn}deg) scale(${sum.size * sum.wide}, ${sum.size * sum.tall})`;
    thing.face.style.filter = `blur(${sum.blur}px) brightness(${sum.light}) hue-rotate(${sum.hue}deg) drop-shadow(0 0 ${sum.glow * 14}px #ffc94d) drop-shadow(0 0 ${sum.glow * 36}px #ffd97a)`;
    thing.face.style.opacity = sum.fade;
    if (sum.tint) thing.face.style.setProperty("--tint", sum.tint);
    else thing.face.style.removeProperty("--tint");
    const said = sum.say ?? "";
    if (thing.says.textContent !== said) thing.says.textContent = said;
  }
  requestAnimationFrame(tick);
});

function fall(thing, drop) {
  const dot = document.createElement("i");
  const [x, y] = middle(thing);
  dot.style.cssText = `position:fixed;left:${x + drop.x}px;top:${y}px;width:9px;height:7px;border-radius:2px;pointer-events:none;background:${drop.color}`;
  document.body.append(dot);
  dot.animate(
    [
      { opacity: 1 },
      { transform: "translateY(220px) rotate(300deg)", opacity: 0 },
    ],
    1100,
  ).onfinish = () => dot.remove();
}
