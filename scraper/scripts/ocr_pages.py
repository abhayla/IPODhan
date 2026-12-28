#!/usr/bin/env python3
"""
D6 / W-57 — OCR route for scanned filings (no text layer, or a broken one).

`extract_filing.py` classifies a page with no usable text layer as
`NEEDS_OCR` and stops. This module is the missing route: it renders those
pages to images with pypdfium2 and recovers their text with a pluggable OCR
backend, so extraction can continue on OCR text instead of giving up.

Two backends:
  * `rapidocr`  (default) — `rapidocr-onnxruntime`, pure pip, no system binary.
  * `tesseract` (optional) — `pytesseract`, only when the binary is on PATH.

Every page comes back with a confidence (the mean of the per-box scores).
The caller gates on it: below the floor a field is emitted null with reason
`ocr_low_confidence`, never a guess.

Standalone use:
  python ocr_pages.py <pdf-path> [--dpi 260] [--backend rapidocr] [--pages 0,1]
"""
import json
import os
import re
import shutil
import sys
import traceback

DEFAULT_DPI = 260
DEFAULT_BACKEND = "rapidocr"
CONFIDENCE_FLOOR = 0.6
# Cap on the rendered image's longest side (see render_pages).
MAX_EDGE_PX = 3600
# #1046: smaller long edges a page is re-rendered at when OCR inference fails on
# it. RapidOCR's detector runs at the image's full size (limit_type "min"), so
# its working memory grows with the page's pixel area; under the extractor's
# RLIMIT_AS ceiling a 3600 px page can fail to allocate inside onnxruntime and
# surface only as "ONNXRuntime inferece failed.". Measured locally under a
# 1000 MB commit cap on the Runwal price band ad (page 0): 3600 px and 2400 px
# failed with "bad allocation", 1600 px read 6,696 characters.
OCR_FALLBACK_MAX_EDGES = (2400, 1600)

# A page with fewer usable alphanumeric characters than this has no text layer
# worth extracting from — a scanned page yields ~0, a page with a broken font
# encoding yields a few dozen bytes of mojibake.
MIN_USABLE_ALNUM = 200
# ...as does a page whose "text" is mostly control/private-use codepoints.
MAX_NONPRINTABLE_RATIO = 0.30

# Word-splitting (see split_words): a blank-column run wider than the Otsu
# split of all the runs on a line is an inter-word gap, clamped to this
# fraction of the line height so a degenerate line cannot shatter into
# characters.
WORD_GAP_MIN_RATIO = 0.12
WORD_GAP_MAX_RATIO = 0.45
WORD_GAP_DEFAULT_RATIO = 0.22
MIN_GAPS_FOR_OTSU = 4
MIN_WORD_WIDTH_PX = 4
WORD_PAD_PX = 2
REC_BATCH_NUM = 16

_PRINTABLE = re.compile(r"[\x20-\x7e\s]")
_ALNUM = re.compile(r"[0-9A-Za-z]")


def usable_alnum_count(text):
    """Alphanumeric characters that survive the printable-ASCII filter."""
    return sum(1 for ch in (text or "") if _ALNUM.match(ch))


def nonprintable_ratio(text):
    text = text or ""
    if not text:
        return 1.0
    bad = sum(1 for ch in text if not _PRINTABLE.match(ch))
    return bad / float(len(text))


def needs_ocr(text):
    """True when this page's text layer cannot be trusted for extraction.

    Two independent signals, either is enough:
      * too little usable alphanumeric text (blank scan, or an image-only page)
      * too high a share of non-printable characters (broken font encoding —
        the shape BSE's scanned price-band ads take: ~71 mojibake chars a page)
    """
    text = text or ""
    if usable_alnum_count(text) < MIN_USABLE_ALNUM:
        return True
    return nonprintable_ratio(text) > MAX_NONPRINTABLE_RATIO


# --------------------------------------------------------------------------- #
# backends
# --------------------------------------------------------------------------- #
def tesseract_available():
    if shutil.which("tesseract") is None:
        return False
    try:
        import pytesseract  # noqa: F401
    except Exception:
        return False
    return True


def backend_available(backend=DEFAULT_BACKEND):
    if backend == "tesseract":
        return tesseract_available()
    try:
        from rapidocr_onnxruntime import RapidOCR  # noqa: F401
    except Exception as exc:  # noqa: BLE001 — ImportError, OSError, MemoryError, SystemError alike
        _UNAVAILABLE_CAUSE[backend] = describe_exception(exc)
        return False
    _UNAVAILABLE_CAUSE.pop(backend, None)
    return True


_UNAVAILABLE_CAUSE = {}
_CAUSE_MAX_CHARS = 240


def describe_exception(exc):
    """One line naming an exception and its __cause__/__context__ chain.

    signal-ownership.md R6: a failure must carry its underlying cause. An
    import that fails under the RLIMIT_AS ceiling raises a wrapper whose real
    reason ("Cannot allocate memory") sits on the chain, so the whole chain is
    named, on one line, capped so it can ride inside a persisted error string.
    """
    parts, seen = [], set()
    cur = exc
    while cur is not None and id(cur) not in seen and len(parts) < 4:
        seen.add(id(cur))
        parts.append("%s: %s" % (type(cur).__name__, " ".join(str(cur).split())))
        cur = cur.__cause__ or cur.__context__
    text = " <- ".join(parts)
    return text if len(text) <= _CAUSE_MAX_CHARS else text[: _CAUSE_MAX_CHARS - 3] + "..."


def backend_unavailable_cause(backend=DEFAULT_BACKEND):
    """Why the last `backend_available(backend)` returned False, or None."""
    return _UNAVAILABLE_CAUSE.get(backend)


_ENGINE = {}


def _rapidocr_engine():
    """RapidOCR, with the wide-image detection shortcut disabled.

    RapidOCR skips detection entirely for any image wider than
    `width_height_ratio` (8) times its height and recognises it as ONE text
    line — on a wide crop of a filing (a price band block, a date table row)
    that returns nothing at all. `-1` means "always detect", which is the only
    correct behaviour for document pages and crops.
    """
    if "rapidocr" not in _ENGINE:
        from rapidocr_onnxruntime import RapidOCR
        engine = RapidOCR()
        engine.width_height_ratio = -1
        # Word crops are narrow, so a larger batch costs little memory and cuts
        # the number of ONNX calls on a page holding a few hundred words.
        engine.text_recognizer.rec_batch_num = max(
            REC_BATCH_NUM, engine.text_recognizer.rec_batch_num)
        _ENGINE["rapidocr"] = engine
    return _ENGINE["rapidocr"]


def _otsu_threshold(values):
    """1-D Otsu split of a list of numbers. None when it cannot be split."""
    import numpy as np
    vals = np.asarray(values, dtype=float)
    best_variance, best_t = None, None
    for t in np.unique(vals):
        low, high = vals[vals <= t], vals[vals > t]
        if low.size == 0 or high.size == 0:
            continue
        variance = low.size * high.size * (low.mean() - high.mean()) ** 2
        if best_variance is None or variance > best_variance:
            best_variance, best_t = variance, t
    return best_t


