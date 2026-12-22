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
 *     pages/*.html (mis. member.html, halaman kartu QR) juga boleh memakai include dan __API_URL__.
 *     Teks __BUILD_VERSION__ di file yang disalin diganti hash build (cache service worker).
 *
 * Tanpa dependensi: cukup `node tools/build-pages.js`.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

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

// Kemunculan PERTAMA: JavaScript.html juga memuat string "</head>" (jendela cetak resi/laporan).
function insertBefore(html, marker, snippet) {
  const i = html.indexOf(marker);
  if (i < 0) fail('Penanda ' + marker + ' tidak ditemukan di Index.html');
  return html.slice(0, i) + snippet + '\n' + html.slice(i);
}

// Setiap <script> inline harus lolos parse JavaScript (cara browser memotong tag: sampai </script> pertama).
// Mencegah halaman rusak ter-deploy, mis. bila sisipan jatuh di dalam string JS.
function checkInlineScripts(html) {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m, n = 0;
  while ((m = re.exec(html))) {
    if (/\bsrc\s*=/.test(m[1]) || /type\s*=\s*["']?(?!text\/javascript|module)[\w/+-]+/i.test(m[1])) continue;
    n++;
    try { new vm.Script(m[2], { filename: 'inline-script-' + n + '.js' }); }
    catch (e) {
      const line = html.slice(0, m.index).split('\n').length;
      fail('Skrip inline ke-' + n + ' (baris ' + line + ' di index.html) tidak valid: ' + e.message);
    }
  }
}

// JSON yang aman ditaruh di dalam <script> (tidak bisa menutup tag)
function scriptJson(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c');
}

const TEXT_EXT_RE = /\.(js|json|webmanifest|html|css|txt|svg)$/i;

// Salin file; file teks dilewatkan ke transform (stamp versi), file biner disalin apa adanya.
function copyEntry(s, d, transform) {
  if (fs.statSync(s).isDirectory()) {
    fs.mkdirSync(d, { recursive: true });
    for (const name of fs.readdirSync(s)) copyEntry(path.join(s, name), path.join(d, name), transform);
  } else if (transform && TEXT_EXT_RE.test(s)) {
    fs.writeFileSync(d, transform(readText(s)));
  } else {
    fs.copyFileSync(s, d);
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

  checkInlineScripts(html);

  const version = crypto.createHash('sha256').update(html).digest('hex').slice(0, 10);
  const stamp = s => s.split('__BUILD_VERSION__').join(version);
  html = stamp(html);

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'index.html'), html);

  if (fs.existsSync(ASSETS_DIR)) copyEntry(ASSETS_DIR, path.join(OUT, 'assets'), null);
  if (fs.existsSync(PAGES_DIR)) {
    for (const name of fs.readdirSync(PAGES_DIR)) {
      if (name === 'head.html') continue;
      if (/\.html$/i.test(name)) {
        const page = stamp(expandIncludes(readText(path.join(PAGES_DIR, name)), 0)).split('__API_URL__').join(apiUrl);
        if (SCRIPTLET_RE.test(page)) fail('Masih ada scriptlet di pages/' + name);
        checkInlineScripts(page);
        fs.writeFileSync(path.join(OUT, name), page);
        continue;
      }
      copyEntry(path.join(PAGES_DIR, name), path.join(OUT, name), stamp);
    }
  }

  const kb = n => (n / 1024).toFixed(0) + ' KB';
  console.log('[build-pages] OK  versi ' + version);
  console.log('  API      : ' + apiUrl);
  console.log('  index    : ' + kb(Buffer.byteLength(html)));
  console.log('  output   : ' + path.relative(ROOT, OUT) + path.sep);
}

main();
