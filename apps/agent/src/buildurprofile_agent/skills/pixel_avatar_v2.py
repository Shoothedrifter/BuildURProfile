"""Apply a supported photo classification to the approved Pixel World layers."""

from ..contracts import PixelAvatarTraitsV4
from ..providers.base import ImageProviderError


STYLE_ID = "pixel-halfbody-v1"
CLOTHING_RECIPE_VERSION = "5.0.0"


async def generate_clothed_pixel_avatar(inputs: dict, tools: dict) -> dict:
    await tools["check_cancel"]()
    if inputs["styleId"] != STYLE_ID:
        raise ImageProviderError("STYLE_UNAVAILABLE")

    status = await tools["read_output_status"]()
    if asset_id := status["assetId"]:
        if not status["exists"]:
            raise ImageProviderError("PIXEL_CANDIDATE_EXPIRED")
        return {"outputAssetId": asset_id, "recipeVersion": CLOTHING_RECIPE_VERSION}

    classify = tools["classify_portrait"]
    if classify is None:
        raise ImageProviderError("PROVIDER_UNAVAILABLE")
    portrait = await tools["read_portrait"]()
    await tools["check_cancel"]()
    traits = await classify(portrait)
    await tools["check_cancel"]()
    if type(traits) is not PixelAvatarTraitsV4:
        raise ImageProviderError("PIXEL_TRAITS_INVALID")
    if traits.subject != "usable":
        raise ImageProviderError("PIXEL_PHOTO_UNCLEAR")

    image = await tools["compose_layers"](traits)
    await tools["check_cancel"]()
    output_id = await tools["store_output"](image)
    if not await tools["output_exists"](output_id):
        raise ImageProviderError("PIXEL_OUTPUT_INVALID")
    return {"outputAssetId": output_id, "recipeVersion": CLOTHING_RECIPE_VERSION}
