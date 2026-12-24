import { component, html } from "playhtml/component";

const SpinMs = 4000;
const Colors = [
  "#c0373c",
  "#e8a63a",
  "#5c7c54",
  "#274b9e",
  "#e7b3b4",
  "#b6c7ff",
  "#c3d1b7",
  "#f2cf94",
];

export default component({
  tag: "play-wheel",
  about: "Spin it once and everyone watching sees it land in the same place.",
  attributes: {
    options: {
      type: "text",
      default: "tea, walk, nap, call a friend, dance, read",
      about: "separated by commas",
    },
  },
  defaultData: { angle: 0, spunAt: 0 },
  every: 400,
  styles: `
    & { display: inline-block; width: 12em; }
    .wheel { position: relative; width: 100%; aspect-ratio: 1; border: 1.5px solid #1c1c1c; border-radius: 50%; box-shadow: 3px 3px 0 #1c1c1c; overflow: hidden; transition: transform ${SpinMs}ms cubic-bezier(0.12, 0.7, 0.1, 1); }
    .wheel span { position: absolute; left: 50%; top: 50%; width: 44%; padding-right: 0.6em; font-size: 0.78em; font-weight: 700; line-height: 1; text-align: right; color: #1c1c1c; transform-origin: 0 50%; transform: translateY(-50%) rotate(var(--at)); }
    .pin { width: 0; margin: 0 auto -0.5em; border: 0.55em solid transparent; border-top: 1em solid #1c1c1c; border-bottom: 0; position: relative; z-index: 1; }
    button { display: block; width: 100%; min-height: 2.6em; margin-top: 0.8em; padding: 0 0.6em; font: inherit; font-weight: 700; color: #1c1c1c; background: #fffdf8; border: 1.5px solid #1c1c1c; border-radius: 0.4em; box-shadow: 2px 2px 0 #1c1c1c; cursor: pointer; }
  `,
  view: ({ data, setData, attrs }) => {
    const options = attrs.options
      .split(",")
      .map((text) => text.trim())
      .filter(Boolean)
      .slice(0, 12);
    const slice = 360 / options.length;
    const spinning = Date.now() - data.spunAt < SpinMs;
    const landed =
      options[Math.floor(((360 - (data.angle % 360)) % 360) / slice)];
    const stops = options
      .map(
        (_, index) =>
          `${Colors[index % Colors.length]} ${index * slice}deg ${(index + 1) * slice}deg`,
      )
      .join(", ");
    return html`
      <div class="pin"></div>
      <div
        class="wheel"
        style="transform: rotate(${data.angle}deg); background: conic-gradient(${stops})"
      >
        ${options.map(
          (option, index) =>
            html`<span style="--at: ${(index + 0.5) * slice - 90}deg"
              >${option}</span
            >`,
        )}
      </div>
      <button
        ?disabled=${spinning}
        @click=${() =>
          setData((wheel) => {
            wheel.angle += 1440 + Math.random() * 360;
            wheel.spunAt = Date.now();
          })}
      >
        ${spinning
          ? "spinning"
          : data.spunAt
            ? `${landed}. Spin again`
            : "spin"}
      </button>
    `;
  },
});