# A share count or an amount cut into pieces: every piece is digits and separators only.
_NUMBER_PIECE = re.compile(r"[\d,.]+")
# One printed number in Indian or western grouping.
_ONE_NUMBER = re.compile(r"(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d+)(?:\.\d+)?")
# A wider blank run than this fraction of the line height separates two table cells.
CELL_GAP_RATIO = 0.6
# A picture covering this much of a page, with text in under this share of its height, is a
# scanned page carrying a stamp, not a page whose text layer can be read.
STAMPED_IMAGE_MIN_COVER = 0.5
STAMPED_TEXT_MAX_HEIGHT_SHARE = 0.25
_HEIGHT_BANDS = 20


def text_layer_is_stamp(page):
    """True when a pdfplumber page is one picture with only a header or footer stamp of text.

    A newspaper e-paper page carries a few hundred filler characters along its top edge, which
    pass the character count while the advert itself is only in the picture."""
    images = getattr(page, "images", None)
    if not images:
        return False
    area = float(page.width) * float(page.height)
    covered = sum(max(0.0, min(i["x1"], page.width) - max(i["x0"], 0))
                  * max(0.0, min(i["bottom"], page.height) - max(i["top"], 0))
                  for i in images)
    if not area or covered / area < STAMPED_IMAGE_MIN_COVER:
        return False
    bands = {int(_HEIGHT_BANDS * min(max(c["top"] / float(page.height), 0.0), 0.999))
             for c in page.chars if str(c.get("text", "")).strip()}
    return len(bands) < STAMPED_TEXT_MAX_HEIGHT_SHARE * _HEIGHT_BANDS


def _widest_blank_run(crop):
    """The widest run of inkless columns between the first and last ink of a line crop, in pixels."""
    import cv2
    import numpy as np

    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY) if crop.ndim == 3 else crop
    _t, bright = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)
    ink = (bright > 0) if np.median(gray) < 128 else (bright == 0)
    columns = np.nonzero(ink.sum(axis=0) > 0)[0]
    if columns.size < 2:
        return 0
    return int(np.diff(columns).max()) - 1


def one_number(text):
    """`text` as one printed number, or None. A grouping comma read as a full stop is restored."""
    compact = re.sub(r"\s*([,.])\s*", r"\1", (text or "").strip())
    compact = re.sub(r"(?<=\d)\.(?=\d{2,3}[,.])", ",", compact)
    if not any(c in compact for c in ",.") or not _ONE_NUMBER.fullmatch(compact):
        return None
    return compact


