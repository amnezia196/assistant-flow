'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.textContent = '';
    this.className = '';
    this.classList = { add: () => {} };
    this.style = { setProperty: () => {} };
    this.events = {};
  }
  appendChild(child) { this.children.push(child); child.parent = this; return child; }
  replaceChildren(...children) { this.children = []; children.forEach(child => this.appendChild(child)); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, callback) { this.events[name] = callback; }
  find(predicate) {
    if (predicate(this)) return this;
    for (const child of this.children) {
      const found = child.find(predicate);
      if (found) return found;
    }
    return null;
  }
}

class FileBase {}

async function fixture(callback, options = {}) {
  const oldLoad = Module._load;
  const oldDocument = global.document;
  const oldConsoleError = console.error;
  const notices = [];
  const errors = [];
  const source = path.resolve(__dirname, '../src/plugin.js');
  delete require.cache[source];
  let factory;
  let ready;
  let plugin;
  let leafCount = 0;
  let revealCount = 0;
  let createCount = 0;
  let linkCount = 0;
  let leaves = [];
  const openedFiles = [];
  const events = new Map();
  const notes = (options.notes || []).map(note => Object.assign(new FileBase(), { extension: 'md' }, note));
  global.document = { createElement: tag => new Element(tag) };
  console.error = message => errors.push(message);
  class PluginBase {}
  class ItemViewBase {
    constructor(leaf) { this.app = leaf.app; this.contentEl = new Element('div'); }
  }
  Module._load = function (name, parent, isMain) {
    if (name === 'obsidian') return {
      Plugin: PluginBase,
      ItemView: ItemViewBase,
      PluginSettingTab: class {},
      Setting: class {},
      TFile: FileBase,
      Notice: class { constructor(message) { notices.push(message); } },
    };
    return oldLoad.apply(this, arguments);
  };
  const app = {
    vault: {
      getMarkdownFiles: () => notes,
      getAbstractFileByPath: filePath => notes.find(note => note.path === filePath) || null,
      cachedRead: async file => file.content || '',
      on: (name, fn) => { events.set(name, fn); return { name }; },
      create: async () => { createCount++; throw new Error('Unexpected note creation'); },
    },
    workspace: {
      onLayoutReady: fn => { ready = fn; },
      getLeavesOfType: () => leaves,
      getLeaf: () => {
        leafCount++;
        const leaf = {
          app,
          setViewState: async () => {
            if (options.beforeViewState) await options.beforeViewState();
            leaf.view = factory(leaf);
            leaves.push(leaf);
          },
          openFile: async file => {
            if (options.openFile) await options.openFile(file);
            openedFiles.push(file);
          },
        };
        return leaf;
      },
      revealLeaf: async () => { revealCount++; },
      detachLeavesOfType: () => { leaves = []; },
      openLinkText: async filePath => {
        linkCount++;
        if (!app.vault.getAbstractFileByPath(filePath)) await app.vault.create(filePath, '');
      },
    },
  };
  try {
    const Plugin = require(source);
    plugin = new Plugin();
    plugin.app = app;
    plugin.loadData = options.loadData || (async () => ({ days: 7 }));
    plugin.saveData = options.saveData || (async () => {});
    plugin.registerView = (_name, viewFactory) => { factory = viewFactory; };
    plugin.addRibbonIcon = () => {};
    plugin.addCommand = () => {};
    plugin.addSettingTab = () => {};
    plugin.registerEvent = () => {};
    await plugin.onload();
    await callback({
      plugin, app, notices, errors, events, notes, openedFiles,
      ready: () => ready(),
      dashboard: () => factory({ app }),
      get leafCount() { return leafCount; },
      get leaves() { return leaves; },
      get revealCount() { return revealCount; },
      get createCount() { return createCount; },
      get linkCount() { return linkCount; },
    });
  } finally {
    if (plugin) plugin.onunload();
    Module._load = oldLoad;
    global.document = oldDocument;
    console.error = oldConsoleError;
    delete require.cache[source];
  }
}

test('a corrupt settings file does not prevent plugin commands and view registration', async () => {
  await fixture(async context => {
    assert.equal(context.plugin.settings.days, 7);
    assert.ok(context.notices.some(text => text.includes('настройки не прочитаны')));
    await context.plugin.activateDashboard();
    assert.equal(context.leaves.length, 1);
  }, { loadData: async () => { throw new SyntaxError('Corrupt JSON'); } });
});

