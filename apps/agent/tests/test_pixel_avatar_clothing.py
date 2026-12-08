"""Clothing tint must never change the face, silhouette or overlapping hair."""
from functools import reduce
import io

from PIL import Image, ImageChops
import pytest

from buildurprofile_agent import contracts
from buildurprofile_agent.skills.pixel_avatar_layers import load_pixel_avatar_layers
from buildurprofile_agent.skills.pixel_avatar_layers_v2 import render_layered_hair_pixel_avatar


def traits(**overrides):
    assert hasattr(contracts, 'PixelAvatarTraitsV4'), 'clothing traits are not supported yet'
    return contracts.PixelAvatarTraitsV4.model_validate({
        'subject': 'usable', 'hair_length': 'short', 'hair_tie': 'loose',
        'hair_layers': 'none', 'bangs': 'unknown', 'hair_color': 'dark',
        'glasses': 'none', 'headwear': 'none', 'earwear': 'none', 'neckwear': 'none',
        'clothing_color': 'unknown',
    } | overrides)


def render(**overrides):
    from buildurprofile_agent.skills.pixel_avatar_clothing import render_clothed_pixel_avatar
    return render_clothed_pixel_avatar(traits(**overrides))


def decode(result):
    assert result is not None
    with Image.open(io.BytesIO(result.bytes)) as image:
        assert image.mode == 'RGBA' and image.size == (1254, 1254)
        return image.copy()


def difference(a, b):
    return reduce(ImageChops.lighter, ImageChops.difference(a, b).split())


def test_blue_clothes_keep_the_face_and_all_transparency_exactly_unchanged():
    selection = traits(clothing_color='blue')
    from buildurprofile_agent.skills.pixel_avatar_clothing import render_clothed_pixel_avatar
    image = decode(render_clothed_pixel_avatar(selection))
    base = load_pixel_avatar_layers()._image('base')
    changed = difference(image, base)
    assert changed.getbbox() == (247, 823, 1007, 1155)
    assert image.crop((0, 0, 1254, 823)).tobytes() == base.crop((0, 0, 1254, 823)).tobytes()
    assert image.getchannel('A').tobytes() == base.getchannel('A').tobytes()
    red, green, blue, alpha = image.getpixel((600, 1100))
    assert blue > green > red and alpha == 255
    assert image.getpixel((600, 1100)) != image.getpixel((640, 940)), 'shirt folds need their own shade'
    assert image.getpixel((600, 830)) == base.getpixel((600, 830)), 'neck must remain skin-colored'


@pytest.mark.parametrize('color', ['black','gray','beige','brown','red','orange','yellow','green','teal','blue','navy','purple','pink'])
def test_each_supported_color_can_be_the_only_personalized_trait(color):
    traits(clothing_color=color)
    image = decode(render(clothing_color=color))
    base = load_pixel_avatar_layers()._image('base')
    assert difference(image, base).getbbox() is not None
    assert image.getchannel('A').tobytes() == base.getchannel('A').tobytes()


@pytest.mark.parametrize('color', ['white', 'unknown'])
def test_unclear_or_white_clothing_keeps_the_original_outfit_and_hair(color):
    choices = dict(hair_length='long', hair_tie='loose', hair_layers='face_framing', bangs='wispy', hair_color='blue')
    legacy_traits = contracts.PixelAvatarTraitsV3.model_validate(traits(**choices).model_dump(exclude={'clothing_color'}))
    expected = decode(render_layered_hair_pixel_avatar(legacy_traits))
    assert decode(render(**choices, clothing_color=color)).tobytes() == expected.tobytes()


def test_clothing_tint_does_not_overpaint_long_hair_over_the_shirt():
    choices = dict(hair_length='long', hair_tie='loose', hair_layers='face_framing', bangs='wispy', hair_color='blue')
    untinted = decode(render(**choices))
    tinted = decode(render(**choices, clothing_color='pink'))
    base = load_pixel_avatar_layers()._image('base')
    hair_changes = difference(untinted, base).point(lambda value: 255 if value else 0)
    assert not ImageChops.multiply(difference(tinted, untinted), hair_changes).getbbox()
    assert tinted.getpixel((600, 1100)) != untinted.getpixel((600, 1100))


@pytest.mark.parametrize('subject', ['unclear', 'multiple_people', 'no_person'])
def test_no_clothing_candidate_when_the_primary_person_is_unclear(subject):
    traits(subject=subject)
    assert render(subject=subject, clothing_color='red') is None


def test_unknown_clothing_without_other_changes_retains_default_fallback():
    traits()
    assert render() is None
