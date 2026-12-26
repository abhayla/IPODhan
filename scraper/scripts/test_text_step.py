"""The saved text step: its fingerprint moves with anything that can change the text, and a replay
of saved data hands the field readers what the full read handed them."""
import ast
import builtins
import os
import shutil

import pytest

import extract_filing
import kpi_table_layout
import text_step

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURE = os.path.join(HERE, "..", "tests", "fixtures", "ocr", "kanohar-prospectus-page341.pdf")


def _copy_of_sources(tmp_path):
    for name in text_step.TEXT_STEP_FILES:
        shutil.copy(os.path.join(HERE, name), tmp_path / name)
    return str(tmp_path)


@pytest.mark.parametrize("name", text_step.TEXT_STEP_FILES)
def test_a_change_to_any_text_step_file_changes_the_fingerprint(tmp_path, name):
    source_dir = _copy_of_sources(tmp_path)
    before = text_step.fingerprint("RHP", source_dir=source_dir)
    assert before == text_step.fingerprint("RHP")
    with open(tmp_path / name, "a", encoding="utf-8") as fh:
        fh.write("\n# changed\n")
    assert text_step.fingerprint("RHP", source_dir=source_dir) != before


@pytest.mark.parametrize("library", ("pdfplumber", "pdfminer.six", "rapidocr-onnxruntime", "onnxruntime", "pypdfium2"))
def test_a_library_version_changes_the_fingerprint(monkeypatch, library):
    before = text_step.fingerprint("RHP")
    versions = dict(text_step.library_versions(), **{library: "0.0.0-other"})
    monkeypatch.setattr(text_step, "library_versions", lambda: versions)
    assert text_step.fingerprint("RHP") != before


def test_an_ocr_model_file_changes_the_fingerprint(tmp_path, monkeypatch):
    model = tmp_path / "det.onnx"
    model.write_bytes(b"one")
    monkeypatch.setattr(text_step, "ocr_model_files", lambda: [str(model)])
    before = text_step.fingerprint("RHP")
    model.write_bytes(b"two")
    assert text_step.fingerprint("RHP") != before


def test_the_word_filter_and_the_read_arguments_change_the_fingerprint(monkeypatch):
    before = text_step.fingerprint("RHP")
    assert text_step.fingerprint("PRICE_BAND_AD") != before
    assert text_step.fingerprint("RHP", ocr_dpi=123) != before
    assert text_step.fingerprint("RHP", ocr_backend="tesseract") != before
    monkeypatch.setattr(kpi_table_layout, "_WORTH_READING", kpi_table_layout._YEAR)
    assert text_step.fingerprint("RHP") != before


def _local_imports(name):
    with open(os.path.join(HERE, name), encoding="utf-8") as fh:
        tree = ast.parse(fh.read())
    found = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            found.add(node.module.split(".")[0])
    return {module + ".py" for module in found if os.path.exists(os.path.join(HERE, module + ".py"))}


def test_every_local_module_the_text_step_reads_through_is_fingerprinted():
    # kpi_table_layout is a field reader; only its word filter belongs to the text step (below).
    for name in text_step.TEXT_STEP_FILES:
        extra = _local_imports(name) - set(text_step.TEXT_STEP_FILES) - {"kpi_table_layout.py"}
        assert not extra, "%s imports %s: add it to TEXT_STEP_FILES" % (name, sorted(extra))


def test_the_word_filter_depends_on_nothing_that_is_not_fingerprinted():
    names = set(kpi_table_layout.page_words.__code__.co_names)
    for const in kpi_table_layout.page_words.__code__.co_consts:
        names.update(getattr(const, "co_names", ()))
    module_names = {n for n in names if n in vars(kpi_table_layout) and not hasattr(builtins, n)}
    assert module_names == set(text_step.WORD_FILTER_PATTERNS)
    with open(os.path.join(HERE, "text_step.py"), encoding="utf-8") as fh:
        source = fh.read()
    assert source.count("kpi_table_layout.page_words(") == 1


def test_no_pdf_text_or_ocr_is_read_in_the_field_step_of_extract():
    with open(os.path.join(HERE, "extract_filing.py"), encoding="utf-8") as fh:
        source = fh.read()
    for call in ("render_pages_scaled(", "ocr_image(", ".extract_text("):
        assert call not in source, "%s belongs in text_step.py, where it is fingerprinted" % call


def test_pack_and_unpack_keep_the_shapes_the_field_readers_use():
    step = {"page_texts": [(0, "a ₹"), (1, "")], "words_by_page": {0: [(1.5, 2.0, 3.0, 4.0, "a")], 1: []},
            "ocr_confidence": {1: 0.91}, "ocr_render": {1: (2000, 2400)}, "unread_pages": [(1, "why")]}
    assert text_step.unpack(text_step.pack(step)) == step
    assert text_step.pack(step) == text_step.pack(text_step.unpack(text_step.pack(step)))


def test_a_replay_gives_the_same_envelope_without_reading_the_pages_again(monkeypatch):
    full = extract_filing.extract(FIXTURE, "PROSPECTUS", ocr=False, emit_text_step=False)
    packed = []
    original = text_step.pack
    monkeypatch.setattr(text_step, "pack", lambda step: packed.append(original(step)) or packed[-1])
    again = extract_filing.extract(FIXTURE, "PROSPECTUS", ocr=False)
    monkeypatch.setattr(text_step, "read", lambda *a, **k: pytest.fail("a replay read the pages again"))
    replay = extract_filing.extract(FIXTURE, "PROSPECTUS", saved_text_step=packed[0])
    assert full == again == replay
    assert "text_step" not in replay
