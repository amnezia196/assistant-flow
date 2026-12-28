'use strict';

// This is an integration harness using jsdom and an Obsidian API test double.
// It is NOT the Obsidian application and cannot establish OS/native compatibility.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');
const { JSDOM } = require('jsdom');

const verificationRoot = process.env.ASSISTANT_FLOW_FIXTURES_DIR || os.tmpdir();
const pluginSourceDir = path.resolve(process.env.ASSISTANT_FLOW_PLUGIN_DIR || path.join(__dirname, '..', 'dist', 'assistant-flow'));
const viewType = 'assistant-flow-dashboard';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(predicate, description, timeout = 4000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return;
    await delay(10);
  }
  throw new Error('Timed out: ' + description);
}

function daysAgo(days) {
  const date = new Date();
  date.setMilliseconds(0);
  date.setDate(date.getDate() - days);
  return date;
}

async function createHarness({ empty = false, settings = null, viewDelay = 0 } = {}) {
  await fs.mkdir(verificationRoot, { recursive: true });
  const root = await fs.mkdtemp(path.join(verificationRoot, 'test-vault-'));
  const pluginDir = path.join(root, '.obsidian', 'plugins', 'assistant-flow');
  await fs.mkdir(pluginDir, { recursive: true });
  for (const name of ['main.js', 'manifest.json', 'styles.css']) {
    await fs.copyFile(path.join(pluginSourceDir, name), path.join(pluginDir, name));
  }
  await fs.writeFile(path.join(root, '.obsidian', 'community-plugins.json'), '["assistant-flow"]\n');
  if (settings) await fs.writeFile(path.join(pluginDir, 'data.json'), JSON.stringify(settings));
  const originals = new Map();
  if (!empty) {
    const fixtures = [
      ['Today.md', '#учёба\n- [x] Изучить сети\n- [ ] Повторить сети\nсети сети\n', 0],
      ['Three days ago.md', '#учёба #python\n- [X] Решить задачу\nсети\n', 3],
      ['Sixteen days ago.md', '#проект\n- [ ] Разобрать алгоритм\nалгоритмы алгоритмы\n', 16],
      ['Archive.md', '#архив\n- [x] Давняя задача\n', 40],
    ];
    for (const [name, content, age] of fixtures) {
      const file = path.join(root, name);
      await fs.writeFile(file, content);
      const modified = daysAgo(age);
      await fs.utimes(file, modified, modified);
      originals.set(name, content);
    }
  }

  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://test.invalid/' });
  const factories = new Map();
  const listeners = new Map();
  const leaves = [];
  const readyCallbacks = [];
  const openLinks = [];
  const openFiles = [];
  const notices = [];
  const errors = [];
  const reads = [];
  const dropdowns = [];
  const commands = new Map();
  const tabs = [];
  class TFile { constructor(data) { Object.assign(this, data); this.extension = 'md'; } }

  async function markdownFiles() {
    const files = [];
    async function walk(directory, relative = '') {
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const rel = relative ? relative + '/' + entry.name : entry.name;
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) await walk(absolute, rel);
        else if (entry.isFile() && entry.name.endsWith('.md')) {
          const stat = await fs.stat(absolute);
          files.push(new TFile({ path: rel, name: entry.name, basename: entry.name.slice(0, -3), stat: { mtime: stat.mtimeMs, ctime: stat.ctimeMs } }));
        }
      }
    }
    await walk(root);
    return files;
  }

  let fileIndex = await markdownFiles();
  const app = {
    vault: {
      getMarkdownFiles: () => fileIndex,
      getAbstractFileByPath: filePath => fileIndex.find(file => file.path === filePath) || null,
      cachedRead: async file => {
        reads.push(file.path);
        return fs.readFile(path.join(root, file.path), 'utf8');
      },
      on: (name, callback) => {
        const ref = { name, callback };
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(ref);
        return ref;
      },
      offref: ref => listeners.get(ref.name)?.delete(ref),
    },
    workspace: {
      layoutReady: false,
      onLayoutReady(callback) {
        if (this.layoutReady) callback();
        else readyCallbacks.push(callback);
      },
      getLeavesOfType: type => leaves.filter(leaf => leaf.type === type),
      getLeaf() {
        const leaf = {
          app,
          type: 'empty',
          view: null,
          async setViewState(state) {
            const factory = factories.get(state.type);
            if (!factory) throw new Error('Unknown view type: ' + state.type);
            if (viewDelay) await delay(viewDelay);
            this.type = state.type;
            this.view = factory(this);
            dom.window.document.body.appendChild(this.view.contentEl);
            this.openPromise = Promise.resolve(this.view.onOpen());
            await this.openPromise;
          },
          async openFile(file) {
            assert.ok(file instanceof TFile, 'existing TFile is required');
            await fs.readFile(path.join(root, file.path));
            this.type = 'markdown';
            this.view = { file };
            openFiles.push({ path: file.path });
          },
          detach() {
            if (this.view) {
              this.view.onClose?.();
              this.view.contentEl?.remove();
            }
            const index = leaves.indexOf(this);
            if (index >= 0) leaves.splice(index, 1);
          },
        };
        leaves.push(leaf);
        return leaf;
      },
      async revealLeaf(leaf) { await leaf.openPromise; },
      detachLeavesOfType(type) { for (const leaf of [...leaves]) if (leaf.type === type) leaf.detach(); },
      openLinkText(...args) { openLinks.push(args); return Promise.reject(new Error('Navigation must use existing TFile, because openLinkText can create missing notes')); },
    },
  };

  class Plugin {
    constructor(appValue, manifest) { this.app = appValue; this.manifest = manifest; this.cleanups = []; this.events = []; this.viewTypes = []; }
    async loadData() {
      try { return JSON.parse(await fs.readFile(path.join(pluginDir, 'data.json'), 'utf8')); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    }
    async saveData(value) { await fs.writeFile(path.join(pluginDir, 'data.json'), JSON.stringify(value)); }
    registerView(type, factory) { factories.set(type, factory); this.viewTypes.push(type); }
    addRibbonIcon() { return dom.window.document.createElement('button'); }
    addCommand(command) { commands.set(command.id, command); }
    addSettingTab(tab) { tabs.push(tab); }
    registerEvent(ref) { this.events.push(ref); }
    register(callback) { this.cleanups.push(callback); }
    registerInterval(id) { this.cleanups.push(() => clearInterval(id)); return id; }
  }
  class ItemView {
    constructor(leaf) { this.leaf = leaf; this.app = leaf.app; this.contentEl = dom.window.document.createElement('div'); }
  }
  class PluginSettingTab {
    constructor(appValue, plugin) { this.app = appValue; this.plugin = plugin; this.containerEl = dom.window.document.createElement('div'); }
  }
  class Setting {
    setName() { return this; }
    setDesc() { return this; }
    addDropdown(callback) {
      const dropdown = {
        options: {},
        addOption(key, value) { this.options[key] = value; return this; },
        setValue(value) { this.value = value; return this; },
        onChange(handler) { this.change = handler; return this; },
      };
      dropdowns.push(dropdown);
      callback(dropdown);
      return this;
    }
  }
  class Notice { constructor(message) { notices.push(String(message)); } }
  const obsidian = { Plugin, ItemView, PluginSettingTab, Setting, Notice, TFile };
  const bundle = await fs.readFile(path.join(pluginDir, 'main.js'), 'utf8');
  const context = {
    module: { exports: {} },
    require(name) { if (name === 'obsidian') return obsidian; throw new Error('Unexpected dependency: ' + name); },
    document: dom.window.document,
    window: dom.window,
    console: { ...console, error: (...args) => errors.push(args.map(String).join(' ')) },
    setTimeout, clearTimeout, setInterval, clearInterval,
  };
  context.exports = context.module.exports;
  vm.runInNewContext(bundle, context, { filename: path.join(pluginDir, 'main.js') });
  const PluginClass = context.module.exports;
  const manifest = JSON.parse(await fs.readFile(path.join(pluginDir, 'manifest.json'), 'utf8'));
  let plugin = null;

  return {
    root, pluginDir, dom, app, leaves, notices, errors, reads, commands, tabs, dropdowns, openLinks, openFiles, originals,
    get plugin() { return plugin; },
    async load() { plugin = new PluginClass(app, manifest); await plugin.onload(); return plugin; },
    async ready() {
      app.workspace.layoutReady = true;
      for (const callback of readyCallbacks.splice(0)) callback();
      await delay(20);
    },
    async unload() {
      if (!plugin) return;
      await plugin.onunload();
      for (const ref of plugin.events) app.vault.offref(ref);
      for (const callback of plugin.cleanups.reverse()) callback();
      for (const type of plugin.viewTypes) factories.delete(type);
      plugin = null;
    },
    async emit(name, file) {
      fileIndex = await markdownFiles();
      for (const ref of [...(listeners.get(name) || [])]) ref.callback(file || fileIndex[0]);
    },
    counts() { return [...dom.window.document.querySelectorAll('.af-stat-value')].map(node => node.textContent); },
    async expectCounts(expected) { await until(() => JSON.stringify(this.counts()) === JSON.stringify(expected), 'dashboard counts ' + JSON.stringify(expected)); },
    listenerCount() { return [...listeners.values()].reduce((sum, refs) => sum + refs.size, 0); },
    async close() { await this.unload(); dom.window.close(); await fs.rm(root, { recursive: true, force: true }); },
  };
}

