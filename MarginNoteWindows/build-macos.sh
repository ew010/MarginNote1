#!/usr/bin/env bash
# 交叉编译 macOS 通用二进制（Apple Silicon + Intel）并组装成 MarginNote.app
# 可在 Linux / macOS 上执行：需要 Go 1.21+ 与 makefat（go install github.com/randall77/makefat@latest）
set -euo pipefail
cd "$(dirname "$0")"
./sync-assets.sh

mkdir -p dist
APP="dist/MarginNote.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

for arch in arm64 amd64; do
  GOOS=darwin GOARCH=$arch CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o "dist/.build-$arch" .
done

if command -v makefat >/dev/null 2>&1; then
  makefat "$APP/Contents/MacOS/MarginNote" "dist/.build-arm64" "dist/.build-amd64"
elif command -v lipo >/dev/null 2>&1; then
  lipo -create -output "$APP/Contents/MacOS/MarginNote" "dist/.build-arm64" "dist/.build-amd64"
else
  echo "缺少 makefat / lipo：go install github.com/randall77/makefat@latest" >&2
  exit 1
fi
rm -f dist/.build-arm64 dist/.build-amd64
chmod 755 "$APP/Contents/MacOS/MarginNote"

cp macos/Info.plist "$APP/Contents/Info.plist"
cp AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
printf 'APPL????' > "$APP/Contents/PkgInfo"

echo "built: $(pwd)/$APP ($(du -sh "$APP" | cut -f1))"
echo "提示：本地（macOS 上）可用 codesign --force --deep --sign - \"$APP\" 做 ad-hoc 签名"
