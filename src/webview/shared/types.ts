// Mirror of src/host/types/git.ts for use in webview (no Node.js imports)

export interface TagInfo {
  name: string;
  hash: string;
  /** The commit the tag points at; `hash` is the tag object's for an annotated tag. */
  commitHash?: string;
  date: string;
  repoId: string;
}

export interface MergeParentCommit {
  hash: string;
  shortHash: string;
  message: string;
  authorName: string;
  authorEmail: string;
  authorDate: string;
  parentIndex: number;
  filesChanged?: number;
  additions?: number;
  deletions?: number;
}

export interface RepoMeta {
  id: string;
  name: string;
  rootPath: string;
  color: string;
  isSubmodule?: boolean;
  parentRepoId?: string;
  submodulePath?: string;
  depth?: number;
  isWorktree?: boolean;
  mainWorktreePath?: string;
  /** Bare name of the remote's actual default branch (e.g. "main"). */
  defaultBranch?: string;
}

export interface BranchInfo {
  headHash?: string;
  repoId: string;
  name: string;
  fullName: string;
  isHead: boolean;
  isRemote: boolean;
  remoteName?: string;
  upstream?: string;
  upstreamGone?: boolean;
  aheadBehind?: { ahead: number; behind: number };
  lastCommitHash?: string;
  lastCommitDate?: string;
  lastCommitDateRelative?: string;
  lastCommitMessage?: string;
  lastCommitAuthor?: string;
  detachedTag?: string;
  detachedHash?: string;       // short hash for display
  detachedFullHash?: string;   // full hash for commit matching
}

export interface CommitNode {
  hash: string;
  shortHash: string;
  repoId: string;
  message: string;
  authorName: string;
  authorEmail: string;
  authorDate: string;
  committerDate: string;
  parents: string[];
  refs: string[];
  unpushed?: boolean;
  incoming?: boolean;
  isStash?: boolean;
  stashRef?: string;
  /** Full hash of the stash commit; `hash` holds the ref (stash@{N}), which shifts as stashes come and go. */
  stashHash?: string;
  stashBranch?: string;
  stashFiles?: Array<{ path: string; status: string; added?: number; removed?: number }>;
  /** In a `both` compare: the side the commit is only on. */
  compareSide?: 'target' | 'base';
  /** Synthetic row for a repo's uncommitted changes, drawn on top of its HEAD commit. */
  isWorkingTree?: boolean;
  /** The branch checked out in the working tree; unset on a detached HEAD. */
  workingTreeBranch?: string;
}

export type GitFileStatus =
  | 'modified' | 'added' | 'deleted' | 'renamed'
  | 'copied' | 'untracked' | 'conflicted' | 'submodule';

export interface FileStatus {
  repoId: string;
  path: string;
  absolutePath: string;
  oldPath?: string;
  status: GitFileStatus;
  staged: boolean;
  unstaged: boolean;
}

export interface DiffLine {
  type: 'context' | 'add' | 'remove';
  content: string;
  oldLineNo?: number;
  newLineNo?: number;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface FileDiff {
  repoId: string;
  oldPath: string;
  newPath: string;
  isBinary: boolean;
  isNew: boolean;
  isDeleted: boolean;
  hunks: DiffHunk[];
  originalContent?: string;
  modifiedContent?: string;
  language?: string;
}

export interface WorkspaceStatus {
  repos: RepoStatus[];
}

export interface RepoStatus {
  repoId: string;
  branch: BranchInfo;
  stagedFiles: FileStatus[];
  unstagedFiles: FileStatus[];
  isDetachedHead: boolean;
  conflictCount: number;
  /** Set while a merge or rebase is still open, so the panel can offer Continue / Abort. */
  mergeRebaseState?: 'merge' | 'rebase';
  /** An interactive rebase's progress: commits replayed (the current one included) out of all of them. */
  rebaseProgress?: { step: number; total: number };
}

// ─── Changelists ─────────────────────────────────────────────────────────────

export interface ChangelistData {
  id: string;
  name: string;
  color?: string;
  fileAssignments: Record<string, string[]>;
}

export const CHANGELIST_DEFAULT_ID = 'default';
export const CHANGELIST_UNVERSIONED_ID = 'unversioned';
