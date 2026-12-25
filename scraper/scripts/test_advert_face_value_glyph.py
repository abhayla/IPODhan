"""An advert whose rupee sign OCR read as a leading 7 gives no face value (Monomark: "Rs 10" read as 710)."""
import pytest

import extract_filing as ef


@pytest.mark.parametrize("face", [710.0, 72.0, 75.0, 71.0, 7100.0])
def test_a_seven_in_front_of_a_standard_face_value_is_refused(face):
    assert ef._advert_face_value_misread(face, 120.0, "no multiple printed", False) == (
        "face_value_rupee_sign_read_as_seven")


@pytest.mark.parametrize("face", [1.0, 2.0, 5.0, 10.0, 100.0])
def test_standard_face_values_are_kept(face):
    assert ef._advert_face_value_misread(face, 120.0, "no multiple printed", False) is None


def test_a_value_the_floor_multiple_proves_is_kept():
    text = "THE FLOOR PRICE IS 2.00 TIMES THE FACE VALUE OF THE EQUITY SHARES"
    assert ef._FLOOR_TIMES_FACE_RX.search(text)
    assert ef._advert_face_value_misread(75.0, 150.0, text, False) is None
