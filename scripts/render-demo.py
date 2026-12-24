#!/usr/bin/env python3
"""Render docs/demo.svg from a real `agentlint check examples/bad` run."""

from __future__ import annotations

import html
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "docs" / "demo.svg"
COMMAND = "agentlint check examples/bad --fail-on never"


def color_for(line: str) -> str:
    if ": error " in line:
        return "#ff7b72"
    if ": warning " in line:
        return "#d29922"
    if line.startswith("  fix:"):
        return "#8b949e"
    if line.startswith("agentlint:"):
        return "#79c0ff"
    return "#e6edf3"


def main() -> int:
    result = subprocess.run(
        [sys.executable, "-m", "agentlint", "check", "examples/bad", "--fail-on", "never"],
        cwd=ROOT,
        check=False,
        capture_output=True,
        text=True,
    )
    body = result.stdout.rstrip("\n")
    if result.returncode not in {0, 1} or "AGL-PATH-001" not in body:
        sys.stderr.write(result.stderr or body or "agentlint produced no demo output\n")
        return 1

    lines = [f"$ {COMMAND}", *body.splitlines()]
    font_size = 14
    line_height = 22
    pad_x = 24
    pad_top = 52
    pad_bottom = 24
    longest = max(len(line) for line in lines)
    width = max(980, pad_x * 2 + int(longest * font_size * 0.62))
    height = pad_top + pad_bottom + line_height * len(lines)
    rows = []
    for index, line in enumerate(lines):
        y = pad_top + index * line_height
        fill = "#7ee787" if index == 0 else color_for(line)
        rows.append(f'<text x="{pad_x}" y="{y}" fill="{fill}">{html.escape(line)}</text>')

    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" """
    svg += f"""viewBox="0 0 {width} {height}" role="img" """
    svg += """aria-label="agentlint terminal output for examples/bad">
  <rect width="100%" height="100%" rx="12" fill="#0d1117"/>
  <circle cx="22" cy="22" r="6" fill="#ff5f56"/>
  <circle cx="42" cy="22" r="6" fill="#ffbd2e"/>
  <circle cx="62" cy="22" r="6" fill="#27c93f"/>
  <text x="86" y="27" fill="#8b949e" font-size="12" """
    svg += """font-family="ui-sans-serif, system-ui, sans-serif">agentlint — examples/bad</text>
  <g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" """
    svg += f"""font-size="{font_size}">
    {chr(10).join(rows)}
  </g>
</svg>
"""
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(svg, encoding="utf-8")
    print(f"wrote {OUTPUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
