'use strict';
// Assistant Flow v0.2.1 — generated from src/. No external dependencies.
const __modules = {
  './analysis': function(module, exports, require) {
'use strict';

/** Pure text analysis. Never mutates notes or sends data anywhere. */

const STOP_WORDS = new Set((
  'а абы ага без более больше будто бы был была были было быть вам вас ваш ваша ваши ваше ведь весьма во вот все всего всем всеми всех весь вся всегда где да даже для до его ее её если есть еще ещё же за зачем здесь и из или им ими их как какая какие какой когда кого кое кто ли либо лишь мне мной мог могла могли можно мой моя моё мои мы на над надо наш наша наши не него нее неё ни ним них но ну об обо от перед по под пока после потому при про просто разве раз себя себе свой свои своего своей свой сейчас со совсем так также такой там те тем тех то того тоже только том тот тут ты у уже уж хотя чем через что чтобы эта это этот эту эти этого этой этого этих я мне меня мне иже каждый каждый много мало другой другая другие другому тогда потом очень когда часто обычно несколько два три один одно одна некоторые всех все весь самое самых сам тоже даже еще ещё будет будут стало стали может могут там тут здесь тогда где почему поэтому затем далее который которая которые которых каком такие этих либо каких либо если еслижды вверх вниз весь день дни года год годы месяц неделя недели заметка заметки сегодня вчера завтра ранее просто важно интересный важная анализ анализировать '.replace(/\s+/g, ' ') +
  'the and for with from this that these those have has had was were are will would could should into about after before during than then there here your you our their them his her she he they we its not but yet can may using used use when where what which who why how all any each some one two three very more most much many such only also over under between through by on of to in at as an or is it be been being if do did does done no yes a i my me us'
).toLowerCase().split(/\s+/u));

function localDateKey(timestamp) {
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function dateStart(now, days) {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - days + 1).getTime();
}

function splitFrontmatter(source) {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(source);
  if (!match) return { frontmatter: '', body: source };
  return { frontmatter: match[1], body: source.slice(match[0].length) };
}

function extractYamlTags(frontmatter) {
  const tags = [];
  const lines = frontmatter.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i++) {
    const match = /^tags\s*:\s*(.*)$/iu.exec(lines[i]);
    if (!match) continue;
    const raw = stripYamlComment(match[1]).trim();
    if (raw) {
      if (raw.startsWith('[') && raw.endsWith(']')) {
        tags.push(...raw.slice(1, -1).split(','));
      } else {
        tags.push(...raw.split(','));
      }
    } else {
      for (let j = i + 1; j < lines.length; j++) {
        if (/^\s*(?:#.*)?$/u.test(lines[j])) continue;
        // YAML permits a sequence directly beneath its key without indentation.
        const item = /^[ \t]*-[ \t]+(.+)$/u.exec(lines[j]);
        if (!item) break;
        tags.push(stripYamlComment(item[1]));
      }
    }
    break;
  }
  return tags;
}

function stripYamlComment(value) {
  let quote = '';
  let brackets = 0;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (quote) {
      if (char === quote && value[i - 1] !== '\\') quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '[') {
      brackets++;
    } else if (char === ']') {
      brackets = Math.max(0, brackets - 1);
    } else if (char === '#' && !brackets && i > 0 && /\s/u.test(value[i - 1])) {
      return value.slice(0, i);
    }
  }
  return value;
}

function normalizeTag(raw) {
  const value = String(raw).trim().replace(/^['"#]+|['"]+$/gu, '').toLowerCase();
  // Obsidian tags may not contain spaces and cannot consist only of numbers.
  return value && !/\s/u.test(value) && !/^\p{N}+$/u.test(value) ? value : '';
}

function withoutCodeAndComments(input) {
  let fence = null;
  // Recognize fences, comments and inline code in source order. Delimiters in
  // one hidden region must not affect the surrounding visible text.
  let clean = '';
  for (let i = 0; i < input.length;) {
    if (i === 0 || input[i - 1] === '\n') {
      const newline = input.indexOf('\n', i);
      const endOfLine = newline < 0 ? input.length : newline;
      const blockLine = input.slice(i, endOfLine).replace(/\r$/u, '').replace(/^(?:[ \t]*>[ \t]?)+/u, '');
      const opening = /^\s*(`{3,}|~{3,})(.*)$/u.exec(blockLine);
      if (fence) {
        const closing = /^\s*(`+|~+)[ \t]*$/u.exec(blockLine);
        if (closing && closing[1][0] === fence.char && closing[1].length >= fence.length) fence = null;
        clean += '\n';
        i = newline < 0 ? input.length : newline + 1;
        continue;
      }
      if (opening && !(opening[1][0] === '`' && opening[2].includes('`'))) {
        fence = { char: opening[1][0], length: opening[1].length };
        clean += '\n';
        i = newline < 0 ? input.length : newline + 1;
        continue;
      }
    }
    let slashes = 0;
    for (let p = i - 1; p >= 0 && input[p] === '\\'; p--) slashes++;
    if (slashes % 2) { clean += input[i++]; continue; }
    let end = -1;
    if (input.startsWith('<!--', i)) {
      const close = input.indexOf('-->', i + 4);
      end = close < 0 ? input.length : close + 3;
    } else if (input.startsWith('%%', i)) {
      const close = input.indexOf('%%', i + 2);
      end = close < 0 ? input.length : close + 2;
    } else if (input[i] === '`') {
      let length = 1;
      while (input[i + length] === '`') length++;
      const candidates = /`+|\r?\n[ \t]*\r?\n/gu;
      candidates.lastIndex = i + length;
      let match;
      while ((match = candidates.exec(input))) {
        if (match[0][0] !== '`') break;
        if (match[0].length === length) { end = match.index + length; break; }
      }
      if (end < 0) { clean += input.slice(i, i + length); i += length; continue; }
    }
    if (end >= 0) {
      // A non-whitespace placeholder avoids turning text after inline code
      // into a list item that did not start a list in the original Markdown.
      clean += input.slice(i, end).replace(/[^\n]/gu, '\uFFFC');
      i = end;
    } else {
      clean += input[i++];
    }
  }
  return clean;
}

function parseNote(source) {
  const { frontmatter, body } = splitFrontmatter(String(source));
  const cleanCode = withoutCodeAndComments(body);
  const taskMatches = [...cleanCode.matchAll(/^[ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\](?=[ \t]|$)[^\r\n]*/gmu)];
  let completed = 0;
  let pending = 0;
  for (const match of taskMatches) {
    if (match[1].toLowerCase() === 'x') completed++;
    else pending++;
  }

  const tags = new Set(extractYamlTags(frontmatter).map(normalizeTag).filter(Boolean));
  const inlineTagRegex = /(^|[\s([\{])#([\p{L}\p{N}_/-]+)/gmu;
  for (const match of cleanCode.matchAll(inlineTagRegex)) {
    const tag = normalizeTag(match[2]);
    if (tag) tags.add(tag);
  }

  const plain = cleanCode
    .replace(/!?\[\[([^\]]+)\]\]/gu, (_all, text) => text.split('|').pop())
    .replace(/!\[[^\]]*\]\([^)]+\)/gu, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1')
    .replace(/https?:\/\/\S+/giu, ' ')
    .replace(/(^|[\s([\{])#[\p{L}\p{N}_/-]+/gmu, '$1')
    .replace(/<[^>]+>/gu, ' ');

  const words = new Map();
  for (const match of plain.toLowerCase().matchAll(/[\p{L}][\p{L}\p{N}-]{3,}/gu)) {
    const word = match[0].replace(/^-+|-+$/gu, '');
    if (word.length < 4 || STOP_WORDS.has(word) || /^[-\d]+$/u.test(word)) continue;
    words.set(word, (words.get(word) || 0) + 1);
  }
  return { completed, pending, tags: [...tags], words };
}

function topEntries(map, limit) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru'))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

/**
 * Analyze Markdown files changed in the last N calendar days (including today).
 * File reads are concurrent but bounded; failed individual notes are reported.
 */
async function analyzeVault(vault, days = 7, now = Date.now()) {
  if (![7, 30].includes(days)) throw new RangeError('days must be 7 or 30');
  const from = dateStart(now, days);
  const files = vault.getMarkdownFiles()
    .filter(file => file && file.stat && Number.isFinite(file.stat.mtime) && file.stat.mtime >= from && file.stat.mtime <= now)
    .sort((a, b) => b.stat.mtime - a.stat.mtime || a.path.localeCompare(b.path))
    .map(file => ({ file, path: file.path, basename: file.basename, modified: file.stat.mtime }));

  const notes = new Array(files.length);
  let next = 0;
  const errors = [];
  async function worker() {
    while (true) {
      const idx = next++;
      if (idx >= files.length) return;
      const snapshot = files[idx];
      try {
        const content = await vault.cachedRead(snapshot.file);
        notes[idx] = { path: snapshot.path, basename: snapshot.basename, modified: snapshot.modified, ...parseNote(content) };
      } catch (error) {
        errors.push(snapshot.path);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(files.length, 6) }, worker));

  const activity = [];
  const daysMap = new Map();
  const currentDay = new Date(now);
  for (let offset = days - 1; offset >= 0; offset--) {
    const day = new Date(currentDay.getFullYear(), currentDay.getMonth(), currentDay.getDate() - offset);
    const key = localDateKey(day.getTime());
    daysMap.set(key, 0);
  }
  const tags = new Map();
  const words = new Map();
  let completed = 0;
  let pending = 0;
  const validNotes = notes.filter(Boolean);
  for (const note of validNotes) {
    const key = localDateKey(note.modified);
    daysMap.set(key, (daysMap.get(key) || 0) + 1);
    completed += note.completed;
    pending += note.pending;
    for (const tag of note.tags) tags.set(tag, (tags.get(tag) || 0) + 1);
    for (const [word, count] of note.words) words.set(word, (words.get(word) || 0) + count);
  }
  for (const [date, count] of daysMap.entries()) activity.push({ date, count });
  return {
    days,
    from,
    to: now,
    noteCount: validNotes.length,
    completed,
    pending,
    tasks: completed + pending,
    completionPercent: completed + pending ? Math.round(completed * 100 / (completed + pending)) : 0,
    topTags: topEntries(tags, 8),
    topWords: topEntries(words, 5),
    activity,
    notes: validNotes.map(({ path, basename, modified, completed, pending }) => ({ path, basename, modified, completed, pending })),
    errors,
  };
}

module.exports = { analyzeVault, dateStart, localDateKey, parseNote, splitFrontmatter, extractYamlTags };

  },
  './plugin': function(module, exports, require) {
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

  }
};
const __cache = Object.create(null);
function __load(name) {
  if (name === 'obsidian') return require('obsidian');
  if (!Object.prototype.hasOwnProperty.call(__modules, name)) throw new Error('Unknown module: ' + name);
  if (__cache[name]) return __cache[name].exports;
  const module = { exports: {} };
  __cache[name] = module;
  __modules[name](module, module.exports, __load);
  return module.exports;
}
module.exports = __load('./plugin');
