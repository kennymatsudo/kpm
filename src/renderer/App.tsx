import { useCallback, useState, useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Layout } from './components/layout';
import { ErrorBoundary } from './components/app/ErrorBoundary';
import { CreateProjectModal } from './components/onboarding';
import { MotionProvider } from './components/app/MotionProvider';
import { TooltipProvider } from './components/ui';
import {
  useStoreSubscriptions,
  initNotificationListener,
  useProjectDomainStore,
  usePlanDomainStore,
  selectProjectSummary,
  useBackgroundTaskStore,
  useContextRegenerationStore,
} from './stores';
import { ThemeProvider } from './contexts';
import { useProjectLoader } from './hooks/useProjectLoader';
import { useActivitySync } from './hooks/useActivitySync';
import { subscribeToRefreshRequested } from './services/planService';
import { initOnboardingTaskBridge } from './services/onboardingTaskBridge';
import { selectProjectWorkspaceFolder } from './services/projectLoaderService';
import { toast } from './stores/toastStore';
import { getBaseName } from './utils/path';

const PLAN_REFRESH_DEBOUNCE_MS = 150;

export default function App() {
  // Initialize cross-store event subscriptions
  useStoreSubscriptions();

  // Track what's running in projects other than the open one
  useActivitySync();

  // Track in-flight Cmd+K custom prompt generations
  useEffect(() => {
  }, []);

  // Relay onboarding generation events into the generic background task store
  useEffect(() => {
    return initOnboardingTaskBridge();
  }, []);

  // Relay main-process notification events into the notification store
  useEffect(() => {
    return initNotificationListener();
  }, []);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      useBackgroundTaskStore.getState().reapStale();
    }, 60_000);
    return () => window.clearInterval(intervalId);
  }, []);

  // Track app ready state for E2E tests - app is ready when projects have been loaded
  const { projects, currentProjectId } = useProjectDomainStore(useShallow(selectProjectSummary));
  const refreshPlanItems = usePlanDomainStore((state) => state.refreshPlanItems);
  // App is ready when either we have a current project, or we know there are no projects
  // This ensures the initial project list has been fetched
  const isAppReady = currentProjectId !== null || projects.length === 0;

  useEffect(() => {
    // Trailing debounce, one refresh in flight; a request during a flight schedules exactly one more.
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let rerun = false;
    let disposed = false;
    const run = () => {
      timer = null;
      if (inFlight) {
        rerun = true;
        return;
      }
      inFlight = true;
      void refreshPlanItems().finally(() => {
        inFlight = false;
        if (rerun && !disposed) {
          rerun = false;
          schedule();
        }
      });
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(run, PLAN_REFRESH_DEBOUNCE_MS);
    };
    const unsubscribe = subscribeToRefreshRequested((event) => {
      if (event.projectId === currentProjectId) schedule();
    });
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [currentProjectId, refreshPlanItems]);

  const [showNewProjectDialog, setShowNewProjectDialog] = useState(false);
  const handleOpenNewProjectDialog = useCallback(() => {
    setShowNewProjectDialog(true);
  }, []);
  const handleCloseNewProjectDialog = useCallback(() => {
    setShowNewProjectDialog(false);
  }, []);
  const handleResumeOnboardingTask = useCallback((taskId: string) => {
    useContextRegenerationStore.getState().open(taskId);
  }, []);

  const { createProject, deleteCurrentProject, loadProjectData } = useProjectLoader({
    onRequestNewProject: handleOpenNewProjectDialog,
  });

  // Create a new project (optionally cloning from a URL)
  const handleCreateProject = useCallback(
    async (input: { name: string; repoPaths?: string[]; folderPath?: string; cloneUrl?: string }) => {
      return createProject(input);
    },
    [createProject],
  );

  // Delete the current project
  const handleDeleteProject = useCallback(async () => {
    await deleteCurrentProject();
  }, [deleteCurrentProject]);

  const handleOpenFolder = useCallback(
    async () => {
      try {
        const folderPath = await selectProjectWorkspaceFolder('Open Folder');
        if (!folderPath) return;
        await createProject({ name: getBaseName(folderPath, 'Project'), folderPath, openExisting: true });
      } catch (error) {
        toast.error(`Could not open folder. ${String(error)}`);
      }
    },
    [createProject],
  );

  return (
    <MotionProvider>
      <ThemeProvider>
        <TooltipProvider>
        <ErrorBoundary name="App">
          {/* data-testid for E2E tests to wait for app initialization */}
          <div data-testid={isAppReady ? 'app-ready' : undefined} />
          <Layout
            onDeleteProject={handleDeleteProject}
            onNewProject={handleOpenNewProjectDialog}
            onOpenProject={loadProjectData}
            onResumeOnboardingTask={handleResumeOnboardingTask}
            onOpenFolder={handleOpenFolder}
          />

          <CreateProjectModal
            isOpen={showNewProjectDialog}
            onClose={handleCloseNewProjectDialog}
            onCreate={handleCreateProject}
          />
        </ErrorBoundary>
        </TooltipProvider>
      </ThemeProvider>
    </MotionProvider>
  );
}
