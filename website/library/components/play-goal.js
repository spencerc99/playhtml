import { component, html } from "playhtml/component";

export default component({
  tag: "play-goal",
  about: "Everyone presses together. Reaching the number reveals a message.",
  attributes: {
    count: { type: "number", default: 25, min: 1, max: 100000 },
    label: { type: "text", default: "push" },
    reveal: { type: "text", default: "You did it together." },
  },
  defaultData: { pressesBy: {} },
  styles: `
    & { display: inline-block; width: 13em; }
    .bar { position: relative; height: 1.5em; border: 1.5px solid #1c1c1c; border-radius: 99em; background: #fffdf8; overflow: hidden; }
    .bar i { position: absolute; inset: 0 auto 0 0; width: var(--full); background: #5c7c54; border-right: 1.5px solid #1c1c1c; transition: width 250ms; }
    p { margin: 0.5em 0 0.6em; text-align: center; color: #1c1c1c; }
    button { display: block; width: 100%; min-height: 3em; font: inherit; font-weight: 700; color: #fffdf8; background: #c0373c; border: 1.5px solid #1c1c1c; border-radius: 0.5em; box-shadow: 0 4px 0 #1c1c1c; cursor: pointer; }
    button:active { transform: translateY(4px); box-shadow: none; }
  `,
  view: ({ data, setData, attrs, me }) => {
    // Everyone keeps their own tally, so presses at the same moment all count.
    const total = Object.values(data.pressesBy).reduce(
      (sum, count) => sum + count,
      0,
    );
    const done = total >= attrs.count;
    return html`
      <div class="bar">
        <i style="--full: ${Math.min(100, (total / attrs.count) * 100)}%"></i>
      </div>
      <p>${done ? attrs.reveal : `${total} of ${attrs.count}`}</p>
      <button
        @click=${() =>
          setData((goal) => {
            goal.pressesBy[me.pid] = (goal.pressesBy[me.pid] ?? 0) + 1;
          })}
      >
        ${attrs.label}
      </button>
    `;
  },
});
