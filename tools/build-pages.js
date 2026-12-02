#!/usr/bin/env node
/**
 * Build frontend Faza Mart untuk GitHub Pages → _site/
 *
 *  1. Index.html: setiap <?!= include('X'); ?> diganti isi X.html (sama seperti HtmlService).
 *  2. URL API dari pages.config.json (atau env FM_API_URL) disuntikkan sebagai window.FM_CONFIG,
 *     sehingga ApiClient.html memakai fetch ke /exec, bukan google.script.run.
 *  3. pages/head.html (tag PWA: manifest, ikon, theme-color, registrasi service worker)
 *     disisipkan sebelum </head>.
 *  4. assets/ disalin ke _site/assets/, file lain di pages/ disalin ke root _site/.
 *     Teks __BUILD_VERSION__ di file yang disalin diganti hash build (cache service worker).
 *
 * Tanpa dependensi: cukup `node tools/build-pages.js`.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '_site');
const CONFIG_FILE = path.join(ROOT, 'pages.config.json');
const PAGES_DIR = path.join(ROOT, 'pages');
const ASSETS_DIR = path.join(ROOT, 'assets');
const INCLUDE_RE = /<\?!=\s*include\(\s*['"]([\w.-]+)['"]\s*\)\s*;?\s*\?>/g;
const SCRIPTLET_RE = /<\?(?:!?=|\s)/;
const API_URL_RE = /^https:\/\/script\.google\.com\/(?:a\/macros\/[^/]+|macros)\/s\/[\w-]+\/exec$/;

function fail(msg) {
  console.error('\n[build-pages] GAGAL: ' + msg + '\n');
  process.exit(1);
}

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
}

function loadApiUrl() {
  let cfg = {};
  if (fs.existsSync(CONFIG_FILE)) {
    try { cfg = JSON.parse(readText(CONFIG_FILE)); } catch (e) { fail('pages.config.json bukan JSON yang valid: ' + e.message); }
  }
  const url = String(process.env.FM_API_URL || cfg.apiUrl || '').trim();
  if (!url) {
    fail('URL API belum diisi. Isi "apiUrl" di pages.config.json dengan URL /exec deployment Apps Script\n' +
      '  contoh: { "apiUrl": "https://script.google.com/macros/s/AKfy.../exec" }');
  }
  if (!API_URL_RE.test(url)) {
    fail('apiUrl tidak dikenali: ' + url + '\n  Harus berbentuk https://script.google.com/macros/s/<ID>/exec (bukan /dev, bukan URL editor).');
  }
  return url;
}

function expandIncludes(html, depth) {
  if (depth > 5) fail('include bersarang terlalu dalam');
  return html.replace(INCLUDE_RE, (_, name) => {
    const file = path.join(ROOT, name.endsWith('.html') ? name : name + '.html');
    if (!fs.existsSync(file)) fail('File include tidak ditemukan: ' + path.basename(file));
    return expandIncludes(readText(file), depth + 1);
  });
}

function insertBefore(html, marker, snippet) {
  const i = html.lastIndexOf(marker);
  if (i < 0) fail('Penanda ' + marker + ' tidak ditemukan di Index.html');
  return html.slice(0, i) + snippet + '\n' + html.slice(i);
}

// JSON yang aman ditaruh di dalam <script> (tidak bisa menutup tag)
function scriptJson(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c');
}

function copyDir(src, dest, transform) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d, transform);
    else if (transform && /\.(js|json|webmanifest|html|css|txt)$/i.test(entry.name)) fs.writeFileSync(d, transform(readText(s)));
    else fs.copyFileSync(s, d);
  }
}

function main() {
  const apiUrl = loadApiUrl();

  let html = expandIncludes(readText(path.join(ROOT, 'Index.html')), 0);
  if (SCRIPTLET_RE.test(html)) fail('Masih ada scriptlet Apps Script (<? ... ?>) yang tidak bisa dibuild untuk Pages.');

  // Konfigurasi API paling awal di <head> → tersedia sebelum skrip aplikasi berjalan
  html = html.replace(/<head>/i, '<head>\n  <script>window.FM_CONFIG = ' + scriptJson({ apiUrl: apiUrl }) + ';</script>');

  const headFile = path.join(PAGES_DIR, 'head.html');
  if (fs.existsSync(headFile)) html = insertBefore(html, '</head>', readText(headFile).trim());

  const version = crypto.createHash('sha256').update(html).digest('hex').slice(0, 10);
  const stamp = s => s.split('__BUILD_VERSION__').join(version);
  html = stamp(html);

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'index.html'), html);

  if (fs.existsSync(ASSETS_DIR)) copyDir(ASSETS_DIR, path.join(OUT, 'assets'));
  if (fs.existsSync(PAGES_DIR)) {
    for (const entry of fs.readdirSync(PAGES_DIR, { withFileTypes: true })) {
      if (entry.name === 'head.html') continue;
      const s = path.join(PAGES_DIR, entry.name);
      const d = path.join(OUT, entry.name);
      if (entry.isDirectory()) copyDir(s, d, stamp);
      else fs.writeFileSync(d, stamp(readText(s)));
    }
  }

  const kb = n => (n / 1024).toFixed(0) + ' KB';
  console.log('[build-pages] OK  versi ' + version);
  console.log('  API      : ' + apiUrl);
  console.log('  index    : ' + kb(Buffer.byteLength(html)));
  console.log('  output   : ' + path.relative(ROOT, OUT) + path.sep);
}

main();
