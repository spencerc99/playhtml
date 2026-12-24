# @playhtml/extension

## 0.1.32 (2026-12-24)

- Trails on pages and sites you have visited a lot now open right away instead of sitting on "loading..." for minutes. The first time after updating, the extension spends a few minutes in the background getting your history ready.
- Cursor trails on a page now play smoothly in Safari instead of stuttering.
- Group your scraps by site (each visit, in the order you browsed) or by day, in both the archive and the packed view, and see how many times you came across each button, heading and icon.
- In Safari, exporting a collage picture now saves both the front and the back, and dragging a piece no longer highlights the others.
- Cursor trails on a page now keep earlier trails on screen, faded underneath the newest ones, and quick movements draw in smoothly instead of flashing on and off.
- Scraps now only save buttons that look like buttons, and keep their icons on the side they were on.
- Save the drifting scraps on the scraps page as a picture. Shuffle and save are now icons in the controls, and stay at hand when the controls are hidden.
- A new packed view lays every scrap side by side at its own size, newest first, and scrolls back through your history.
- Collage studio behavior nits. You can now rotate each item individually when rotating within a group by holding down `Alt`.
- In Firefox, the history page is now your actual new tab, so the address bar starts empty and ready to type. Switch it back anytime in Firefox Settings → Home → New tabs.
- Moving to a new browser? Import your exported data right at the start of setup, and pick up as the same you. Your sharing choices come along too, so there's nothing else to set up.
- Importing into a browser you already use now asks whether to keep being you or replace your identity with the imported one, and keeps you unless you say otherwise.
- Imported history stays on your device. Before, a browser with sharing on would also upload imported history you had kept private.


## 0.1.31 (2026-11-18)

- Privacy toggles: Turn we were online off on any site from the popup, or keep what it collects there just for you. Sites you turned off are listed in Settings, where you can also add one. You can also delete data collected from a site you turned off, on your computer and the shared copy.
- Collage saving fixes
- Trails now follow you to the next page on sites like YouTube that switch pages without reloading (Chrome and Firefox).
- More compact popup design
- Beta: search your scraps by what's in the pictures, like "eye" or "shoe". Turn it on from the scraps page search; it downloads a picture-reading model once and runs entirely on your computer.

## 0.1.30 (2026-11-10)

