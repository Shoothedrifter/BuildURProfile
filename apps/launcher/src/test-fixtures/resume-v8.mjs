export const emptyParseWarnings = { textUnavailablePages: [], visionUnavailablePages: [], uncoveredPages: [] };

export function nativeResumeSource(source) {
  return {
    ...source, version: 'resume-source-v4', extractionVersion: 'pdf-layout-v4',
    blocks: source.blocks.map(block => ({ sourceType: 'pdf', ...block }))
  };
}
