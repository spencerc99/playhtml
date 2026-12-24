---
"playhtml": patch
"@playhtml/react": patch
---

`playhtml` and `@playhtml/react` can be imported and rendered on a server again, so Next.js apps build. Importing `playhtml` threw "document is not defined" since 2.12, and `PlayProvider` read `window` while rendering.
