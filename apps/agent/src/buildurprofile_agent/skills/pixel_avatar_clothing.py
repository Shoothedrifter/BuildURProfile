"""Tint only the approved shirt pixels after the existing hair composition."""
from functools import lru_cache
from importlib.resources import files
import io

from PIL import Image, ImageChops

from ..contracts import PixelAvatarTraitsV3, PixelAvatarTraitsV4
from ..providers.base import GeneratedImage
from .pixel_avatar_layers import _assert_output_geometry, _decode_png, _read_pinned, load_pixel_avatar_layers
from .pixel_avatar_layers_v2 import render_layered_hair_pixel_avatar

_MASK_SHA256 = '2b4c93ca23ff8c86d2f56e69df7f17485e40913f2336f6f6479247c614a284a9'
# Midtone swatches. The source shirt's light/shadow ratios are retained for every pixel.
_COLORS = {
    'black': (57, 53, 63), 'gray': (145, 146, 153), 'beige': (207, 179, 139),
    'brown': (153, 109, 84), 'red': (193, 86, 91), 'orange': (220, 141, 88),
    'yellow': (224, 193, 103), 'green': (107, 154, 119), 'teal': (83, 156, 157),
    'blue': (100, 151, 204), 'navy': (69, 86, 128), 'purple': (150, 119, 180),
    'pink': (214, 145, 170),
}


@lru_cache(maxsize=1)
def _clothing_mask() -> Image.Image:
    pack = files('buildurprofile_agent').joinpath('resources', 'pixel-avatar-v4')
    mask = _decode_png(_read_pinned(pack, 'allow-clothing.png', _MASK_SHA256), 'L')
    if mask.getbbox() != (247, 823, 1007, 1155) or any(mask.histogram()[1:255]):
        raise PermissionError('Invalid Pixel World clothing area')
    return mask


def render_clothed_pixel_avatar(traits: PixelAvatarTraitsV4) -> GeneratedImage | None:
    if traits.subject != 'usable':
        return None
    legacy = render_layered_hair_pixel_avatar(PixelAvatarTraitsV3.model_validate(
        traits.model_dump(exclude={'clothing_color'}),
    ))
    color = _COLORS.get(traits.clothing_color)
    if color is None:
        return legacy

    base = load_pixel_avatar_layers()._image('base')
    if legacy is None:
        original = base
    else:
        with Image.open(io.BytesIO(legacy.bytes)) as image:
            original = image.copy()
    mask = _clothing_mask()
    box = mask.getbbox()
    base_crop = base.crop(box).tobytes()
    current = original.crop(box).tobytes()
    pixels = bytearray(current)
    allowed = mask.crop(box).tobytes()
    # A hair strand may cover part of the shirt. Only original, still-visible shirt pixels are tinted.
    swatches = {}
    for index, permitted in enumerate(allowed):
        offset = index * 4
        source = base_crop[offset:offset + 4]
        if permitted and current[offset:offset + 4] == source:
            if source not in swatches:
                light = sum(a * b for a, b in zip(source[:3], (.2126, .7152, .0722))) / 209.3862
                swatches[source] = bytes(round(min(255, channel * light)) for channel in color) + b'\xff'
            pixels[offset:offset + 4] = swatches[source]
    output = original.copy()
    output.paste(Image.frombytes('RGBA', original.crop(box).size, bytes(pixels)), box)
    _assert_output_geometry(output, original, mask, ImageChops.invert(mask))
    if output.getchannel('A').tobytes() != original.getchannel('A').tobytes():
        raise PermissionError('Pixel World clothing changed the silhouette')
    if output.tobytes() == base.tobytes():
        return None
    encoded = io.BytesIO()
    output.save(encoded, format='PNG')
    return GeneratedImage(encoded.getvalue())
