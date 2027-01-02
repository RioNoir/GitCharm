/**
 * Parsing for File History, of a whole file (`git log --follow --name-status`) and of a
 * range of its lines (`git log -L`). Kept free of any `vscode` import so it can be
 * exercised outside the extension host.
 */

/** Lines of a file, 1-based and inclusive, as git counts them. */
export interface LineRange {
  start: number;
  end: number;
}

export interface FileHistoryEntry {
  hash: string;
  shortHash: string;
  message: string;
  authorName: string;
  authorEmail: string;
  authorDate: string;
  status: string;
  /** The file's path in that commit: the one it had before any later rename. */
  path: string;
  oldPath?: string;
  /** Where the lines are in that commit's version, in the history of a selection. */
  lines?: LineRange;
}

// NUL-led, so a commit line can't be taken for a line of a patch, which always starts with a
// character of its own
const COMMIT_FORMAT = '--format=%x00%H%x00%h%x00%an%x00%ae%x00%ai%x00%s';

type Commit = Omit<FileHistoryEntry, 'status' | 'path'>;

function parseCommitLine(line: string): Commit | null {
  const parts = line.split('\x00');
  if (parts.length < 7) return null;
  const [, hash, shortHash, authorName, authorEmail, authorDate, message] = parts;
  return { hash, shortHash, message, authorName, authorEmail, authorDate };
}

export function fileHistoryArgs(filePath: string, limit: number): string[] {
  return [
    'log', '--follow', `--max-count=${limit}`, COMMIT_FORMAT,
    '--name-status', '--diff-filter=ACDMRT', '--abbrev=8',
    '--', filePath,
  ];
}

export function parseFileHistory(raw: string): FileHistoryEntry[] {
  const entries: FileHistoryEntry[] = [];
  let commit: Commit | null = null;
  for (const line of raw.split('\n')) {
    if (line.startsWith('\x00')) {
      commit = parseCommitLine(line);
    } else if (commit && /^[ACDMRT]/.test(line)) {
      const cols = line.split('\t');
      const status = cols[0][0];
      const isRename = (status === 'R' || status === 'C') && cols.length >= 3;
      entries.push({ ...commit, status, path: cols[cols.length - 1], ...(isRename ? { oldPath: cols[1] } : {}) });
      commit = null;
    }
  }
  return entries;
}

/** `lines` are those of the file at HEAD: see `toCommittedLines`. */
export function lineHistoryArgs(filePath: string, lines: LineRange, limit: number): string[] {
  return [
    'log', `--max-count=${limit}`, COMMIT_FORMAT, '--abbrev=8', '--no-color', '--no-ext-diff',
    '-L', `${lines.start},${lines.end}:${filePath}`, 'HEAD',
  ];
}

/** The path in a patch's `---`/`+++` line, null for /dev/null. */
function patchPath(line: string): string | null {
  // Git ends the line with a tab when the path has spaces
  const name = line.slice(4).replace(/\t$/, '');
  if (name === '/dev/null') return null;
  // A path with quotes, backslashes or control characters is quoted as in C
  const plain = name.startsWith('"') && name.endsWith('"')
    ? name.slice(1, -1).replace(/\\([tn"\\])/g, (_, c: string) => (c === 't' ? '\t' : c === 'n' ? '\n' : c))
    : name;
  // a/, b/, or another one-letter prefix with diff.mnemonicPrefix
  return plain.replace(/^[a-z]\//, '');
}

export function parseLineHistory(raw: string, filePath: string): FileHistoryEntry[] {
  const entries: FileHistoryEntry[] = [];
  let entry: FileHistoryEntry | null = null;
  // Newest first: a commit without a patch (a merge) has the file where the one after it took it from
  let knownPath = filePath;
  let oldPath: string | null = null;
  let inHeader = false;
  for (const line of raw.split('\n')) {
    if (line.startsWith('\x00')) {
      const commit = parseCommitLine(line);
      entry = commit && { ...commit, status: 'M', path: knownPath };
      if (entry) entries.push(entry);
      inHeader = false;
    } else if (!entry) {
      continue;
    } else if (line.startsWith('diff --git ')) {
      inHeader = true;
    } else if (inHeader && line.startsWith('--- ')) {
      oldPath = patchPath(line);
    } else if (inHeader && line.startsWith('+++ ')) {
      entry.path = patchPath(line) ?? entry.path;
      if (oldPath === null) {
        entry.status = 'A';
      } else if (oldPath !== entry.path) {
        entry.status = 'R';
        entry.oldPath = oldPath;
      }
      knownPath = oldPath ?? entry.path;
    } else if (inHeader && line.startsWith('@@ ')) {
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (m) {
        const start = Math.max(1, Number(m[1]));
        entry.lines = { start, end: start + Math.max(1, Number(m[2] ?? 1)) - 1 };
      }
      inHeader = false;
    }
  }
  return entries;
}

/**
 * The lines an editor selection covers, in git's terms. Positions are the editor's, 0-based.
 * A selection ending at the very start of a line doesn't include it, and the empty line an
 * editor shows after the file's last newline doesn't exist for git. Null in an empty file.
 */
export function selectedLines(
  selection: { startLine: number; endLine: number; endCharacter: number },
  doc: { lineCount: number; lastLineEmpty: boolean },
): LineRange | null {
  const last = doc.lastLineEmpty ? doc.lineCount - 1 : doc.lineCount;
  if (last < 1) return null;
  let end = selection.endLine + 1;
  if (selection.endCharacter === 0 && selection.endLine > selection.startLine) end--;
  end = Math.min(end, last);
  return { start: Math.min(selection.startLine + 1, end), end };
}

/** What `toCommittedLines` reads: the file's uncommitted changes, staged or not. */
export function uncommittedDiffArgs(filePath: string): string[] {
  return ['diff', '--unified=0', '--no-color', '--no-ext-diff', 'HEAD', '--', filePath];
}

/**
 * The lines of the file at HEAD that `lines` of the working tree come from, given the output
 * of `uncommittedDiffArgs`. Changed lines stand for the ones they replace; null when all of
 * them are new, so no commit has them.
 */
export function toCommittedLines(diff: string, lines: LineRange): LineRange | null {
  let { start, end } = lines;
  // Both ends as distances from their position now, until a hunk holds them
  let shift = 0;
  let startDone = false;
  let endDone = false;
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const oldCount = Number(m[2] ?? 1);
    const newCount = Number(m[4] ?? 1);
    // For an empty side git gives the line before it
    const oldFirst = Number(m[1]) + (oldCount === 0 ? 1 : 0);
    const newFirst = Number(m[3]) + (newCount === 0 ? 1 : 0);
    const newAfter = newFirst + newCount;
    if (!startDone && lines.start < newAfter) {
      start = lines.start < newFirst ? lines.start + shift : oldFirst;
      startDone = true;
    }
    if (!endDone && lines.end < newAfter) {
      end = lines.end < newFirst ? lines.end + shift : oldFirst + oldCount - 1;
      endDone = true;
    }
    shift = oldFirst + oldCount - newAfter;
  }
  if (!startDone) start = lines.start + shift;
  if (!endDone) end = lines.end + shift;
  return start <= end ? { start, end } : null;
}