- Collage exports are much smaller: front and back pictures now save as high-quality JPEGs around 1-2MB instead of 7-13MB PNGs, and the "moving pieces" video now sits in the same frame and caption as the pictures. (#684)
- Collage source labels are now just the site's icon and address.
- Headings in a collage now wrap onto more lines when you pull them narrower from a side (only corners scale them), and pale headings no longer bring their dark backing onto the collage.
- Exporting your data now works no matter how much history you have, and you can pick what to bring: history, scraps and their pictures, collages, and even yourself (same cursor, color and beta features) in a new browser.


## 0.1.29 (2026-11-04)

- Import a data export of any size in one go, with a progress bar and time left.
- Pick a range of days, a whole month, or a time of day like "mornings" when looking back at your movement portrait or your scraps.
- Collage sounds now play in Safari, and moving a piece forward or back rings higher or lower to match where it sits in the stack.
- Collage pieces no longer vanish when you come back from another tab, flipping a cropped piece keeps the crop, the crop view and the right-click piece list show pieces as they look now, a hint shows how to snap while dragging, duplicating again repeats how far you moved the last copy, exported pictures come framed with the collage's name, and a new video export shows the collage turning from front to back.


## 0.1.28 (2026-10-30)

- Time on a site stops counting after a few minutes away from your computer, so a tab left open overnight no longer inflates your history.
- the scraps on your history page now show what you came across in the week, month, or year you're looking at, not just your latest finds.
- Beta: share a scrap collage as a view-only link anyone can open, from the share button in the collage studio.


## 0.1.27 (2026-10-10)

- Fix bug with "Save image" on a page portrait on some browsers
- Fix bug with page portrait trails playing on some long pages


## 0.1.26 (2026-10-08)

- At a walking together event, the scraps you collected on the walk now show up in a panel on the shared collage table, ready to place.
- Internet scraps opens faster with large collections while search and filters still find older scraps.
- You can now hide scraps from sites you don't want to see in the scraps site filter.
- Turn on sources in the scraps archive to see which site each run of scraps came from.
- Notices in the popup now go away once you open them, and on their own after a few views.


## 0.1.25 (2026-09-24)

- You can turn off milestone popups in Browser settings.
- Internet Commute now starts a fresh route after returning to home station.
- Internet Commute now keeps active riders together and gives each new train different stops.


## 0.1.24 (2026-08-27)

- Fix a bug with Wikipedia part showing up
- Browsing history now refreshes the current week, month, or year as new activity is recorded.
- Simplify setup end screen
- Settings now brings identity, data collection, new tab, project updates, experiments, and local data controls into one page.


## 0.1.23 (2026-08-19)

- Wikipedia now keeps your article-name consistent across tabs and counts each connected reader once across pages.
- Wikipedia shows other readers' live text selections in their cursor colors.
- Wikipedia editing sessions now stay separate from article-reading rooms.
- Testers can request beta access from their profile and choose which approved experiments to enable.
- Browsing history performance improvements
- Browsing history can be removed as the new tab page. Toggle it on/off at any time. In Safari, where new tabs can't be replaced, the history page suggests bookmarking or pinning it instead.
  ![History new tab choice during setup](/changelog/media/new-tab-setup.png)


## 0.1.22 (2026-08-11)

- Open History from every new tab or the popup to see time by site, active explorations, smaller places you returned to, daily cursor portraits, and a moving landscape of real browsing traces.
  ![Browsing history summary](/changelog/media/browsing-history.jpg)
- Presence controls and remote cursors now appear reliably in Firefox.
- Now available for Safari!
- Reduced WWO's impact on browser performance during long browsing sessions.

## 0.1.21 (2026-08-07)

- Keep newly collected activity queued when local storage temporarily fails.
- Tune Wikipedia patina
- See time by site, active explorations, smaller places you returned to, daily cursor portraits, and a moving landscape of real browsing traces.


## 0.1.20 (2026-07-23)

- Firefox now keeps one reliable browser-session identity without adding warnings to webpage consoles.
- Preserve pending typing sequences when an input loses focus (#262)
- Restored history no longer uploads again, while offline history in imported files stays queued to sync.
- Send bugs, ideas, and other feedback directly from the extension popup.
  ![Feedback button in the extension popup](/changelog/media/feedback-popup-button.png)
- Fix Wikipedia presence startup while keeping private identity keys out of page-facing payloads.
- Return to a site you haven't visited in over a month and a toast welcomes you back, showing how long it's been and a few of your past visit dates.


## 0.1.19 (2026-07-05)

- Restore Wikipedia link patina on pages with absolute article links
- Bug fixes with the keyboard collector (#217)


## 0.1.18 (2026-06-17)

- Reduced background CPU and storage work while collecting browsing activity.
- Stopped hidden inventory development features from observing and writing on every page.
- Preserved pending event uploads when upgrading existing local browsing databases.
- Stored click events sooner to avoid losing them during fast page exits.
- Cursor trails now render as smooth, hand-drawn ink strokes with tapered ends (perfect-freehand)
- Fixed the data collection settings panel to show local storage usage and stored event counts.


## 0.1.17 (2026-06-01)

- Make the Wikipedia jump portal ignore stale page presence so it only sends you to currently active readers.
- Keep Wikipedia chat handle article previews in sync after rerolling or changing your name.


## 0.1.16 (2026-05-29)

- Wikipedia chat: article-name hovercards now stay on-screen near the viewport edge instead of getting cut off. The reroll affordance is a dice icon, and on real article pages a pin-icon button lets you adopt the article you're reading as your name.


## 0.1.15 (2026-05-29)

- Wikipedia chat: a small chat panel on every Wikipedia page lets you talk live with whoever else is reading the same article. Open it from the presence pill or by pressing `/`. You get a random Wikipedia-article name (rerollable); names link to their article and show a hovercard preview on hover. Messages are live-only and never stored.
- Remote cursors now dim when a person's tab is blurred or hidden, so you can tell who's actively present.
- Announcements: important updates now surface as a page toast and a dismissible "from spencer" postcard in the popup, so you don't miss new features.
- Updated the store description to mention the social features (see who's here, Wikipedia chat); added `STORE_LISTING.md` with the full Chrome + Firefox listing copy.


## 0.1.9

### Patch Changes

- Updated dependencies [bdfa16f]
- Updated dependencies [cd467ce]
- Updated dependencies [6b0964f]
- Updated dependencies [8d34468]
  - playhtml@2.9.0
  - @playhtml/common@0.6.0
  - @playhtml/react@0.10.1

## 0.1.8

### Patch Changes

- Updated dependencies [b7fc2e6]
- Updated dependencies [09768d4]
- Updated dependencies [09768d4]
- Updated dependencies [09e380f]
- Updated dependencies [2d16755]
  - playhtml@2.8.0
  - @playhtml/react@0.10.0
  - @playhtml/common@0.5.0

## 0.1.7

### Patch Changes

- Updated dependencies [90fa88a]
  - playhtml@2.7.0
  - @playhtml/react@0.9.0

## 0.1.6

### Patch Changes

- Updated dependencies [1427a62]
- Updated dependencies [3e385c7]
- Updated dependencies [7cc91bd]
  - playhtml@2.6.0
  - @playhtml/common@0.4.0
  - @playhtml/react@0.8.0

## 0.1.5

### Patch Changes

- Updated dependencies [8580d25]
  - @playhtml/common@0.3.1
  - playhtml@2.5.1

## 0.1.4

### Patch Changes

- Updated dependencies [325bfde]
- Updated dependencies [60666b0]
  - playhtml@2.5.0
  - @playhtml/common@0.3.0
  - @playhtml/react@0.7.0

## 0.1.3

### Patch Changes

- Updated dependencies [162cfe9]
- Updated dependencies [09298ae]
  - @playhtml/common@0.2.1
  - playhtml@2.4.1
  - @playhtml/react@0.6.1

## 0.1.2

### Patch Changes

- Updated dependencies [335af8b]
- Updated dependencies [aa19771]
- Updated dependencies [335af8b]
  - @playhtml/react@0.6.0
  - playhtml@2.4.0

## 0.1.1

### Patch Changes

- Updated dependencies [639c9b3]
  - playhtml@2.3.0
  - @playhtml/common@0.2.0
  - @playhtml/react@0.5.2
