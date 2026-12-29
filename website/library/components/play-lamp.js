import { component, html, svg } from "playhtml/component";

const shades = {
  lantern: svg`
    <path class="line" d="M42 146 L34 164 M78 146 L86 164" />
    <path class="paper" d="M60 14 C98 14 108 52 108 80 C108 112 88 148 60 148 C32 148 12 112 12 80 C12 52 22 14 60 14 Z" />
    <path class="rib" d="M22 42 Q60 34 98 42 M14 66 Q60 58 106 66 M13 92 Q60 84 107 92 M22 118 Q60 110 98 118" />`,
  mushroom: svg`
    <path class="paper dim" d="M48 84 L44 152 Q60 160 76 152 L72 84 Z" />
    <path class="paper" d="M8 84 C10 34 38 14 60 14 C82 14 110 34 112 84 Q60 100 8 84 Z" />
    <circle class="spot" cx="42" cy="46" r="8" /><circle class="spot" cx="74" cy="38" r="6" />
    <circle class="spot" cx="84" cy="66" r="9" /><circle class="spot" cx="28" cy="70" r="5" />`,
  moon: svg`
    <path class="line" d="M30 158 H90 M60 158 V136" />
    <circle class="paper" cx="60" cy="80" r="56" />
    <circle class="spot" cx="40" cy="62" r="11" /><circle class="spot" cx="76" cy="92" r="15" />
    <circle class="spot" cx="78" cy="52" r="6" /><circle class="spot" cx="44" cy="104" r="7" />`,
  pebbles: svg`
    <ellipse class="paper" cx="60" cy="134" rx="50" ry="27" />
    <ellipse class="paper" cx="55" cy="88" rx="37" ry="25" />
    <ellipse class="paper" cx="65" cy="48" rx="25" ry="20" />
    <ellipse class="paper" cx="60" cy="19" rx="13" ry="11" />`,
  tulip: svg`
    <path class="line leaf" d="M60 90 V162 M60 140 C40 136 32 122 30 108 C48 112 58 124 60 140" />
    <path class="paper" d="M60 96 C24 96 18 60 24 20 L42 40 L60 12 L78 40 L96 20 C102 60 96 96 60 96 Z" />
    <path class="rib" d="M42 40 C40 62 48 84 60 96 M78 40 C80 62 72 84 60 96" />`,
  cloud: svg`
    <path class="line" d="M60 0 V48" />
    <path class="paper" d="M28 122 C2 122 2 86 26 84 C24 56 60 44 72 66 C96 56 112 78 100 94 C118 104 108 124 92 122 Z" />
    <path class="rib" d="M42 84 C46 74 58 74 62 82 M74 92 C80 86 90 88 90 96" />`,
  house: svg`
    <path class="paper dim" d="M18 72 H102 V156 H18 Z" />
    <path class="roof" d="M8 76 L60 22 L112 76 Z" />
    <path class="paper" d="M30 90 H52 V114 H30 Z M68 90 H90 V114 H68 Z M50 126 H70 V156 H50 Z" />
    <path class="rib" d="M41 90 V114 M30 102 H52 M79 90 V114 M68 102 H90" />`,
  jellyfish: svg`
    <path class="line" d="M60 0 V22" />
    <path class="rib strong" d="M32 84 C22 106 42 116 30 144 M50 88 C42 112 60 122 50 160 M70 88 C80 112 60 124 72 158 M88 84 C98 106 80 118 92 142" />
    <path class="paper" d="M14 82 C14 42 34 20 60 20 C86 20 106 42 106 82 C98 92 92 78 82 88 C74 94 68 82 60 90 C52 82 46 94 38 88 C28 78 22 92 14 82 Z" />`,
};

export default component({
  tag: "play-lamp",
  about: "A lamp anyone can switch on or off.",
  attributes: {
    shade: {
      type: "choice",
      default: "lantern",
      options: Object.keys(shades),
    },
    glow: { type: "text", default: "#ffd873", about: "color of the light" },
  },
  defaultData: { on: false },
  styles: `
    & { display: inline-block; width: 7.5em; }
    button { display: block; width: 100%; padding: 0; border: 0; background: none; cursor: pointer; }
    svg { display: block; width: 100%; overflow: visible; transition: filter 300ms; }
    .paper, .spot, .roof { stroke: #1c1c1c; stroke-width: 2; stroke-linejoin: round; transition: fill 300ms; }
    .paper { fill: #f6f0e2; }
    .paper.dim { fill: #e9e0cc; }
    .spot { fill: #e4dac4; stroke: none; }
    .roof { fill: #c0373c; }
    .line, .rib { fill: none; stroke: #1c1c1c; stroke-width: 2.5; stroke-linecap: round; }
    .rib { stroke-width: 1.2; opacity: 0.35; }
    .rib.strong { stroke-width: 2.5; opacity: 1; }
    .leaf { stroke: #5c7c54; stroke-width: 4; }
    .on svg { filter: drop-shadow(0 0 1.6em var(--glow)); }
    .on .paper { fill: var(--glow); }
    .on .paper.dim, .on .spot { fill: color-mix(in srgb, var(--glow) 65%, #fffdf8); }
  `,
  view: ({ data, setData, attrs }) => html`
    <button
      class=${data.on ? "on" : ""}
      style="--glow: ${attrs.glow}"
      aria-pressed=${data.on ? "true" : "false"}
      aria-label="lamp"
      @click=${() =>
        setData((lamp) => {
          lamp.on = !lamp.on;
        })}
    >
      <svg viewBox="0 0 120 170" aria-hidden="true">${shades[attrs.shade]}</svg>
    </button>
  `,
});
