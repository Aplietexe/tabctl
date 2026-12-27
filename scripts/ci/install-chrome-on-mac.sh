#!/usr/bin/env bash
# Puts the newest Chrome in the place of the one that a Mac of GitHub comes with. Homebrew leaves an older one there, and
# then it replaces itself in the middle of a check.
set -euo pipefail
image=$(mktemp -d)/chrome.dmg
disk=$(mktemp -d)
curl -fsSL https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg -o "$image"
hdiutil attach "$image" -nobrowse -readonly -quiet -mountpoint "$disk"
sudo rm -rf '/Applications/Google Chrome.app'
cp -R "$disk/Google Chrome.app" /Applications/
hdiutil detach "$disk" -quiet
exec defaults read '/Applications/Google Chrome.app/Contents/Info' CFBundleShortVersionString
