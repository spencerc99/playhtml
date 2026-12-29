#!/bin/bash
# ABOUTME: Builds the Firefox extension and puts it in the local Zen browser for daily use.
# ABOUTME: Replaces an installed copy in place; opens Zen's install prompt when there is none.

set -euo pipefail

cd "$(dirname "$0")/.."

EXTENSION_ID="we-were-online@spencerchang.com"
ZEN_PROFILES="${ZEN_PROFILES:-$HOME/Library/Application Support/zen/Profiles}"
XPI="$PWD/dist/we-were-online-dev.xpi"

bunx wxt build -b firefox
rm -f "$XPI"
(cd dist/firefox-mv2 && zip -qr "$XPI" .)

installed=0
for profile in "$ZEN_PROFILES"/*/; do
  target="${profile}extensions/$EXTENSION_ID.xpi"
  [ -f "$target" ] || continue
  if ! grep -qs 'user_pref("xpinstall.signatures.required", *false)' "${profile}prefs.js" "${profile}user.js"; then
    echo "Zen would refuse this build. In about:config, set xpinstall.signatures.required to false, then run this again."
    exit 1
  fi
  # Rename into place so an open Zen never reads a half-written file.
  cp "$XPI" "$target.new"
  mv "$target.new" "$target"
  echo "Updated $(basename "$profile"). Restart Zen to use the new build."
  installed=1
done

if [ "$installed" -eq 0 ]; then
  echo "Not installed in Zen yet. Click Add in Zen; later runs won't ask."
  open -a Zen "$XPI"
fi
