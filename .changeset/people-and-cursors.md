---
"playhtml": patch
"@playhtml/common": patch
---

Fixes for people, presence, and cursors:

- Someone with the same site open in two tabs keeps one name and color in both, and dragging a color input always ends on the right color for everyone.
- People whose computer clock is slow are no longer missing from presence or cursors. Names with a tab or line break in them now reach others.
- Cursors land in the right place for pinch-zoomed visitors, inside transformed containers, and in a plain wrapper element. `shouldRenderCursor` is checked again after page changes, `getCursorStyle` can set opacity, and any CSS color works for a cursor and its name tag.
- Cursor colors from other visitors are checked before they are used in styles, so one can't inject CSS into the page.
