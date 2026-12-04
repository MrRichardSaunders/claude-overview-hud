#!/bin/sh
# Build the docked window: one Swift file, no Xcode project. Needs the Xcode
# command line tools (xcode-select --install).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
app="$here/build/Ember HUD.app"
mkdir -p "$here/build"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
swiftc -swift-version 5 -O -o "$app/Contents/MacOS/EmberHUD" "$here/EmberHUD.swift" -framework AppKit -framework WebKit
cp "$here/../band.html" "$app/Contents/Resources/band.html"
# The feed's scripts and the mod's drawing code travel inside the app, laid out
# as they are in the repo, so the built app can be moved anywhere.
mkdir -p "$app/Contents/Resources/everywhere" "$app/Contents/Resources/hooks"
cp "$here"/../*.mjs "$app/Contents/Resources/everywhere/"
cp "$here/../../hooks/model.ts" "$here/../../hooks/svg.ts" "$app/Contents/Resources/hooks/"
cat > "$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Ember HUD</string>
  <key>CFBundleDisplayName</key><string>Ember HUD</string>
  <key>CFBundleIdentifier</key><string>dev.emberhud.docked</string>
  <key>CFBundleExecutable</key><string>EmberHUD</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.5.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
EOF
# Signed ad hoc unless EMBER_SIGN names an identity (as `security find-identity -v -p codesigning`
# lists them). macOS ties the Accessibility permission to the signature: an ad hoc one changes
# with every build, so the permission has to be given again; a named identity keeps it.
codesign --force --sign "${EMBER_SIGN:--}" "$app" >/dev/null 2>&1 || codesign --force --sign - "$app" >/dev/null 2>&1 || true
echo "$app"
