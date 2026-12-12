// Draws desktop/icon.svg at 1024 px and builds desktop/icon.icns from it.
// Run with `pnpm icon` (Electron draws the SVG; sips and iconutil come with macOS).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const svg = readFileSync(join(root, 'desktop/icon.svg'), 'utf8');
const SIZE = 1024;

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  let code = 0;
  const work = mkdtempSync(join(tmpdir(), 'trama-icon-'));
  try {
    const window = new BrowserWindow({ show: false, width: SIZE, height: SIZE, useContentSize: true, transparent: true, frame: false, webPreferences: { offscreen: true } });
    const page = `<!doctype html><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:${SIZE}px;height:${SIZE}px}</style>${svg}`;
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const image = (await window.webContents.capturePage()).resize({ width: SIZE, height: SIZE });
    const base = join(work, 'icon-1024.png');
    writeFileSync(base, image.toPNG());

    const set = join(work, 'icon.iconset');
    mkdirSync(set);
    for (const points of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const pixels = points * scale;
        const name = `icon_${points}x${points}${scale === 2 ? '@2x' : ''}.png`;
        execFileSync('sips', ['-z', String(pixels), String(pixels), base, '--out', join(set, name)], { stdio: 'ignore' });
      }
    }
    execFileSync('iconutil', ['-c', 'icns', set, '-o', join(root, 'desktop/icon.icns')]);
    console.log('wrote desktop/icon.icns');
  } catch (error) {
    console.error('could not make the icon:', error);
    code = 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  app.exit(code);
});
