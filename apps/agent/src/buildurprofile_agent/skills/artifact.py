"""Validate the final renderer contract and portrait asset reference."""

from ..contracts import DesignConfigV4


async def verify_artifact_v4(inputs: dict, tools: dict) -> dict:
    DesignConfigV4.model_validate(inputs['config'])
    if inputs.get('portraitAssetId'):
        if not inputs.get('outputAssetId') or not await tools['output_exists'](inputs['outputAssetId']):
            raise ValueError('Portrait asset missing')
    elif inputs.get('outputAssetId') or inputs.get('styleId'):
        raise ValueError('Unexpected portrait on text-only task')
    return {'ok': True}
