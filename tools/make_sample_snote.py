#!/usr/bin/env python3
"""Generates synthetic test `.snote` archives (both Smart and Personal modes)
so you can test Phase 1 file-opening, OS file associations, and the Package
Inspector immediately without waiting for Phase 2-5 live capture.

Note: All content in the generated packages is synthetic format-test data.

Usage:
    python3 tools/make_sample_snote.py --out-dir sample_output
"""

from __future__ import annotations

import argparse
import io
import json
import struct
import zipfile
import zlib
from pathlib import Path


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def make_board_png(
    bg_rgb: tuple[int, int, int],
    accent_rgb: tuple[int, int, int],
    width: int = 320,
    height: int = 180,
) -> bytes:
    """Builds a tiny valid PNG slide image using stdlib zlib (zero external deps)."""
    rows = bytearray()
    for y in range(height):
        rows.append(0)  # Filter type 0 (None)
        for x in range(width):
            border = y < 6 or y >= height - 6 or x < 6 or x >= width - 6
            stripe = height - 28 <= y <= height - 18 and 24 <= x <= 180
            midline = 85 <= y <= 88 and 36 <= x <= width - 36
            if border or stripe or midline:
                rows.extend(accent_rgb)
            else:
                rows.extend(bg_rgb)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(rows), level=9)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )


