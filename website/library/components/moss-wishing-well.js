import { component, html, svg } from "playhtml/component";

export default component({
  tag: "moss-wishing-well",
  about: "Toss in a coin in your color. The wish itself is never saved.",
  attributes: {
    water: { type: "text", default: "#6f9fd8", about: "color of the water" },
  },
  defaultData: { coins: [], total: 0 },
  styles: `
    svg { display: block; width: 13em; max-width: 100%; }
    .stone { fill: #d8d2c2; stroke: #1c1c1c; stroke-width: 2; }
    .water { fill: var(--water); stroke: #1c1c1c; stroke-width: 2; }
    .coin { stroke: #1c1c1c; stroke-width: 1.2; }
    .coin:last-child { animation: plop 700ms ease-in; }
    .joint { stroke: #1c1c1c; stroke-width: 1; opacity: 0.35; fill: none; }
    button { display: block; margin: 0.7em auto 0; min-height: 2.75em; padding: 0 1em; font: inherit; font-weight: 700; color: #1c1c1c; background: #fffdf8; border: 1.5px solid #1c1c1c; border-radius: 0.4em; box-shadow: 2px 2px 0 #1c1c1c; cursor: pointer; }
    @keyframes plop { from { transform: translateY(-90px); } }
  `,
  view: ({ data, setData, me, attrs }) => html`
    <svg
      viewBox="0 0 200 130"
      aria-hidden="true"
      style="--water: ${attrs.water}"
    >
      <path class="stone" d="M14 50 V92 C14 116 186 116 186 92 V50 Z" />
      <path
        class="joint"
        d="M14 74 C30 96 170 96 186 74 M52 86 V108 M100 91 V112 M148 86 V108 M76 68 V88 M124 68 V88"
      />
      <ellipse class="stone" cx="100" cy="48" rx="86" ry="32" />
      <ellipse class="water" cx="100" cy="50" rx="68" ry="22" />
      ${data.coins.map(
        (coin) =>
          svg`<ellipse class="coin" cx=${100 + coin.x * 54} cy=${50 + coin.y * 14} rx="7" ry="3.6" fill=${coin.color} />`,
      )}
    </svg>
    <button
      @click=${() =>
        setData((well) => {
          const turn = Math.random() * Math.PI * 2;
          const reach = Math.sqrt(Math.random());
          well.coins.push({
            x: Math.cos(turn) * reach,
            y: Math.sin(turn) * reach,
            color: me.color,
          });
          // Old coins sink out of sight so the list never keeps growing.
          if (well.coins.length > 60)
            well.coins.splice(0, well.coins.length - 60);
          well.total += 1;
        })}
    >
      make a wish (${data.total})
    </button>
  `,
});
