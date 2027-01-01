#!/usr/bin/env bash
# 把 Android 工程里共用的 web 资源同步到 Windows 工程（构建前执行）
set -euo pipefail
cd "$(dirname "$0")"
SRC="../MarginNoteAndroid/app/src/main/assets"
if [ ! -d "$SRC" ]; then
  echo "找不到 $SRC" >&2
  exit 1
fi
rm -rf webassets
cp -r "$SRC" webassets
echo "synced webassets ($(du -sh webassets | cut -f1))"
