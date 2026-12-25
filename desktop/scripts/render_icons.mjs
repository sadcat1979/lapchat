// Renders the LapChat brand SVG icons into PNG files used by the PWA, the web
// client and the Electron desktop shell.
//
// Usage: node scripts/render_icons.mjs
// Then:  python scripts/make_icons.py   (builds .ico and tray icons from icon.png)

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, '..');
const frontend = path.resolve(desktop, '..', 'frontend');
const publicDir = path.join(frontend, 'public');
const iconsDir = path.join(publicDir, 'icons');
const assetsDir = path.join(desktop, 'assets');

mkdirSync(iconsDir, { recursive: true });
mkdirSync(assetsDir, { recursive: true });

const pawSvg = readFileSync(path.join(iconsDir, 'lapchat.svg'));
const maskableSvg = readFileSync(path.join(iconsDir, 'icon-maskable.svg'));

function render(svg, width, outPath) {
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: width } });
  const png = resvg.render().asPng();
  writeFileSync(outPath, png);
  console.log(' ', path.relative(path.resolve(desktop, '..'), outPath), width + 'x' + width, png.length, 'bytes');
}

// PWA / web client icons.
render(pawSvg, 192, path.join(iconsDir, 'icon-192.png'));
render(pawSvg, 512, path.join(iconsDir, 'icon-512.png'));
render(maskableSvg, 512, path.join(iconsDir, 'icon-maskable-512.png'));
render(maskableSvg, 192, path.join(iconsDir, 'icon-maskable-192.png'));

// favicon: same artwork as SVG (browsers scale it themselves).
copyFileSync(path.join(iconsDir, 'lapchat.svg'), path.join(publicDir, 'favicon.svg'));

// Desktop shell: window icon source (the .ico is produced by make_icons.py).
render(pawSvg, 512, path.join(assetsDir, 'icon.png'));
render(pawSvg, 256, path.join(assetsDir, 'icon-256.png'));

console.log('done');
