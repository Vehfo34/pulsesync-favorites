#!/usr/bin/env node
// Проверка аддона PulseSync без внешних зависимостей.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const addon = path.join(root, 'addon');
const ok = [];
const errors = [];

function read(file) { return fs.readFileSync(file, 'utf8'); }
function check(cond, message) { if (cond) ok.push(message); else errors.push(message); }

const scriptPath = path.join(addon, 'script.js');
const cssPath = path.join(addon, 'script.css');
const metaPath = path.join(addon, 'metadata.json');

check(fs.existsSync(scriptPath), 'есть addon/script.js');
check(fs.existsSync(cssPath), 'есть addon/script.css');
check(fs.existsSync(metaPath), 'есть addon/metadata.json');

let meta = null;
if (fs.existsSync(metaPath)) {
  try { meta = JSON.parse(read(metaPath)); ok.push('metadata.json читается'); }
  catch (error) { errors.push('metadata.json: ' + error.message); }
}

if (meta) {
  for (const field of ['id', 'name', 'version', 'script', 'css']) {
    check(Boolean(meta[field]), 'metadata.' + field + ' заполнен');
  }
  check(/^\d+\.\d+\.\d+$/.test(meta.version || ''), 'версия в формате X.Y.Z');
  check(meta.script === 'script.js', 'metadata.script = script.js');
  check(meta.css === 'script.css', 'metadata.css = script.css');
  const changelog = path.join(root, 'CHANGELOG.md');
  if (fs.existsSync(changelog)) {
    const first = read(changelog).match(/^##\s+Версия\s+(\d+\.\d+\.\d+)/m);
    check(first && first[1] === meta.version, 'CHANGELOG: первая версия ' + meta.version);
  } else {
    errors.push('нет CHANGELOG.md');
  }
  const urls = Array.isArray(meta.allowedUrls) ? meta.allowedUrls : [];
  check(urls.length > 0 && urls.every((url) => url === 'https://api.music.yandex.net'), 'allowedUrls — только API Яндекс Музыки');
}

if (fs.existsSync(scriptPath)) {
  try {
    execFileSync(process.execPath, ['--check', scriptPath], { stdio: 'pipe' });
    ok.push('script.js: синтаксис OK');
  } catch (error) {
    errors.push('script.js: ' + (error.stderr ? error.stderr.toString().trim() : error.message));
  }
}

const code = fs.existsSync(scriptPath) ? read(scriptPath) : '';
const secrets = [
  /ghp_[A-Za-z0-9]{20,}/,
  /sk-[A-Za-z0-9]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /Authorization["']?\s*[:=]\s*["']Bearer\s+[A-Za-z0-9._-]{20,}/,
];
check(!secrets.some((re) => re.test(code)), 'в script.js нет строк, похожих на секреты');

for (const line of ok) console.log('OK ' + line);
for (const line of errors) console.error('FAIL ' + line);
console.log(ok.length + ' ok, ' + errors.length + ' fail');
process.exit(errors.length ? 1 : 0);
