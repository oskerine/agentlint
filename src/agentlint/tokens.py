"""Approximate token cost for instruction files."""

from __future__ import annotations


def estimate_tokens(text: str) -> int:
    """Approximate token count from characters (about 4 chars per token)."""
    if not text:
        return 0
    return max(1, (len(text) + 3) // 4)
