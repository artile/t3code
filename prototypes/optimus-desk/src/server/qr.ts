import * as NodeZlib from "node:zlib";

import { toQR } from "toqr";

const QUIET = 4;

/** Rows of modules, true is dark, with the quiet zone that scanners need. */
function modules(text: string): boolean[][] {
  const code = toQR(text);
  const size = Math.sqrt(code.length);
  const side = size + 2 * QUIET;
  return Array.from({ length: side }, (_, y) =>
    Array.from({ length: side }, (_, x) => {
      const [row, column] = [y - QUIET, x - QUIET];
      const inside = row >= 0 && column >= 0 && row < size && column < size;
      return inside && code[row * size + column] === 1;
    }),
  );
}

/** Dark on light in any terminal theme: colours are set, not taken from it. */
export function qrText(text: string): string {
  const rows = modules(text);
  const lines: string[] = [];
  for (let y = 0; y < rows.length; y += 2) {
    const cells = rows[y]!.map((top, x) => {
      const bottom = rows[y + 1]?.[x] ?? false;
      return top ? (bottom ? "█" : "▀") : bottom ? "▄" : " ";
    });
    lines.push(`\x1b[30;107m${cells.join("")}\x1b[0m`);
  }
  return lines.join("\n");
}

export function qrPng(text: string, scale = 10): Buffer {
  const rows = modules(text);
  const side = rows.length * scale;
  const pixels = Buffer.alloc(side * (side + 1));
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++)
      pixels[y * (side + 1) + 1 + x] = rows[Math.floor(y / scale)]![Math.floor(x / scale)]
        ? 0
        : 255;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const ends = Buffer.alloc(8);
    ends.writeUInt32BE(data.length, 0);
    ends.writeUInt32BE(NodeZlib.crc32(body), 4);
    return Buffer.concat([ends.subarray(0, 4), body, ends.subarray(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header[8] = 8;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", NodeZlib.deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
