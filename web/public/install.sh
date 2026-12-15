#!/bin/bash
# Installs a published macOS build: reads the DMG saved after website sign-in and verifies its SHA-256
# against the public download manifest, copies the app to /Applications and opens it. Safe to run again (it updates).
#
#   curl -fsSL https://abliterato.com/install.sh | bash
#
# Options (environment):
#   ABLITERATO_DMG=FILE      use this signed-in browser download instead of looking in ~/Downloads
#   ABLITERATO_APP_DIR=DIR   install into DIR instead of /Applications (falls back to ~/Applications if not writable)
#   ABLITERATO_NO_OPEN=1     do not open the app afterwards
#
# Every line of output is plain text; the last line is "ABLITERATO_INSTALL_OK <path>" on success. Errors start with
# "error:" and exit non-zero. The script needs no sudo and installs nothing else.
set -euo pipefail

MIN_MACOS=14
NEED_GB=45

fail() {
  echo "error: $*" >&2
  exit 1
}

[[ "$(uname -s)" == "Darwin" ]] || fail "This installer is for macOS. See the platform downloads at https://abliterato.com/."
[[ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" == "1" ]] || fail "Abliterato requires Apple silicon (M1 or later) on macOS."
platform=macos-arm64
os="$(sw_vers -productVersion)"
[[ "${os%%.*}" -ge "$MIN_MACOS" ]] || fail "Abliterato needs macOS $MIN_MACOS or later (this Mac has $os)."

mem_gb=$(($(sysctl -n hw.memsize) / 1073741824))
free_gb=$(df -g "$HOME" | awk 'NR==2 {print $4}')
echo "Mac: macOS $os, ${mem_gb} GB memory, ${free_gb} GB free"
[[ "$mem_gb" -ge 32 ]] || echo "warning: 32 GB of memory is recommended; this Mac has ${mem_gb} GB and will be slow or run out of memory."
[[ "$free_gb" -ge "$NEED_GB" ]] || echo "warning: the models need about ${NEED_GB} GB free; this Mac has ${free_gb} GB. The app will install, but Setup cannot finish until space is freed."

dest="${ABLITERATO_APP_DIR:-/Applications}"
if ! mkdir -p "$dest" 2>/dev/null || [[ ! -w "$dest" ]]; then
  [[ -z "${ABLITERATO_APP_DIR:-}" ]] || fail "cannot write to $dest"
  dest="$HOME/Applications"
  mkdir -p "$dest"
fi
app="$dest/Abliterato.app"

tmp="$(mktemp -d "${TMPDIR:-/tmp}/abliterato-install.XXXXXX")"
mount=""
stage=""
lock=""
cleanup() {
  [[ -z "$mount" ]] || hdiutil detach "$mount" -quiet -force >/dev/null 2>&1 || true
  if [[ -n "$stage" ]]; then
    if [[ -e "$stage/previous.app" && ! -e "$app" ]]; then
      mv "$stage/previous.app" "$app" || { echo "error: restore the previous app from $stage/previous.app" >&2; return; }
    fi
    rm -rf "$stage"
  fi
  [[ -z "$lock" ]] || rmdir "$lock" || true
  rm -rf "$tmp"
}
trap cleanup EXIT

if [[ -n "${ABLITERATO_RELEASE_BASE:-}" ]]; then
  filename=Abliterato.dmg
  if [[ -n "${ABLITERATO_RELEASE_VERSION:-}" ]]; then
    [[ "$ABLITERATO_RELEASE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "invalid release version"
    filename="Abliterato-$ABLITERATO_RELEASE_VERSION-$platform.dmg"
  fi
  dmg_url="$ABLITERATO_RELEASE_BASE/$filename"
  curl -fsSL --retry 3 "$ABLITERATO_RELEASE_BASE/SHA256SUMS" -o "$tmp/SHA256SUMS" || fail "could not download checksums"
  want="$(awk -v name="$filename" '$2 == name {print $1; exit}' "$tmp/SHA256SUMS")"
  if [[ -n "${ABLITERATO_DMG:-}" ]]; then
    cp "$ABLITERATO_DMG" "$tmp/Abliterato.dmg" || fail "could not copy the downloaded DMG"
  else
    curl -fL --retry 3 --retry-delay 2 -C - -sS -o "$tmp/Abliterato.dmg" "$dmg_url" || fail "could not download the DMG"
  fi
else
  curl -fsSL --retry 3 https://abliterato.com/downloads.json -o "$tmp/downloads.json" || fail "could not read the download manifest"
  version="$(plutil -extract "$platform.version" raw "$tmp/downloads.json")" || fail "no published build for $platform"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "invalid published version"
  filename="Abliterato-$version-$platform.dmg"
  downloaded="${ABLITERATO_DMG:-$HOME/Downloads/$filename}"
  want="$(plutil -extract "$platform.sha256" raw "$tmp/downloads.json")" || fail "missing $platform checksum"
  if [[ ! -s "$downloaded" ]]; then
    open "https://abliterato.com/downloads/$filename" || true
    fail "Sign in in your browser, save $filename, then run this installer again. Set ABLITERATO_DMG if you saved it outside Downloads."
  fi
  cp "$downloaded" "$tmp/Abliterato.dmg" || fail "could not read $downloaded"
fi
[[ "$want" =~ ^[0-9a-f]{64}$ ]] || fail "invalid checksum in the release manifest"
got="$(shasum -a 256 "$tmp/Abliterato.dmg" | awk '{print $1}')"
[[ -n "$want" && "$want" == "$got" ]] || fail "checksum mismatch (expected ${want:-none}, got $got). Nothing was installed."
echo "Checksum ok: $got"

mount="$tmp/mnt"
mkdir "$mount"
hdiutil attach "$tmp/Abliterato.dmg" -nobrowse -readonly -noautoopen -mountpoint "$mount" -quiet || fail "could not open the DMG"
[[ -d "$mount/Abliterato.app" ]] || fail "the DMG does not contain Abliterato.app"
[[ "$(/usr/bin/lipo -archs "$mount/Abliterato.app/Contents/MacOS/Abliterato")" == arm64 ]] || fail "expected an Apple silicon application in the DMG"

mkdir "$dest/.abliterato-install.lock" 2>/dev/null || fail "another installation holds $dest/.abliterato-install.lock"
lock="$dest/.abliterato-install.lock"
stage="$(mktemp -d "$dest/.abliterato-stage.XXXXXX")"
ditto "$mount/Abliterato.app" "$stage/new.app"
codesign --verify --deep --strict "$stage/new.app" 2>/dev/null || fail "the downloaded app failed its code signature check; the existing app was not replaced"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$stage/new.app/Contents/Info.plist")" == com.abliterato.desktop ]] || fail "unexpected app in the DMG"

if pgrep -f "$app/Contents/MacOS/" >/dev/null 2>&1; then
  echo "Quitting the running Abliterato..."
  osascript -e 'tell application id "'"$(defaults read "$app/Contents/Info" CFBundleIdentifier)"'" to quit' >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    pgrep -f "$app/Contents/MacOS/" >/dev/null 2>&1 || break
    sleep 1
  done
  ! pgrep -f "$app/Contents/MacOS/" >/dev/null 2>&1 || fail "Abliterato is still running. Quit it and run this again."
fi

echo "Installing to $app..."
if [[ -e "$app" ]]; then mv "$app" "$stage/previous.app"; fi
mv "$stage/new.app" "$app"

version="$(defaults read "$app/Contents/Info" CFBundleShortVersionString 2>/dev/null || echo unknown)"
echo "Installed Abliterato $version."
if [[ -z "${ABLITERATO_NO_OPEN:-}" ]]; then
  open "$app" || echo "warning: could not open the app; open it from $dest."
  echo "Abliterato is open. Press Install in Setup for the one-time, resumable model download."
fi
echo "ABLITERATO_INSTALL_OK $app"
