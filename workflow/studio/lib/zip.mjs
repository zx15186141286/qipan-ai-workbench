import { open, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';

const table = Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const update = (crc, buffer) => { for (const byte of buffer) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8); return crc; };

export async function writeZip(filename, entries) {
  const output = await open(filename, 'wx');
  const central = [];
  let offset = 0;
  try {
    for (const entry of entries) {
      const name = Buffer.from(entry.name.replaceAll('\\', '/'), 'utf8');
      const size = entry.buffer ? entry.buffer.length : (await stat(entry.path)).size;
      if (size > 0xffffffff || offset + size > 0xffffffff) throw new Error('Export exceeds ZIP size limit.');
      let crc = 0xffffffff;
      if (entry.buffer) crc = update(crc, entry.buffer);
      else for await (const chunk of createReadStream(entry.path)) crc = update(crc, chunk);
      crc = (crc ^ 0xffffffff) >>> 0;
      const header = Buffer.alloc(30);
      header.writeUInt32LE(0x04034b50, 0);
      header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6);
      header.writeUInt32LE(crc, 14); header.writeUInt32LE(size, 18); header.writeUInt32LE(size, 22);
      header.writeUInt16LE(name.length, 26);
      await output.write(header); await output.write(name);
      if (entry.buffer) await output.write(entry.buffer);
      else for await (const chunk of createReadStream(entry.path)) await output.write(chunk);
      const record = Buffer.alloc(46);
      record.writeUInt32LE(0x02014b50, 0); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6);
      record.writeUInt16LE(0x800, 8); record.writeUInt32LE(crc, 16);
      record.writeUInt32LE(size, 20); record.writeUInt32LE(size, 24); record.writeUInt16LE(name.length, 28);
      record.writeUInt32LE(offset, 42);
      central.push(record, name); offset += header.length + name.length + size;
    }
    const centralSize = central.reduce((sum, b) => sum + b.length, 0);
    for (const buffer of central) await output.write(buffer);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16); await output.write(end);
  } finally { await output.close(); }
}
