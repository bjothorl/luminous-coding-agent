import fs from "node:fs";
import zlib from "node:zlib";
import * as z from "zod";
import { LuminousTool, type ImageContentBlock, type ToolOutput } from "./base.js";

// The cap applies to the base64 the model receives, not the file on disk.
// Base64 inflates by 4/3, so the file limit is derived from the wire limit.
const MAX_BASE64 = 4 * 1024 * 1024;
const MAX_BYTES = Math.floor(MAX_BASE64 * 3 / 4);
const MAX_SVG_SOURCE = 20_000;
const NL = "\n";

const schema = z.object({
  path: z.string().describe("Absolute or project-relative path of the image to view"),
  question: z.string().optional().describe("What to look for in the image"),
});

interface ImageInfo {
  mime: string;
  kind: string;
  width?: number;
  height?: number;
  notes: string[];
}

function ascii(buf: Buffer, off: number, len: number): string {
  return buf.subarray(off, off + len).toString("ascii");
}

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + "..." : s;
}

/** Magic bytes decide the type - the extension is not trusted. */
function sniff(buf: Buffer): ImageInfo | undefined {
  const notes: string[] = [];
  if (buf.length >= 8 && buf[0] === 0x89 && ascii(buf, 1, 3) === "PNG") return { mime: "image/png", kind: "png", notes };
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) return { mime: "image/jpeg", kind: "jpeg", notes };
  if (buf.length >= 6 && ascii(buf, 0, 3) === "GIF") return { mime: "image/gif", kind: "gif", notes };
  if (buf.length >= 12 && ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 4) === "WEBP") return { mime: "image/webp", kind: "webp", notes };
  if (buf.length >= 2 && ascii(buf, 0, 2) === "BM") return { mime: "image/bmp", kind: "bmp", notes };
  if (buf.length >= 4 && ascii(buf, 0, 4) === "<svg") return { mime: "image/svg+xml", kind: "svg", notes };
  if (buf.length >= 4 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return { mime: "image/x-icon", kind: "ico", notes };
  return undefined;
}

function pngChunks(buf: Buffer): Array<{ type: string; data: Buffer }> {
  const out: Array<{ type: string; data: Buffer }> = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = ascii(buf, off + 4, 4);
    out.push({ type, data: buf.subarray(off + 8, off + 8 + len) });
    if (type === "IEND") break;
    off += 12 + len;
  }
  return out;
}

