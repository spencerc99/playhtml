import { component, html } from "playhtml/component";

export default component({
  tag: "pico-pixel-patch",
  about: "A small quilt of squares. Press one to dye it your color.",
  attributes: { size: { type: "number", default: 10, min: 4, max: 16 } },
  defaultData: { squares: {} },
  styles: `
    .patch { display: grid; grid-template-columns: repeat(var(--size), 1fr); width: 13em; max-width: 100%; border: 1.5px solid #1c1c1c; box-shadow: 3px 3px 0 #1c1c1c; background: #fffdf8; }
    button { aspect-ratio: 1; padding: 0; border: 0; box-shadow: inset 0 0 0 0.5px #1c1c1c33; background: var(--dye, transparent); cursor: pointer; }
    button:hover { box-shadow: inset 0 0 0 1.5px #1c1c1c; }
  `,
  view: ({ data, setData, me, attrs }) => {
    const size = Math.round(attrs.size);
    return html`
      <div class="patch" style="--size: ${size}">
        ${Array.from({ length: size * size }, (_, index) => {
          const key = `${index % size},${Math.floor(index / size)}`;
          const dye = data.squares[key];
          return html`<button
            aria-label="square ${key}"
            style=${dye ? `--dye: ${dye}` : ""}
            @click=${() =>
              setData((patch) => {
                if (dye === me.color) delete patch.squares[key];
                else patch.squares[key] = me.color;
              })}
          ></button>`;
        })}
      </div>
    `;
  },
});
