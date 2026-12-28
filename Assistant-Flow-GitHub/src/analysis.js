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
    const raw = match[1].trim();
    if (raw) {
      if (raw.startsWith('[') && raw.endsWith(']')) {
        tags.push(...raw.slice(1, -1).split(','));
      } else {
        tags.push(...raw.split(','));
      }
    } else {
      for (let j = i + 1; j < lines.length; j++) {
        const item = /^\s+-\s+(.+)$/u.exec(lines[j]);
        if (!item) break;
        tags.push(item[1]);
      }
    }
    break;
  }
  return tags;
}

function normalizeTag(raw) {
  return String(raw).trim().replace(/^['"#]+|['"]+$/gu, '').toLowerCase();
}

function withoutCodeAndComments(input) {
  return input
    .replace(/<!--[\s\S]*?-->/gu, ' ')
    .replace(/^\s*(`{3,}|~{3,})[^\r\n]*(?:\r?\n)[\s\S]*?^\s*\1[^\r\n]*(?:\r?\n|$)/gmu, '\n')
    .replace(/`[^`\r\n]*`/gu, ' ');
}

function parseNote(source) {
  const { frontmatter, body } = splitFrontmatter(String(source));
  const cleanCode = withoutCodeAndComments(body);
  const taskMatches = [...cleanCode.matchAll(/^\s*[-*+]\s+\[([ xX])\](?=\s|$)[^\r\n]*/gmu)];
  let completed = 0;
  let pending = 0;
  for (const match of taskMatches) {
    if (match[1].toLowerCase() === 'x') completed++;
    else pending++;
  }

  const tags = new Set(extractYamlTags(frontmatter).map(normalizeTag).filter(Boolean));
  const inlineTagRegex = /(^|[\s([\{])#([\p{L}\p{N}_/-]+)/gmu;
  for (const match of cleanCode.matchAll(inlineTagRegex)) tags.add(normalizeTag(match[2]));

  const plain = cleanCode
    .replace(/!?\[\[([^\]]+)\]\]/gu, (_all, text) => text.split('|').pop())
    .replace(/!\[[^\]]*\]\([^)]+\)/gu, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1')
    .replace(/https?:\/\/\S+/giu, ' ')
    .replace(/(^|\s)#[\p{L}\p{N}_/-]+/gmu, ' ')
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
    .sort((a, b) => b.stat.mtime - a.stat.mtime || a.path.localeCompare(b.path));

  const notes = new Array(files.length);
  let next = 0;
  const errors = [];
  async function worker() {
    while (true) {
      const idx = next++;
      if (idx >= files.length) return;
      const file = files[idx];
      try {
        const content = await vault.cachedRead(file);
        notes[idx] = { path: file.path, basename: file.basename, modified: file.stat.mtime, ...parseNote(content) };
      } catch (error) {
        errors.push(file.path);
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