test('period switching updates the visible report even if settings cannot be saved', async () => {
  const now = Date.now();
  await fixture(async context => {
    const view = context.dashboard();
    await view.onOpen();
    assert.ok(view.contentEl.find(node => node.className === 'af-stat-value' && node.textContent === '1'));
    const thirty = view.contentEl.find(node => node.tag === 'button' && node.textContent === '30 дней');
    await thirty.events.click();
    assert.equal(context.plugin.settings.days, 30);
    assert.ok(view.contentEl.find(node => node.className === 'af-stat-value' && node.textContent === '2'));
    assert.ok(view.contentEl.find(node => node.textContent === '30 дней' && node['aria-pressed'] === 'true'));
    assert.ok(context.notices.some(text => text.includes('не сохранён')));
  }, {
    notes: [
      { path: 'recent.md', basename: 'recent', stat: { mtime: now }, content: '- [x] Done' },
      { path: 'older.md', basename: 'older', stat: { mtime: now - 14 * 86400000 }, content: '- [ ] Later' },
    ],
    saveData: async () => { throw new Error('Read-only vault'); },
  });
});

test('rapid repeated opening shares the pending dashboard instead of creating duplicate tabs', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await fixture(async context => {
    const first = context.plugin.activateDashboard();
    const second = context.plugin.activateDashboard();
    assert.equal(context.leafCount, 1);
    release();
    await Promise.all([first, second]);
    assert.equal(context.leaves.length, 1);
    assert.equal(context.revealCount, 1);
  }, { beforeViewState: () => gate });
});

test('disabling the plugin while the workspace loads does not reopen its dashboard', async () => {
  await fixture(async context => {
    context.events.get('modify')();
    assert.ok(context.plugin.refreshTimer);
    context.plugin.onunload();
    assert.equal(context.plugin.refreshTimer, null);
    context.ready();
    context.events.get('create')();
    await context.plugin.activateDashboard();
    assert.equal(context.leafCount, 0);
    assert.equal(context.plugin.refreshTimer, null);
  });
});

test('unloading during an in-flight view creation removes the late-created view', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await fixture(async context => {
    const opening = context.plugin.activateDashboard();
    context.plugin.onunload();
    release();
    await opening;
    assert.equal(context.leaves.length, 0);
    assert.equal(context.revealCount, 0);
  }, { beforeViewState: () => gate });
});

test('a failed note navigation is shown as a notice instead of an unhandled rejection', async () => {
  await fixture(async context => {
    const view = context.dashboard();
    await view.onOpen();
    await view.contentEl.find(node => node.className === 'af-note').events.click();
    assert.ok(context.notices.some(text => text.includes('не удалось открыть заметку')));
  }, {
    notes: [{ path: 'note.md', basename: 'note', stat: { mtime: Date.now() }, content: 'Text' }],
    openFile: async () => { throw new Error('Note disappeared after lookup'); },
  });
});

test('opening a note uses its exact existing TFile without interpreting filename punctuation as a link', async () => {
  await fixture(async context => {
    const view = context.dashboard();
    await view.onOpen();
    await view.contentEl.find(node => node.className === 'af-note').events.click();
    assert.deepEqual(context.openedFiles, [context.notes[0]]);
    assert.equal(context.linkCount, 0);
    assert.equal(context.createCount, 0);
  }, { notes: [{ path: 'Folder/A#B.md', basename: 'A#B', stat: { mtime: Date.now() }, content: 'Text' }] });
});

test('clicking a stale note after deletion refreshes the dashboard without creating a replacement note', async () => {
  await fixture(async context => {
    const view = context.dashboard();
    await view.onOpen();
    const staleButton = view.contentEl.find(node => node.className === 'af-note');
    context.notes.splice(0, 1);
    await staleButton.events.click();
    assert.equal(context.createCount, 0);
    assert.equal(context.linkCount, 0);
    assert.equal(context.leafCount, 0);
    assert.equal(context.openedFiles.length, 0);
    assert.ok(context.notices.some(text => text.includes('удалена или перемещена')));
    assert.equal(view.contentEl.find(node => node.className === 'af-note'), null);
  }, { notes: [{ path: 'gone.md', basename: 'gone', stat: { mtime: Date.now() }, content: 'Text' }] });
});

test('a path replaced by a folder is not opened as a note', async () => {
  await fixture(async context => {
    const view = context.dashboard();
    await view.onOpen();
    context.app.vault.getAbstractFileByPath = filePath => ({ path: filePath, children: [] });
    await view.contentEl.find(node => node.className === 'af-note').events.click();
    assert.equal(context.openedFiles.length, 0);
    assert.equal(context.createCount, 0);
    assert.equal(context.linkCount, 0);
    assert.equal(context.leafCount, 0);
    assert.ok(context.notices.some(text => text.includes('удалена или перемещена')));
  }, { notes: [{ path: 'replaced.md', basename: 'replaced', stat: { mtime: Date.now() }, content: 'Text' }] });
});

test('a scan finishing after its view closes cannot render a stale dashboard', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await fixture(async context => {
    context.app.vault.cachedRead = async () => { await gate; return '- [ ] Later'; };
    const view = context.dashboard();
    const opening = view.onOpen();
    await view.onClose();
    release();
    await opening;
    assert.equal(view.contentEl.find(node => node.className === 'af-stat-grid'), null);
  }, { notes: [{ path: 'note.md', basename: 'note', stat: { mtime: Date.now() } }] });
});
