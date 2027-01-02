import { create } from 'zustand';
import type { ChangelistData, FileDiff, RepoMeta, RepoStatus, WorkspaceStatus } from '../../shared/types';
import type { CommitAction, IconThemeData } from '../../../host/types/messages';
import { DEFAULT_VIEW_AND_SORT_SETTINGS, type ViewAndSortSettings } from '../../../host/types/settings';

export type ViewMode = 'flat' | 'tree';

// fileSelections[repoId] = Set of file paths the user has checked
export type FileSelections = Record<string, Set<string>>;

/**
 * A file is partially staged when only some of its changes are in the index (it shows up as
 * both staged and unstaged), as after staging a single change from VS Code's Source Control
 * or its gutter. Untracked and conflicted files never are.
 */
export function partiallyStagedPaths(repoStatus: RepoStatus): Set<string> {
  const unstaged = new Set(repoStatus.unstagedFiles.filter(f => f.status !== 'untracked' && f.status !== 'conflicted').map(f => f.path));
  return new Set(repoStatus.stagedFiles.filter(f => unstaged.has(f.path)).map(f => f.path));
}

export interface CommitState {
  status: WorkspaceStatus | null;
  repoMetas: RepoMeta[];
  iconTheme: IconThemeData | null;
  repoSelections: Record<string, boolean>;
  fileSelections: FileSelections;
  // partialFiles[repoId] = selected files of which only the staged changes get committed:
  // partially staged files the user hasn't asked to commit whole (simplified/changelists modes).
  partialFiles: FileSelections;
  // Which repos are checked for a multi-repo push — separate from repoSelections (used for commit).
  pushSelections: Record<string, boolean>;
  seenFiles: Record<string, Set<string>>;
  // collapsed state for repo headers and tree dirs (key = repoId or dirPath)
  collapsedKeys: Set<string>;
  // Repo sections that start collapsed (Shelf, Stash, Push) and the user opened. Apart from
  // collapsedKeys, whose expandAll/collapseAll belong to the Changes tree.
  expandedSections: Set<string>;
  selectedFile: { repoId: string; path: string } | null;
  currentDiff: FileDiff | null;
  loadingDiff: boolean;
  commitMessage: string;
  /**
   * The amend in progress: the message field then holds the last commit's message, and `draft`
   * the one typed before. `originalMessage` is undefined until the host has sent it.
   */
  amend: { repoId: string; headHash: string; requestId: string; originalMessage?: string; draft: string } | null;
  viewAndSort: ViewAndSortSettings;
  shelveCollapsedKeys: Set<string>;
  loading: boolean;
  error: string | null;
  changelists: ChangelistData[];
  changesViewMode: 'simplified' | 'changelists' | 'vscode';
  defaultCommitAction: CommitAction;
  defaultSaveAction: 'stash' | 'shelve';
  hasWorkspaceFolder: boolean;
  aiEnabled: boolean;
  activeProfile?: { name: string; gitName: string; gitEmail: string; builtIn?: 'local' | 'global' };

  setStatus: (repos: RepoMeta[], status: WorkspaceStatus, iconTheme?: IconThemeData | null, defaultCommitAction?: CommitAction, defaultSaveAction?: 'stash' | 'shelve', hasWorkspaceFolder?: boolean, aiEnabled?: boolean, activeProfile?: { name: string; gitName: string; gitEmail: string; builtIn?: 'local' | 'global' }) => void;
  setRepoSelection: (repoId: string, selected: boolean) => void;
  isPushSelected: (repoId: string) => boolean;
  setPushSelection: (repoId: string, selected: boolean) => void;
  toggleFileSelection: (repoId: string, path: string) => void;
  setFileSelections: (repoId: string, paths: string[], selected: boolean) => void;
  isFileSelected: (repoId: string, path: string) => boolean;
  isFilePartial: (repoId: string, path: string) => boolean;
  getSelectedFilesForRepo: (repoId: string) => string[];
  selectFile: (repoId: string, path: string) => void;
  setDiff: (diff: FileDiff | null) => void;
  setLoadingDiff: (v: boolean) => void;
  setCommitMessage: (msg: string) => void;
  setAmend: (amend: CommitState['amend']) => void;
  clearAmend: (repoId: string) => void;
  setViewAndSort: (partial: Partial<ViewAndSortSettings>) => void;
  isShelveCollapsed: (key: string) => boolean;
  toggleShelveCollapsed: (key: string) => void;
  shelveExpandAll: (shelveIds: string[], allDirPaths: string[]) => void;
  shelveCollapseAll: (shelveIds: string[], allDirPaths: string[]) => void;
  setLoading: (v: boolean) => void;
  setError: (err: string | null) => void;
  setChangelists: (changelists: ChangelistData[], viewMode: 'simplified' | 'changelists' | 'vscode') => void;
  getRepoStatus: (repoId: string) => RepoStatus | undefined;
  getSelectedRepos: () => string[];
  isCollapsed: (key: string) => boolean;
  toggleCollapsed: (key: string) => void;
  isSectionExpanded: (key: string) => boolean;
  toggleSectionExpanded: (key: string) => void;
  hasExpandedDirs: (dirKeys: string[]) => boolean;
  setDirsCollapsed: (dirKeys: string[], collapsed: boolean) => void;
  expandAll: () => void;
  collapseAll: () => void;
}

