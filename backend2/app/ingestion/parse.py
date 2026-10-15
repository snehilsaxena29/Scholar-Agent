"""PDF -> clean markdown/text. PyMuPDF4LLM only (report also lists Marker, but Marker
pulls in a torch + OCR pipeline that's heavy to deploy for the fidelity gain it buys).

Includes the "Layout Analysis" step the report calls for in 3.3.2 — stripping the
material that shouldn't be treated as findings. This matters more than it sounds: a
paper's own bibliography is prose-like enough to survive chunking and score well on
similarity, so the Synthesizer would cite works it only ever saw in a reference list,
and the Supervisor would (correctly) reject those claims as ungrounded. See
`.agent/PROBLEMS_FACED.md`.
"""

from __future__ import annotations

import re

import pymupdf4llm

from app.config import settings

# Where the body ends. Headings are matched in both output styles: PyMuPDF4LLM emits
# markdown with emphasis markers intact (`## **REFERENCES**`), while the fast plain-text
# path leaves a bare line ("REFERENCES", "6 References"). Both are handled by making the
# leading `#`/numbering optional and requiring the heading to sit alone on its line.
_TAIL_SECTION = re.compile(
    r"^[#*_\s]*(?:\d+[.\s]+)?[*_\s]*"
    r"(?:references|bibliography|works\s+cited|acknowledge?ments?)"
    r"[*_:\s]*$",
    re.IGNORECASE | re.MULTILINE,
)

# Where the body begins — everything before this is title block, authors, affiliations.
_BODY_START = re.compile(
    r"^[#*_\s]*(?:\d+[.\s]+)?[*_\s]*(?:abstract|introduction)\b",
    re.IGNORECASE | re.MULTILINE,
)

# Standalone page numbers left behind between pages.
_PAGE_NUMBER_LINE = re.compile(r"^\s*\d{1,4}\s*$", re.MULTILINE)

# Individual bibliography entries, e.g. `- [7] Yuan W, Liu P. Can we automate scientific
# reviewing?. Journal of AI Research. 2022.`  Cutting the tail isn't enough on its own:
# in two-column PDFs PyMuPDF interleaves columns, so reference entries can land *earlier*
# in the text stream than the "REFERENCES" heading. Requiring the list-item form, a
# minimum length, and a year/URL keeps this off ordinary prose that merely cites "[7]".
# The list marker is optional: PyMuPDF4LLM renders entries as `- [7] ...`, while plain
# text extraction leaves a bare `[7] ...`. The year/DOI/URL lookahead and length floor are
# what keep this off ordinary prose that merely cites "[7]" mid-sentence.
_BIBLIOGRAPHY_ENTRY = re.compile(
    r"^[ \t]*(?:[-*][ \t]*)?\[\d{1,3}\][ \t]+(?=.{30,})"
    r"(?=.*(?:(?:19|20)\d{2}|https?://|arxiv|doi)).*$",
    re.IGNORECASE | re.MULTILINE,
)

# A references heading appearing early is a cross-reference in prose ("see References"),
# not the bibliography itself. Observed real bibliographies start at 72-87% of the doc.
_MIN_TAIL_POSITION = 0.40
# Front matter beyond this point isn't front matter; don't cut.
_MAX_FRONT_MATTER_POSITION = 0.25
# If stripping ate most of the paper, a heuristic misfired — keep the original instead.
_MIN_SURVIVING_FRACTION = 0.30
_MIN_SURVIVING_CHARS = 500


def strip_non_content(text: str) -> str:
    """Drop bibliography/acknowledgments, author front matter, and page numbers.

    Deliberately conservative: every rule is position-guarded, and if the result looks
    implausibly short the original text is returned unchanged. Losing some boilerplate
    is worth far less than accidentally discarding a paper's findings.
    """
    if not text:
        return text

    original = text
    length = len(text)

    # Cut the tail at the earliest bibliography-ish heading in the latter part of the
    # document (earliest, so an "Acknowledgments" immediately preceding "References"
    # takes both).
    for match in _TAIL_SECTION.finditer(text):
        if match.start() / length >= _MIN_TAIL_POSITION:
            text = text[: match.start()]
            break

    # Drop the author/affiliation block, keeping the title line for citation purposes.
    body = _BODY_START.search(text)
    if body and body.start() / length <= _MAX_FRONT_MATTER_POSITION:
        first_line = text.lstrip().split("\n", 1)[0].strip()
        title = f"{first_line}\n\n" if first_line else ""
        text = title + text[body.start() :]

    text = _BIBLIOGRAPHY_ENTRY.sub("", text)
    text = _PAGE_NUMBER_LINE.sub("", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()

    if len(text) < _MIN_SURVIVING_CHARS or len(text) < _MIN_SURVIVING_FRACTION * length:
        return original  # a heuristic misfired — better to keep noise than lose content
    return text


def _extract_fast(pdf_path: str) -> str:
    """Plain text extraction — ~50x faster than the markdown path (0.6s vs 30s on a
    124k-character paper) for ~94% of the characters. What's lost is markdown structure
    (heading levels, table layout), which matters less here than it sounds: the text is
    chunked and embedded either way, and section stripping matches bare headings too."""
    import pymupdf

    with pymupdf.open(pdf_path) as doc:
        return "\n\n".join(page.get_text() for page in doc)


def parse_pdf_to_text(pdf_path: str) -> str:
    try:
        if settings.pdf_parser.lower() == "fast":
            raw = _extract_fast(pdf_path)
        else:
            raw = pymupdf4llm.to_markdown(pdf_path)
    except Exception as exc:  # corrupt download, scanned image-only PDF, etc.
        return f"[parse-failed: {exc}]"
    # PostgreSQL text columns reject NUL (0x00), and a PDF text layer can contain one
    # where a glyph failed to map. Chroma stores it silently, so this only surfaced on the
    # pgvector path - where a single NUL anywhere failed the entire ingest batch. Stripped
    # here, at the source, so the local and production vector stores see identical text.
    return strip_non_content(raw.replace("\x00", ""))
