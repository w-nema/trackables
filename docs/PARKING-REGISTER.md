# `trackables` Parking Register

Standing rule: bug fixes take priority over feature to-dos, and every identified defect or to-do is recorded here before or alongside its resolution.

## OPEN (0)

*(None currently open.)*

## FIXED (3)

### TRK-01
- **Item.** `#runtime-drop-probe` (`dropProbeCollector` in `site/app.js`) did not receive `location: { pathname: currentPathname }` or `notifyRouteChange()` on SPA route switches, causing its emitted events to retain the initial pathname after a visitor clicked SPA route buttons in Station 1.
- **Status.** **FIXED 2026-12-21** — initialized `dropProbeCollector` with `{ pathname: currentPathname }` and invoked `dropProbeCollector.notifyRouteChange({ pathname: currentPathname })` on `.spa-route-btn` clicks.
- **Source.** `site/app.js`

### TRK-02
- **Item.** `site/concepts.html` did not listen to `window`'s `storage` event, so events appended or cleared in another open tab (e.g., `site/index.html`) were not reflected in `#concepts-live-log` until manual reload. Also widened `site/app.js`'s `storage` listener to handle `e.key === null` (`localStorage.clear()`).
- **Status.** **FIXED 2026-12-21** — imported `MIRROR_STORAGE_KEY` in `site/concepts.html` and added a `storage` event listener calling `renderMirrored(readMirroredEvents())`; updated `site/app.js` to handle `e.key === null`.
- **Source.** `site/concepts.html`, `site/app.js`

### TRK-03
- **Item.** Browser DevTools' Application → Local Storage preview can appear stale while interacting with the Playground, making it harder for visitors to verify that persisted JSON matches the Events tab.
- **Status.** **FIXED 2026-12-21** — added a live `localStorage` tab (`#panel-storage`), raw byte/entry count + sync timestamp indicator (`#pill-storage-sync`), and manual `Refresh now` button in `site/index.html` and `site/app.js`.
- **Source.** `site/index.html`, `site/app.js`
