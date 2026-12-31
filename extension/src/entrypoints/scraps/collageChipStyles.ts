// ABOUTME: Styles for the small chips that pick one of a few choices, such as a collage's size.
// ABOUTME: Shared by the scraps page's mode switch and the collage studio's size control.

export const COLLAGE_CHIP_STYLES = `
  .collage-chip {
    padding: 3px 7px;
    border: 1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 18%, transparent);
    border-radius: 3px;
    background: transparent;
    color: var(--wwo-text-muted, #827a72);
    font-family: "Martian Mono", monospace;
    font-size: 9px;
    letter-spacing: 0.03em;
    cursor: pointer;
  }
  .collage-chip:hover {
    border-color: color-mix(in srgb, var(--wwo-ink, #3d3833) 35%, transparent);
    color: var(--wwo-text, #3d3833);
  }
  .collage-chip--active {
    background: color-mix(in srgb, var(--wwo-ink, #3d3833) 8%, transparent);
    border-color: color-mix(in srgb, var(--wwo-ink, #3d3833) 40%, transparent);
    color: var(--wwo-text, #3d3833);
  }
`;
