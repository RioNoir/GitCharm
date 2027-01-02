/** A tag as read from git, for the Log's sidebar, the branch menu and the ref pickers. */
export interface TagRef {
  name: string;
  /** Short hash of what the ref holds: the tag object for an annotated tag, else the commit. */
  hash: string;
  /** The commit the tag points at. Missing for the rare tag of a tree or a blob. */
  commitHash?: string;
  date: string;
  dateRelative?: string;
  message?: string;
  author?: string;
}

// Use %(refname:strip=2) instead of %(refname:short) to always strip refs/tags/
// prefix — %(refname:short) may return "tags/<name>" when a branch with the
// same name exists, which causes display and matching issues.
// %(objectname:short) and %(creatordate) reflect the tag object itself for annotated
// tags; %(*authorname)/%(*contents:subject) fall back to the pointed-at commit for both
// annotated and lightweight tags (empty %(*...) fields when not applicable).
const TAG_FORMAT = [
  '%(refname:strip=2)', '%(objectname:short)',
  '%(if)%(*objecttype)%(then)%(*objecttype) %(*objectname)%(else)%(objecttype) %(objectname)%(end)',
  '%(creatordate:iso)', '%(creatordate:relative)',
  '%(*authorname)%(authorname)', '%(*contents:subject)%(contents:subject)',
].join('%09');

export const TAG_LIST_ARGS = ['tag', '--sort=-creatordate', `--format=${TAG_FORMAT}`];

/** Parses the output of `git` run with TAG_LIST_ARGS. */
export function parseTagList(out: string): TagRef[] {
  // Not trimmed as a whole: a tag of a tree has no date, author or subject, so its line ends in tabs.
  return out.split('\n').filter(Boolean).map(line => {
    // Subject (the trailing field) may itself contain a literal tab — reassemble the
    // remainder instead of a straight positional split so it isn't silently truncated.
    const [name, hash, target, date, dateRelative, author, ...messageParts] = line.split('\t');
    const [targetType, targetHash] = target.split(' ');
    return {
      name: name.trim(),
      hash: hash.trim(),
      commitHash: targetType === 'commit' ? targetHash : undefined,
      date: date.trim(),
      dateRelative: dateRelative?.trim() || undefined,
      author: author?.trim() || undefined,
      message: messageParts.join('\t').trim() || undefined,
    };
  });
}