test('real filesystem vault + jsdom + simulated Obsidian API', async t => {
  await t.test('installation layout and actual built plugin load, 7/30 days and persisted settings', async () => {
    const h = await createHarness();
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(h.pluginDir, 'manifest.json'), 'utf8'));
      assert.equal(manifest.id, 'assistant-flow');
      await h.load();
      assert.equal(h.leaves.length, 0, 'dashboard waits for layout');
      await h.ready();
      await h.expectCounts(['2', '2', '1', '67%']);
      assert.equal(h.leaves.length, 1);
      assert.equal(h.dom.window.document.querySelectorAll('.af-day').length, 7);
      assert.equal(h.commands.size, 2);

      const button = [...h.dom.window.document.querySelectorAll('.af-period-option')].find(node => node.textContent === '30 дней');
      assert.ok(button);
      button.click();
      await h.expectCounts(['3', '2', '2', '50%']);
      assert.equal(h.dom.window.document.querySelectorAll('.af-day').length, 30);
      const saved = JSON.parse(await fs.readFile(path.join(h.pluginDir, 'data.json'), 'utf8'));
      assert.equal(saved.days, 30);

      const link = h.dom.window.document.querySelector('.af-note');
      const expectedPath = link.getAttribute('title');
      link.click();
      await until(() => h.openFiles.length === 1, 'existing note opened');
      assert.equal(h.openFiles[0].path, expectedPath);
      assert.equal(h.openLinks.length, 0, 'does not use API that can create a note');

      for (const [name, content] of h.originals) assert.equal(await fs.readFile(path.join(h.root, name), 'utf8'), content, 'note content unchanged');
      await h.unload();
      assert.equal(h.app.workspace.getLeavesOfType(viewType).length, 0);
      assert.equal(h.listenerCount(), 0);
      await h.load();
      await h.expectCounts(['3', '2', '2', '50%']);
      assert.equal(h.plugin.settings.days, 30);
      assert.equal(h.errors.length, 0);
    } finally { await h.close(); }
  });

  await t.test('settings panel changes period and updates the existing dashboard', async () => {
    const h = await createHarness();
    try {
      await h.load(); await h.ready(); await h.expectCounts(['2', '2', '1', '67%']);
      h.tabs[0].display();
      assert.equal(h.dropdowns.length, 1);
      await h.dropdowns[0].change('30');
      await h.expectCounts(['3', '2', '2', '50%']);
      assert.equal(h.leaves.length, 1);
      assert.equal(h.errors.length, 0);
    } finally { await h.close(); }
  });

  await t.test('automatic startup and concurrent activations share one pending view', async () => {
    const h = await createHarness({ viewDelay: 40 });
    try {
      await h.load();
      const ready = h.ready();
      await Promise.all([h.plugin.activateDashboard(), h.plugin.activateDashboard(), h.plugin.activateDashboard(), ready]);
      await h.expectCounts(['2', '2', '1', '67%']);
      assert.equal(h.leaves.length, 1, 'one tab despite startup/open race');
      assert.equal(h.errors.length, 0);
      for (const [name, content] of h.originals) assert.equal(await fs.readFile(path.join(h.root, name), 'utf8'), content);
    } finally { await h.close(); }
  });

  await t.test('clicking a stale note entry does not recreate a deleted Markdown file', async () => {
    const h = await createHarness();
    try {
      await h.load(); await h.ready(); await h.expectCounts(['2', '2', '1', '67%']);
      const staleButton = h.dom.window.document.querySelector('.af-note[title="Today.md"]');
      assert.ok(staleButton);
      const deletedPath = path.join(h.root, 'Today.md');
      await fs.unlink(deletedPath);
      await h.emit('delete');
      staleButton.click();
      await until(() => h.notices.length > 0, 'missing file notice');
      await h.expectCounts(['1', '1', '0', '100%']);
      await assert.rejects(fs.access(deletedPath), { code: 'ENOENT' });
      assert.equal(h.openFiles.length, 0);
      assert.equal(h.openLinks.length, 0);
      assert.equal(h.errors.length, 0);
      for (const [name, content] of h.originals) {
        if (name !== 'Today.md') assert.equal(await fs.readFile(path.join(h.root, name), 'utf8'), content);
      }
    } finally { await h.close(); }
  });

  await t.test('filesystem change events refresh analytics and renamed/deleted notes', async () => {
    const h = await createHarness();
    try {
      await h.load(); await h.ready(); await h.expectCounts(['2', '2', '1', '67%']);
      const today = path.join(h.root, 'Today.md');
      await fs.appendFile(today, '- [x] Проверка обновления\n');
      await h.emit('modify');
      await h.expectCounts(['2', '3', '1', '75%']);
      await fs.rename(today, path.join(h.root, 'Renamed.md'));
      await h.emit('rename');
      await until(() => !!h.dom.window.document.querySelector('.af-note[title="Renamed.md"]'), 'renamed note appears');
      await fs.unlink(path.join(h.root, 'Three days ago.md'));
      await h.emit('delete');
      await h.expectCounts(['1', '2', '1', '67%']);
      assert.equal(h.errors.length, 0);
    } finally { await h.close(); }
  });

  await t.test('empty vault and invalid saved period are handled', async () => {
    const h = await createHarness({ empty: true, settings: { days: 99 } });
    try {
      await h.load(); await h.ready();
      await h.expectCounts(['0', '0', '0', '0%']);
      assert.equal(h.plugin.settings.days, 7);
      assert.match(h.dom.window.document.body.textContent, /не изменялись|не менялись/);
      assert.equal(h.errors.length, 0);
    } finally { await h.close(); }
  });

  await t.test('unloading cancels scheduled automatic refresh', async () => {
    const h = await createHarness();
    try {
      await h.load(); await h.ready(); await h.expectCounts(['2', '2', '1', '67%']);
      await h.emit('modify');
      await h.unload();
      const readsBefore = h.reads.length;
      await delay(1400);
      assert.equal(h.reads.length, readsBefore);
      assert.equal(h.leaves.length, 0);
      assert.equal(h.listenerCount(), 0);
    } finally { await h.close(); }
  });

  await t.test('unloading before layout ready must not reopen a view', async () => {
    const h = await createHarness();
    try {
      await h.load();
      await h.unload();
      await h.ready();
      await delay(50);
      assert.equal(h.leaves.length, 0, 'no late-created leaf after disabling');
      assert.equal(h.notices.length, 0, 'no error notice after disabling');
      assert.equal(h.errors.length, 0, 'no late activation error after disabling');
    } finally { await h.close(); }
  });
});
