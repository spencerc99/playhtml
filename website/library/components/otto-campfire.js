import { component, html, svg } from "playhtml/component";

export default component({
  tag: "otto-campfire",
  about: "A fire that grows with every person who is here.",
  attributes: { seats: { type: "number", default: 8, min: 3, max: 14 } },
  defaultPresence: { here: true },
  defaultData: { logs: 0, fedAt: 0 },
  every: 5000,
  styles: `
    button { display: block; padding: 0; border: 0; background: none; cursor: pointer; }
    svg { display: block; width: 14em; max-width: 100%; overflow: visible; }
    .log { fill: #8a5a3b; stroke: #1c1c1c; stroke-width: 2; }
    .outer { fill: #e8763a; stroke: #1c1c1c; stroke-width: 2; stroke-linejoin: round; }
    .inner { fill: #ffd873; }
    .fire { transform-origin: 110px 118px; animation: lick 1.3s ease-in-out infinite alternate; }
    .seat { stroke: #1c1c1c; stroke-width: 1.5; }
    .empty { fill: #fffdf8; stroke-dasharray: 3 3; }
    @keyframes lick { from { transform: scale(var(--big)) skewX(-2deg); } to { transform: scale(calc(var(--big) * 1.07)) skewX(3deg); } }
  `,
  view: ({ data, setData, everyone, attrs }) => {
    // A log burns down over ten minutes.
    const warmth = Math.max(0, 1 - (Date.now() - data.fedAt) / 600_000);
    const big = Math.min(1.5, 0.5 + everyone.length * 0.14 + warmth * 0.35);
    const seats = Math.max(Math.round(attrs.seats), everyone.length);
    return html`
      <button
        aria-label="add a log"
        @click=${() =>
          setData((fire) => {
            fire.logs += 1;
            fire.fedAt = Date.now();
          })}
      >
        <svg viewBox="0 0 220 160" aria-hidden="true">
          <g class="fire" style="--big: ${big}">
            <path
              class="outer"
              d="M110 30 C122 56 148 66 144 96 C142 116 128 122 110 122 C92 122 76 114 76 94 C76 74 92 72 90 52 C102 58 104 48 110 30 Z"
            />
            <path
              class="inner"
              d="M110 74 C116 86 128 92 125 105 C123 114 118 117 110 117 C102 117 95 113 95 104 C95 94 104 92 110 74 Z"
            />
          </g>
          <rect
            class="log"
            x="66"
            y="114"
            width="88"
            height="13"
            rx="6"
            transform="rotate(8 110 120)"
          />
          <rect
            class="log"
            x="66"
            y="114"
            width="88"
            height="13"
            rx="6"
            transform="rotate(-8 110 120)"
          />
          ${Array.from({ length: seats }, (_, index) => {
            const turn = Math.PI * (0.06 + (0.88 * (index + 0.5)) / seats);
            const person = everyone[index];
            return svg`<circle class="seat ${person ? "" : "empty"}" r="7"
              cx=${110 - Math.cos(turn) * 98} cy=${118 + Math.sin(turn) * 32} fill=${person?.color ?? "#fffdf8"} />`;
          })}
        </svg>
      </button>
    `;
  },
});
