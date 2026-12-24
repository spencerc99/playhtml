// ABOUTME: A text box whose words can be grabbed: a drawn copy of the text sits on top, and marked words take the pointer.
// ABOUTME: Used for the sentence under a thing (words) and the code on its back (numbers).

export interface Mark {
  start: number;
  end: number;
  className: string;
  /** Vertical stretch, so a louder word looks louder. */
  stretch?: number;
  title?: string;
  onSqueeze?: (dx: number, dy: number, phase: "start" | "move" | "end") => void;
  onTap?: () => void;
}

export class SqueezeText {
  readonly el: HTMLDivElement;
  readonly input: HTMLTextAreaElement;
  private mirror: HTMLDivElement;
  private marks: Mark[] = [];
  private held = false;

  constructor(
    className: string,
    label: string,
    private onChange: (text: string) => void,
  ) {
    this.el = document.createElement("div");
    this.el.className = `squeeze ${className}`;
    this.input = document.createElement("textarea");
    this.input.rows = 1;
    this.input.spellcheck = false;
    this.input.autocapitalize = "off";
    this.input.setAttribute("aria-label", label);
    this.mirror = document.createElement("div");
    this.mirror.className = "squeeze-mirror";
    this.mirror.setAttribute("aria-hidden", "true");
    this.el.append(this.input, this.mirror);
    this.input.addEventListener("input", () => {
      this.draw();
      this.onChange(this.input.value);
    });
  }

  get value(): string {
    return this.input.value;
  }

  set(text: string, marks: Mark[] = this.marks): void {
    if (this.input.value !== text) this.input.value = text;
    this.setMarks(marks);
  }

  setMarks(marks: Mark[]): void {
    this.marks = marks;
    // Redrawing under a held word would drop the grab.
    if (!this.held) this.draw();
    else this.restretch();
  }

  private restretch(): void {
    const spans = this.mirror.querySelectorAll<HTMLElement>("[data-mark]");
    spans.forEach((s) => {
      const mark = this.marks[Number(s.dataset.mark)];
      if (mark?.stretch) s.style.setProperty("--stretch", String(mark.stretch));
    });
  }

  private draw(): void {
    const text = this.input.value;
    this.mirror.replaceChildren();
    let at = 0;
    const sorted = this.marks
      .map((mark, i) => ({ mark, i }))
      .filter(({ mark }) => mark.end > mark.start && mark.end <= text.length)
      .sort((a, b) => a.mark.start - b.mark.start);
    for (const { mark, i } of sorted) {
      if (mark.start < at) continue;
      this.mirror.append(text.slice(at, mark.start));
      const span = document.createElement("span");
      span.dataset.mark = String(i);
      span.className = mark.className;
      span.textContent = text.slice(mark.start, mark.end);
      if (mark.title) span.title = mark.title;
      if (mark.stretch)
        span.style.setProperty("--stretch", String(mark.stretch));
      if (mark.onSqueeze || mark.onTap) this.grab(span, i);
      this.mirror.append(span);
      at = mark.end;
    }
    // The trailing space keeps a last empty line from collapsing.
    this.mirror.append(text.slice(at) + "\u200b");
  }

  private grab(span: HTMLElement, i: number): void {
    span.addEventListener("pointerdown", (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      down.stopPropagation();
      span.setPointerCapture(down.pointerId);
      let dragging = false;
      this.held = true;
      const move = (e: PointerEvent) => {
        const dx = e.clientX - down.clientX;
        const dy = e.clientY - down.clientY;
        if (!dragging && Math.hypot(dx, dy) > 4 && this.marks[i]?.onSqueeze) {
          dragging = true;
          span.classList.add("is-squeezed");
          this.marks[i].onSqueeze?.(0, 0, "start");
        }
        if (dragging) this.marks[i]?.onSqueeze?.(dx, dy, "move");
      };
      const up = () => {
        span.removeEventListener("pointermove", move);
        span.removeEventListener("pointerup", up);
        span.removeEventListener("pointercancel", up);
        this.held = false;
        const mark = this.marks[i];
        if (dragging) mark?.onSqueeze?.(0, 0, "end");
        else if (mark?.onTap) mark.onTap();
        if (!dragging) {
          this.input.focus();
          if (mark) this.input.setSelectionRange(mark.end, mark.end);
        }
        this.draw();
      };
      span.addEventListener("pointermove", move);
      span.addEventListener("pointerup", up);
      span.addEventListener("pointercancel", up);
    });
  }
}
