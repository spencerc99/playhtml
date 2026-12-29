import { component, html } from "playhtml/component";

const Notes = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51];
const Metals = { brass: "#e8a63a", copper: "#d98a5b", steel: "#b9c2c9" };

let audio;
const heard = {};

function ring(index) {
  audio ??= new AudioContext();
  if (audio.state !== "running") return;
  for (const [ratio, volume, seconds] of [
    [1, 0.16, 2.4],
    [2.76, 0.05, 1.1],
  ]) {
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.frequency.value = Notes[index] * ratio;
    gain.gain.setValueAtTime(volume, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + seconds);
    tone.connect(gain).connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + seconds);
  }
}

export default component({
  tag: "wren-wind-chimes",
  about: "Brush a chime and everyone on the page hears it.",
  attributes: {
    tubes: { type: "number", default: 6, min: 3, max: 8 },
    metal: { type: "choice", default: "brass", options: Object.keys(Metals) },
  },
  defaultData: { rung: {} },
  every: 500,
  sound: true,
  styles: `
    .bar { width: 100%; height: 0.9em; background: #8a5a3b; border: 1.5px solid #1c1c1c; border-radius: 0.3em; }
    .tubes { display: flex; justify-content: center; gap: 0.55em; padding: 0 0.8em; }
    button { width: 1.35em; padding: 0; border: 0; background: none; cursor: pointer; transform-origin: 50% 0; }
    button::before { content: ""; display: block; width: 1.5px; height: 1.4em; margin: 0 auto; background: #1c1c1c; }
    i { display: block; height: var(--long); background: linear-gradient(90deg, #ffffff88 0 25%, transparent 45%), var(--metal); border: 1.5px solid #1c1c1c; border-radius: 0.25em; }
    .ringing { animation: swing 1.4s ease-out; }
    @keyframes swing { 0% { transform: rotate(0); } 15% { transform: rotate(9deg); } 40% { transform: rotate(-6deg); } 65% { transform: rotate(3deg); } 100% { transform: rotate(0); } }
  `,
  view: ({ data, setData, attrs }) => {
    const strike = (index) =>
      setData((chimes) => {
        chimes.rung[index] = Date.now();
      });
    return html`
      <div class="bar"></div>
      <div class="tubes">
        ${Array.from({ length: attrs.tubes }, (_, index) => {
          const at = data.rung[index] ?? 0;
          const ringing = Date.now() - at < 1400;
          if (ringing && heard[index] !== at) {
            heard[index] = at;
            ring(index);
          }
          return html`<button
            class=${ringing ? "ringing" : ""}
            aria-label="chime ${index + 1}"
            @pointerenter=${() => strike(index)}
            @click=${() => strike(index)}
          >
            <i
              style="--long: ${8.5 - index * 0.75}em; --metal: ${Metals[
                attrs.metal
              ]}"
            ></i>
          </button>`;
        })}
      </div>
    `;
  },
});
