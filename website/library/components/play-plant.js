import { component, html, svg } from "playhtml/component";

const Day = 86_400_000;

function leaf(index, droop) {
  const side = index % 2 ? 1 : -1;
  const y = 128 - (index + 1) * 11;
  const size = 26 - index * 1.1;
  const angle = side * (28 + droop * 55);
  return svg`<path class="leaf" transform="translate(60 ${y}) rotate(${angle})"
    d="M0 0 C${side * size * 0.3} ${-size * 0.7} ${side * size} ${-size * 0.6} ${side * size * 1.15} 0 C${side * size * 0.8} ${size * 0.35} ${side * size * 0.3} ${size * 0.3} 0 0 Z" />`;
}

export default component({
  tag: "play-plant",
  about: "Grows a leaf when it is watered. Wilts when everyone forgets it.",
  attributes: {
    "wilts-after": {
      type: "number",
      default: 3,
      min: 1,
      max: 30,
      about: "days",
    },
  },
  defaultData: { waters: 2, wateredAt: 0 },
  every: 60_000,
  styles: `
    & { display: inline-block; width: 8em; }
    button { display: block; width: 100%; padding: 0; border: 0; background: none; cursor: pointer; font: inherit; }
    svg { display: block; width: 100%; overflow: visible; }
    .leaf { fill: var(--green); stroke: #1c1c1c; stroke-width: 1.5; transition: transform 600ms, fill 600ms; }
    .stem { fill: none; stroke: var(--green); stroke-width: 4; stroke-linecap: round; }
    .pot { fill: #d98a5b; stroke: #1c1c1c; stroke-width: 2; stroke-linejoin: round; }
    .drop { fill: #5f8fd9; stroke: #1c1c1c; stroke-width: 1.2; opacity: 0; }
    button:active .drop { opacity: 1; transform: translateY(12px); transition: transform 200ms; }
  `,
  view: ({ data, setData, attrs }) => {
    const leaves = Math.min(11, data.waters);
    const dry = data.wateredAt
      ? (Date.now() - data.wateredAt) / (attrs["wilts-after"] * Day)
      : 0;
    const droop = Math.min(1, Math.max(0, dry - 0.5) * 2);
    return html`
      <button
        aria-label="water the plant"
        style="--green: ${droop > 0.6 ? "#a79a5a" : "#5c9150"}"
        @click=${() =>
          setData((plant) => {
            plant.waters += 1;
            plant.wateredAt = Date.now();
          })}
      >
        <svg viewBox="0 0 120 180" aria-hidden="true">
          <path class="stem" d="M60 134 V${122 - leaves * 11}" />
          ${Array.from({ length: leaves }, (_, index) => leaf(index, droop))}
          <path
            class="pot"
            d="M34 132 H86 L80 174 H40 Z M30 126 H90 V138 H30 Z"
          />
          <path
            class="drop"
            d="M60 0 C68 12 70 16 70 21 A10 10 0 0 1 50 21 C50 16 52 12 60 0 Z"
          />
        </svg>
      </button>
    `;
  },
});
