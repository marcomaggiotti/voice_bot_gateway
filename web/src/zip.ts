// A ZIP file, made in the browser. The files in it are only stored: pictures are compressed already.
export type ZipEntry = { name: string; data: Blob; time: Date };
type Bytes = Uint8Array<ArrayBuffer>;

const STORED = 0, UTF8 = 0x0800, VERSION = 20;
const MAX_BYTES = 0xffffffff, MAX_FILES = 0xffff; // more needs the ZIP64 format

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

function crc32(bytes: Bytes): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Numbers of 2 or 4 bytes, the lowest byte first. */
function numbers(...fields: [size: 2 | 4, value: number][]): Bytes {
  const out = new Uint8Array(fields.reduce((sum, [size]) => sum + size, 0)), view = new DataView(out.buffer);
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += size;
  }
  return out;
}

const dosTime = (t: Date) => (t.getHours() << 11) | (t.getMinutes() << 5) | (t.getSeconds() >> 1);
const dosDate = (t: Date) => ((t.getFullYear() - 1980) << 9) | ((t.getMonth() + 1) << 5) | t.getDate();

export async function zip(entries: ZipEntry[]): Promise<Blob> {
  const files: BlobPart[] = [], directory: BlobPart[] = [];
  let size = 0, directorySize = 0;
  for (const { name, data, time } of entries) {
    const label = new TextEncoder().encode(name), crc = crc32(new Uint8Array(await data.arrayBuffer()));
    const about: Parameters<typeof numbers> = [[2, VERSION], [2, UTF8], [2, STORED], [2, dosTime(time)], [2, dosDate(time)],
      [4, crc], [4, data.size], [4, data.size], [2, label.length], [2, 0]];
    const head = numbers([4, 0x04034b50], ...about);
    // ... no comment, on the first disk, no attributes, and where it starts.
    const entry = numbers([4, 0x02014b50], [2, VERSION], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, size]);
    files.push(head, label, data);
    directory.push(entry, label);
    size += head.length + label.length + data.size;
    directorySize += entry.length + label.length;
  }
  if (size + directorySize > MAX_BYTES || entries.length > MAX_FILES) throw new Error("That is too much for one file: choose fewer pictures.");
  const end = numbers([4, 0x06054b50], [2, 0], [2, 0], [2, entries.length], [2, entries.length], [4, directorySize], [4, size], [2, 0]);
  return new Blob([...files, ...directory, end], { type: "application/zip" });
}
