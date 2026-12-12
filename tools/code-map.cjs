#!/usr/bin/env node
// Генерирует docs/CODE_MAP.md: функции addon/script.js с номерами строк.
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'addon', 'script.js');
const lines = fs.readFileSync(source, 'utf8').split(/\r?\n/);
const rows = [];

lines.forEach((line, index) => {
  const match = line.match(/^\s*function\s+([A-Za-z0-9_$]+)/);
  if (match) rows.push({ line: index + 1, name: match[1] });
});

const output = [
  '# Карта кода',
  '',
  'Файл: `addon/script.js`. Функций: ' + rows.length + '.',
  'Генерируется командой `node tools/code-map.cjs`. Вручную не редактировать.',
  '',
  '| Строка | Функция |',
  '|---|---|',
  ...rows.map((row) => '| ' + row.line + ' | `' + row.name + '` |'),
];

fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs', 'CODE_MAP.md'), output.join('\n') + '\n', 'utf8');
console.log('docs/CODE_MAP.md: ' + rows.length + ' функций');
