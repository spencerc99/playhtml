// ABOUTME: Styles for the studio's export menu and share popover, with the shared link and take-down.
// ABOUTME: Folded into the studio stylesheet, so it uses the studio's --c-* palette.

export const EXPORT_MENU_STYLES = `
  /* Share and export, kept on one line together when the bar wraps. */
  .collage-bar__send {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }

  .collage-export {
    position: relative;
    display: inline-flex;
  }

  .collage-export__menu {
    position: absolute;
    right: 0;
    bottom: calc(100% + 8px);
    z-index: 10002;
    display: flex;
    flex-direction: column;
    width: 290px;
    max-width: calc(100vw - 32px);
    padding: 4px 10px;
    border: 1px solid color-mix(in srgb, var(--c-ink) 20%, transparent);
    border-radius: 4px;
    background: var(--c-surface);
    box-shadow: 0 10px 28px color-mix(in srgb, var(--c-shade, var(--c-ink)) 20%, transparent);
  }

  /* On a phone the bar is the screen's width and share sits left of export,
     so both popovers open from the bar's right edge rather than their button's,
     where share's would run off the left side. */
  .collage-studio--phone .collage-bar {
    position: relative;
  }

  .collage-studio--phone .collage-export {
    position: static;
  }

  .collage-studio--phone .collage-export__menu {
    right: 8px;
  }

  .collage-export__section {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 7px 0;
  }

  .collage-export__section + .collage-export__section {
    border-top: 1px solid color-mix(in srgb, var(--c-ink) 12%, transparent);
  }

  .collage-export__section p.collage-studio__label {
    margin: 0;
  }

  .collage-export__row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
  }

  .collage-share {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .collage-share__link {
    display: flex;
    align-items: center;
    gap: 2px;
    padding-right: 2px;
    border: 1px solid color-mix(in srgb, var(--c-ink) 18%, transparent);
    border-radius: 3px;
  }

  .collage-share__url {
    flex: 1;
    min-width: 0;
    box-sizing: border-box;
    padding: 4px 6px;
    border: 0;
    background: transparent;
    color: var(--c-ink);
    font-family: "Martian Mono", monospace;
    font-size: 9px;
    cursor: copy;
  }

  .collage-share__url:focus {
    outline: none;
  }

  .collage-share__link:focus-within {
    border-color: color-mix(in srgb, var(--c-ink) 40%, transparent);
  }

  .collage-share__foot {
    justify-content: space-between;
  }

  .collage-share__icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 3px;
    background: none;
    color: var(--c-muted);
    cursor: pointer;
  }

  .collage-share__icon:hover,
  .collage-share__icon:focus-visible {
    background: color-mix(in srgb, var(--c-ink) 8%, transparent);
    color: var(--c-ink);
  }

  .collage-export a.collage-action {
    text-decoration: none;
  }

  /* On a phone, finished exports wait over the studio for a tap each: the
     share sheet only opens straight from a tap, not after a long bake. */
  .collage-ready {
    position: fixed;
    inset: 0;
    z-index: 10050;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    background: color-mix(in srgb, var(--c-ink) 30%, transparent);
  }

  .collage-ready__panel {
    display: flex;
    flex-direction: column;
    gap: 10px;
    width: 100%;
    max-height: 85vh;
    overflow-y: auto;
    padding: 14px 16px calc(16px + env(safe-area-inset-bottom));
    border-radius: 14px 14px 0 0;
    background: var(--c-surface);
    box-shadow: 0 -10px 30px color-mix(in srgb, var(--c-shade, var(--c-ink)) 18%, transparent);
  }

  .collage-ready__list {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .collage-ready__item {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: 6px 10px;
  }

  .collage-ready__preview {
    grid-column: 1 / -1;
    width: 100%;
    max-height: 30vh;
    object-fit: contain;
    border: 1px solid color-mix(in srgb, var(--c-ink) 14%, transparent);
    /* Press and hold offers the system's own "save image". */
    -webkit-touch-callout: default;
  }

  .collage-ready__name {
    min-width: 0;
    overflow: hidden;
    color: var(--c-muted);
    font-family: "Martian Mono", monospace;
    font-size: 11px;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .collage-ready__item .collage-action,
  .collage-ready__panel > .collage-action {
    min-height: 40px;
  }

  .collage-ready__hint {
    margin: 0;
    color: var(--c-muted);
    font-size: 12px;
  }
`;
