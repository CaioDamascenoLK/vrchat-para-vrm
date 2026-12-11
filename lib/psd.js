'use strict';
// Lê a imagem composta ("merged") de um .psd/.psb e grava como PNG. Sem dependências.
const zlib = require('zlib');

function psdToRgba(buf) {
  let o = 0;
  const u8 = () => buf[o++], u16 = () => { const v = buf.readUInt16BE(o); o += 2; return v; }, u32 = () => { const v = buf.readUInt32BE(o); o += 4; return v; };
  const u64 = () => { const v = Number(buf.readBigUInt64BE(o)); o += 8; return v; };
  if (buf.toString('ascii', 0, 4) !== '8BPS') throw new Error('não é PSD');
  o = 4; const ver = u16(); o += 6;
  const channels = u16(), height = u32(), width = u32(), depth = u16(), mode = u16();
  if (depth !== 8 && depth !== 16) throw new Error('PSD com ' + depth + ' bits não suportado');
  if (mode !== 3 && mode !== 1) throw new Error('PSD precisa ser RGB ou tons de cinza');
  let skip = u32(); o += skip; // color mode data
  skip = u32(); o += skip; // image resources
  skip = ver === 2 ? u64() : u32(); o += skip; // layer and mask info
  const comp = u16();
  const bpc = depth / 8, rowBytes = width * bpc, plane = rowBytes * height;
  const planes = [];
  if (comp === 0) {
    for (let c = 0; c < channels; c++) { planes.push(buf.subarray(o, o + plane)); o += plane; }
  } else if (comp === 1) {
    const counts = [];
    for (let i = 0; i < channels * height; i++) counts.push(ver === 2 ? u32() : u16());
    for (let c = 0; c < channels; c++) {
      const out = Buffer.alloc(plane); let w = 0;
      for (let y = 0; y < height; y++) {
        const end = o + counts[c * height + y]; const rowEnd = (y + 1) * rowBytes;
        while (o < end && w < rowEnd) {
          let n = buf.readInt8(o++);
          if (n >= 0) { n += 1; buf.copy(out, w, o, o + n); o += n; w += n; }
          else if (n !== -128) { n = 1 - n; out.fill(buf[o++], w, w + n); w += n; }
        }
        o = end; w = rowEnd;
      }
      planes.push(out);
    }
  } else throw new Error('compressão de PSD não suportada (' + comp + ')');
  const rgba = Buffer.alloc(width * height * 4);
  const gray = mode === 1, hasA = gray ? channels >= 2 : channels >= 4;
  for (let i = 0, p = 0; i < width * height; i++, p += bpc) {
    const r = planes[0][p], g = gray ? r : planes[1][p], b = gray ? r : planes[2][p];
    const a = hasA ? planes[gray ? 1 : 3][p] : 255;
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = a;
  }
  return { width, height, rgba };
}

const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = b => { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng({ width, height, rgba }) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) { raw[y * (width * 4 + 1)] = 0; rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 3 })), chunk('IEND', Buffer.alloc(0))]);
}
const psdToPng = buf => encodePng(psdToRgba(buf));
module.exports = { psdToPng, psdToRgba, encodePng };
