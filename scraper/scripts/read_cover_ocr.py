"""OCR page 1 of a scanned filing for the issuer proof (OD-275, `document-cover-ocr.ts`).

Prints {"pages": [{"text": ...}]}. Takes the cross-slot box lock before any PDF work
(`box_lock.py`, W-178c) and exits 75 when another extractor holds it past the wait window.
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import box_lock  # noqa: E402 - light, safe to import first (W-178c)

LOCK_WAIT_S = 90
EXTRACTOR_BUSY_EXIT_CODE = 75


def main(argv):
    if len(argv) != 1:
        print("usage: read_cover_ocr.py <pdf-path>", file=sys.stderr)
        return 2
    if not box_lock.acquire(box_lock.resolve_lock_path(), LOCK_WAIT_S):
        print("extractor busy: box lock held (W-178c)", file=sys.stderr)
        return EXTRACTOR_BUSY_EXIT_CODE
    import memory_guard

    memory_guard.install_memory_ceiling()
    import ocr_pages

    if not ocr_pages.backend_available(ocr_pages.DEFAULT_BACKEND):
        print(json.dumps({"error": "ocr backend not available"}))
        return 3
    pages = ocr_pages.ocr_pdf_pages(argv[0], [0])
    print(json.dumps({"pages": [{"text": text} for _, text, _ in pages]}))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
