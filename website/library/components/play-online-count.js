import { component, html } from "playhtml/component";

export default component({
  tag: "play-online-count",
  about: "Who is on the page right now, as dots in their cursor colors.",
  attributes: { label: { type: "text", default: "here now" } },
  defaultPresence: { here: true },
  styles: `
    & { display: inline-block; }
    p { display: inline-flex; align-items: center; gap: 0.6em; margin: 0; padding: 0.45em 1em; color: #1c1c1c; background: #fffdf8; border: 1.5px solid #1c1c1c; border-radius: 99em; box-shadow: 2px 2px 0 #1c1c1c; }
    .dots { display: inline-flex; }
    i { width: 0.95em; height: 0.95em; margin-left: -0.3em; border: 1.5px solid #1c1c1c; border-radius: 50%; background: var(--color); }
    i:first-child { margin-left: 0; }
  `,
  view: ({ everyone, attrs }) => html`
    <p>
      <span class="dots">
        ${everyone
          .slice(0, 12)
          .map(
            (person) =>
              html`<i
                style="--color: ${person.color}"
                title=${person.name ?? ""}
              ></i>`,
          )}
      </span>
      <span>${Math.max(1, everyone.length)} ${attrs.label}</span>
    </p>
  `,
});
