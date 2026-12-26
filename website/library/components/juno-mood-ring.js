import { component, html } from "playhtml/component";

const Moods = {
  calm: "#6f9fd8",
  bright: "#f0b93a",
  tender: "#e79aa8",
  restless: "#c0473c",
  foggy: "#a9aea6",
  growing: "#6f9a5f",
};

export default component({
  tag: "juno-mood-ring",
  about: "Everyone adds how they feel, and the ring blends the latest twelve.",
  attributes: { question: { type: "text", default: "how are you?" } },
  defaultData: { moods: {} },
  styles: `
    & { text-align: center; }
    .ring { width: 8em; height: 8em; margin: 0 auto 0.8em; border: 1.5px solid #1c1c1c; border-radius: 50%; background: radial-gradient(circle, #fffdf8 0 41%, #1c1c1c 41.5% 43%, transparent 43.5%), var(--blend); display: grid; place-items: center; font-size: 1em; line-height: 1.1; }
    .ring span { max-width: 4.6em; font-size: 0.85em; }
    .moods { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.35em; max-width: 17em; }
    button { min-height: 2.4em; padding: 0 0.75em; font: inherit; font-size: 0.85em; color: #1c1c1c; background: var(--mood); border: 1.5px solid #1c1c1c; border-radius: 99em; cursor: pointer; }
    button.mine { outline: 2px solid #1c1c1c; outline-offset: 2px; }
  `,
  view: ({ data, setData, me, attrs }) => {
    const latest = Object.values(data.moods)
      .sort((a, b) => b.at - a.at)
      .slice(0, 12);
    const colors = latest.map((entry) => Moods[entry.mood] ?? "#fffdf8");
    const blend = colors.length
      ? [...colors, colors[0]].join(", ")
      : "#fffdf8, #fffdf8";
    return html`
      <div class="ring" style="--blend: conic-gradient(${blend})">
        <span>${attrs.question}</span>
      </div>
      <div class="moods">
        ${Object.entries(Moods).map(
          ([mood, color]) =>
            html`<button
              class=${data.moods[me.pid]?.mood === mood ? "mine" : ""}
              style="--mood: ${color}"
              @click=${() =>
                setData((ring) => {
                  ring.moods[me.pid] = { mood, at: Date.now() };
                })}
            >
              ${mood}
            </button>`,
        )}
      </div>
    `;
  },
});
