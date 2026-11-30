import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { tmpDir } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { saveScreenshot, fileName } = require('../../src/main/screenshot.js');

function png() { // a valid 1×1 PNG
  const chunk = (type, data) => { const b = Buffer.alloc(4); b.writeUInt32BE(data.length); const t = Buffer.from(type); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([t, data])) >>> 0); return Buffer.concat([b, t, data, crc]); };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0]))), chunk('IEND', Buffer.alloc(0))]);
}

test('screenshot: a PNG is saved under a safe name, never overwriting', async () => {
  const dir = path.join(tmpDir(), 'Lurkbox');
  const url = `data:image/png;base64,${png().toString('base64')}`;
  const now = new Date(2026, 10, 30, 21, 5, 9);
  const a = await saveScreenshot({ dir, dataUrl: url, who: '../Some Channel', now });
  assert.equal(a.ok, true);
  assert.equal(path.basename(a.path), 'Lurkbox-somechannel-2026-11-30_21-05-09.png');
  const b = await saveScreenshot({ dir, dataUrl: url, who: '../Some Channel', now });
  assert.equal(path.basename(b.path), 'Lurkbox-somechannel-2026-11-30_21-05-09-2.png');
  assert.deepEqual(fs.readFileSync(a.path), png());
  assert.equal(fileName(''), fileName('lurkbox'));
});

test('screenshot: anything but a PNG data URL is refused', async () => {
  const dir = path.join(tmpDir(), 'Lurkbox');
  for (const u of ['data:image/jpeg;base64,AAAA', 'data:image/png;base64,' + Buffer.from('not a png at all, just text that is long enough to pass the size check').toString('base64'), 'file:///etc/passwd', null]) {
    assert.deepEqual(await saveScreenshot({ dir, dataUrl: u, who: 'x' }), { ok: false });
  }
  assert.equal(fs.existsSync(dir), false);
});