function allFilePaths(repoStatus: RepoStatus): string[] {
  const paths = new Set<string>();
  for (const f of repoStatus.stagedFiles) paths.add(f.path);
  for (const f of repoStatus.unstagedFiles) paths.add(f.path);
  return Array.from(paths);
}

function loadPersistedSelection(mode: 'simplified' | 'changelists', repoId: string): Set<string> | null {
  try {
    const raw = localStorage.getItem(`gitcharm:${mode}:selection:${repoId}`);
    if (!raw) return null;
    return new Set(JSON.parse(raw) as string[]);
  } catch { return null; }
}

function savePersistedSelection(mode: 'simplified' | 'changelists', repoId: string, paths: Set<string>) {
  try {
    localStorage.setItem(`gitcharm:${mode}:selection:${repoId}`, JSON.stringify(Array.from(paths)));
  } catch { /* ignore */ }
}

export const useCommitStore = create<CommitState>((set, get) => ({
  status: null,
  repoMetas: [],
  iconTheme: null,
  repoSelections: {},
  fileSelections: {},
  partialFiles: {},
  pushSelections: {},
  seenFiles: {},
  collapsedKeys: new Set(),
  expandedSections: new Set(),
  selectedFile: null,
  currentDiff: null,
  loadingDiff: false,
  // Restored from workspaceState (host-side) after mount — survives a window reload,
  // the way VS Code's Source Control input does, without leaking across workspaces.
  commitMessage: '',
  amend: null,
  viewAndSort: DEFAULT_VIEW_AND_SORT_SETTINGS,
  shelveCollapsedKeys: new Set(),
  loading: false,
  error: null,
  changelists: [],
  changesViewMode: 'simplified',
  defaultCommitAction: 'commit',
  defaultSaveAction: 'stash',
  hasWorkspaceFolder: true,
  aiEnabled: true,
  activeProfile: undefined,

  setStatus: (repoMetas, status, iconTheme, defaultCommitAction, defaultSaveAction, hasWorkspaceFolder, aiEnabled, activeProfile) => {
    const prev = get().repoSelections;
    const prevFiles = get().fileSelections;
    const prevPartial = get().partialFiles;
    const prevSeen = get().seenFiles;
    const prevCollapsed = get().collapsedKeys;
    const { changelists, changesViewMode } = get();
    const repoSelections: Record<string, boolean> = {};
    const fileSelections: FileSelections = {};
    const partialFiles: FileSelections = {};
    const seenFiles: Record<string, Set<string>> = {};
    const collapsedKeys = new Set(prevCollapsed);

    // Build a lookup of which changelist each file belongs to (only in changelists mode)
    const fileChangelistId = new Map<string, string>(); // `${repoId}::${path}` → changelistId
    if (changesViewMode === 'changelists') {
      for (const cl of changelists) {
        for (const [repoId, paths] of Object.entries(cl.fileAssignments)) {
          for (const p of paths) fileChangelistId.set(`${repoId}::${p}`, cl.id);
        }
      }
    }

    for (const r of status.repos) {
      repoSelections[r.repoId] = prev[r.repoId] ?? true;
      const currentPaths = allFilePaths(r);
      const prevSelectedSet = prevFiles[r.repoId];
      const prevSeenSet = prevSeen[r.repoId];
      const savedSelection = !prevSeenSet && (changesViewMode === 'simplified' || changesViewMode === 'changelists') ? loadPersistedSelection(changesViewMode, r.repoId) : null;
      const next = new Set<string>();
      for (const p of currentPaths) {
        const isFirstLoad = !prevSeenSet;
        const isNew = !isFirstLoad && !prevSeenSet.has(p);
        if (isFirstLoad) {
          // Initial load: in simplified/changelists mode restore from localStorage
          if (changesViewMode === 'simplified' || changesViewMode === 'changelists') {
            if (savedSelection?.has(p)) next.add(p);
            continue;
          }
          next.add(p);
        } else if (isNew) {
          // File appeared after initial load — never auto-select
        } else if (prevSelectedSet?.has(p)) {
          next.add(p);
        }
      }

      // Only the staged part of a partially staged file is committed, until the user ticks it
      // to commit it whole. A file just partially staged is selected that way, since staging a
      // change says which part of it is wanted; one that stops being partially staged leaves
      // the set, and is deselected if what was staged of it is gone (committed or unstaged).
      const partial = new Set<string>();
      if (changesViewMode === 'simplified' || changesViewMode === 'changelists') {
        const nowPartial = partiallyStagedPaths(r);
        const prevStatus = get().status?.repos.find(rs => rs.repoId === r.repoId);
        const wasPartial = prevStatus ? partiallyStagedPaths(prevStatus) : new Set<string>();
        const stagedNow = new Set(r.stagedFiles.map(f => f.path));
        for (const p of nowPartial) {
          if (!prevSeenSet || !wasPartial.has(p)) { partial.add(p); if (prevSeenSet) next.add(p); }
          else if (prevPartial[r.repoId]?.has(p)) partial.add(p);
        }
        for (const p of prevPartial[r.repoId] ?? []) {
          if (!nowPartial.has(p) && !stagedNow.has(p)) next.delete(p);
        }
      }
      partialFiles[r.repoId] = partial;
      fileSelections[r.repoId] = next;
      seenFiles[r.repoId] = new Set(currentPaths);

      // Auto-collapse repos with no changes; auto-expand only when changes appear on a previously empty repo
      if (!(r.repoId in prev)) {
        if (currentPaths.length === 0) collapsedKeys.add(r.repoId);
      } else {
        const wasCollapsed = prevCollapsed.has(r.repoId);
        const prevHadFiles = (prevSeen[r.repoId]?.size ?? 0) > 0;
        if (wasCollapsed && currentPaths.length > 0 && !prevHadFiles) {
          collapsedKeys.delete(r.repoId);
        }
      }
    }
    set({ repoMetas, status, repoSelections, fileSelections, partialFiles, seenFiles, collapsedKeys, ...(iconTheme !== undefined ? { iconTheme } : {}), ...(defaultCommitAction !== undefined ? { defaultCommitAction } : {}), ...(defaultSaveAction !== undefined ? { defaultSaveAction } : {}), ...(hasWorkspaceFolder !== undefined ? { hasWorkspaceFolder } : {}), ...(aiEnabled !== undefined ? { aiEnabled } : {}), ...(activeProfile !== undefined ? { activeProfile } : {}) });
  },

  setRepoSelection: (repoId, selected) =>
    set(s => ({ repoSelections: { ...s.repoSelections, [repoId]: selected } })),

  // Unlike repoSelections (commit), push selections default to unchecked — pushing is
  // an explicit opt-in per repo, not "everything is included unless excluded".
  isPushSelected: (repoId) => get().pushSelections[repoId] === true,
  setPushSelection: (repoId, selected) =>
    set(s => ({ pushSelections: { ...s.pushSelections, [repoId]: selected } })),

  toggleFileSelection: (repoId, path) =>
    set(s => {
      // Ticking a partially selected file includes it whole
      if (s.partialFiles[repoId]?.has(path) && s.fileSelections[repoId]?.has(path)) {
        const partial = new Set(s.partialFiles[repoId]);
        partial.delete(path);
        const selected = new Set(s.fileSelections[repoId] ?? []);
        selected.add(path);
        if (s.changesViewMode === 'simplified' || s.changesViewMode === 'changelists') savePersistedSelection(s.changesViewMode, repoId, selected);
        return { fileSelections: { ...s.fileSelections, [repoId]: selected }, partialFiles: { ...s.partialFiles, [repoId]: partial } };
      }
      const prev = new Set(s.fileSelections[repoId] ?? []);
      if (prev.has(path)) prev.delete(path);
      else prev.add(path);
      if (s.changesViewMode === 'simplified' || s.changesViewMode === 'changelists') savePersistedSelection(s.changesViewMode, repoId, prev);
      return { fileSelections: { ...s.fileSelections, [repoId]: prev } };
    }),

  setFileSelections: (repoId, paths, selected) =>
    set(s => {
      const next = new Set(s.fileSelections[repoId] ?? []);
      for (const p of paths) {
        if (selected) next.add(p);
        else next.delete(p);
      }
      if (s.changesViewMode === 'simplified' || s.changesViewMode === 'changelists') savePersistedSelection(s.changesViewMode, repoId, next);
      return { fileSelections: { ...s.fileSelections, [repoId]: next } };
    }),

  isFileSelected: (repoId, path) =>
    get().fileSelections[repoId]?.has(path) ?? false,

  isFilePartial: (repoId, path) =>
    (get().fileSelections[repoId]?.has(path) ?? false) && (get().partialFiles[repoId]?.has(path) ?? false),

  getSelectedFilesForRepo: (repoId) =>
    Array.from(get().fileSelections[repoId] ?? []),

  selectFile: (repoId, path) =>
    set({ selectedFile: { repoId, path }, currentDiff: null }),

  setDiff: (diff) => set({ currentDiff: diff, loadingDiff: false }),
  setLoadingDiff: (v) => set({ loadingDiff: v }),
  setCommitMessage: (msg) => set({ commitMessage: msg }),
  setAmend: amend => set({ amend }),
  clearAmend: repoId => set(state => state.amend?.repoId === repoId
    ? { amend: null, commitMessage: state.amend.draft }
    : state),
  setViewAndSort: (partial) => set(s => ({ viewAndSort: { ...s.viewAndSort, ...partial } })),
  // shelveCollapsedKeys tracks *expanded* items — absence means collapsed (default)
  isShelveCollapsed: (key) => !get().shelveCollapsedKeys.has(key),
  toggleShelveCollapsed: (key) => set(s => {
    const next = new Set(s.shelveCollapsedKeys);
    if (next.has(key)) next.delete(key); else next.add(key);
    return { shelveCollapsedKeys: next };
  }),
  shelveExpandAll: (shelveIds: string[], allDirPaths: string[]) => {
    const keys = new Set<string>();
    for (const id of shelveIds) {
      keys.add(id);
      for (const p of allDirPaths) keys.add(`${id}:${p}`);
    }
    set({ shelveCollapsedKeys: keys });
  },
  shelveCollapseAll: (_shelveIds: string[], _allDirPaths: string[]) => {
    // Collapsing = removing from the expanded set = empty set
    set({ shelveCollapsedKeys: new Set() });
  },
  setLoading: (v) => set({ loading: v }),
  setError: (err) => set({ error: err }),
  setChangelists: (changelists, viewMode) => {
    set({ changelists, changesViewMode: viewMode });
  },

  getRepoStatus: (repoId) => get().status?.repos.find(r => r.repoId === repoId),

  getSelectedRepos: () => {
    const { repoSelections, status } = get();
    return (status?.repos ?? [])
      .filter(r => repoSelections[r.repoId] !== false)
      .map(r => r.repoId);
  },

  isCollapsed: (key) => get().collapsedKeys.has(key),
  toggleCollapsed: (key) => set(s => {
    const next = new Set(s.collapsedKeys);
    if (next.has(key)) next.delete(key); else next.add(key);
    return { collapsedKeys: next };
  }),
  isSectionExpanded: (key) => get().expandedSections.has(key),
  toggleSectionExpanded: (key) => set(s => {
    const next = new Set(s.expandedSections);
    if (next.has(key)) next.delete(key); else next.add(key);
    return { expandedSections: next };
  }),
  hasExpandedDirs: (dirKeys) => {
    const collapsedKeys = get().collapsedKeys;
    return dirKeys.some(k => !collapsedKeys.has(k));
  },
  setDirsCollapsed: (dirKeys, collapsed) => set(s => {
    const next = new Set(s.collapsedKeys);
    for (const k of dirKeys) {
      if (collapsed) next.add(k); else next.delete(k);
    }
    return { collapsedKeys: next };
  }),
  expandAll: () => set({ collapsedKeys: new Set() }),
  collapseAll: () => {
    const { status } = get();
    const keys = new Set<string>();
    for (const r of status?.repos ?? []) {
      keys.add(r.repoId);
      // Add all dir paths from staged + unstaged files
      const allPaths = [...r.stagedFiles, ...r.unstagedFiles].map(f => f.path);
      for (const p of allPaths) {
        const parts = p.split('/');
        for (let i = 1; i < parts.length; i++) {
          keys.add(`${r.repoId}:${parts.slice(0, i).join('/')}`);
        }
      }
    }
    set({ collapsedKeys: keys });
  },
}));
