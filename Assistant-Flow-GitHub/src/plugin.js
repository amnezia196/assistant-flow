'use strict';

const { Plugin, ItemView, PluginSettingTab, Setting, Notice, TFile } = require('obsidian');
const { analyzeVault } = require('./analysis');

const VIEW_TYPE = 'assistant-flow-dashboard';
const DEFAULT_SETTINGS = { days: 7 };

function element(tag, className, parent, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (parent) parent.appendChild(node);
  return node;
}

function formatDate(timestamp) {
  return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(timestamp));
}

function formatDay(key) {
  const [, month, day] = key.split('-');
  return `${day}.${month}`;
}

function plural(count, one, few, many) {
  const n = Math.abs(count) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return many;
  if (n1 > 1 && n1 < 5) return few;
  if (n1 === 1) return one;
  return many;
}

class AssistantFlowView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.requestId = 0;
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Assistant Flow'; }
  getIcon() { return 'bar-chart-3'; }

  async onOpen() { await this.render(); }
  async onClose() { this.requestId++; }

  async render() {
    const token = ++this.requestId;
    const container = this.contentEl;
    container.replaceChildren();
    container.classList.add('assistant-flow-view');

    const page = element('div', 'af-page', container);
    const header = element('div', 'af-header', page);
    const heading = element('div', 'af-heading', header);
    element('div', 'af-eyebrow', heading, 'ЛОКАЛЬНАЯ АНАЛИТИКА');
    element('h1', 'af-title', heading, 'Assistant Flow');
    element('p', 'af-subtitle', heading, 'Обзор изменений в Markdown-заметках без отправки данных');

    const actions = element('div', 'af-actions', header);
    const picker = element('div', 'af-period', actions);
    for (const days of [7, 30]) {
      const button = element('button', `af-period-option${this.plugin.settings.days === days ? ' is-active' : ''}`, picker, `${days} дней`);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(this.plugin.settings.days === days));
      button.addEventListener('click', async () => {
        if (this.plugin.settings.days === days) return;
        this.plugin.settings.days = days;
        await this.plugin.saveSettings();
        await this.render();
      });
    }
    const refreshButton = element('button', 'af-refresh', actions, 'Обновить');
    refreshButton.type = 'button';
    refreshButton.title = 'Повторно прочитать изменённые заметки';
    refreshButton.addEventListener('click', () => { void this.render(); });

    const status = element('div', 'af-status', page, 'Читаю заметки…');
    status.setAttribute('role', 'status');
    try {
      const stats = await analyzeVault(this.app.vault, this.plugin.settings.days);
      if (token !== this.requestId) return;
      status.remove();
      this.renderDashboard(page, stats);
    } catch (error) {
      if (token !== this.requestId) return;
      status.textContent = 'Не удалось построить отчёт. Попробуйте обновить.';
      status.classList.add('af-error');
      console.error('[Assistant Flow] Scan failed', error);
    }
  }

  renderDashboard(page, stats) {
    const overview = element('section', 'af-stat-grid', page);
    const cards = [
      ['Изменённых заметок', stats.noteCount, `За ${stats.days} ${plural(stats.days, 'день', 'дня', 'дней')}`],
      ['Выполнено задач', stats.completed, 'Отмечены [x]'],
      ['Осталось задач', stats.pending, 'Отмечены [ ]'],
      ['Прогресс задач', `${stats.completionPercent}%`, `${stats.tasks} ${plural(stats.tasks, 'задача', 'задачи', 'задач')} всего`],
    ];
    for (const [label, value, note] of cards) {
      const card = element('div', 'af-stat', overview);
      element('div', 'af-stat-label', card, label);
      element('div', 'af-stat-value', card, value);
      element('div', 'af-stat-note', card, note);
    }

    const row = element('div', 'af-dashboard-grid', page);
    const activityPanel = element('section', 'af-panel', row);
    element('h2', 'af-panel-title', activityPanel, 'Активность по дням');
    element('p', 'af-panel-subtitle', activityPanel, 'Количество заметок по дате последнего изменения');
    this.renderActivity(activityPanel, stats.activity);

    const tasksPanel = element('section', 'af-panel', row);
    element('h2', 'af-panel-title', tasksPanel, 'Задачи');
    element('p', 'af-panel-subtitle', tasksPanel, 'Чекбоксы в изменённых заметках');
    this.renderTasks(tasksPanel, stats);

    const terms = element('div', 'af-dashboard-grid', page);
    const tagsPanel = element('section', 'af-panel', terms);
    element('h2', 'af-panel-title', tagsPanel, 'Популярные теги');
    element('p', 'af-panel-subtitle', tagsPanel, 'Число заметок, содержащих каждый тег');
    this.renderTags(tagsPanel, stats.topTags);

    const wordsPanel = element('section', 'af-panel', terms);
    element('h2', 'af-panel-title', wordsPanel, 'Пять ключевых слов');
    element('p', 'af-panel-subtitle', wordsPanel, 'Частотность слов без служебной лексики');
    this.renderWords(wordsPanel, stats.topWords);

    const summaries = element('section', 'af-panel af-wide-panel', page);
    element('h2', 'af-panel-title', summaries, 'Краткие выводы');
    const list = element('ul', 'af-insights', summaries);
    const insights = this.getInsights(stats);
    for (const insight of insights) element('li', '', list, insight);

    const recent = element('section', 'af-panel af-wide-panel', page);
    element('h2', 'af-panel-title', recent, 'Недавно изменённые заметки');
    if (!stats.notes.length) {
      element('p', 'af-empty', recent, 'За выбранный период Markdown-заметки не изменялись.');
    } else {
      const listEl = element('div', 'af-note-list', recent);
      for (const note of stats.notes.slice(0, 12)) {
        const button = element('button', 'af-note', listEl);
        button.type = 'button';
        button.title = note.path;
        const left = element('span', 'af-note-main', button);
        element('span', 'af-note-title', left, note.basename || note.path);
        element('span', 'af-note-path', left, note.path);
        const right = element('span', 'af-note-meta', button);
        element('span', '', right, formatDate(note.modified));
        if (note.completed + note.pending) {
          element('span', '', right, `✓ ${note.completed}   ○ ${note.pending}`);
        }
        button.addEventListener('click', async () => {
          try {
            const file = this.app.vault.getAbstractFileByPath(note.path);
            if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md') {
              new Notice('Assistant Flow: заметка удалена или перемещена. Список обновлён.');
              await this.render();
              return;
            }
            // openLinkText can create missing notes. Opening the existing TFile
            // directly keeps navigation read-only, including paths containing #.
            await this.app.workspace.getLeaf('tab').openFile(file);
          } catch (error) {
            console.error('[Assistant Flow] Unable to open note', error);
            new Notice('Assistant Flow: не удалось открыть заметку. Обновите список.');
          }
        });
      }
      if (stats.notes.length > 12) element('p', 'af-muted', recent, `Показаны 12 из ${stats.notes.length} заметок.`);
    }
    const foot = element('p', 'af-footnote', page, 'Assistant Flow читает только Markdown-файлы. Отчёт не сохраняется в заметки и не передаётся в интернет.');
    if (stats.errors.length) {
      element('p', 'af-error', page, `Не удалось прочитать ${stats.errors.length} ${plural(stats.errors.length, 'файл', 'файла', 'файлов')}. Они пропущены.`);
    }
  }

  renderActivity(panel, activity) {
    const maxCount = Math.max(...activity.map(item => item.count), 1);
    const chart = element('div', 'af-activity-chart', panel);
    activity.forEach((item, index) => {
      const column = element('div', 'af-day', chart);
      const count = element('div', 'af-bar-count', column, item.count || '');
      count.setAttribute('aria-hidden', 'true');
      const track = element('div', 'af-bar-track', column);
      const bar = element('div', `af-bar${item.count ? '' : ' is-empty'}`, track);
      bar.style.height = `${item.count ? Math.max(5, item.count / maxCount * 100) : 3}%`;
      bar.title = `${formatDay(item.date)}: ${item.count}`;
      bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', `${formatDay(item.date)}: ${item.count} заметок`);
      const label = element('div', 'af-bar-label', column, activity.length <= 7 || index % 5 === 0 || index === activity.length - 1 ? formatDay(item.date) : '');
      label.setAttribute('aria-hidden', 'true');
    });
    if (!activity.some(item => item.count)) element('p', 'af-empty', panel, 'За период изменений нет.');
  }

  renderTasks(panel, stats) {
    if (!stats.tasks) {
      element('p', 'af-empty', panel, 'В изменённых заметках нет задач вида - [ ] и - [x].');
      return;
    }
    const row = element('div', 'af-task-layout', panel);
    const ring = element('div', 'af-task-ring', row);
    ring.style.setProperty('--af-complete', `${stats.completionPercent}%`);
    element('span', 'af-ring-number', ring, `${stats.completionPercent}%`);
    const legend = element('div', 'af-task-legend', row);
    const done = element('div', 'af-task-legend-row', legend);
    element('span', 'af-legend-dot af-legend-done', done);
    element('span', '', done, `Выполнено: ${stats.completed}`);
    const pending = element('div', 'af-task-legend-row', legend);
    element('span', 'af-legend-dot af-legend-pending', pending);
    element('span', '', pending, `Не выполнено: ${stats.pending}`);
  }

  renderTags(panel, topTags) {
    if (!topTags.length) { element('p', 'af-empty', panel, 'Тегов пока нет.'); return; }
    const max = topTags[0].count;
    for (const tag of topTags) {
      const row = element('div', 'af-tag-row', panel);
      const meta = element('div', 'af-tag-meta', row);
      element('span', 'af-tag-name', meta, `#${tag.name}`);
      element('span', 'af-tag-count', meta, tag.count);
      const track = element('div', 'af-tag-track', row);
      const bar = element('div', 'af-tag-fill', track);
      bar.style.width = `${tag.count / max * 100}%`;
    }
  }

  renderWords(panel, topWords) {
    if (!topWords.length) { element('p', 'af-empty', panel, 'Недостаточно текста для подсчёта слов.'); return; }
    const chips = element('div', 'af-words', panel);
    for (const [index, word] of topWords.entries()) {
      const chip = element('div', 'af-word-chip', chips);
      element('span', 'af-word-rank', chip, `${index + 1}`);
      element('span', 'af-word-text', chip, word.name);
      element('span', 'af-word-count', chip, word.count);
    }
    element('p', 'af-muted', panel, 'Слова считаются по написанию, без лемматизации и ИИ.');
  }

  getInsights(stats) {
    if (!stats.noteCount) return [`За последние ${stats.days} дней Markdown-заметки не менялись. Попробуйте период 30 дней.`];
    const insights = [`За ${stats.days} дней изменено ${stats.noteCount} ${plural(stats.noteCount, 'заметка', 'заметки', 'заметок')}.`];
    if (stats.tasks) insights.push(`Выполнено ${stats.completionPercent}% задач (${stats.completed} из ${stats.tasks}); осталось ${stats.pending}.`);
    else insights.push('В отобранных заметках нет обычных чекбоксов задач.');
    if (stats.topTags.length) insights.push(`Чаще остальных встречается тег #${stats.topTags[0].name}: ${stats.topTags[0].count} заметок.`);
    if (stats.topWords.length) insights.push(`Наиболее частое содержательное слово: «${stats.topWords[0].name}» (${stats.topWords[0].count}).`);
    const peak = [...stats.activity].sort((a, b) => b.count - a.count)[0];
    if (peak && peak.count) insights.push(`Самый активный день по последнему изменению: ${formatDay(peak.date)} (${peak.count} заметок).`);
    return insights;
  }
}

class AssistantFlowSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    this.containerEl.replaceChildren();
    element('h2', '', this.containerEl, 'Assistant Flow');
    new Setting(this.containerEl)
      .setName('Период анализа')
      .setDesc('Считать заметки, изменённые за последние 7 или 30 календарных дней.')
      .addDropdown(dropdown => dropdown
        .addOption('7', '7 дней')
        .addOption('30', '30 дней')
        .setValue(String(this.plugin.settings.days))
        .onChange(async value => {
          this.plugin.settings.days = value === '30' ? 30 : 7;
          await this.plugin.saveSettings();
          await this.plugin.refreshDashboard();
        }));
    element('p', 'af-settings-note', this.containerEl, 'Плагин работает без сети. Файлы хранилища не изменяются.');
  }
}

class AssistantFlowPlugin extends Plugin {
  async onload() {
    this.unloaded = false;
    this.activationPromise = null;
    let saved = null;
    try {
      saved = await this.loadData();
    } catch (error) {
      console.error('[Assistant Flow] Unable to read settings', error);
      new Notice('Assistant Flow: настройки не прочитаны, выбран период 7 дней.');
    }
    this.settings = { days: saved && [7, 30].includes(saved.days) ? saved.days : DEFAULT_SETTINGS.days };
    if (this.unloaded) return;

    this.registerView(VIEW_TYPE, leaf => new AssistantFlowView(leaf, this));
    this.addRibbonIcon('bar-chart-3', 'Открыть Assistant Flow', () => { void this.openDashboardSafely(); });
    this.addCommand({ id: 'open-dashboard', name: 'Открыть панель аналитики', callback: () => { void this.openDashboardSafely(); } });
    this.addCommand({ id: 'refresh-dashboard', name: 'Обновить аналитику', callback: () => { void this.refreshDashboard(); } });
    this.addSettingTab(new AssistantFlowSettingTab(this.app, this));

    this.refreshTimer = null;
    const scheduleRefresh = () => {
      if (this.unloaded) return;
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => { this.refreshTimer = null; void this.refreshDashboard(); }, 1200);
    };
    this.registerEvent(this.app.vault.on('modify', scheduleRefresh));
    this.registerEvent(this.app.vault.on('create', scheduleRefresh));
    this.registerEvent(this.app.vault.on('delete', scheduleRefresh));
    this.registerEvent(this.app.vault.on('rename', scheduleRefresh));