def split_word_spans(crop):
    """Column bounds `[(x_start, x_end), ...]` of the words inside one line crop.

    The geometry half of `split_words` — see that function for the method. It
    is separated out because a caller that needs word BOXES (the anchor-report
    aligner, W-89) needs the x bounds, not only the pixels.

    Returns `[(0, width)]` when the line cannot be split.
    """
    import cv2
    import numpy as np

    whole = [(0, crop.shape[1])] if crop is not None and getattr(crop, "size", 0) else [(0, 0)]
    if crop is None or getattr(crop, "size", 0) == 0:
        return whole
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY) if crop.ndim == 3 else crop
    _t, bright = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)
    # Which side is the ink is decided by the CORNERS, not by how much ink
    # there is: a dense all-caps line can be more than half ink, so an
    # ink-share test inverts exactly the lines this route exists for. The
    # corners of a detected line crop are background in either polarity.
    k = max(1, min(3, min(crop.shape[0], crop.shape[1]) // 4))
    corners = np.concatenate([
        gray[:k, :k].ravel(), gray[:k, -k:].ravel(),
        gray[-k:, :k].ravel(), gray[-k:, -k:].ravel()])
    ink = (bright > 0) if np.median(corners) < 128 else (bright == 0)

    profile = ink.sum(axis=0)
    ink_cols = np.nonzero(profile > 0)[0]
    if ink_cols.size == 0:
        return whole
    left, right = int(ink_cols[0]), int(ink_cols[-1]) + 1

    runs, start = [], None
    for i, blank in enumerate(profile == 0):
        if blank and start is None:
            start = i
        elif not blank and start is not None:
            runs.append((start, i - start))
            start = None
    if start is not None:
        runs.append((start, len(profile) - start))
    interior = [(s, w) for s, w in runs if s > left and s + w < right]
    if not interior:
        return whole

    height = float(crop.shape[0])
    widths = [w for _s, w in interior]
    threshold = _otsu_threshold(widths) if len(widths) >= MIN_GAPS_FOR_OTSU else None
    if threshold is None:
        threshold = WORD_GAP_DEFAULT_RATIO * height
    threshold = max(WORD_GAP_MIN_RATIO * height,
                    min(WORD_GAP_MAX_RATIO * height, float(threshold)))

    cuts = [s + w // 2 for s, w in interior if w > threshold]
    bounds = [left] + [c for c in cuts if left < c < right] + [right]
    spans = []
    for a, b in zip(bounds[:-1], bounds[1:]):
        lo = max(0, a - WORD_PAD_PX)
        hi = min(crop.shape[1], b + WORD_PAD_PX)
        if hi - lo >= MIN_WORD_WIDTH_PX:
            spans.append((lo, hi))
    return spans if len(spans) > 1 else whole


def split_words(crop):
    """Split one detected text-line crop into word-level crops.

    The recogniser (a PP-OCR model trained overwhelmingly on Chinese) does not
    decode the space character on dense all-caps English: a whole line of a
    price band ad comes back as `PRICEBAND:R168TOR177PEREQUITYSHAREOF...`,
    which no field regex can match. The space is in the pixels; it is simply
    never emitted. So recover the word boundaries geometrically, from the
    image, and recognise each word on its own.

    Method: binarise the crop, take the per-column ink profile, and measure the
    runs of blank columns. On printed text those runs are bimodal — narrow
    inter-character gaps, wide inter-word gaps — so a 1-D Otsu split of the run
    widths separates them with no hand-tuned constant. The split is clamped to
    a sane fraction of the line height so a degenerate line (a single word, or
    solid ink) cannot shatter into characters.

    Returns the sub-images left to right; `[crop]` when it cannot split.
    """
    if crop is None or getattr(crop, "size", 0) == 0:
        return [crop]
    spans = split_word_spans(crop)
    if len(spans) < 2:
        return [crop]
    return [crop[:, a:b] for a, b in spans]


def _reading_order(boxes):
    """Group OCR boxes into lines top-to-bottom, then left-to-right inside a line.

    RapidOCR returns boxes in detection order, which is not reading order; a
    price band table read column-first produces text no line regex can match.
    """
    items = []
    for box, text, score in boxes:
        ys = [float(p[1]) for p in box]
        xs = [float(p[0]) for p in box]
        items.append({
            "top": min(ys), "height": max(ys) - min(ys),
            "left": min(xs), "text": text, "score": float(score),
        })
    items.sort(key=lambda it: (it["top"], it["left"]))

    lines = []
    for it in items:
        placed = False
        for line in lines:
            tol = max(line["height"], it["height"]) * 0.6
            if abs(it["top"] - line["top"]) <= tol:
                line["items"].append(it)
                line["top"] = min(line["top"], it["top"])
                placed = True
                break
        if not placed:
            lines.append({"top": it["top"], "height": it["height"], "items": [it]})

    lines.sort(key=lambda ln: ln["top"])
    out = []
    for line in lines:
        line["items"].sort(key=lambda it: it["left"])
        out.append(" ".join(it["text"] for it in line["items"]))
    return "\n".join(out)


def ocr_image(image, backend=DEFAULT_BACKEND, advert=False):
    """OCR one page image. Returns (text, confidence).

    `image` is a numpy array, a PIL image, or a path to an image file.
    Confidence is the mean of the per-box scores (0.0 when nothing was read).
    `advert` re-reads a number the word split cut, and a line the angle
    classifier turned upside down.
    """
    if backend == "tesseract":
        return _ocr_image_tesseract(image)
    return _ocr_image_rapidocr(image, advert)


def _rapidocr_lines(image, advert=False):
    """Detect lines, split each into words, recognise the words.

    This deliberately replaces `RapidOCR.__call__`: its one-crop-per-line
    recognition is where the spaces are lost (see `split_words`). Detection,
    cropping, angle classification, scoring and box filtering are still
    RapidOCR's — only the unit of recognition changes from a line to a word.

    Returns the structured lines described by `ocr_image_lines`.
    """
    engine = _rapidocr_engine()
    if hasattr(image, "convert"):  # PIL -> ndarray, RapidOCR wants BGR/RGB array
        import numpy as np
        image = np.array(image.convert("RGB"))
    img = engine.load_img(image)

    boxes, _elapse = engine.text_detector(img)
    if boxes is None or len(boxes) < 1:
        return []
    boxes = engine.sorted_boxes(boxes)
    crops = engine.get_crop_img_list(img, boxes)
    printed = list(crops)
    if engine.use_angle_cls:
        crops, _cls, _cls_elapse = engine.text_cls(crops)

    word_crops, spans = [], []
    for crop in crops:
        cols = split_word_spans(crop)
        width = float(crop.shape[1]) or 1.0
        spans.append((len(word_crops), cols, width))
        word_crops.extend(crop[:, a:b] for a, b in cols)
    if not word_crops:
        return []

    rec_res, _rec_elapse = engine.text_recognizer(word_crops)
    rejoined = _rejoin_numbers(engine, crops, spans, rec_res) if advert else {}
    upright = _turned_lines(engine, printed, crops, spans, rec_res) if advert else {}

    lines = []
    for index, (box, (start, cols, width)) in enumerate(zip(boxes, spans)):
        quad = box.tolist()
        xs = [float(p[0]) for p in quad]
        ys = [float(p[1]) for p in quad]
        x0, x1, top, bottom = min(xs), max(xs), min(ys), max(ys)
        parts = [rec_res[start + i] for i in range(len(cols))]
        if index in upright:
            parts, cols = upright[index]
        if index in rejoined:
            parts, cols = [rejoined[index]], [(cols[0][0], cols[-1][1])]
        words, scores = [], []
        for (a, b), part in zip(cols, parts):
            text = (part[0] or "").strip()
            if not text:
                continue
            score = float(part[1])
            scores.append(score)
            # The word's x range is the line box's, scaled by where the word
            # sits inside the crop. The crop is a perspective-corrected
            # rectangle, so this is linear and exact enough for a y-aligned
            # column read; a 180-degree cls rotation would mirror it, which is
            # not a case these upright filing scans produce.
            words.append({
                "text": text, "score": score,
                "box": [x0 + (a / width) * (x1 - x0), top,
                        x0 + (b / width) * (x1 - x0), bottom],
            })
        text = " ".join(w["text"] for w in words)
        if not text or not scores:
            continue
        score = sum(scores) / len(scores)
        if score < engine.text_score:
            continue
        lines.append({"box": quad, "text": text, "score": score, "words": words})
    return lines


def _rejoin_numbers(engine, crops, spans, rec_res):
    """{box index: (text, score)} for each cell whose pieces are one number.

    The word split cuts "28,301,886" at its commas, and the padding of neighbouring pieces
    then reads a digit twice ("28,301 1,886"). Such a cell is read again as one crop."""
    cut = []
    for index, (crop, (start, cols, _width)) in enumerate(zip(crops, spans)):
        pieces = [(rec_res[start + i][0] or "").strip() for i in range(len(cols))]
        if (len(cols) > 1 and all(_NUMBER_PIECE.fullmatch(p) for p in pieces if p)
                and _widest_blank_run(crop) <= CELL_GAP_RATIO * crop.shape[0]):
            cut.append(index)
    if not cut:
        return {}
    whole, _elapse = engine.text_recognizer([crops[i] for i in cut])
    out = {}
    for index, result in zip(cut, whole):
        number = one_number(result[0])
        if number:
            out[index] = (number, result[1])
    return out


def _turned_lines(engine, printed, crops, spans, rec_res):
    """{box index: (parts, spans)} for each line the angle classifier wrongly turned over.

    It flips wide bold headline lines ("BIDS CAN BE MADE FOR A MINIMUM OF ...") with high
    confidence; upside down they read as noise and are dropped. A line that would be
    dropped is read again as printed."""
    out = {}
    for index, (start, cols, _width) in enumerate(spans):
        scores = [float(rec_res[start + i][1]) for i in range(len(cols)) if (rec_res[start + i][0] or "").strip()]
        if printed[index] is crops[index] or (scores and sum(scores) / len(scores) >= engine.text_score):
            continue
        if (printed[index] == crops[index]).all():
            continue
        again = split_word_spans(printed[index])
        read, _elapse = engine.text_recognizer([printed[index][:, a:b] for a, b in again])
        out[index] = (list(read), again)
    return out


def _tesseract_lines(image):
    import pytesseract
    from PIL import Image
    if isinstance(image, str):
        image = Image.open(image)
    elif not hasattr(image, "convert"):
        image = Image.fromarray(image)
    data = pytesseract.image_to_data(image, output_type=pytesseract.Output.DICT)
    grouped, order = {}, []
    for i, word in enumerate(data["text"]):
        text = (word or "").strip()
        conf = float(data["conf"][i])
        if not text or conf < 0:
            continue
        key = (data["block_num"][i], data["par_num"][i], data["line_num"][i])
        if key not in grouped:
            grouped[key] = []
            order.append(key)
        x0, top = float(data["left"][i]), float(data["top"][i])
        grouped[key].append({
            "text": text, "score": conf / 100.0,
            "box": [x0, top, x0 + float(data["width"][i]), top + float(data["height"][i])],
        })
    lines = []
    for key in order:
        words = grouped[key]
        x0 = min(w["box"][0] for w in words)
        x1 = max(w["box"][2] for w in words)
        top = min(w["box"][1] for w in words)
        bottom = max(w["box"][3] for w in words)
        scores = [w["score"] for w in words]
        lines.append({
            "box": [[x0, top], [x1, top], [x1, bottom], [x0, bottom]],
            "text": " ".join(w["text"] for w in words),
            "score": sum(scores) / len(scores),
            "words": words,
        })
    return lines


def ocr_image_lines(image, backend=DEFAULT_BACKEND):
    """OCR one image and return the boxes, not only the text (W-89).

    `ocr_image` throws the geometry away, which is fine for a field regex but
    useless to a caller that must place each word in a table column. This is
    the same OCR pass, exposed:

        [{"box": [[x, y] x 4],        # the detected LINE quad, image pixels
          "text": "TATA INDIA",       # the line, words joined by a space
          "score": 0.91,              # mean of its word scores
          "words": [{"text": "TATA", "score": 0.93,
                     "box": [x0, top, x1, bottom]}, ...]}, ...]

    Boxes are in image pixels, y down from the top edge — the coordinate frame
    of the rendered page, which `ocr_pdf_page_boxes` converts to PDF points.
    """
    return _tesseract_lines(image) if backend == "tesseract" else _rapidocr_lines(image)


def _ocr_image_rapidocr(image, advert=False):
    lines = _rapidocr_lines(image, advert)
    if not lines:
        return "", 0.0
    text = _reading_order([(ln["box"], ln["text"], ln["score"]) for ln in lines])
    scores = [ln["score"] for ln in lines]
    return text, sum(scores) / len(scores)


def _ocr_image_tesseract(image):
    import pytesseract
    from PIL import Image
    if isinstance(image, str):
        image = Image.open(image)
    elif not hasattr(image, "convert"):
        image = Image.fromarray(image)
    data = pytesseract.image_to_data(image, output_type=pytesseract.Output.DICT)
    words, confs, lines, current, last_key = [], [], [], [], None
    for i, word in enumerate(data["text"]):
        if not (word or "").strip():
            continue
        conf = float(data["conf"][i])
        if conf < 0:
            continue
        key = (data["block_num"][i], data["par_num"][i], data["line_num"][i])
        if last_key is not None and key != last_key:
            lines.append(" ".join(current))
            current = []
        current.append(word)
        last_key = key
        words.append(word)
        confs.append(conf / 100.0)
    if current:
        lines.append(" ".join(current))
    if not confs:
        return "", 0.0
    return "\n".join(lines), sum(confs) / len(confs)


# --------------------------------------------------------------------------- #
# rendering + page OCR
# --------------------------------------------------------------------------- #
def render_pages(pdf_path, pages=None, dpi=DEFAULT_DPI, max_edge=MAX_EDGE_PX):
    """Yield (page_index, PIL image) for the requested pages (all when None).

    `max_edge` caps the rendered pixel size. A newspaper-format price band ad is
    a physically huge page: at 260 dpi it renders ~5400x8600, which the detector
    spends minutes on for no accuracy gain. The cap keeps a full page inside a
    few seconds of OCR while leaving normal A4 filings at the requested dpi.
    """
    for idx, image, _scale in render_pages_scaled(pdf_path, pages, dpi, max_edge):
        yield idx, image


def render_pages_scaled(pdf_path, pages=None, dpi=DEFAULT_DPI, max_edge=MAX_EDGE_PX):
    """`render_pages`, plus the pixels-per-point scale each page was drawn at.

    A caller that maps OCR boxes back onto the PDF's own coordinates (points,
    72 per inch) needs the scale actually used, which is NOT `dpi / 72` when
    `max_edge` clamped a large page.
    """
    import pypdfium2 as pdfium
    doc = pdfium.PdfDocument(pdf_path)
    try:
        wanted = range(len(doc)) if pages is None else pages
        for idx in wanted:
            page = doc[idx]
            scale = dpi / 72.0
            if max_edge:
                longest = max(page.get_width(), page.get_height()) * scale
                if longest > max_edge:
                    scale *= max_edge / longest
            yield idx, page.render(scale=scale).to_pil(), scale
    finally:
        doc.close()


class OcrPageUnreadable(Exception):
    """OCR inference failed on one page at every size tried (#1046).

    Carries the page index and a short reason so a caller can NAME the page
    (OD-55) instead of failing the whole document. `__cause__` is the last
    underlying failure, so the memory-ceiling classifier still sees it.
    """

    def __init__(self, page, reason, sizes):
        super().__init__("page %s unreadable by OCR (%s) at long edges %s"
                         % (page, reason, list(sizes)))
        self.page = page
        self.reason = reason
        self.sizes = tuple(sizes)


def ocr_page_failure_reason(exc):
    """Why one page's OCR read failed, when it is a failure a smaller render
    can cure; `None` for anything else (a real bug), which must propagate.

    Two shapes of the same class (#1046), both measured on the Runwal ad under
    a memory cap: onnxruntime cannot allocate inside the detector (RapidOCR
    re-raises it as `ONNXRuntimeError('ONNXRuntime inferece failed.')`, the
    "bad allocation" text only on `__cause__`), or numpy cannot allocate the
    detector's float32 copy of the page (`_ArrayMemoryError`, a MemoryError).

    Only called on an exception raised by the page's own OCR read: a
    MemoryError from anywhere else still reaches extract_filing.main() and its
    exit-3 memory-ceiling contract.
    """
    import memory_guard
    chain = memory_guard._exception_chain(exc)
    if any(isinstance(link, MemoryError) for link in chain):
        return "ocr_out_of_memory"
    onnx = any((type(link).__module__ or "").startswith(("rapidocr_onnxruntime", "onnxruntime"))
               for link in chain)
    if not onnx:
        return None
    return "ocr_out_of_memory" if memory_guard.is_memory_exhaustion(exc) else "ocr_inference_failed"


def _drop_frames(exc):
    """Free the locals held by `exc`'s traceback (and its causes') so a failed
    full-size read does not keep its page arrays alive through the smaller
    retries (PR #1195 review). The exception objects stay (type + message),
    which is all the classifiers and `OcrPageUnreadable.__cause__` need."""
    import memory_guard
    for link in memory_guard._exception_chain(exc):
        tb = link.__traceback__
        if tb is not None:
            traceback.clear_frames(tb)
        link.__traceback__ = None
    exc.__context__ = None


def _long_edge(image):
    size = getattr(image, "size", None)
    return max(size) if isinstance(size, tuple) else None


def read_page_with_fallback(pdf_path, idx, image_ref, scale, read, dpi=DEFAULT_DPI,
                            fallback_edges=OCR_FALLBACK_MAX_EDGES):
    """Run `read(image)` on one rendered page; if the read fails for a reason
    `ocr_page_failure_reason` names (#1046), re-render that page at each
    smaller long edge in `fallback_edges` and try again.

    `image_ref` is a ONE-ELEMENT LIST holding the rendered page. It is emptied
    here, so when the caller keeps no other reference the full-size render is
    freed before a smaller one is drawn.

    Returns `(result, scale_used, long_edge_used)`; `long_edge_used` is the
    long side in pixels of the image that was actually read, so a caller can
    record that a page was read DOWNSCALED (OD-55: accuracy first).
    Raises `OcrPageUnreadable` when every size failed. Any other exception
    propagates untouched.
    """
    image = image_ref.pop()
    first_edge = _long_edge(image)
    tried = [first_edge]
    try:
        return read(image), scale, first_edge
    except Exception as exc:  # noqa: BLE001 - narrowed just below
        reason = ocr_page_failure_reason(exc)
        if reason is None:
            raise
        _drop_frames(exc)
        last = exc
    del image
    for edge in fallback_edges:
        if first_edge is not None and edge >= first_edge:
            continue  # the page was already rendered at or below this size
        tried.append(edge)
        sys.stderr.write("ocr page %s: read failed at long edge %s (%s); "
                         "retrying at %s px\n"
                         % (idx, tried[-2], reason, edge))
        for _i, small, small_scale in render_pages_scaled(pdf_path, [idx], dpi, edge):
            small_edge = _long_edge(small)
            try:
                return read(small), small_scale, small_edge
            except Exception as exc:  # noqa: BLE001 - narrowed just below
                reason = ocr_page_failure_reason(exc)
                if reason is None:
                    raise
                _drop_frames(exc)
                last = exc
            finally:
                del small
    raise OcrPageUnreadable(idx, reason, tried) from last


def ocr_pdf_page_boxes(pdf_path, pages=None, dpi=DEFAULT_DPI, backend=DEFAULT_BACKEND,
                       max_edge=MAX_EDGE_PX):
    """OCR pages and return their word boxes in PDF POINTS (W-89).

    Returns `[{"page": i, "confidence": c, "lines": [...]}]` with every box
    already divided by the render scale, so the coordinates line up with
    pdfplumber's `extract_words()` on the same file (x0/x1 from the left edge,
    top down from the top edge).
    """
    out = []
    for idx, image, scale in render_pages_scaled(pdf_path, pages, dpi, max_edge):
        ref, image = [image], None
        lines, scale, _edge = read_page_with_fallback(
            pdf_path, idx, ref, scale, lambda im: ocr_image_lines(im, backend), dpi)
        for line in lines:
            line["box"] = [[p[0] / scale, p[1] / scale] for p in line["box"]]
            for word in line["words"]:
                word["box"] = [v / scale for v in word["box"]]
        scores = [ln["score"] for ln in lines]
        out.append({
            "page": idx, "lines": lines,
            "confidence": (sum(scores) / len(scores)) if scores else 0.0,
        })
    return out


def ocr_pdf_pages(pdf_path, pages=None, dpi=DEFAULT_DPI, backend=DEFAULT_BACKEND):
    """OCR the given pages of a PDF. Returns [(page_index, text, confidence)]."""
    out = []
    for idx, image, scale in render_pages_scaled(pdf_path, pages, dpi, MAX_EDGE_PX):
        ref, image = [image], None
        (text, conf), _scale, _edge = read_page_with_fallback(
            pdf_path, idx, ref, scale, lambda im: ocr_image(im, backend), dpi)
        out.append((idx, text, conf))
    return out


# --------------------------------------------------------------------------- #
# field annotation (the confidence gate the extractor applies after OCR)
# --------------------------------------------------------------------------- #
def annotate_fields(fields, page_confidence, floor=CONFIDENCE_FLOOR):
    """Mark every field read off an OCR'd page, and null the untrustworthy ones.

    `page_confidence` maps page index -> confidence. A field whose page was
    OCR'd gets `source_text: "OCR"` and its page confidence; below the floor the
    value is dropped with reason `ocr_low_confidence` — never a guess.
    """
    for name, field in (fields or {}).items():
        # PR #1460 round 1: a value read from SEVERAL agreeing places (the cover reader's
        # `pages`) carries every one. All text -> TEXT; all OCR -> OCR (floor applies); some of
        # each -> MIXED (OD-97 (a)), and a text page agreeing keeps the value whatever the OCR
        # confidence, because the text read alone supports it.
        pages = field.get("pages")
        if isinstance(pages, list) and len(pages) > 1 and field.get("value") is not None:
            ocr = [p for p in pages if p in page_confidence]
            if not ocr:
                field.setdefault("source_text", "TEXT")
                continue
            conf = min(page_confidence[p] for p in ocr)
            field["ocr_confidence"] = round(conf, 4)
            if len(ocr) < len(pages):
                field["source_text"] = "MIXED"
                continue
            field["source_text"] = "OCR"
            if conf < floor:
                field["value"] = None
                field["check"] = {"name": "ocr_confidence_floor", "passed": False,
                                  "detail": "ocr_low_confidence: %.4f < %.2f" % (conf, floor)}
                field["state"] = "LOW_CONFIDENCE_OCR"
                field.pop("refused_value", None)
            continue
        page = field.get("page")
        if page is None:
            # #1420 round 3: a refusal carries no `page` (no value was kept) but
            # was still READ off a page; its trust is that page's confidence.
            page = field.get("refused_page")
        if page is None or page not in page_confidence:
            field.setdefault("source_text", "TEXT")
            continue
        conf = page_confidence[page]
        field["source_text"] = "OCR"
        field["ocr_confidence"] = round(conf, 4)
        if conf < floor:
            field["value"] = None
            field["check"] = {"name": "ocr_confidence_floor", "passed": False,
                              "detail": "ocr_low_confidence: %.4f < %.2f" % (conf, floor)}
            # #1420: an answer read off an untrustworthy page is neither a value
            # nor a refusal nor a stated absence (OD-158: a stored value is kept).
            field["state"] = "LOW_CONFIDENCE_OCR"
            field.pop("refused_value", None)
    return fields


# Item 44 / OD-164(f): on an OCR'd page "1,700" is read as "1.700" (NSE's price band ad: the
# receipts held 1.7 / 1.785 for the true Rs 1,700 / Rs 1,785). A number with ONE '.' followed by
# EXACTLY three digits may be a decimal or a thousands separator, and nothing on the page says
# which. Never guess the x1000.
#
# PR #1464 fix round 1 (MINOR 1): the shape alone is not enough -- a real "101.250" band and a
# "1.250 crore" leg print the same shape and are right as written. The guard therefore judges
# ONLY the rupee price/amount fields, where the separator confusion is real, and only a token
# whose DECIMAL reading is implausible for that field:
#   - a per-share price (price band floor/cap) below Rs 10. The existing cover check accepts
#     1-100000 rupees, which cannot tell 1.7 from 1,700; no Indian IPO/FPO price band in the
#     data is below Rs 10, while a 1-3 digit integer part at or above 10 ("101.250") is a
#     plausible price and is kept.
#   - a money leg (the cover headline amounts) below Rs 1 crore -- the smallest issue size any
#     segment allows (extract_filing._SEGMENT_ISSUE_CRORE, SME floor). A leg's value is emitted
#     in the DOCUMENT's unit, so the token is judged by its OWN printed unit word ("1.700 lakh")
#     and matched to the field by the printed token, never by the converted value.
AMBIGUOUS_THOUSANDS_RX = re.compile(
    r"(?<![\d.,])(\d{1,3}\.\d{3})(?![\d.,])\s*(lakhs?|lacs?|crores?|crs?\.?|millions?|mn\.?)?",
    re.I)
OCR_AMBIGUOUS_THOUSANDS_REASON = "ocr_ambiguous_thousands_separator"
OCR_PRICE_FIELDS = ("price_band_floor", "price_band_cap")
OCR_AMOUNT_FIELDS = ("fresh_issue_amount", "ofs_amount", "ofs_amount_at_cap",
                     "total_offer_amount_at_cap")
OCR_PRICE_PLAUSIBLE_MIN_RUPEES = 10.0
OCR_AMOUNT_PLAUSIBLE_MIN_CRORE = 1.0
_UNIT_RUPEES = {"lakh": 1e5, "lac": 1e5, "crore": 1e7, "cr": 1e7, "million": 1e6, "mn": 1e6}
# The units a leg may be emitted in (rupees, lakhs, millions, crores).
_DOC_UNIT_RUPEES = (1.0, 1e5, 1e6, 1e7)


def _unit_rupees(word):
    if not word:
        return None
    w = word.lower().rstrip(".")
    for key in ("lakh", "lac", "crore", "million", "cr", "mn"):
        if w.startswith(key):
            return _UNIT_RUPEES[key]
    return None


def _close(a, b):
    return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))


def _ambiguous_hit(name, value, text):
    """The printed token that makes this field's OCR value ambiguous, or None."""
    for m in AMBIGUOUS_THOUSANDS_RX.finditer(text or ""):
        token, unit = m.group(1), _unit_rupees(m.group(2))
        number = float(token)
        if name in OCR_PRICE_FIELDS:
            if _close(number, value) and number < OCR_PRICE_PLAUSIBLE_MIN_RUPEES:
                return token
        elif name in OCR_AMOUNT_FIELDS and unit is not None:
            if not any(_close(number * unit / doc, value) for doc in _DOC_UNIT_RUPEES):
                continue
            if number * unit / 1e7 < OCR_AMOUNT_PLAUSIBLE_MIN_CRORE:
                return token
    return None


# PR #1472 round 1 (MAJOR-1): a cross-field check reads a SIBLING field's value. When the guard
# MISSES an ambiguous OCR value, every check that compared another field against it compared
# against an unknown number, so its refusal says nothing about that other field (floor 1,700
# refused as "floor 1700.0 not < cap 1.785"). A REFUSED clears a stored value (OD-153,
# reread-answer-clear.ts) and a MISSED keeps it (OD-158), so such a dependent is demoted to
# MISSED with reason `depends_on_ambiguous_ocr:<field>`, never left REFUSED.
#
# Two ways a check depends on a guarded field: it is the SAME named check (price_band_ordering
# and cover_price_within_bounds emit floor and cap under one check), or it is a differently named
# check whose inputs include the guarded field (listed here from extract_filing.py's call sites).
DEPENDS_ON_AMBIGUOUS_OCR_REASON = "depends_on_ambiguous_ocr"
CROSS_FIELD_CHECK_INPUTS = {
    "price_band_ordering": ("price_band_floor", "price_band_cap"),
    "cover_price_within_bounds": ("price_band_floor", "price_band_cap"),
    "lot_min_application_value": ("price_band_floor",),
    "floor_multiple_recomputed": ("price_band_floor",),
    "cap_multiple_recomputed": ("price_band_cap",),
    "shares_x_price_equals_amount": ("price_band_floor", "price_band_cap", "fresh_issue_amount"),
    "fresh_issue_amount_consistent": ("fresh_issue_amount",),
    "ofs_shares_x_price_equals_amount": ("price_band_floor", "price_band_cap", "ofs_amount",
                                         "ofs_amount_at_cap"),
    "total_offer_size_reconciles": ("fresh_issue_amount", "ofs_amount", "total_offer_amount_at_cap"),
    "market_cap_ordering_and_consistency": ("price_band_floor", "price_band_cap"),
    "post_offer_shares_x_price_equals_market_cap": ("price_band_floor", "price_band_cap"),
    "cap_over_waca_equals_printed_multiple": ("price_band_cap",),
}


def _read_value(field):
    """The number the reader READ: the kept value, or a refusal's refused value."""
    value = field.get("value")
    if value is None and field.get("state") == "REFUSED":
        value = field.get("refused_value")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return value


def _read_pages(field):
    if isinstance(field.get("pages"), list):
        return field["pages"]
    page = field.get("page")
    return [page if page is not None else field.get("refused_page")]


def guard_ambiguous_thousands(fields, page_text):
    """MISS every OCR-only rupee price/amount whose own page prints it in the ambiguous
    "d.ddd" shape AND whose decimal reading is implausible for the field (see above).
    `page_text` maps page index -> that page's text.

    Only `source_text == "OCR"` fields are judged: a TEXT or MIXED value has a
    text-layer read behind it (OD-97 (a)), which is the "text read in the same
    document" that settles the reading. The result is MISSED, never REFUSED:
    MISSED keeps a stored value (OD-158), and the ambiguity says nothing about
    the stored one. A refused value is judged too (the reader READ it; a sibling's
    check refused it), and every field whose check depended on a guarded field and
    refused is demoted to MISSED (`depends_on_ambiguous_ocr:<field>`)."""
    guarded = []
    for name, field in list((fields or {}).items()):
        if name not in OCR_PRICE_FIELDS and name not in OCR_AMOUNT_FIELDS:
            continue
        if field.get("source_text") != "OCR":
            continue
        value = _read_value(field)
        if value is None:
            continue
        for page in _read_pages(field):
            hit = _ambiguous_hit(name, float(value), page_text.get(page))
            if hit is None:
                continue
            original_check = (field.get("check") or {}).get("name")
            field.update({
                "value": None,
                "check": {"name": "not_extractable", "passed": True,
                          "detail": "%s: read '%s' off OCR page %s" % (OCR_AMBIGUOUS_THOUSANDS_REASON, hit, page)},
                "state": "MISSED",
                "ambiguous_token": hit,
            })
            field.pop("refused_value", None)
            guarded.append((name, original_check))
            break
    if guarded:
        demote_dependents_of_ambiguous(fields, guarded)
    return fields


def demote_dependents_of_ambiguous(fields, guarded):
    """Demote every REFUSED field whose check read a guarded (ambiguous) field to MISSED.

    `guarded` is [(field name, the check name it carried before the guard)]. A dependent is a
    field carrying the same check name as a guarded field, or a check whose inputs
    (CROSS_FIELD_CHECK_INPUTS) include a guarded field. Only a refusal is demoted: a check that
    could not be judged is not evidence against the dependent's value."""
    guarded_names = {name for name, _ in guarded}
    for name, field in (fields or {}).items():
        if name in guarded_names or field.get("state") != "REFUSED":
            continue
        check = (field.get("check") or {}).get("name")
        cause = None
        for g_name, g_check in guarded:
            if (g_check is not None and check == g_check) or g_name in CROSS_FIELD_CHECK_INPUTS.get(check, ()):
                cause = g_name
                break
        if cause is None:
            continue
        field.update({
            "value": None,
            "check": {"name": "not_extractable", "passed": True,
                      "detail": "%s:%s (%s refused against an ambiguous OCR value)"
                                % (DEPENDS_ON_AMBIGUOUS_OCR_REASON, cause, check)},
            "state": "MISSED",
            "depends_on_ambiguous_ocr": cause,
        })
        field.pop("refused_value", None)
        field.pop("refused_page", None)


# --------------------------------------------------------------------------- #
# #1477 / F-231: an OCR-read price band (or face value) whose leading digit is wrong.
#
# Two OCR faults leave a well-formed number that passes every type, range and ordering check:
#   lost digit    "Rs 172.00" read "72.00"  (the band reads 72 / 82)
#   extra digit   the rupee glyph read as a digit, "Rs 172.00" read "7172.00", "Rs 2" read "72"
# The advert prints each end of the band more than once ("lower / upper end of the Price Band
# (x)", "FLOOR PRICE x", "Price Band of x to y"), and the face value many times. When those other
# mentions contradict the read in either direction, the read is AMBIGUOUS: the field becomes
# MISSED with the cause (the item 44 shape, `guard_ambiguous_thousands`), never REFUSED. MISSED is
# on the KEEP path of the re-read clear (reread-answer-clear.ts), so a stored band survives a
# misjudged guard; a REFUSED here would clear a correct published band (PR #1483 review MAJOR-1).
#
# Evidence is deliberately narrow: whole-rupee numbers only; nothing from a P/E, EPS, "times" or
# market-capitalisation line (or the line after such a heading), where a floor/cap price is
# printed as an input to another figure; and a longer mention whose extra lead is one glyph-shaped
# digit (2 / 7 / 8, how the rupee sign OCRs) is a glyph misread, not evidence of a lost digit.
# --------------------------------------------------------------------------- #
OCR_PRICE_LOST_DIGIT_REASON = "ocr_price_band_leading_digit_lost"
OCR_PRICE_EXTRA_DIGIT_REASON = "ocr_price_band_glyph_read_as_digit"
OCR_FACE_EXTRA_DIGIT_REASON = "ocr_face_value_glyph_read_as_digit"
OCR_PRICE_SIBLING_REASON = "ocr_price_band_sibling_ambiguous"
OCR_PRICE_UNORDERED_REASON = "ocr_price_band_unordered"
OCR_BAND_MAX_RATIO = 1.4  # SME cap / floor limit (extract_filing.check_price_band); MAINBOARD is 1.2
GLYPH_DIGITS = "278"
_AMT = r"(?:[^\s\d(]\s*)?(\d[\d,]*(?:\.\d+)?)"
_BAND_MENTION_RX = {
    "price_band_floor": [
        re.compile(r"FLOOR\s+PRICE\s*(?:OF\s*)?\(?\s*" + _AMT, re.I),
        re.compile(r"LOWER\s+END\s+OF\s+THE\s+PRICE\s+BAND\s*\(\s*" + _AMT, re.I),
        re.compile(r"PRICE\s+BAND\s+OF\s*" + _AMT + r"\s*TO\b", re.I),
    ],
    "price_band_cap": [
        re.compile(r"CAP\s+PRICE\s*(?:OF\s*)?\(?\s*" + _AMT, re.I),
        re.compile(r"(?:UPPER|HIGHER)\s+END\s+OF\s+THE\s+PRICE\s+BAND\s*\(\s*" + _AMT, re.I),
        re.compile(r"PRICE\s+BAND\s+OF\s*(?:[^\s\d(]\s*)?\d[\d,]*(?:\.\d+)?\s*TO\s*" + _AMT, re.I),
    ],
    "face_value": [re.compile(r"FACE\s*VALUE\s*OF\s*" + _AMT, re.I)],
}
_DERIVED_CONTEXT_RX = re.compile(
    r"P\s*/\s*E\b|\bPIE\b|PRICE\s*TO\s*EARNING|EARNINGS?\s+PER\s+SHARE|\bEPS\b|\bTIMES\b|MARKET\s*CAP", re.I)


def _whole_rupees(token):
    """'172.00' / '1,700' -> '172' / '1700'; a non-integer amount ('16.54') -> None."""
    try:
        value = float(str(token).replace(",", ""))
    except ValueError:
        return None
    if value <= 0 or value != int(value):
        return None
    return str(int(value))


def band_mentions(name, texts):
    """Every whole-rupee number the advert prints for `name` (one band end, or the face value),
    skipping any printed on a P/E / EPS / times / market-cap line or the line after one."""
    found = []
    for text in texts:
        lines = (text or "").splitlines()
        for k, line in enumerate(lines):
            prev = lines[k - 1] if k > 0 else ""
            for rx in _BAND_MENTION_RX.get(name, ()):
                for m in rx.finditer(line):
                    if _DERIVED_CONTEXT_RX.search(prev) or _DERIVED_CONTEXT_RX.search(line[:m.start()]):
                        continue
                    w = _whole_rupees(m.group(1))
                    if w is not None:
                        found.append(w)
    return found


def _lost_digit_sources(read, mentions):
    """Longer mentions ending in the read digits, minus a single glyph-shaped extra lead."""
    if read in mentions:
        return []
    return sorted({m for m in mentions if len(m) > len(read) and m.endswith(read)
                   and not (len(m) == len(read) + 1 and m[0] in GLYPH_DIGITS)}, key=int)


def _extra_digit_source(read, mentions):
    """The read minus a glyph-shaped first digit, when the advert prints THAT more often than the
    read itself (glass-wall's OCR prints "FACE VALUE OF 72" twice and "OF 2" ten times)."""
    if len(read) < 2 or read[0] not in GLYPH_DIGITS or read[1] == "0":
        return None
    shorter = read[1:]
    return shorter if mentions.count(shorter) > mentions.count(read) else None


_SEVEN_BEFORE_FACE_VALUE = frozenset("7%d" % v for v in (1, 2, 4, 5, 10, 100))
_FLOOR_MULTIPLE_RX = re.compile(r"FLOOR\s+PRICE\s+IS\s+(\d+(?:\.\d+)?)\s+TIMES\s+(?:OF\s+)?THE\s+FACE\s+VALUE", re.I)


def _floor_multiple_proves(floor_field, face, texts):
    """True when the advert's "floor price is N times the face value" agrees with this face value."""
    floor = _read_value(floor_field) if floor_field else None
    m = _FLOOR_MULTIPLE_RX.search(" ".join(t or "" for t in texts))
    return bool(m and floor and abs(floor / face - float(m.group(1))) <= 0.02 * float(m.group(1)))


def _mark_ambiguous(field, value, reason, detail):
    field.update({
        "value": None,
        "check": {"name": "not_extractable", "passed": True, "detail": "%s: %s" % (reason, detail)},
        "state": "MISSED",
        "ambiguous_token": str(value),
    })
    field.pop("refused_value", None)
    field.pop("refused_page", None)


def guard_price_band_lost_digit(fields, page_text):
    """MISS (never refuse) an OCR-only price band whose leading digit the advert itself
    contradicts, in either direction, and an OCR-only face value whose first digit is the
    rupee glyph. `page_text` maps page index -> that page's text. Returns `fields`.

    Lost digit: a band end's read digits are the tail of a longer number the advert prints for
    that end (and never the read number), and some such pair forms a valid band.
    Extra digit: a band end reads with a leading 2 / 7 / 8 the advert never prints, while it
    prints the number without that digit. One ambiguous end makes both ends MISSED (B4(c))."""
    if not fields:
        return fields
    texts = [page_text[k] for k in sorted(page_text)]
    guarded = []
    floor_f, cap_f = fields.get("price_band_floor"), fields.get("price_band_cap")
    if floor_f and cap_f and "OCR" in (floor_f.get("source_text"), cap_f.get("source_text")):
        floor_v, cap_v = _read_value(floor_f), _read_value(cap_f)
        if floor_v is not None and cap_v is not None:
            why, cands = {}, {}
            for name, value in (("price_band_floor", floor_v), ("price_band_cap", cap_v)):
                read = _whole_rupees(value)
                if read is None:
                    cands[name] = [value]
                    continue
                mentions = band_mentions(name, texts)
                longer = _lost_digit_sources(read, mentions)
                cands[name] = [int(read)] + [int(m) for m in longer]
                if longer:
                    why[name] = (OCR_PRICE_LOST_DIGIT_REASON,
                                 "read %s, the advert prints %s" % (value, "/".join(longer)))
                shorter = _extra_digit_source(read, mentions)
                if shorter:
                    why[name] = (OCR_PRICE_EXTRA_DIGIT_REASON, "read %s, the advert prints %s" % (value, shorter))
            read_pair = (cands["price_band_floor"][0], cands["price_band_cap"][0])
            lost_pair = any(r == OCR_PRICE_LOST_DIGIT_REASON for r, _ in why.values()) and any(
                (f, c) != read_pair and f < c <= OCR_BAND_MAX_RATIO * f
                for f in cands["price_band_floor"] for c in cands["price_band_cap"])
            extra = any(r == OCR_PRICE_EXTRA_DIGIT_REASON for r, _ in why.values())
            if lost_pair or extra:
                for name, field, value in (("price_band_floor", floor_f, floor_v), ("price_band_cap", cap_f, cap_v)):
                    original = (field.get("check") or {}).get("name")
                    if name in why:
                        _mark_ambiguous(field, value, *why[name])
                    else:
                        other = "price_band_cap" if name == "price_band_floor" else "price_band_floor"
                        _mark_ambiguous(field, value, OCR_PRICE_SIBLING_REASON, other)
                    guarded.append((name, original))
    # An OCR band its own ordering check refused (omara-ventures: "TO 31 1.00" read 31 for 311)
    # is an unreadable read, not evidence the stored band is wrong: MISSED, kept (OD-161 keeps an
    # OCR value; only a text read may clear). A text-layer refusal is untouched.
    if (floor_f and cap_f and not guarded
            and any(f.get("source_text") == "OCR" and f.get("state") == "REFUSED"
                    and (f.get("check") or {}).get("name") == "price_band_ordering" for f in (floor_f, cap_f))):
        detail = (floor_f.get("check") or {}).get("detail") or (cap_f.get("check") or {}).get("detail")
        for name, field in (("price_band_floor", floor_f), ("price_band_cap", cap_f)):
            if field.get("state") not in ("REFUSED", "VALUE"):
                continue
            original = (field.get("check") or {}).get("name")
            _mark_ambiguous(field, _read_value(field), OCR_PRICE_UNORDERED_REASON, detail)
            guarded.append((name, original))
    face_f = fields.get("face_value")
    if face_f and face_f.get("source_text") == "OCR":
        value = _read_value(face_f)
        read = _whole_rupees(value) if value is not None else None
        if read is not None:
            shorter = _extra_digit_source(read, band_mentions("face_value", texts))
            # "Rs 10" read as 710 every time it is printed (Monomark): no mention can contradict it.
            if not shorter and read in _SEVEN_BEFORE_FACE_VALUE and not _floor_multiple_proves(
                    fields.get("price_band_floor"), float(read), texts):
                shorter = read[1:]
            if shorter:
                original = (face_f.get("check") or {}).get("name")
                _mark_ambiguous(face_f, value, OCR_FACE_EXTRA_DIGIT_REASON,
                                "read %s, the advert prints %s" % (value, shorter))
                guarded.append(("face_value", original))
    if guarded:
        demote_dependents_of_ambiguous(fields, guarded)
    return fields


def main():
    # MINOR-3: `import memory_guard` resolves via the script's own directory
    # on sys.path — true automatically when this file is run directly
    # (`python ocr_pages.py ...`, the only way it is invoked today), but NOT
    # guaranteed under `python -m scripts.ocr_pages` or once imported as a
    # package submodule. Insert the directory explicitly so the import is
    # robust to either invocation style.
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import memory_guard
    memory_guard.install_memory_ceiling()

    argv = sys.argv[1:]
    if not argv:
        print("usage: ocr_pages.py <pdf-path> [--dpi N] [--backend rapidocr|tesseract] "
              "[--pages 0,1]")
        return 2
    dpi = int(argv[argv.index("--dpi") + 1]) if "--dpi" in argv else DEFAULT_DPI
    backend = argv[argv.index("--backend") + 1] if "--backend" in argv else DEFAULT_BACKEND
    pages = None
    if "--pages" in argv:
        pages = [int(p) for p in argv[argv.index("--pages") + 1].split(",")]
    path = [a for a in argv if not a.startswith("--")][0]
    if not backend_available(backend):
        print(json.dumps({"error": "ocr backend %s not available" % backend}))
        return 3
    try:
        result = ocr_pdf_pages(path, pages, dpi, backend)
    except Exception as exc:
        # W-137/MAJOR-2: exit 4 here (not 3 — this CLI already uses 3 for
        # "backend unavailable"). Not on the node auto-persist path today
        # (only extract_filing.py is spawned there), but a standalone caller
        # still gets a clean failure instead of an OOM kill. `MemoryError` is
        # the direct hit; `is_memory_exhaustion` also catches the OCR
        # backend's own C-extension allocation failures (onnxruntime/opencv)
        # that RLIMIT_AS surfaces as OSError/RuntimeError instead.
        if not memory_guard.is_memory_exhaustion(exc):
            raise
        print(memory_guard.memory_ceiling_error_json(memory_guard.max_rss_mb()))
        return 4
    print(json.dumps({
        "source_doc": os.path.basename(path), "backend": backend, "dpi": dpi,
        "pages": [{"page": i, "confidence": round(c, 4), "text": t}
                  for i, t, c in result],
    }, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
