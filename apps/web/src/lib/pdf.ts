import type { PDFDocumentProxy } from "pdfjs-dist";

type PdfTextItem =
  | { str: string; hasEOL: boolean; transform?: number[]; width?: number }
  | { type: string; id?: string };

type PositionedLine = { text: string; x: number; y: number; right: number };
const byPosition = (a: PositionedLine, b: PositionedLine) =>
  Math.abs(b.y - a.y) <= 1.5 ? a.x - b.x : b.y - a.y;

function joinedRows(lines: PositionedLine[]): string[] {
  const rows: PositionedLine[][] = [];
  for (const line of [...lines].sort(byPosition)) {
    const previous = rows.at(-1);
    if (previous && Math.abs(previous[0].y - line.y) <= 1.5) previous.push(line);
    else rows.push([line]);
  }
  return rows.map(row => row.sort((a, b) => a.x - b.x).map(line => line.text).join(" "));
}

function columnText(lines: PositionedLine[], pageWidth: number): string[] {
  const starts = lines.map(line => line.x).sort((a, b) => a - b);
  const gaps = starts.slice(1).map((x, index) => ({ left: starts[index], right: x, size: x - starts[index] }))
    .filter(gap => gap.size >= pageWidth * .08).sort((a, b) => b.size - a.size);
  for (const gap of gaps) {
    const spanning = lines.filter(line => line.x <= gap.left && line.right > gap.right);
    const left = lines.filter(line => line.x <= gap.left && !spanning.includes(line));
    const right = lines.filter(line => line.x >= gap.right);
    // Require body text on both sides of a real gutter. Right-aligned dates and
    // ordinary paragraph indentation do not establish a second reading column.
    if (left.length < 3 || right.length < 3
        || gap.right - Math.min(...left.map(line => line.x)) < pageWidth * .25
        || Math.max(...left.map(line => line.right)) > gap.right - pageWidth * .02
        || gap.right > pageWidth * .75
        || right.filter(line => line.x - gap.right <= pageWidth * .04).length < 3
        || right.every(line => /^\d{4}[\d\s./年月日–—~至今现在-]*(?:present)?$/iu.test(line.text))
        || Math.max(...right.map(line => line.right)) - gap.right < pageWidth * .1
        || Math.max(Math.min(...left.map(line => line.y)), Math.min(...right.map(line => line.y)))
          > Math.min(Math.max(...left.map(line => line.y)), Math.max(...right.map(line => line.y)))) continue;
    const result: string[] = [];
    let pending = [...left, ...right];
    const appendColumns = (zone: PositionedLine[]) => {
      result.push(...joinedRows(zone.filter(line => line.x <= gap.left)),
        ...joinedRows(zone.filter(line => line.x >= gap.right)));
    };
    // Full-width headers/footers divide the page into independent column zones.
    for (const line of [...spanning].sort(byPosition)) {
      appendColumns(pending.filter(other => other.y > line.y + 1.5));
      result.push(line.text);
      pending = pending.filter(other => other.y <= line.y + 1.5);
    }
    appendColumns(pending);
    return result;
  }
  return joinedRows(lines);
}

/** Recover reading columns before parsing sections; drawing order alone is unreliable. */
export function normalizePdfTextItems(items: readonly PdfTextItem[], pageWidth?: number): string {
  const lines: { text: string; x?: number; y?: number; right: number }[] = [];
  let line = "";
  let linePosition: { x: number; y: number } | undefined;
  let right = 0;

  const finishLine = () => {
    const normalized = line.replace(/\s+/g, " ").trim();
    if (normalized) lines.push({ text: normalized, ...linePosition, right });
    line = "";
    linePosition = undefined;
    right = 0;
  };

  for (const item of items) {
    if (!("str" in item)) continue;
    const position = item.str.trim() && item.transform?.length === 6
      ? { x: item.transform[4], y: item.transform[5] } : undefined;
    if (pageWidth && position && linePosition && (Math.abs(position.y - linePosition.y) > 1.5
        || position.x < linePosition.x - .5 || position.x - right > pageWidth * .06)) finishLine();
    if (!linePosition && item.str.trim() && item.transform?.length === 6) {
      linePosition = { x: item.transform[4], y: item.transform[5] };
    }
    if (position && item.transform) {
      const size = Math.hypot(item.transform[2], item.transform[3]);
      // Some PDFs report enormous font widths for short labels. Bound their
      // extent by glyph count so they cannot erase a visible column gutter.
      const estimated = [...item.str.trim()].length * size;
      right = Math.max(right, position.x + Math.min(item.width ?? estimated, estimated || item.width || 0));
    }
    line += item.str;
    if (item.hasEOL) finishLine();
  }

  finishLine();
  if (lines.every((entry) => entry.x !== undefined && entry.y !== undefined)) {
    if (pageWidth && Number.isFinite(pageWidth) && pageWidth > 0) {
      return columnText(lines as PositionedLine[], pageWidth).join("\n");
    }
    lines.sort((a, b) => Math.abs(b.y! - a.y!) < 0.5 ? a.x! - b.x! : b.y! - a.y!);
  }
  return lines.map((entry) => entry.text).join("\n");
}

export async function extractPdfText(
  file: File,
  onProgress?: (done: number, total: number) => void
): Promise<{ pages: string[]; text: string }> {
  // Only the worker script is fetched from this app; PDF bytes stay in browser memory.
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

  const data = new Uint8Array(await file.arrayBuffer());
  // Some embedded fonts are malformed and can emit thousands of benign parser warnings.
  const loadingTask = pdfjs.getDocument({ data, verbosity: pdfjs.VerbosityLevel.ERRORS });
  let document: PDFDocumentProxy | null = null;

  try {
    document = await loadingTask.promise;
    const pages: string[] = [];

    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      pages.push(normalizePdfTextItems(content.items, page.getViewport({ scale: 1 }).width));
      onProgress?.(pageNumber, document.numPages);
    }

    return { pages, text: pages.filter(Boolean).join("\n\n") };
  } finally {
    try {
      await document?.cleanup();
    } finally {
      await loadingTask.destroy();
    }
  }
}
