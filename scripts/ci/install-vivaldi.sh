#!/usr/bin/env bash
# Installs Vivaldi on Debian or Ubuntu, and on macOS. For Windows: install-vivaldi.ps1
set -euo pipefail
if [ "$(uname)" = Darwin ]; then
  # From where Vivaldi updates itself. Homebrew's can be older, and then it replaces itself in the middle of a check.
  feed=$(curl -fsS https://update.vivaldi.com/update/1.0/public/mac/appcast.xml)
  url=$(grep -o 'https://[^"]*universal\.tar\.xz' <<<"$feed" | sed -n 1p)
  curl -fsSL "$url" | tar -xJ -C /Applications
  exec defaults read /Applications/Vivaldi.app/Contents/Info CFBundleShortVersionString
fi
curl -fsS https://repo.vivaldi.com/archive/linux_signing_key.pub | gpg --dearmor | sudo tee /usr/share/keyrings/vivaldi.gpg >/dev/null
echo "deb [signed-by=/usr/share/keyrings/vivaldi.gpg arch=amd64] https://repo.vivaldi.com/archive/deb/ stable main" | sudo tee /etc/apt/sources.list.d/vivaldi.list >/dev/null
sudo apt-get update -qq
sudo apt-get install -y -qq vivaldi-stable
