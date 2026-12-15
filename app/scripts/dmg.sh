#!/bin/bash
# Builds a versioned, architecture-specific DMG from dist/Abliterato.app.
#   ABIMG_DMG_NO_LAYOUT=1   skip the Finder (osascript) layout step, for headless builds
#   APPLE_SIGNING_IDENTITY  sign the DMG; with APPLE_ID/APPLE_TEAM_ID/APPLE_APP_PASSWORD also notarize + staple it
set -euo pipefail
cd "$(dirname "$0")/.."
DIST="${ABIMG_PACKAGE_DIST:-dist}"
APP="$DIST/Abliterato.app"; VOL=Abliterato
[[ -d "$APP" ]] || { echo "error: $APP missing; run: bun run --cwd app package" >&2; exit 1; }
case "$(/usr/bin/lipo -archs "$APP/Contents/MacOS/Abliterato")" in
  arm64) target=macos-arm64 ;;
  *) echo "error: macOS packages must contain only an Apple silicon (arm64) executable" >&2; exit 1 ;;
esac
version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")"
name="$(bun scripts/archive-name.ts "$target" "$version")"
work="$(mktemp -d "$DIST/.dmg-XXXXXX")"
RW="$work/writable.dmg"; STAGE="$work/contents"; OUT="$work/$name"; DEV=""; MNT=""
cleanup() {
  if [[ -n "$DEV" ]]; then hdiutil detach "$DEV" -quiet 2>/dev/null || true; fi
  if [[ -n "${ABIMG_DMG_NO_LAYOUT:-}" && -n "$MNT" ]]; then rmdir "$MNT" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT
# hdiutil reports "Resource busy" (16) while Spotlight or Finder still holds a new volume, most often on CI runners.
retry() { local n; for n in 1 2 3 4 5; do "$@" && return 0; sleep $((n * 3)); done; "$@"; }
mkdir -p "$STAGE/.background"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
if [[ -f build/dmg-background@2x.png ]]; then
  tiffutil -cathidpicheck build/dmg-background.png build/dmg-background@2x.png -out "$STAGE/.background/background.tiff" 2>/dev/null \
    || cp build/dmg-background.png "$STAGE/.background/background.tiff"
fi
cp build/icon.icns "$STAGE/.VolumeIcon.icns"
retry hdiutil create -volname "$VOL" -srcfolder "$STAGE" -ov -quiet -format UDRW -fs HFS+ "$RW"
MNT="/Volumes/$VOL"
mount_args=()
if [[ -n "${ABIMG_DMG_NO_LAYOUT:-}" ]]; then
  MNT="$(mktemp -d "${TMPDIR:-/tmp}/abliterato-volume.XXXXXX")"
  mount_args=(-mountpoint "$MNT")
fi
DEV="$(hdiutil attach -readwrite -noverify -noautoopen ${mount_args[@]+"${mount_args[@]}"} "$RW" | awk '/^\/dev\// {print $1; exit}')"
command -v SetFile >/dev/null 2>&1 && SetFile -a C "$MNT" || true   # custom volume icon flag (Xcode tools)
if [[ -z "${ABIMG_DMG_NO_LAYOUT:-}" ]]; then
  osascript <<EOF || echo "warning: Finder layout skipped" >&2
tell application "Finder"
  tell disk "$VOL"
    open
    set current view of container window to icon view
    set toolbar visible of container window to false
    set statusbar visible of container window to false
    set the bounds of container window to {120, 120, 780, 520}
    set opts to the icon view options of container window
    set arrangement of opts to not arranged
    set icon size of opts to 128
    set text size of opts to 13
    set background picture of opts to file ".background:background.tiff"
    set position of item "Abliterato.app" of container window to {160, 190}
    set position of item "Applications" of container window to {500, 190}
    close
    open
    update without registering applications
    delay 1
    close
  end tell
end tell
EOF
fi
sync
retry hdiutil detach "$DEV" -quiet || hdiutil detach "$DEV" -force -quiet; DEV=""
hdiutil convert "$RW" -quiet -format ULFO -o "$OUT"
if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  codesign --sign "$APPLE_SIGNING_IDENTITY" --timestamp "$OUT"
  if [[ -n "${APPLE_ID:-}" && -n "${APPLE_TEAM_ID:-}" && -n "${APPLE_APP_PASSWORD:-}" ]]; then
    xcrun notarytool submit "$OUT" --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_APP_PASSWORD" --wait
    xcrun stapler staple "$OUT"
  fi
fi
hdiutil verify -quiet "$OUT"
mv -f "$OUT" "$DIST/$name"
echo "built $DIST/$name ($(du -h "$DIST/$name" | cut -f1)) sha256 $(shasum -a 256 "$DIST/$name" | cut -d' ' -f1)"
