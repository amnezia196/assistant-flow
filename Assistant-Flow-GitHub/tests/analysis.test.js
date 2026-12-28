'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseNote, analyzeVault, dateStart, localDateKey } = require('../src/analysis');

test('finds completed and pending tasks, including nested lists', () => {
  const out = parseNote('- [x] Первое\n  - [ ] Второе\n* [X] третье\n+ [ ] четвертое');
  assert.equal(out.completed, 2);
  assert.equal(out.pending, 2);
});

test('ignores false task matches and arbitrary statuses', () => {
  const out = parseNote('- [/] В работе\n- [!] вопрос\n- [x]done\nword - [ ] task');
  assert.equal(out.completed, 0);
  assert.equal(out.pending, 0);
});

test('ignores tasks and tags in fenced code blocks and inline code', () => {
  const out = parseNote('```md\n- [x] Ignore\n#fake\n```\n`#inline`\n- [ ] Real #real');
  assert.equal(out.completed, 0);
  assert.equal(out.pending, 1);
  assert.deepEqual(out.tags, ['real']);
});

test('counts tags from YAML and inline body once per note', () => {
  const out = parseNote('---\ntags: [Work, #ПРОЕКТ]\n---\n#work #новое #новое');
  assert.deepEqual(out.tags.sort(), ['work', 'новое', 'проект'].sort());
});

test('counts YAML list tags and skips frontmatter words', () => {
  const out = parseNote('---\ntitle: СекретнаяСтрока\ntags:\n  - Учёба\n  - Сеть\n---\nМаршрутизатор маршрутизатор');
  assert.deepEqual(out.tags.sort(), ['сеть', 'учёба'].sort());
  assert.equal(out.words.has('секретнаястрока'), false);
  assert.equal(out.words.get('маршрутизатор'), 2);
});

test('ignores stop words and markdown link URLs', () => {
  const out = parseNote('Это просто инструкция инструкция и [сеть](https://example.com/test-name)');
  assert.equal(out.words.get('инструкция'), 2);
  assert.equal(out.words.has('example'), false);
  assert.equal(out.words.has('просто'), false);
});

test('does not interpret headings as tags', () => {
  const out = parseNote('# Заголовок\n## Подзаголовок\n#реальный');
  assert.deepEqual(out.tags, ['реальный']);
});

test('selects local calendar days including today', () => {
  const now = new Date(2026, 10, 18, 12).getTime();
  assert.equal(localDateKey(dateStart(now, 7)), '2026-11-12');
  assert.equal(localDateKey(dateStart(now, 30)), '2026-10-20');
});

test('counts changed notes, tags, tasks and words from vault', async () => {
  const now = new Date(2026, 10, 18, 12).getTime();
  const recent = new Date(2026, 10, 17, 9).getTime();
  const old = new Date(2026, 9, 1, 9).getTime();
  const files = [
    { path: 'Работа/A.md', basename: 'A', stat: { mtime: now } },
    { path: 'Учёба/B.md', basename: 'B', stat: { mtime: recent } },
    { path: 'Архив/C.md', basename: 'C', stat: { mtime: old } },
  ];
  const contents = { 'Работа/A.md': '- [x] Готово #проект настройка настройка', 'Учёба/B.md': '- [ ] Позже #проект задача', 'Архив/C.md': '- [x] Старое #архив' };
  const vault = { getMarkdownFiles: () => files, cachedRead: async file => contents[file.path] };
  const stats = await analyzeVault(vault, 7, now);
  assert.equal(stats.noteCount, 2);
  assert.equal(stats.completed, 1);
  assert.equal(stats.pending, 1);
  assert.equal(stats.completionPercent, 50);
  assert.deepEqual(stats.topTags, [{ name: 'проект', count: 2 }]);
  assert.equal(stats.topWords[0].name, 'настройка');
  assert.equal(stats.activity.length, 7);
  assert.equal(stats.activity.reduce((sum, day) => sum + day.count, 0), 2);
  assert.equal(stats.notes[0].path, 'Работа/A.md');
});

test('returns empty report without divide-by-zero', async () => {
  const now = new Date(2026, 10, 18, 12).getTime();
  const s = await analyzeVault({getMarkdownFiles:()=>[],cachedRead:async()=>''}, 30, now);
  assert.equal(s.completionPercent, 0);
  assert.equal(s.noteCount, 0);
  assert.equal(s.activity.length, 30);
  assert.equal(s.topTags.length, 0);
});

test('reports unreadable notes without failing entire scan', async () => {
  const now = new Date(2026, 10, 18, 12).getTime();
  const s = await analyzeVault({
    getMarkdownFiles: () => [{path:'broken.md',basename:'broken',stat:{mtime:now}}],
    cachedRead: async () => { throw new Error('permission denied'); }
  }, 7, now);
  assert.deepEqual(s.errors, ['broken.md']);
  assert.equal(s.noteCount, 0);
});

test('rejects unsupported period', async () => {
  await assert.rejects(() => analyzeVault({}, 2), RangeError);
});

test('does not write Markdown data or call external network', async () => {
  const now = Date.now();
  const vault = {
    getMarkdownFiles: () => [{ path: 'a.md', basename: 'a', stat:{mtime:now}}],
    cachedRead: async () => 'Спокойный анализ',
    modify: () => { throw new Error('Unexpected write'); },
    create: () => { throw new Error('Unexpected write'); }
  };
  const result = await analyzeVault(vault, 7, now);
  assert.equal(result.noteCount, 1);
});
