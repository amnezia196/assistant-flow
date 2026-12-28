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
