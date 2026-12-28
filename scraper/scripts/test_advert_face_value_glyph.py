"""An advert whose rupee sign OCR read as a leading 7 gives no face value (Monomark: "Rs 10" read as 710)."""
import pytest

import ocr_pages


def guard(face, floor, text, source="OCR"):
    fields = {name: {"value": v, "page": 1, "state": "VALUE", "source_text": source,
                     "check": {"name": "face_value_positive", "passed": True, "detail": ""}}
              for name, v in (("price_band_floor", floor), ("face_value", face))}
    return ocr_pages.guard_price_band_lost_digit(fields, {1: text})["face_value"]


@pytest.mark.parametrize("face", [710.0, 72.0, 75.0, 71.0, 7100.0])
def test_a_seven_in_front_of_a_standard_face_value_is_missed(face):
    field = guard(face, 120.0, "FACE VALUE OF %d EACH" % face)
    assert field["value"] is None and field["state"] == "MISSED"


@pytest.mark.parametrize("face", [1.0, 2.0, 5.0, 10.0, 100.0])
def test_standard_face_values_are_kept(face):
    assert guard(face, 120.0, "no multiple printed")["value"] == face


def test_a_value_the_floor_multiple_proves_is_kept():
    assert guard(75.0, 150.0, "THE FLOOR PRICE IS 2.00 TIMES THE FACE VALUE OF THE EQUITY SHARES")["value"] == 75.0


def test_a_text_layer_read_is_left_alone():
    assert guard(75.0, 150.0, "no multiple printed", source="TEXT")["value"] == 75.0
