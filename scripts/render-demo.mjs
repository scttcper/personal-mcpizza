#!/usr/bin/env node
// Renders web/public/demo/ to web/public/demo/personal-mcpizza-demo.mp4.
//
// The demo draws every frame from one clock, so this seeks it frame by frame in a
// headless browser and pipes the screenshots into ffmpeg. playwright-core is not a repo
// dependency: run this from any directory where it is installed.
//
//   mkdir -p /tmp/demo-render && cd /tmp/demo-render
//   pnpm init && pnpm add playwright-core
//   node /path/to/personal-mcpizza/scripts/render-demo.mjs
//
// Options (environment):
//   CHROME=/path/to/chrome   Browser to drive (default: Google Chrome.app)
//   FFMPEG=/path/to/ffmpeg   Encoder (default: ffmpeg on PATH, then Homebrew)
//   FPS=30                   Frame rate
//   STILLS=0.5,4,9 OUT=dir   Instead of a video, save PNG stills at those seconds into OUT

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const demoDir = join(repo, 'web/public/demo');
const output = join(demoDir, 'personal-mcpizza-demo.mp4');

const require = createRequire(join(process.cwd(), 'noop.js'));
const { chromium } = require('playwright-core');

const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ffmpeg = process.env.FFMPEG ?? (existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg');
const fps = Number(process.env.FPS ?? 30);

// Serve the demo with the same script policy as the live site, so a CSP violation shows up here.
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  const file = join(demoDir, path.endsWith('/') ? `${path}index.html` : path);
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': types[extname(file)] ?? 'application/octet-stream',
      'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
    });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
const problems = [];
page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
page.on('pageerror', (e) => problems.push(e.message));
await page.goto(`${origin}/?t=0`);
await page.waitForFunction(() => typeof window.seek === 'function');
const duration = await page.evaluate(() => window.DEMO_DURATION);

const frame = async (seconds) => {
  await page.evaluate((s) => window.seek(s), seconds);
  return page.screenshot({ type: 'png' });
};

try {
  if (process.env.STILLS) {
    const out = resolve(process.env.OUT ?? '.');
    await mkdir(out, { recursive: true });
    for (const s of process.env.STILLS.split(',').map(Number)) {
      await writeFile(join(out, `t${s.toFixed(2)}.png`), await frame(s));
    }
    console.log(`Saved stills to ${out}`);
  } else {
    const encoder = spawn(
      ffmpeg,
      ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-',
        '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-tune', 'animation', '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart', '-r', String(fps), output],
      { stdio: ['pipe', 'inherit', 'inherit'] },
    );
    const done = new Promise((ok, fail) => encoder.on('close', (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg exited ${code}`)))));
    const total = Math.round(duration * fps);
    for (let i = 0; i <= total; i++) {
      const png = await frame(i / fps);
      if (!encoder.stdin.write(png)) await new Promise((ok) => encoder.stdin.once('drain', ok));
      if (i % fps === 0) process.stdout.write(`\r${(i / fps).toFixed(0)}s / ${duration}s`);
    }
    encoder.stdin.end();
    await done;
    console.log(`\nWrote ${output}`);
  }
  if (problems.length) console.warn('Page errors:\n' + problems.join('\n'));
} finally {
  await browser.close();
  server.close();
}
