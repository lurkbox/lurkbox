'use strict';
// More → Save a screenshot: the renderer draws the current video frame to a canvas and sends a PNG data URL; it is
// written to <Pictures>/Lurkbox/Lurkbox-<who>-<date>.png. Only a PNG of at most 25 MB, and a file name made here.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 25 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function fileName(who, date = new Date()) {
  const name = String(who || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 25) || 'lurkbox';
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}_${p(date.getHours())}-${p(date.getMinutes())}-${p(date.getSeconds())}`;
  return `Lurkbox-${name}-${stamp}.png`;
}

async function saveScreenshot({ dir, dataUrl, who, now = new Date(), log = () => {} }) {
  try {
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m || m[1].length > Math.ceil(MAX_BYTES / 3) * 4) return { ok: false };
    const png = Buffer.from(m[1], 'base64');
    if (png.length < 64 || !png.subarray(0, 8).equals(PNG_MAGIC)) return { ok: false };
    await fs.promises.mkdir(dir, { recursive: true });
    let file = path.join(dir, fileName(who, now));
    for (let i = 2; fs.existsSync(file) && i < 100; i++) file = path.join(dir, fileName(who, now).replace(/\.png$/, `-${i}.png`));
    await fs.promises.writeFile(file, png, { flag: 'wx' });
    log(`[screenshot] saved ${png.length} bytes to ${file}`);
    return { ok: true, path: file };
  } catch (e) {
    log(`[screenshot] failed: ${e.message}`);
    return { ok: false };
  }
}

module.exports = { saveScreenshot, fileName };