def make_minimal_pdf(title: str) -> bytes:
    """Generates a tiny valid single-page PDF fallback with zero external dependencies."""
    safe = title.replace("(", "[").replace(")", "]").replace("\\", "/")
    stream = (
        f"BT /F1 13 Tf 40 740 Td ({safe}) Tj 0 -24 Td "
        "(AutoNotes Phase 1 synthetic fallback PDF.) Tj ET"
    ).encode("latin-1", "replace")
    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
        f"4 0 obj\n<< /Length {len(stream)} >>\nstream\n".encode("ascii")
        + stream
        + b"\nendstream\nendobj\n",
        b"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]
    buf = io.BytesIO()
    buf.write(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(buf.tell())
        buf.write(obj)
    xref_pos = buf.tell()
    buf.write(f"xref\n0 {len(offsets)}\n".encode("ascii"))
    buf.write(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        buf.write(f"{off:010d} 00000 n \n".encode("ascii"))
    buf.write(
        f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return buf.getvalue()


def make_fallback_html(display_title: str, mode: str) -> str:
    return (
        "<!DOCTYPE html>\n"
        '<html lang="en">\n'
        f'<head><meta charset="UTF-8"><title>{display_title}</title></head>\n'
        '<body style="font-family:system-ui,sans-serif;max-width:720px;margin:2rem auto;line-height:1.6;">\n'
        f"  <h1>{display_title}</h1>\n"
        f"  <p><strong>Mode:</strong> {mode} | <em>Synthetic Phase 1 test package (format verification only)</em></p>\n"
        "  <p>Unzipped browser fallback preview. Open this file in AutoNotes for interactive inspection.</p>\n"
        "</body>\n"
        "</html>\n"
    )


def build_sample_snote(out_path: Path, mode: str) -> None:
    is_personal = mode == "personal"
    note_id = f"sample-{mode}-2026-12-22"
    display_title = f"[Sample Batch] Class 1 - Physics: Snell Law Format Check ({mode.title()})"

    manifest = {
        "schema_version": "1.0",
        "note_id": note_id,
        "mode": mode,
        "learning_policy": "offline_app_only",
        "title": {
            "batch_name": "Sample Batch",
            "class_number": 1,
            "subject": "Physics",
            "topic": "Snell Law Format Check",
            "teacher_name": "Sample Instructor",
            "class_date": "2026-12-22",
            "platform": "Format Verification Fixture",
            "duration_seconds": 1800,
            "display_title": display_title,
        },
        "page_count": 2,
        "page_groups": (
            [{"group_id": "g1", "pages": [1, 2], "label": "Combined Refraction Derivation"}]
            if is_personal
            else []
        ),
        "created_at": "2026-12-22T12:00:00Z",
        "updated_at": "2026-12-22T12:30:00Z",
        "source_lock_verified": True,
        "checkpoint_count": 2,
    }

    note_payload = {
        "mode": mode,
        "source_lock": {"allowed_sources": ["teacher_subtitles", "board_image", "web_verified"]},
        "sections": []
        if is_personal
        else [
            {
                "id": "s1",
                "kind": "theory",
                "heading": "Law of Refraction (Synthetic Fixture)",
                "page_ids": [1],
                "lines": [
                    {
                        "line_id": "l1",
                        "text": "Ratio of sine of angle of incidence to sine of angle of refraction stays constant for a medium pair.",
                        "latex": r"n_1 \sin\theta_1 = n_2 \sin\theta_2",
                        "source_refs": ["teacher_p01"],
                        "tags": ["snell_law", "refraction"],
                        "box_links": ["b1"],
                        "term_refs": ["refractive_index"],
                    }
                ],
            }
        ],
        "page_explanations": [
            {
                "group_id": "g1",
                "pages": [1, 2],
                "summary_lines": [
                    "Board pages 1 and 2 pair together to show incidence angle and normal construction."
                ],
                "source_refs": ["teacher_p01", "teacher_p02"],
            }
        ]
        if is_personal
        else [],
        "boxes": [
            {
                "box_id": "b1",
                "box_number": 1,
                "page": 1,
                "x": 0.1,
                "y": 0.35,
                "w": 0.8,
                "h": 0.3,
                "label": "Interface diagram",
            }
        ],
        "next_class_notes": ["Verify .snote opens directly in AutoNotes app."],
    }

    dict_refs = {
        "schema_version": "1.0",
        "entries": [
            {
                "term_id": "refractive_index",
                "term": "Refractive Index",
                "base_definition": "Ratio of light speed in vacuum to light speed in a medium.",
                "context_note": "Format check entry linked from section s1.",
            }
        ],
    }

    search_index = {
        "schema_version": "1.0",
        "note_id": note_id,
        "embedding_model": None,
        "lines": [
            {
                "line_id": "l1",
                "page": 1,
                "section_kind": "theory",
                "text": "n1 sin(theta1) = n2 sin(theta2) applies across the boundary normal.",
                "tags": ["snell_law", "refraction", "normal"],
                "keywords": ["snell", "sine", "refraction", "boundary"],
                "source_ref": "teacher_p01",
                "base_weight": 1.0,
            },
            {
                "line_id": "l2",
                "page": 2,
                "section_kind": "exam_point",
                "text": "Always measure angles from the normal, not the mirror or interface surface.",
                "tags": ["reflection", "refraction", "normal"],
                "keywords": ["angle", "normal", "interface", "reflection"],
                "source_ref": "teacher_p02",
                "base_weight": 1.0,
            },
        ],
    }

    srt = (
        "1\n00:00:01,000 --> 00:00:05,500\n"
        "[p01] [Teacher] Synthetic cue: check Snell law ratio across media.\n\n"
        "2\n00:00:06,000 --> 00:00:09,200\n"
        "[p01] [Student A] Should angles be taken from the normal?\n\n"
        "3\n00:00:09,000 --> 00:00:12,400\n"
        "[p02] [Overlap: Teacher + Student A] Yes, always from the normal line.\n"
    )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps(manifest, indent=2) + "\n")
        zf.writestr("note.json", json.dumps(note_payload, indent=2) + "\n")
        zf.writestr("dict_refs.json", json.dumps(dict_refs, indent=2) + "\n")
        zf.writestr("search_index.json", json.dumps(search_index, indent=2) + "\n")
        zf.writestr("subtitles.srt", srt)
        zf.writestr("index.html", make_fallback_html(display_title, mode))
        zf.writestr("fallback.pdf", make_minimal_pdf(display_title))
        zf.writestr("pages/p01.png", make_board_png((20, 32, 48), (76, 154, 255)))
        zf.writestr("pages/p02.png", make_board_png((24, 38, 34), (56, 193, 114)))


def main() -> int:
    parser = argparse.ArgumentParser(description="Create synthetic Smart & Personal .snote test packages.")
    parser.add_argument("--out-dir", type=Path, default=Path("sample_output"))
    args = parser.parse_args()

    smart_path = args.out_dir / "sample_smart_snote.snote"
    personal_path = args.out_dir / "sample_personal_snote.snote"
    build_sample_snote(smart_path, "smart")
    build_sample_snote(personal_path, "personal")

    print(f"[ok] Created {smart_path} ({smart_path.stat().st_size} bytes)")
    print(f"[ok] Created {personal_path} ({personal_path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
