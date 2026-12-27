// A PDF with pictures and a caption under each, on A4 pages, made in the browser.
//
// A PDF file is a list of numbered objects (pages, fonts, pictures), a table that says at which byte each
// one starts, and the number of the first. Everything here is ASCII except the pictures, so the length of a
// text is its size in bytes.
export type PdfPicture = { jpeg: Blob; width: number; height: number; title: string; lines: string[] };
export type PerPage = 2 | 6 | 12;

const PAGE = { width: 595, height: 842 }, MARGIN = 40, HEADING = 44, GAP = 16; // in points: 72 are an inch
const GRID: Record<PerPage, { columns: number; rows: number; text: number }> = {
  2: { columns: 1, rows: 2, text: 10 }, 6: { columns: 2, rows: 3, text: 8.5 }, 12: { columns: 3, rows: 4, text: 7 },
};
const REGULAR = "F1", BOLD = "F2";
const BLACK = "0.1 g", GREY = "0.4 g";

export const cellWidth = (perPage: PerPage) => (PAGE.width - 2 * MARGIN - GAP * (GRID[perPage].columns - 1)) / GRID[perPage].columns;

/** The characters that every PDF reader can show without a font in the file: Latin-1 and these. */
const EXTRA: Record<string, number> = { "€": 128, "…": 133, "‘": 145, "’": 146, "“": 147, "”": 148, "•": 149, "–": 150, "—": 151 };
const PLAIN: Record<string, string> = { "\u2009": " ", "\u202f": " ", "\u2212": "-" };

function codeOf(char: string): number | null {
  const c = PLAIN[char] ?? char, code = c.charCodeAt(0);
  return EXTRA[c] ?? ((code >= 32 && code < 127) || (code >= 160 && code < 256) ? code : null);
}

export const canShow = (text: string) => [...text].every((c) => codeOf(c) !== null);

const literal = (text: string) => `(${[...text].map((c) => {
  const code = codeOf(c) ?? 63; // a question mark
  return code > 126 || c === "(" || c === ")" || c === "\\" ? `\\${code.toString(8).padStart(3, "0")}` : String.fromCharCode(code);
}).join("")})`;

const write = (font: string, size: number, x: number, y: number, colour: string, text: string) =>
  `BT ${colour} /${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td ${literal(text)} Tj ET\n`;

class PdfFile {
  private parts: BlobPart[] = [];
  private size = 0;
  private starts: number[] = []; // of each object

  constructor() {
    this.add("%PDF-1.4\n%");
    this.add(new Blob([new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3, 10])])); // says that it is not a text file
  }

  private add(part: string | Blob) {
    this.parts.push(part);
    this.size += typeof part === "string" ? part.length : part.size;
  }

  /** The number of an object that is written later. */
  reserve(): number {
    return this.starts.push(0);
  }

  object(entries: string, stream?: string | Blob, id = this.reserve()): number {
    this.starts[id - 1] = this.size;
    if (stream === undefined) this.add(`${id} 0 obj\n<< ${entries} >>\nendobj\n`);
    else {
      this.add(`${id} 0 obj\n<< ${entries} /Length ${typeof stream === "string" ? stream.length : stream.size} >>\nstream\n`);
      this.add(stream);
      this.add("\nendstream\nendobj\n");
    }
    return id;
  }

  finish(root: number, info: number): Blob {
    const table = this.size, count = this.starts.length + 1;
    this.add(`xref\n0 ${count}\n0000000000 65535 f \n${this.starts.map((s) => `${String(s).padStart(10, "0")} 00000 n \n`).join("")}`);
    this.add(`trailer\n<< /Size ${count} /Root ${root} 0 R /Info ${info} 0 R >>\nstartxref\n${table}\n%%EOF\n`);
    return new Blob(this.parts, { type: "application/pdf" });
  }
}

export function pdf(title: string, about: string, pictures: PdfPicture[], perPage: PerPage): Blob {
  const { columns, rows, text } = GRID[perPage], width = cellWidth(perPage);
  const height = (PAGE.height - 2 * MARGIN - HEADING - GAP * (rows - 1)) / rows, line = text * 1.35;
  const file = new PdfFile();
  const font = (name: string) => file.object(`/Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding`);
  const fonts = `/Font << /${REGULAR} ${font("Helvetica")} 0 R /${BOLD} ${font("Helvetica-Bold")} 0 R >>`;
  const tree = file.reserve(), pages: number[] = [], pageCount = Math.ceil(pictures.length / perPage);

  for (let n = 0; n < pageCount; n++) {
    let drawing = write(BOLD, 14, MARGIN, PAGE.height - MARGIN - 12, BLACK, title) + write(REGULAR, 9, MARGIN, PAGE.height - MARGIN - 26, GREY, about)
      + write(REGULAR, 8, MARGIN, MARGIN - 18, GREY, `Page ${n + 1} of ${pageCount}`);
    const images: string[] = [];
    pictures.slice(n * perPage, (n + 1) * perPage).forEach((p, i) => {
      const x = MARGIN + (i % columns) * (width + GAP), top = PAGE.height - MARGIN - HEADING - Math.floor(i / columns) * (height + GAP);
      const scale = Math.min(width / p.width, (height - line * (p.lines.length + 1.3)) / p.height);
      const w = p.width * scale, h = p.height * scale;
      const id = file.object(`/Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, p.jpeg);
      images.push(`/P${i} ${id} 0 R`);
      drawing += `q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${(top - h).toFixed(2)} cm /P${i} Do Q\n`;
      // The caption stays in its column: what is too long for it is cut off.
      drawing += `q ${x.toFixed(2)} ${(top - height - 4).toFixed(2)} ${width.toFixed(2)} ${(height + 4).toFixed(2)} re W n\n`
        + write(BOLD, text, x, top - h - line, BLACK, p.title)
        + p.lines.map((l, j) => write(REGULAR, text, x, top - h - line * (j + 2), GREY, l)).join("") + "Q\n";
    });
    const content = file.object("", drawing);
    pages.push(file.object(`/Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Contents ${content} 0 R `
      + `/Resources << ${fonts} /XObject << ${images.join(" ")} >> >>`));
  }
  file.object(`/Type /Pages /Count ${pageCount} /Kids [${pages.map((p) => `${p} 0 R`).join(" ")}]`, undefined, tree);
  return file.finish(file.object(`/Type /Catalog /Pages ${tree} 0 R`), file.object(`/Title ${literal(title)}`));
}
