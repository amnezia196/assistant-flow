'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

class MockPlugin {}
class MockView {}
class MockTab {}
class MockSetting {}

test('built Obsidian entry exports a plugin class and a default export', () => {
  const originalLoad = Module._load;
  Module._load = function (name, parent, isMain) {
    if (name === 'obsidian') return {Plugin:MockPlugin, ItemView:MockView, PluginSettingTab:MockTab, Setting:MockSetting, Notice:class{}, TFile:class{}};
    return originalLoad.apply(this, arguments);
  };
  try {
    const plugin = require(path.resolve(__dirname, '..', 'dist', 'assistant-flow', 'main.js'));
    assert.equal(typeof plugin, 'function');
    assert.equal(plugin.default, plugin);
    assert.equal(Object.getPrototypeOf(plugin), MockPlugin);
    assert.equal(typeof plugin.prototype.onload, 'function');
    assert.equal(typeof plugin.prototype.activateDashboard, 'function');
  } finally {
    Module._load = originalLoad;
  }
});
