"""The ruled-table route reads its cells side by side and each picture once.

Sagar Defence's 6-page, 93-investor letter took 2,100 single recognitions one after
another and passed the caller's 120 s limit on staging (row E-anchor-sagar-timeout).
"""

import threading

import pytest

import anchor_cell_reader
import anchor_grid


class Picture:
    """The two things the reader asks of an image array."""

    def __init__(self, text):
        self.shape = (48, len(text), 3)
        self.text = text

    def tobytes(self):
        return self.text.encode()


class Recogniser:
    def __init__(self):
        self.calls = []

    def __call__(self, images):
        self.calls.append([p.text for p in images])
        return [(p.text, 0.9) for p in images], 0.0


def test_the_same_picture_is_recognised_once():
    model = Recogniser()
    reader = anchor_cell_reader.CellReader(None, model, workers=2)
    for _ in range(3):
        assert reader.text_recognizer([Picture("1,02,051")])[0][0][0] == "1,02,051"
    assert reader.text_recognizer([Picture("1,02,052")])[0][0][0] == "1,02,052"
    assert model.calls == [["1,02,051"], ["1,02,052"]]


def test_a_batch_goes_to_the_model_whole():
    # A batch pads every picture to the widest, so dropping the remembered ones
    # would change what the model sees.
    model = Recogniser()
    reader = anchor_cell_reader.CellReader(None, model, workers=2)
    reader.text_recognizer([Picture("a")])
    reader.text_recognizer([Picture("a"), Picture("bb")])
    assert model.calls == [["a"], ["a", "bb"]]


def test_reads_run_side_by_side_and_keep_their_order():
    together = threading.Barrier(3, timeout=5)

    def read(value):
        together.wait()
        return value * 2

    reader = anchor_cell_reader.CellReader(None, Recogniser(), workers=3)
    assert reader.each(read, [1, 2, 3]) == [2, 4, 6]


def test_every_cell_of_a_table_is_read_through_the_reader(monkeypatch):
    Image = pytest.importorskip("PIL.Image")
    xs, ys = [0, 50, 100, 150], [0, 30, 60, 90]
    monkeypatch.setattr(anchor_grid, "continued", lambda *_: [(xs, list(ys))])
    monkeypatch.setattr(anchor_grid, "cuts_text", lambda *_: False)
    monkeypatch.setattr(anchor_grid, "cuts_column", lambda *_: False)
    monkeypatch.setattr(anchor_grid, "read_value", lambda crop, _engine: "%dx%d" % crop.size)
    seen = []

    class Reader:
        def each(self, fn, items):
            seen.append(len(items))
            return [fn(item) for item in items]

    page = Image.new("L", (150, 90), 255)
    tables = anchor_grid.read_tables(page, 1, Reader(), None, float("inf"))
    assert seen == [9]
    assert tables[0][2] == [["42x22"] * 3] * 3


def test_the_models_are_moved_to_calm_threads_once(monkeypatch):
    built = []
    monkeypatch.setattr(anchor_cell_reader, "_session_run",
                        lambda wrapped, threads: built.append(wrapped) or "calm")

    class Model:
        infer = "det-or-cls"
        session = "rec"

    class Engine:
        text_detector, text_cls, text_recognizer = Model(), Model(), Model()

    engine = Engine()
    anchor_cell_reader.calm_engine(engine)
    anchor_cell_reader.calm_engine(engine)
    assert built == ["det-or-cls", "det-or-cls", "rec"]
    assert engine.text_recognizer.session == "calm"
