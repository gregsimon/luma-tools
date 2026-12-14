#!/bin/sh
# Builds the Claude desktop extension: public/luma1/mcp/luma-beats.mcpb (a zip with manifest.json,
# the server and its node_modules; Claude desktop brings its own Node.js).
#
#   sh build_mcpb.sh            uses this folder's node_modules (run `npm ci` first if there is none)
#   sh build_mcpb.sh --fresh    installs the dependencies from package-lock.json into the build (needs npm's registry)
#
# Then check it with Anthropic's tool, if you have it: npx @anthropic-ai/mcpb validate manifest.json
set -eu
cd "$(dirname "$0")"
OUT_DIR=../../public/luma1/mcp
OUT="$OUT_DIR/luma-beats.mcpb"

# The three version numbers must agree
V_PKG=$(node -p "require('./package.json').version")
V_MAN=$(node -p "require('./manifest.json').version")
V_SRV=$(sed -n "s/^const VERSION = '\([^']*\)'.*/\1/p" server.mjs)
if [ "$V_PKG" != "$V_MAN" ] || [ "$V_PKG" != "$V_SRV" ]; then
  echo "version mismatch: package.json $V_PKG, manifest.json $V_MAN, server.mjs $V_SRV" >&2; exit 1
fi
node --check server.mjs

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
cp manifest.json server.mjs package.json package-lock.json README.md LICENSE icon.png "$STAGE/"
if [ "${1:-}" = "--fresh" ]; then
  (cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
else
  [ -d node_modules ] || { echo "no node_modules: run npm ci here, or use --fresh" >&2; exit 1; }
  npm ls --omit=dev --all >/dev/null || { echo "node_modules doesn't match package-lock.json: run npm ci" >&2; exit 1; }
  cp -R node_modules "$STAGE/"
fi
rm -f "$STAGE/package-lock.json"
rm -rf "$STAGE/node_modules/.bin" "$STAGE/node_modules/.cache" "$STAGE/node_modules/.package-lock.json"
find "$STAGE" \( -name .DS_Store -o -name '*.map' \) -delete

mkdir -p "$OUT_DIR"
rm -f "$OUT"
OUT_ABS="$(cd "$OUT_DIR" && pwd)/luma-beats.mcpb"
(cd "$STAGE" && zip -qr -9 -X "$OUT_ABS" .)
echo "built $OUT ($(du -h "$OUT" | cut -f1), version $V_PKG)"
