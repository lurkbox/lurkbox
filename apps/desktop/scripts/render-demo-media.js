'use strict';
// Renders demo mode's video ahead of time (CI): the first demo smoke test would otherwise spend its time budget
// waiting for ffmpeg. Same directory as the app's demo mode (LURKBOX_DEMO_MEDIA, or the temp dir by version).
const os = require('os');
const path = require('path');
const { ensureDemoMedia, VERSION } = require('../src/main/demo-media');
const images = require('@lurkbox/core/src/js/demo/images.js');

const dir = process.env.LURKBOX_DEMO_MEDIA || path.join(os.tmpdir(), `lurkbox-demo-media-${VERSION}`);
const t0 = Date.now();
const r = ensureDemoMedia(dir, { sceneSvg: images.videoSceneSvg(), runnerSvg: images.runnerSvg(), log: (l) => console.log(l) });
console.log(r.ok ? `demo video ready in ${dir} (${Date.now() - t0} ms)` : `demo video failed: ${r.reason}`);
process.exit(r.ok ? 0 : 1);
