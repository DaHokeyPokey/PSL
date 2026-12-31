"""Names and phone photos as real players send them (#950).

Fixtures used to be lowercase ASCII names and synthetic JPEGs; the 30 Dec audit found capitals,
curly apostrophes, no-break spaces and phone photos broke only in production.
"""

from __future__ import annotations

from io import BytesIO

from PIL import Image

CURLY_APOSTROPHE = "\N{RIGHT SINGLE QUOTATION MARK}"
NO_BREAK_SPACE = "\N{NO-BREAK SPACE}"

# (username, display name). Usernames are ASCII letters and digits, and 8 of 9 real ones start
# with a capital; display names and season names carry what phones and keyboards type.
PLAYERS = (
    ("Ash", "Ash"),
    ("bree", "bree"),
    ("ONeil", f"O{CURLY_APOSTROPHE}Neil"),
    ("jeanluc", f"Jean{NO_BREAK_SPACE}Luc"),
    ("Zoe", "Zoë"),
    ("Kai", "Groß"),
)

SEASON_NAMES = (
    "Friday Sealed",
    "friday night league",
    f"O{CURLY_APOSTROPHE}Neil{CURLY_APOSTROPHE}s Cup",
    f"Jean{NO_BREAK_SPACE}Luc League",
    "Zoë Sealed",
    "Große Liga",
)

# A card list copied from a phone: (the name as typed, the card's name).
TYPED_CARD_NAMES = (
    ("Urza's Saga", "Urza's Saga"),
    ("lightning bolt", "Lightning Bolt"),
    ("JÖTUN GRUNT", "Jötun Grunt"),
    ("Æther Vial", "Æther Vial"),
    ("Großer Drache", "Großer Drache"),
    (f"Urza{CURLY_APOSTROPHE}s Saga", "Urza's Saga"),
    (f"Lightning{NO_BREAK_SPACE}Bolt", "Lightning Bolt"),
)
CARD_NAMES = tuple(dict.fromkeys(name for _, name in TYPED_CARD_NAMES))


def make_ultra_hdr_jpeg() -> bytes:
    """A phone's Ultra HDR photo: a 96x72 primary image and a 48x36 gain map joined by MPF."""
    primary = Image.new("RGB", (96, 72), (255, 0, 0))
    gain_map = Image.new("RGB", (48, 36), (128, 128, 128))
    output = BytesIO()
    primary.save(output, format="MPO", save_all=True, append_images=[gain_map])
    return output.getvalue()


# An MP4 file's first box, as a motion photo carries the clip after the JPEG's end marker.
MOTION_PHOTO_VIDEO = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00isommp42" + bytes(64)


def make_motion_photo_jpeg() -> bytes:
    """A phone's motion photo: a 96x72 JPEG with the video's bytes after its end marker."""
    output = BytesIO()
    Image.new("RGB", (96, 72), (255, 0, 0)).save(output, format="JPEG")
    return output.getvalue() + MOTION_PHOTO_VIDEO