    this.app.workspace.onLayoutReady(() => {
      if (!this.unloaded) void this.openDashboardSafely();
    });
  }

  async saveSettings() {
    try {
      await this.saveData(this.settings);
      return true;
    } catch (error) {
      console.error('[Assistant Flow] Unable to save settings', error);
      new Notice('Assistant Flow: период изменён, но не сохранён. Проверьте доступ к папке хранилища.');
      return false;
    }
  }

  async openDashboardSafely() {
    try {
      await this.activateDashboard();
    } catch (error) {
      console.error('[Assistant Flow] Unable to open dashboard', error);
      new Notice('Assistant Flow: не удалось открыть панель');
    }
  }

  async activateDashboard() {
    if (this.unloaded) return;
    if (this.activationPromise) return this.activationPromise;
    this.activationPromise = this.openDashboard();
    try {
      await this.activationPromise;
    } finally {
      this.activationPromise = null;
    }
  }

  async openDashboard() {
    const workspace = this.app.workspace;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    if (this.unloaded) {
      workspace.detachLeavesOfType(VIEW_TYPE);
      return;
    }
    await workspace.revealLeaf(leaf);
  }

  async refreshDashboard() {
    if (this.unloaded) return;
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof AssistantFlowView) await leaf.view.render();
    }
  }

  onunload() {
    this.unloaded = true;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }
}

module.exports = AssistantFlowPlugin;
module.exports.default = AssistantFlowPlugin;
