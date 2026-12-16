/** Image bytes with a REAL header (signature plus the size fields), for tests of code that reads the header (assertStorableLeadImage, t/2296 item 3). Not decodable images. */
export function pngBytes(width: number, height: number, pad = 60, fill = 7): Buffer {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.alloc(pad, fill)]);
}

export function jpegBytes(width: number, height: number, pad = 60, fill = 3): Buffer {
  // FF D8, then a start-of-frame marker FF C0 with its length, precision, height and width.
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff]);
  return Buffer.concat([head, Buffer.alloc(pad, fill)]);
}
