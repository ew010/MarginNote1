#!/usr/bin/env python3
"""由 icon-256.png 生成 macOS 应用图标 AppIcon.icns（PNG 编码的多尺寸 ICNS）。"""
import io
import os
import struct

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "MarginNoteAndroid", "app", "src", "main", "assets", "icon-256.png")
OUT = os.path.join(HERE, "AppIcon.icns")

# icns 条目类型 -> 像素尺寸
ENTRIES = [
    (b"icp4", 16),   # 16x16
    (b"icp5", 32),   # 32x32
    (b"icp6", 64),   # 64x64
    (b"ic07", 128),  # 128x128
    (b"ic08", 256),  # 256x256
    (b"ic09", 512),  # 512x512
    (b"ic10", 1024), # 512x512@2x
    (b"ic11", 32),   # 16x16@2x
    (b"ic12", 64),   # 32x32@2x
    (b"ic13", 256),  # 128x128@2x
    (b"ic14", 512),  # 256x256@2x
]


def main():
    src = Image.open(SRC).convert("RGBA")
    body = b""
    seen = {}
    for kind, size in ENTRIES:
        im = src if src.size == (size, size) else src.resize((size, size), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        data = buf.getvalue()
        body += kind + struct.pack(">I", 8 + len(data)) + data
        seen[kind.decode()] = (size, len(data))
    icns = b"icns" + struct.pack(">I", 8 + len(body)) + body
    with open(OUT, "wb") as f:
        f.write(icns)
    print("wrote", OUT, len(icns), "bytes;", seen)


if __name__ == "__main__":
    main()
