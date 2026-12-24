---
"playhtml": patch
---

Fix edits and events around a lost connection. In Firefox, the last changes made right before leaving a page are now sent. `dispatchPlayEvent` no longer throws while the connection is being re-established; the event is dropped, as it already was when offline. The `onError` option now runs, once per outage, when playhtml cannot connect.
