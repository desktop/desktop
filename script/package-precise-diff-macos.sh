#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ "$(uname -s)" != Darwin ]]; then
  echo "This installer must be built on macOS." >&2
  exit 1
fi

case "$(node -p 'process.arch')" in
  arm64|x64) arch="$(node -p 'process.arch')" ;;
  *) echo "Unsupported Node.js architecture." >&2; exit 1 ;;
esac

export RELEASE_CHANNEL=development
export npm_config_arch="$arch"
export TARGET_ARCH="$arch"
unset DESKTOP_SKIP_PACKAGE

# Use the standalone renderer, not the development webpack server. Package
# with the development bundle ID and ad-hoc signature, alongside the official app.
npm run compile:prod
NODE_ENV=development ./node_modules/.bin/ts-node \
  -P script/tsconfig.json script/build.ts

app_name='GitHub Desktop-dev.app'
bundle="dist/GitHub Desktop-dev-darwin-${arch}/${app_name}"
binary="${bundle}/Contents/MacOS/GitHub Desktop-dev"
test -x "$binary"
codesign --verify --deep --strict "$bundle"
[[ "$(lipo -archs "$binary")" == "$([[ "$arch" == x64 ]] && echo x86_64 || echo arm64)" ]]

version="$(node -p 'require("./app/package.json").version')"
output="$PWD/dist/precise-diff"
dmg="GitHub-Desktop-Precise-Diff-${version}-${arch}.dmg"
staging="$(mktemp -d)"
trap 'rm -rf "$staging"' EXIT
mkdir -p "$output"
ditto "$bundle" "$staging/$app_name"
ln -s /Applications "$staging/Applications"
hdiutil create -ov -fs HFS+ -format UDZO -volname 'GitHub Desktop Precise Diff' \
  -srcfolder "$staging" "$output/$dmg"
hdiutil verify "$output/$dmg"
(cd "$output" && shasum -a 256 "$dmg" > "${dmg}.sha256")
