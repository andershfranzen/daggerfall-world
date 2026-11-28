#!/usr/bin/env bash
# Regenerate the packaged icons from build/icon.svg. Needs rsvg-convert (librsvg) and ImageMagick.
# electron-builder derives the macOS .icns from build/icon.png on the macOS runner.
set -euo pipefail
cd "$(dirname "$0")/../build"
rsvg-convert -w 1024 -h 1024 icon.svg -o icon.png
mkdir -p icons
for s in 16 24 32 48 64 128 256 512; do rsvg-convert -w "$s" -h "$s" icon.svg -o "icons/${s}x${s}.png"; done
magick icons/16x16.png icons/24x24.png icons/32x32.png icons/48x48.png icons/64x64.png icons/128x128.png icons/256x256.png icon.ico
cp icons/256x256.png ../renderer/icon.png
