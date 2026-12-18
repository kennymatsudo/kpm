import { useCallback, useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { emit, subscribe as subscribeToStoreEvent, useChatStore, useProjectDomainStore, useResourceDomainStore, useWorkspaceStore, selectProjectSummary } from '../stores';
import { applyLoadedProjectData, setProjectSwitching } from '../stores/project/domainService';
import { resetAllProjectScopedStores } from '../stores/projectScopedStores';
import {
  useProjectDomainActions,
  useResourceDomainActions,
} from './useStoreActions';
import { logPerfEvent, startPerfSpan } from '../utils/perfLogger';
import type { Attachment, PlanItem, Repo } from '../../shared/types';
import { resolveEffectiveRepoPath } from '../../shared/repoPath';
import {
  createProjectRecord,
  deleteProjectRecord,
  disconnectActiveChatSessions,
  getLastOpenedProjectId,
  listProjects,
  loadProjectRepoBranches,
  loadProjectResources,
  persistLastOpenedProjectId,
  subscribeToProjectMenuEvents,
  subscribeToRepoBranchChanges,
  unwatchProjectRepos,
  watchProjectRepos,
} from '../services/projectLoaderService';
import { killProjectTerminals } from '../services/terminalService';

interface UseProjectLoaderOptions {
  onRequestNewProject?: () => void;
}

// Track the previously connected project to disconnect on switch
let previousConnectedProjectId: string | null = null;

type ScheduledRepoTask =
  | { type: 'idle'; id: number }
  | { type: 'timeout'; id: ReturnType<typeof setTimeout> };

/**
 * Centralized controller for loading project data and wiring repo watchers.
 * Keeps App.tsx focused on UI concerns and makes this logic easier to test.
 */
export function useProjectLoader(options: UseProjectLoaderOptions = {}) {
  const { onRequestNewProject } = options;

  // State we need to react to
  const { projects, currentProjectId } = useProjectDomainStore(useShallow(selectProjectSummary));

  const { setProjects, addProject, removeProject, reset } = useProjectDomainActions();
  const {
    addReposToProject,
    setRepoBranches,
    setRepoBranch,
  } = useResourceDomainActions();

  const watchedRepoPathsRef = useRef<string[]>([]);
  const loadSequenceRef = useRef(0);
  const isMountedRef = useRef(false);
  const scheduledRepoTaskRef = useRef<ScheduledRepoTask | null>(null);

  const cancelScheduledRepoTasks = useCallback(() => {
    const scheduled = scheduledRepoTaskRef.current;
    if (!scheduled) return;

    if (scheduled.type === 'idle') {
      if (typeof window === 'undefined') {
        scheduledRepoTaskRef.current = null;
        return;
      }
      const idleWindow = window as Window & { cancelIdleCallback?: (id: number) => void };
      idleWindow.cancelIdleCallback?.(scheduled.id);
    } else {
      clearTimeout(scheduled.id);
    }

    scheduledRepoTaskRef.current = null;
  }, []);

  const teardownWatchers = useCallback(async () => {
    cancelScheduledRepoTasks();
    await unwatchProjectRepos(watchedRepoPathsRef.current);
    watchedRepoPathsRef.current = [];
  }, [cancelScheduledRepoTasks]);

  const loadProjectData = useCallback(async (projectId: string) => {
    const loadSequence = ++loadSequenceRef.current;
    const isCurrentLoad = () => isMountedRef.current && loadSequenceRef.current === loadSequence;
    // Show loading overlay while the project loads — both on initial launch
    // (previousConnectedProjectId is null) and when switching projects.
    const isSwitching = previousConnectedProjectId !== null && previousConnectedProjectId !== projectId;
    setProjectSwitching(true);

    const endTotal = startPerfSpan('project.load.total', { projectId, switching: isSwitching });

    try {
      // 1. Fetch all new project data first (while old project is still visible)
      const endFetch = startPerfSpan('project.load.fetch', { projectId });
      let repos: Repo[] = [];
      let attachments: Attachment[] = [];
      let planItems: PlanItem[] = [];

      try {
        const resources = await loadProjectResources(projectId);
        repos = resources.repos;
        attachments = resources.attachments;
        planItems = resources.planItems;
        endFetch({
          repoCount: repos.length,
          attachmentCount: attachments.length,
          planItemCount: planItems.length,
        });
      } catch (error) {
        endFetch({ error: true });
        throw error;
      }

      if (!isCurrentLoad()) {
        return;
      }

      // Load branches for repos (deferred to avoid blocking initial UI swap)
      const branchesById: Record<string, string | null> = {};
      const fetchBranches = async () => {
        const repoPaths = repos.map(resolveEffectiveRepoPath);
        const branchesByPath = await loadProjectRepoBranches(repoPaths);
        for (const repo of repos) {
          branchesById[repo.id] = branchesByPath[resolveEffectiveRepoPath(repo)] ?? null;
        }
      };

      // 2. Tear down old project resources
      await teardownWatchers();

      if (!isCurrentLoad()) {
        return;
      }

      if (previousConnectedProjectId && previousConnectedProjectId !== projectId) {
        // Reset all project-scoped stores when switching projects to prevent memory leaks
        // See projectScopedStores.ts to add new stores that need cleanup
        resetAllProjectScopedStores();
      }

      if (!isCurrentLoad()) {
        return;
      }

      // 3. Batch update all store state at once (atomic swap)
      applyLoadedProjectData({
        projectId,
        repos,
        attachments,
        planItems,
      });

      // Restore every chat tab that was open at last shutdown, then lazy-load
      // the focused tab's messages. Fire-and-forget, but guarded against stale
      // async writes when another project load starts before the hydration
      // round-trip returns.
      const isStillThisProject = () =>
        isCurrentLoad() &&
        useProjectDomainStore.getState().currentProjectId === projectId;
      void useChatStore.getState().hydrateOpenSessions(projectId, isStillThisProject);

      // Same deal for the documents that were open in the editor.
      void useWorkspaceStore.getState().hydrateOpenDocuments(projectId, isStillThisProject);

      const scheduleRepoTasks = () => {
        scheduledRepoTaskRef.current = null;
        if (!isCurrentLoad()) return;

        // 4. Setup new watchers (deferred)
        if (repos.length > 0) {
          watchedRepoPathsRef.current = watchProjectRepos(repos);
        } else {
          watchedRepoPathsRef.current = [];
        }

        // Fetch repo branches after watchers are scheduled.
        if (repos.length === 0) return;
        const endBranchFetch = startPerfSpan('repo.branches.fetch', { projectId, repoCount: repos.length });
        void (async () => {
          try {
            await fetchBranches();
            endBranchFetch({ repoCount: repos.length });
          } catch {
            endBranchFetch({ error: true });
            return;
          }

          if (!isCurrentLoad() || useProjectDomainStore.getState().currentProjectId !== projectId) return;
          setRepoBranches(branchesById);
        })();
      };

      cancelScheduledRepoTasks();
      if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        const id = (window as { requestIdleCallback: (cb: () => void) => number }).requestIdleCallback(scheduleRepoTasks);
        scheduledRepoTaskRef.current = { type: 'idle', id };
      } else {
        const id = setTimeout(scheduleRepoTasks, 200);
        scheduledRepoTaskRef.current = { type: 'timeout', id };
      }

      // Track project for session cleanup on switch
      previousConnectedProjectId = projectId;

      // Save as last opened project (non-blocking)
      persistLastOpenedProjectId(projectId).catch((err: unknown) => {
        console.warn('[useProjectLoader] Failed to persist last project:', err);
      });

      logPerfEvent('project.load.complete', {
        projectId,
        repoCount: repos.length,
        attachmentCount: attachments.length,
        planItemCount: planItems.length,
      });
    } finally {
      // Hide loading overlay unless a newer load has taken over the flag
      if (isCurrentLoad()) {
        setProjectSwitching(false);
      }
      endTotal();
    }
  }, [cancelScheduledRepoTasks, setRepoBranches, teardownWatchers]);

  const createProject = useCallback(async (input: {
    name: string;
    repoPaths?: string[];
    folderPath?: string;
    openExisting?: boolean;
  }) => {
    const project = await createProjectRecord({
      name: input.name,
      folderPath: input.folderPath,
      openExisting: input.openExisting,
    });
    if (!projects.some(existing => existing.id === project.id)) addProject(project);
    await loadProjectData(project.id);

    if (input.repoPaths && input.repoPaths.length > 0) {
      await addReposToProject(project.id, input.repoPaths);
    }

    return project;
  }, [addProject, addReposToProject, loadProjectData, projects]);

  const deleteCurrentProject = useCallback(async () => {
    if (!currentProjectId) return;

    // Disconnect ALL streaming sessions before deleting project
    if (previousConnectedProjectId === currentProjectId) {
      try {
        await disconnectActiveChatSessions(currentProjectId);
      } catch {
        // Best effort - continue with delete
      }
      previousConnectedProjectId = null;
    }

    // Main keeps a project's shells alive across switches on purpose, so a
    // delete is the only thing that reaps them.
    await killProjectTerminals(currentProjectId).catch(() => {
      // Best effort - continue with delete
    });

    // Delete via API
    await deleteProjectRecord(currentProjectId);

    // Remove from store
    removeProject(currentProjectId);

    // Reset all project-scoped stores so stale data from the deleted project is cleared
    resetAllProjectScopedStores();

    // Find another project to switch to
    const remainingProjects = projects.filter(p => p.id !== currentProjectId);
    if (remainingProjects.length > 0) {
      await loadProjectData(remainingProjects[0].id);
    } else {
      await teardownWatchers();
      reset();
    }
  }, [currentProjectId, projects, removeProject, loadProjectData, reset, teardownWatchers]);

  // Load projects on startup
  useEffect(() => {
    isMountedRef.current = true;
    let active = true;

    const loadProjects = async () => {
      const endList = startPerfSpan('project.list');
      const projects = await listProjects();
      endList({ projectCount: projects.length });
      if (!active || !isMountedRef.current) return;
      setProjects(projects);

      if (projects.length > 0) {
        // Try to load the last opened project
        const lastProjectId = await getLastOpenedProjectId();
        if (!active || !isMountedRef.current) return;
        const projectToLoad = lastProjectId && projects.some((p: { id: string }) => p.id === lastProjectId)
          ? lastProjectId
          : projects[0].id;

        await loadProjectData(projectToLoad);
      }
    };

    void loadProjects();
    return () => {
      active = false;
    };
  }, [setProjects, loadProjectData]);

  // Listen for menu events
  useEffect(() => {
    return subscribeToProjectMenuEvents({
      onNewProject: onRequestNewProject,
      onOpenProject: loadProjectData,
    });
  }, [loadProjectData, onRequestNewProject]);

  // Switch projects on request from anywhere in the app (a notification for
  // another project, a permission request blocking work in another project).
  // The follow-up navigation waits for the load, since its target only exists
  // in the stores once the project's data is in.
  useEffect(() => {
    return subscribeToStoreEvent('switch-project', (event) => {
      const { projectId, then } = event.payload;
      const alreadyOpen = useProjectDomainStore.getState().currentProjectId === projectId;

      if (alreadyOpen) {
        if (then) emit({ type: 'navigate-to-view', payload: then });
        return;
      }

      void loadProjectData(projectId).then(() => {
        if (!isMountedRef.current) return;
        if (useProjectDomainStore.getState().currentProjectId !== projectId) return;
        if (then) emit({ type: 'navigate-to-view', payload: then });
      });
    });
  }, [loadProjectData]);

  // Listen for repo branch changes
  useEffect(() => {
    const unsubBranchChange = subscribeToRepoBranchChanges(
      ({ repoId, branch }) => {
        if (!isMountedRef.current) return;
        const belongsToCurrentProject = useResourceDomainStore
          .getState()
          .repos.some((repo) => repo.id === repoId);
        if (!belongsToCurrentProject) return;
        setRepoBranch(repoId, branch);
      }
    );

    return () => {
      unsubBranchChange();
    };
  }, [setRepoBranch]);

  // Cleanup watchers and active sessions on unmount.
  useEffect(() => {
    return () => {
      isMountedRef.current = false;
      loadSequenceRef.current += 1;
      cancelScheduledRepoTasks();
      void teardownWatchers();
      const projectIds = useProjectDomainStore.getState().projects.map((project) => project.id);
      previousConnectedProjectId = null;
      void Promise.all(projectIds.map((projectId) => disconnectActiveChatSessions(projectId))).catch(() => {});
    };
  }, [cancelScheduledRepoTasks, teardownWatchers]);

  return {
    loadProjectData,
    createProject,
    deleteCurrentProject,
  };
}
