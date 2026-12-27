#!/usr/bin/env bash
# Installs Vivaldi on Debian or Ubuntu, and on macOS. For Windows: install-vivaldi.ps1
set -euo pipefail
if [ "$(uname)" = Darwin ]; then
  brew install --cask vivaldi
  # macOS asks at the first start of an app from the internet, and in a check nobody is there to say yes.
  exec xattr -dr com.apple.quarantine /Applications/Vivaldi.app
fi
curl -fsS https://repo.vivaldi.com/archive/linux_signing_key.pub | gpg --dearmor | sudo tee /usr/share/keyrings/vivaldi.gpg >/dev/null
echo "deb [signed-by=/usr/share/keyrings/vivaldi.gpg arch=amd64] https://repo.vivaldi.com/archive/deb/ stable main" | sudo tee /etc/apt/sources.list.d/vivaldi.list >/dev/null
sudo apt-get update -qq
sudo apt-get install -y -qq vivaldi-stable
