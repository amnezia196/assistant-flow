'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist', 'assistant-flow');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
fs.mkdirSync(dist, { recursive: true });
const analysis = fs.readFileSync(path.join(root, 'src', 'analysis.js'), 'utf8');
const plugin = fs.readFileSync(path.join(root, 'src', 'plugin.js'), 'utf8');
const bundled = [
  "'use strict';",
  `// Assistant Flow v${manifest.version} — generated from src/. No external dependencies.`,
  'const __modules = {',
  "  './analysis': function(module, exports, require) {", analysis, '  },',
  "  './plugin': function(module, exports, require) {", plugin, '  }',
  '};',
  'const __cache = Object.create(null);',
  'function __load(name) {',
  "  if (name === 'obsidian') return require('obsidian');",
  "  if (!Object.prototype.hasOwnProperty.call(__modules, name)) throw new Error('Unknown module: ' + name);",
  '  if (__cache[name]) return __cache[name].exports;',
  '  const module = { exports: {} };',
  '  __cache[name] = module;',
  '  __modules[name](module, module.exports, __load);',
  '  return module.exports;',
  '}',
  "module.exports = __load('./plugin');",
  ''
].join('\n');
fs.writeFileSync(path.join(dist, 'main.js'), bundled);
for (const name of ['manifest.json', 'styles.css']) fs.copyFileSync(path.join(root, name), path.join(dist, name));
console.log(`Wrote ${path.join(dist, 'main.js')} (${bundled.length} bytes)`);
