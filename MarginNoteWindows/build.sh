#!/usr/bin/env bash
# 交叉编译 Windows x64 单文件 exe（内嵌全部 web 资源与 OCR 模型）
set -euo pipefail
cd "$(dirname "$0")"
./sync-assets.sh
# 图标 / 版本信息资源（resource_windows_amd64.syso 已随工程提供；缺失时尝试用 goversioninfo 重新生成）
if [ ! -f resource_windows_amd64.syso ]; then
  if command -v goversioninfo >/dev/null 2>&1 || [ -x "$(go env GOPATH)/bin/goversioninfo" ]; then
    GI="$(command -v goversioninfo || echo "$(go env GOPATH)/bin/goversioninfo")"
    "$GI" -icon=icon.ico -o=resource_windows_amd64.syso -platform-specific=false \
      -product-version=3.6.0.0 -file-version=3.6.0.0 versioninfo.json
  fi
fi
mkdir -p dist
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-H=windowsgui -s -w" -o dist/MarginNote.exe .
echo "built: $(pwd)/dist/MarginNote.exe ($(du -h dist/MarginNote.exe | cut -f1))"