function parseImageInfo(buf: Buffer, info: ImageInfo): ImageInfo {
  if (info.kind === "png") {
    const chunks = pngChunks(buf);
    const ihdr = chunks.find((c) => c.type === "IHDR");
    if (ihdr && ihdr.data.length >= 8) {
      info.width = ihdr.data.readUInt32BE(0);
      info.height = ihdr.data.readUInt32BE(4);
    }
    for (const c of chunks) {
      if (c.type === "tEXt" || c.type === "iTXt") {
        const nul = c.data.indexOf(0);
        const text = nul >= 0 ? c.data.subarray(nul + 1).toString("utf8") : c.data.toString("utf8");
        if (text.trim()) info.notes.push(c.type + ": " + clip(text.trim(), 200));
      } else if (c.type === "zTXt") {
        const nul = c.data.indexOf(0);
        if (nul >= 0) {
          try {
            const text = zlib.inflateSync(c.data.subarray(nul + 1)).toString("utf8");
            if (text.trim()) info.notes.push("zTXt: " + clip(text.trim(), 200));
          } catch {
            /* unreadable chunk, skip it */
          }
        }
      }
    }
  } else if (info.kind === "jpeg") {
    let off = 2;
    while (off + 4 <= buf.length) {
      if (buf[off] !== 0xff) break;
      const marker = buf[off + 1];
      const len = buf.readUInt16BE(off + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        info.height = buf.readUInt16BE(off + 5);
        info.width = buf.readUInt16BE(off + 7);
        break;
      }
      off += 2 + len;
    }
    if (buf.subarray(0, 4096).toString("latin1").includes("Exif")) {
      info.notes.push("EXIF block present (not decoded)");
    }
  } else if (info.kind === "gif") {
    if (buf.length >= 10) {
      info.width = buf.readUInt16LE(6);
      info.height = buf.readUInt16LE(8);
    }
  } else if (info.kind === "bmp") {
    if (buf.length >= 24) {
      info.width = buf.readInt32LE(18);
      info.height = buf.readInt32LE(22);
    }
  } else if (info.kind === "webp") {
    const fourcc = ascii(buf, 12, 4);
    const data = buf.subarray(20);
    if (fourcc === "VP8 " && data.length >= 17) {
      // 10-byte frame tag, then the 3-byte start code 9D 01 2A and two
      // little-endian 14-bit dimension fields.
      if (data[10] === 0x9d && data[11] === 0x01 && data[12] === 0x2a) {
        info.width = data.readUInt16LE(13) & 0x3fff;
        info.height = data.readUInt16LE(15) & 0x3fff;
      }
    } else if (fourcc === "VP8L" && data.length >= 5) {
      // Bit stream opens with 0x2d, then 14-bit little-endian width-1 and
      // height-1.
      if (data[0] === 0x2d) {
        const bits = data.readUInt32LE(1);
        info.width = (bits & 0x3fff) + 1;
        info.height = ((bits >> 14) & 0x3fff) + 1;
      }
    }
  } else if (info.kind === "ico") {
    if (buf.length >= 14) {
      info.width = buf[6] || 256;
      info.height = buf[7] || 256;
    }
  }
  return info;
}

export class ViewImageTool extends LuminousTool<typeof schema> {
  name = "ViewImage";
  description =
    "Reads an image file and hands it to the model as an image content block. Type comes from " +
    "magic bytes (png, jpeg, gif, webp, bmp, svg, ico), not the extension. Reports dimensions " +
    "and embedded text (PNG tEXt/iTXt/zTXt, EXIF presence). SVG returns its XML source.";
  schema = schema;

  protected describeCall(input: z.infer<typeof schema>): string {
    return input.path;
  }

  protected async execute(input: z.infer<typeof schema>): Promise<ToolOutput> {
    const file = this.resolvePath(input.path);
    if (!fs.existsSync(file)) return "Error: file does not exist: " + input.path;
    const stat = fs.statSync(file);
    if (stat.isDirectory()) return "Error: " + input.path + " is a directory, not an image.";
    if (stat.size === 0) return "Error: file is empty.";
    if (stat.size > MAX_BYTES) {
      return "Error: image is too large (" + stat.size + " bytes, limit " + MAX_BYTES + "). Downscale it with Shell first.";
    }

    const buf = fs.readFileSync(file);
    const info = sniff(buf);
    if (!info) {
      return "Error: not an image (magic bytes do not match png/jpeg/gif/webp/bmp/svg/ico): " + input.path;
    }
    parseImageInfo(buf, info);

    const header = [
      "Image: " + input.path,
      "Type: " + info.mime,
      info.width && info.height ? "Size: " + info.width + "x" + info.height : "Size: unknown",
    ];
    if (info.notes.length > 0) {
      header.push("Metadata:" + NL + info.notes.map((n) => "  " + n).join(NL));
    }

    if (info.kind === "svg") {
      return header.join(NL) + NL + NL + "SVG source:" + NL + buf.toString("utf8").slice(0, MAX_SVG_SOURCE);
    }

    const block: ImageContentBlock = {
      type: "image",
      source_type: "base64",
      mime_type: info.mime,
      data: buf.toString("base64"),
    };
    const note = input.question?.trim()
      ? "Looking for: " + input.question.trim()
      : "The image is attached above.";
    return [block, { type: "text", text: header.join(NL) + NL + note }];
  }
}
