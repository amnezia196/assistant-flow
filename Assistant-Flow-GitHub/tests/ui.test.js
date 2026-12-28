'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

class E {
  constructor(tag) {
    this.tag = tag; this.children = []; this.parent = null; this.textContent = ''; this.className = '';
    this.classList = { add: () => {} };
    this.style = { height: '', width: '', setProperty: () => {} };
  }
  appendChild(child) { this.children.push(child); child.parent = this; return child; }
  replaceChildren(...nodes) { this.children = []; nodes.forEach(node => this.appendChild(node)); }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, fn) { this[`event_${name}`] = fn; }
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); }
  find(predicate) { if (predicate(this)) return this; for (const c of this.children) { const found = c.find(predicate); if (found) return found; } return null; }
}
class PluginBase {}
class ItemViewBase { constructor(leaf) { this.app = leaf.app; this.contentEl = new E('div'); } }
class TabBase {}
class SettingBase {}
class FileBase {}

test('full dashboard renders two Markdown notes with mock Obsidian API', async () => {
  const originalLoad = Module._load;
  const oldDocument = global.document;
  global.document = { createElement: tag => new E(tag) };
  Module._load = function (name, parent, isMain) {
    if (name === 'obsidian') return { Plugin:PluginBase, ItemView:ItemViewBase, PluginSettingTab:TabBase, Setting:SettingBase, Notice:class{}, TFile:FileBase };
    return originalLoad.apply(this, arguments);
  };
  try {
    const Plugin = require(path.resolve(__dirname, '..', 'dist', 'assistant-flow', 'main.js'));
    const now = Date.now();
    const notes = [{ path:'one.md', basename:'one', stat:{ mtime: now } }, { path:'two.md', basename:'two', stat:{ mtime: now } }]
      .map(note => Object.assign(new FileBase(), { extension: 'md' }, note));
    const openedFiles = [];
    const app = { vault: {
      getMarkdownFiles: () => notes,
      getAbstractFileByPath: filePath => notes.find(note => note.path === filePath) || null,
      cachedRead: async file => file.path === 'one.md' ? '#сетевые\n- [x] Учить' : '#сетевые\n- [ ] Проверить',
    } };
    const plugin = new Plugin();
    plugin.app = app;
    plugin.settings = { days:7 };
    const view = new (class {})();
    // Factory class is registered in onload; do not depend on private exports.
    let factory;
    plugin.loadData = async () => ({ days:7 });
    plugin.saveData = async () => {};
    plugin.registerView = (type, fn) => { factory = fn; };
    plugin.addRibbonIcon = () => {};
    plugin.addCommand = () => {};
    plugin.addSettingTab = () => {};
    plugin.registerEvent = () => {};
    app.vault.on = () => ({});
    app.workspace = {
      onLayoutReady: () => {}, getLeavesOfType: () => [],
      getLeaf: () => ({ openFile: async file => { openedFiles.push(file); } }),
      revealLeaf: async () => {}, detachLeavesOfType: () => {},
    };
    await plugin.onload();
    assert.equal(typeof factory, 'function');
    const dashboard = factory({ app });
    await dashboard.onOpen();
    const label = dashboard.contentEl.find(node => node.textContent === 'Изменённых заметок');
    const number = dashboard.contentEl.find(node => node.className === 'af-stat-value' && node.textContent === '2');
    const task = dashboard.contentEl.find(node => node.textContent === 'Выполнено: 1');
    assert.ok(label, 'header renders');
    assert.ok(number, 'both notes counted');
    assert.ok(task, 'task chart renders');
    await dashboard.contentEl.find(node => node.className === 'af-note').event_click();
    assert.equal(openedFiles[0], notes[0], 'opens the existing file object without creating notes');
  } finally {
    Module._load = originalLoad;
    global.document = oldDocument;
  }
});
