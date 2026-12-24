import { component, html } from "playhtml/component";

export default component({
  tag: "play-candle",
  about: "Burns for a few hours, then goes out unless someone lights it again.",
  attributes: {
    hours: { type: "number", default: 4, min: 0.01, max: 72 },
    wax: { type: "text", default: "#e7b3b4", about: "color of the candle" },
  },
  defaultData: { litAt: 0 },
  every: 1000,
  styles: `
    & { display: inline-block; }
    button { display: grid; justify-items: center; align-content: end; width: 6em; height: 11em; padding: 0; border: 0; background: none; cursor: pointer; font: inherit; }
    .flame { width: 1.1em; height: 2em; border-radius: 50% 50% 48% 48% / 68% 68% 32% 32%; background: radial-gradient(circle at 50% 78%, #fff6d0 0 22%, #ffc94d 45%, #e8763a 90%); box-shadow: 0 0 2em 0.8em #ffd87388; transform-origin: 50% 100%; animation: play-candle-flicker 1.7s ease-in-out infinite; }
    .wick { width: 2px; height: 0.6em; background: #1c1c1c; }
    .wax { width: 2.8em; background: var(--wax); border: 1.5px solid #1c1c1c; border-radius: 0.5em 0.4em 0 0; transition: height 1s; }
    .dish { width: 5em; height: 0.8em; border: 1.5px solid #1c1c1c; border-radius: 0.1em 0.1em 1em 1em; background: #fffdf8; }
    @keyframes play-candle-flicker { 30% { transform: scale(0.94, 1.06) rotate(-2deg); } 60% { transform: scale(1.04, 0.95) rotate(2deg); } }
  `,
  view: ({ data, setData, attrs }) => {
    const burned = (Date.now() - data.litAt) / (attrs.hours * 3_600_000);
    const lit = data.litAt > 0 && burned < 1;
    // How much is left is worked out from when it was lit, so nothing has to
    // be saved while it burns.
    const left = data.litAt === 0 ? 1 : Math.max(0.15, 1 - burned);
    return html`
      <button
        aria-label=${lit ? "blow the candle out" : "light the candle"}
        style="--wax: ${attrs.wax}"
        @click=${() =>
          setData((candle) => {
            candle.litAt = lit ? 0 : Date.now();
          })}
      >
        ${lit ? html`<span class="flame"></span>` : ""}
        <span class="wick"></span>
        <span class="wax" style="height: ${1 + left * 5}em"></span>
        <span class="dish"></span>
      </button>
    `;
  },
});
