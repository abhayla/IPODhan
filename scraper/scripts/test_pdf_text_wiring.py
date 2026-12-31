"""Pages read by word position (anchor letters here; lines_for_page in extract_filing does the same)
come from the same page with the padding spaces removed, or a split figure returns there."""
import anchor_report_text


class Page:
    """A page with one padding space between "1" and "0"; `filter` returns the mended page."""

    chars = [{"text": t, "x0": x0, "x1": x0 + 3.7, "top": 1.0, "fontname": "F", "size": 6.6, "object_type": "char"}
             for t, x0 in (("1", 334.1), (" ", 334.8), ("0", 337.9))]

    def __init__(self, mended=False):
        self.mended = mended

    width, height, images, edges = 595.0, 842.0, [], []

    def find_tables(self, _settings=None):
        return []

    def filter(self, _keep):
        return Page(mended=True)

    def extract_words(self, **_kw):
        return [{"text": "10" if self.mended else "1", "x0": 334.1, "x1": 341.6, "top": 1.0, "bottom": 7.6}]

    def close(self):
        pass


class Pdf:
    pages = [Page()]

    def __enter__(self):
        return self

    def __exit__(self, *_a):
        return False


def test_an_anchor_letter_is_read_with_padding_spaces_removed(monkeypatch):
    seen = []
    monkeypatch.setattr(anchor_report_text.pdfplumber, "open", lambda _p: Pdf())
    monkeypatch.setattr(anchor_report_text, "table_bands", lambda words: seen.extend(words) or (_ for _ in ()).throw(StopIteration))
    try:
        anchor_report_text.extract("x.pdf", ocr=False)
    except StopIteration:
        pass
    assert [w["text"] for w in seen[0]] == ["10"]
