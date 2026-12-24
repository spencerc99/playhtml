import { component, html } from "playhtml/component";

export default component({
  tag: "play-fridge",
  about: "Word magnets anyone can drag into a poem.",
  attributes: {
    words: {
      type: "text",
      default:
        "the, moon, forgot, my, soft, internet, and, we, waited, by, a, river, of, light",
      about: "separated by commas",
    },
    door: { type: "text", default: "#c3d1b7", about: "color of the fridge" },
  },
  defaultData: { places: {} },
  defaultLocalData: { held: "", x: 0, y: 0 },
  styles: `
    & { display: block; width: 100%; max-width: 30em; }
    .door { position: relative; height: 14em; background: var(--door); border: 1.5px solid #1c1c1c; border-radius: 0.6em; box-shadow: inset -0.7em 0 0 #0000000d; overflow: hidden; touch-action: none; }
    span { position: absolute; padding: 0.15em 0.5em; color: #1c1c1c; background: #fffdf8; border: 1px solid #1c1c1c; box-shadow: 1px 1.5px 0 #1c1c1c; cursor: grab; user-select: none; transition: left 200ms, top 200ms; }
    span.held { cursor: grabbing; z-index: 1; transition: none; box-shadow: 3px 5px 0 #1c1c1c66; }
  `,
  view: ({ data, setData, localData, setLocalData, attrs }) => {
    const words = attrs.words
      .split(",")
      .map((word) => word.trim())
      .filter(Boolean)
      .slice(0, 40);
    const spot = (event) => {
      const door = event.currentTarget.closest(".door").getBoundingClientRect();
      return {
        x: Math.min(
          88,
          Math.max(0, ((event.clientX - door.left) / door.width) * 100 - 4),
        ),
        y: Math.min(
          88,
          Math.max(0, ((event.clientY - door.top) / door.height) * 100 - 5),
        ),
      };
    };
    return html`
      <div class="door" style="--door: ${attrs.door}">
        ${words.map((word, index) => {
          const key = `${index}-${word}`;
          const held = localData.held === key;
          const place = held
            ? localData
            : (data.places[key] ?? {
                x: 4 + (index % 5) * 18.5 + ((index * 7) % 5),
                y: 7 + Math.floor(index / 5) * 26 + ((index * 5) % 8),
              });
          return html`<span
            class=${held ? "held" : ""}
            style="left: ${place.x}%; top: ${place.y}%"
            @pointerdown=${(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              setLocalData({ held: key, ...spot(event) });
            }}
            @pointermove=${(event) => {
              if (held) setLocalData({ held: key, ...spot(event) });
            }}
            @pointerup=${(event) => {
              const { x, y } = spot(event);
              // Saved once, when the word is let go.
              setData((fridge) => {
                fridge.places[key] = { x, y };
              });
              setLocalData({ held: "", x: 0, y: 0 });
            }}
            >${word}</span
          >`;
        })}
      </div>
    `;
  },
});
