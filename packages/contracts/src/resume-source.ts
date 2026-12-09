import schema from '../schema/resume-source.v1.json' with { type: 'json' };
import schemaV2 from '../schema/resume-source.v2.json' with { type: 'json' };
import schemaV4 from '../schema/resume-source.v4.json' with { type: 'json' };
export type PdfBlock = { blockId: string; page: number; bbox: number[]; fontSize: number; bold: boolean; readingOrder: number; text: string };
export type ResumeSourceV1 = { version: 'resume-source-v1'; fileId: string; extractionVersion: 'pdf-layout-v1'; uploadedAt: string; expiresAt: string; pageCount: number; blocks: PdfBlock[] };
export type ResumeSourceV2 = Omit<ResumeSourceV1,'version'|'extractionVersion'|'blocks'> & {
  version:'resume-source-v2';extractionVersion:'pdf-layout-v2';blocks:(PdfBlock & {sourceType:'pdf'|'ocr';ocrConfidence?:number|null})[]};
export type ResumeSourceV4 = Omit<ResumeSourceV1,'version'|'extractionVersion'|'blocks'> & {
  version:'resume-source-v4'; extractionVersion:'pdf-layout-v4';
  blocks:(ResumeSourceV2['blocks'][number] | {
    sourceType:'vision'; blockId:string; page:number; readingOrder:number; text:string;
  })[];
};
type Schema = { anyOf?: Schema[]; $ref?: string; $defs?: Record<string, Schema>; type?: string; const?: unknown; enum?: unknown[]; properties?: Record<string, Schema>; required?: string[]; additionalProperties?: boolean; items?: Schema; minItems?: number; maxItems?: number; minLength?: number; maxLength?: number; pattern?: string; minimum?: number; maximum?: number };
/** The checked-in Pydantic schema is also the TS boundary's structural authority. */
export function validateSchema(value: unknown, rawSchema: unknown): void {
  const root = rawSchema as Schema;
  const check = (v: unknown, s: Schema): void => {
    if (s.$ref) return check(v, root.$defs![s.$ref.split('/').pop()!]);
    const fail = () => { throw new Error('Invalid private resume contract'); };
    if (s.anyOf) {
      for (const option of s.anyOf) {
        try { check(v, option); return; } catch { /* Try the next schema alternative. */ }
      }
      return fail();
    }
    if (s.type === 'null' && v !== null) fail();
    if ('const' in s && v !== s.const || s.enum && !s.enum.includes(v)) fail();
    if (s.type === 'object') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return fail();
      const obj = v as Record<string, unknown>;
      if (s.required?.some(k => !(k in obj)) || s.additionalProperties === false && Object.keys(obj).some(k => !(k in (s.properties ?? {})))) fail();
      for (const [k, child] of Object.entries(s.properties ?? {})) if (k in obj) check(obj[k], child);
    } else if (s.type === 'array') {
      if (!Array.isArray(v) || v.length < (s.minItems ?? 0) || v.length > (s.maxItems ?? Infinity)) return fail();
      for (const item of v) check(item, s.items!);
    } else if (s.type === 'string') {
      if (typeof v !== 'string' || [...v].length < (s.minLength ?? 0) || [...v].length > (s.maxLength ?? Infinity) || s.pattern && !new RegExp(s.pattern).test(v)) fail();
    } else if (s.type === 'number' || s.type === 'integer') {
      if (typeof v !== 'number' || !Number.isFinite(v) || s.type === 'integer' && !Number.isInteger(v) || v < (s.minimum ?? -Infinity) || v > (s.maximum ?? Infinity)) fail();
    } else if (s.type === 'boolean' && typeof v !== 'boolean') fail();
  };
  check(value, root);
}
export function validateResumeSource(raw: unknown): ResumeSourceV1 | ResumeSourceV2 | ResumeSourceV4 {
  const version=(raw as {version?:string})?.version;
  validateSchema(raw,version==='resume-source-v4'?schemaV4:version==='resume-source-v2'?schemaV2:schema);
  const source = raw as ResumeSourceV1 | ResumeSourceV2 | ResumeSourceV4;
  const dates = [source.uploadedAt, source.expiresAt].map(t => new Date(t));
  if (dates.some((d,i) => !Number.isFinite(d.getTime()) || d.toISOString().replace('.000Z', 'Z') !== [source.uploadedAt, source.expiresAt][i]) || dates[1].getTime() - dates[0].getTime() !== 30 * 86400000) throw new Error('Invalid retention dates');
  const ids = new Set<string>(), orders = new Map<number, number>();
  for (const b of source.blocks) {
    if (ids.has(b.blockId) || b.page > source.pageCount || b.readingOrder <= (orders.get(b.page) ?? -1) || ('bbox' in b && (b.bbox.some(n => n < 0 || n > 100000) || b.bbox[2] < b.bbox[0] || b.bbox[3] < b.bbox[1]))) throw new Error('Invalid PDF layout');
    ids.add(b.blockId); orders.set(b.page, b.readingOrder);
    if('sourceType' in b && b.sourceType !== 'vision'){
      const block=b;
      if(block.sourceType==='ocr'&&(typeof block.ocrConfidence!=='number'||!Number.isFinite(block.ocrConfidence)||block.ocrConfidence<0||block.ocrConfidence>1)
          ||block.sourceType==='pdf'&&block.ocrConfidence!=null)throw new Error('Invalid OCR provenance');
    }
  }
  return structuredClone(source);
}
