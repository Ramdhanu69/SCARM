"""One builder per block kind. Shapes mirror packages/shared/src/blocks.ts; ids are local until the pack is finalized."""

from __future__ import annotations

import hashlib
import re
from typing import Any

FILE_NAME_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$")
TIERS = ("essential", "supplemental")
KINDS = ("text", "table", "graph", "code", "log", "hexdump", "panel", "grid", "keyvalue", "file_link")
_CONTROL_TYPES = ("switch", "dial", "indicator", "readout")


def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _is_cell(v: Any) -> bool:
    return isinstance(v, str) or _is_num(v)


def _strs(v: Any) -> bool:
    return isinstance(v, list) and all(isinstance(x, str) for x in v)


def _data_errors(kind: str, d: Any) -> list[str]:
    if not isinstance(d, dict):
        return ["data must be an object"]
    if kind == "text":
        return [] if isinstance(d.get("text"), str) else ["text.text must be a string"]
    if kind == "table":
        ok = _strs(d.get("columns")) and isinstance(d.get("rows"), list) and all(
            isinstance(r, list) and all(_is_cell(c) for c in r) for r in d["rows"]
        )
        return [] if ok else ["table needs string columns and rows of string/number cells"]
    if kind == "graph":
        nodes, edges = d.get("nodes"), d.get("edges")
        ok = isinstance(d.get("directed"), bool) and isinstance(nodes, list) and isinstance(edges, list)
        ok = ok and all(isinstance(n, dict) and isinstance(n.get("id"), str) and isinstance(n.get("label", ""), str) for n in nodes)
        ok = ok and all(
            isinstance(e, dict) and isinstance(e.get("from"), str) and isinstance(e.get("to"), str)
            and isinstance(e.get("id", ""), str) and isinstance(e.get("label", ""), str)
            for e in edges
        )
        return [] if ok else ["graph needs directed, nodes[{id,label?}] and edges[{from,to,id?,label?}]"]
    if kind == "code":
        return [] if isinstance(d.get("language"), str) and isinstance(d.get("source"), str) else ["code needs language and source"]
    if kind == "log":
        return [] if _strs(d.get("lines")) else ["log.lines must be strings"]
    if kind == "hexdump":
        ok = isinstance(d.get("offset"), int) and d["offset"] >= 0 and isinstance(d.get("bytesPerRow"), int) and d["bytesPerRow"] >= 1
        return [] if ok and isinstance(d.get("hex"), str) else ["hexdump needs offset >= 0, bytesPerRow >= 1 and hex"]
    if kind == "panel":
        controls = d.get("controls")
        ok = isinstance(controls, list) and all(
            isinstance(c, dict) and isinstance(c.get("id"), str) and isinstance(c.get("label"), str)
            and c.get("type") in _CONTROL_TYPES and (isinstance(c.get("value"), (str, bool)) or _is_num(c.get("value")))
            and isinstance(c.get("unit", ""), str)
            for c in controls
        )
        return [] if ok else ["panel needs controls[{id,label,type,value,unit?}]"]
    if kind == "grid":
        cells, legend = d.get("cells"), d.get("legend", {})
        ok = isinstance(cells, list) and all(_strs(r) for r in cells)
        ok = ok and isinstance(legend, dict) and all(isinstance(k, str) and isinstance(v, str) for k, v in legend.items())
        return [] if ok else ["grid needs cells[][] of strings and an optional string legend"]
    if kind == "keyvalue":
        entries = d.get("entries")
        ok = isinstance(entries, list) and all(isinstance(e, dict) and isinstance(e.get("key"), str) and _is_cell(e.get("value")) for e in entries)
        return [] if ok else ["keyvalue needs entries[{key,value}]"]
    if kind == "file_link":
        ok = isinstance(d.get("name"), str) and FILE_NAME_RE.match(d["name"]) and isinstance(d.get("size"), int) and d["size"] >= 0
        ok = ok and isinstance(d.get("sha256"), str) and re.fullmatch(r"[0-9a-f]{64}", d["sha256"]) and isinstance(d.get("mime"), str)
        return [] if ok else ["file_link needs name, size, sha256 and mime"]
    return [f"unknown block kind {kind!r}"]


def validate_block(b: Any) -> list[str]:
    if not isinstance(b, dict) or set(b) != {"id", "kind", "title", "tier", "data"}:
        return ["block must have exactly id, kind, title, tier, data"]
    errs = []
    if not isinstance(b["id"], str) or not b["id"]:
        errs.append("block id must be a non-empty string")
    if not isinstance(b["title"], str):
        errs.append("block title must be a string")
    if b["tier"] not in TIERS:
        errs.append("block tier must be essential or supplemental")
    return errs + _data_errors(b["kind"], b["data"])


def _block(kind: str, local_id: str, title: str, tier: str, data: dict) -> dict:
    b = {"id": local_id, "kind": kind, "title": title, "tier": tier, "data": data}
    errs = validate_block(b)
    if errs:
        raise ValueError(f"block {local_id}: {'; '.join(errs)}")
    return b


def text(local_id: str, title: str, body: str, tier: str = "essential") -> dict:
    return _block("text", local_id, title, tier, {"text": body})


def table(local_id: str, title: str, columns: list[str], rows: list[list], tier: str = "essential") -> dict:
    return _block("table", local_id, title, tier, {"columns": list(columns), "rows": [list(r) for r in rows]})


def graph(local_id: str, title: str, nodes: list[dict], edges: list[dict], directed: bool = True, tier: str = "essential") -> dict:
    return _block("graph", local_id, title, tier, {"directed": directed, "nodes": nodes, "edges": edges})


def code(local_id: str, title: str, language: str, source: str, tier: str = "essential") -> dict:
    return _block("code", local_id, title, tier, {"language": language, "source": source})


def log(local_id: str, title: str, lines: list[str], tier: str = "essential") -> dict:
    return _block("log", local_id, title, tier, {"lines": list(lines)})


def hexdump(local_id: str, title: str, data: bytes, offset: int = 0, bytes_per_row: int = 16, tier: str = "essential") -> dict:
    return _block("hexdump", local_id, title, tier, {"offset": offset, "bytesPerRow": bytes_per_row, "hex": data.hex()})


def panel(local_id: str, title: str, controls: list[dict], tier: str = "essential") -> dict:
    return _block("panel", local_id, title, tier, {"controls": controls})


def grid(local_id: str, title: str, cells: list[list[str]], legend: dict[str, str] | None = None, tier: str = "essential") -> dict:
    data: dict = {"cells": cells}
    if legend is not None:
        data["legend"] = legend
    return _block("grid", local_id, title, tier, data)


def keyvalue(local_id: str, title: str, entries: list[tuple[str, Any]] | dict, tier: str = "essential") -> dict:
    pairs = entries.items() if isinstance(entries, dict) else entries
    return _block("keyvalue", local_id, title, tier, {"entries": [{"key": k, "value": v} for k, v in pairs]})


def file_link(local_id: str, title: str, file: Any, tier: str = "essential") -> dict:
    """Links a FileSpec (template.py); the file's ``roles`` must include the role whose view gets this block."""
    data = {"name": file.name, "size": len(file.data), "sha256": hashlib.sha256(file.data).hexdigest(), "mime": file.mime}
    return _block("file_link", local_id, title, tier, data)
