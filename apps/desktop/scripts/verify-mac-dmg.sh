#!/bin/bash
# Validate the actual drag-to-Applications installation, not the staging directory.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "$(uname -s)" == Darwin ]]
case "$TARGET_ARCH" in
  x64) cpu=x86_64 ;;
  arm64) cpu=arm64 ;;
  *) exit 2 ;;
esac
[[ "$(uname -m)" == "$cpu" ]]
version="$(node -p 'require("./package.json").version')"
image="GatedSpace-$version-mac-$TARGET_ARCH.dmg"
test -s "release/$image"
hdiutil verify "release/$image"
root="$(mktemp -d "$RUNNER_TEMP/gatedspace-install.XXXXXXXX")"
mount="$root/Volume"
mkdir -p "$mount" "$root/Test Applications"
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "release/$image"
trap 'hdiutil detach "$mount"' EXIT
[[ "$(readlink "$mount/Applications")" == "/Applications" ]]
failed=0
test -s "$mount/.DS_Store"
for background in "$mount"/.background* "$mount"/.background/*; do
  [[ -f "$background" ]] || continue
  if cmp -s "$background" .cache/mac-installer/GatedSpace.tiff; then
    cp "$background" "release/public-smoke-$TARGET_ARCH-installer.tiff"
    cp .cache/mac-installer/installer-1x.png "release/public-smoke-$TARGET_ARCH-installer.png"
    cp .cache/mac-installer/installer-2x.png "release/public-smoke-$TARGET_ARCH-installer@2x.png"
    break
  fi
done
if [[ ! -s "release/public-smoke-$TARGET_ARCH-installer.png" ]]; then
  ls -la "$mount"
  echo "Missing installer artwork" >&2
  failed=1
else
  echo "PASS mounted Finder layout matches the GatedSpace Retina artwork"
fi
export MAC_TEST_APP="$root/Test Applications/GatedSpace.app"
ditto "$mount/GatedSpace.app" "$MAC_TEST_APP"
hdiutil detach "$mount"
trap - EXIT

plist="$MAC_TEST_APP/Contents/Info.plist"
plist_value() { /usr/libexec/PlistBuddy -c "Print :$1" "$plist"; }
[[ "$(plist_value CFBundleIdentifier)" == com.gatedmind.gatedspace ]]
[[ "$(plist_value CFBundleShortVersionString)" == "$version" ]]
[[ "$(plist_value LSMinimumSystemVersion)" == 15.0 ]]
bin="$MAC_TEST_APP/Contents/MacOS/GatedSpace"
resources="$MAC_TEST_APP/Contents/Resources"
icon="$(plist_value CFBundleIconFile)"
icon="$resources/${icon%.icns}.icns"
test -s "$icon"
if cmp -s "$icon" src/resources/build/icons/icon.icns; then
  echo "Unexpected upstream icon in the Mac bundle" >&2
  exit 1
fi
sips -s format png "$icon" --out "$root/Finder.png" >/dev/null
sips -Z 128 "$root/Finder.png" --out "release/public-smoke-$TARGET_ARCH-icon.png" >/dev/null
[[ "$(lipo -archs "$bin")" == "$cpu" ]]
codesign --verify --deep --strict --verbose=2 "$MAC_TEST_APP"
codesign --display --verbose=3 "$MAC_TEST_APP" 2>&1 | grep -F 'Signature=adhoc'
for file in "$resources/resources/bin/superset" "$resources/app.asar.unpacked/node_modules/@duckdb/node-bindings-darwin-$TARGET_ARCH/duckdb.node"; do
  lipo "$file" -verify_arch "$cpu"
done
echo "PASS mounted, copied and verified GatedSpace $version ($cpu)"
# Report both sets of results on a failed job. Neither may fail on release.
ELECTRON_RUN_AS_NODE=1 "$bin" scripts/verify-mac-native.cjs | tee "$root/native.log" || failed=1
grep -q '^PASS native SQLite query and interactive zsh PTY$' "$root/native.log" || failed=1
report="release/public-smoke-$TARGET_ARCH.json"
[[ ! -e "$report" ]] || { echo "Expected a clean test directory" >&2; exit 1; }
bun build scripts/verify-public-startup.ts --target node --outfile "$root/verify.mjs"
node "$root/verify.mjs" || failed=1
# A parent process can exit with its child's status during teardown on Mac.
# Only a newly written report from the final step proves the UI suite ran.
[[ -s "$report" ]] || { echo "Packaged startup did not complete on $cpu" >&2; exit 1; }
node - "$report" <<'JS'
const assert = require('node:assert/strict');
const report = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'));
assert.equal(report.arch, process.env.TARGET_ARCH);
assert.equal(report.passed, true);
for (const check of ['apple-git', 'clean-profile', 'local-backend', 'plain-folder',
  'install-codex-cli', 'install-claude-code', 'layout-switch-and-persist',
  'mac-agent-launcher-no-ollama']) assert(report.checks.includes(check), check);
console.log('PASS complete Mac report', report.checks.length, 'checks');
JS
[[ "$failed" == 0 ]]
(cd release && shasum -a 256 "$image" | tee "$image.sha256" && shasum -a 256 -c "$image.sha256")
