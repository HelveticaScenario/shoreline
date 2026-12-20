import type { ComponentProps } from 'react';
import type { AppConfig } from '../../shared/ipcTypes';
import { ControlPanel } from '../components/ControlPanel';
import { FileExplorer } from '../components/FileExplorer';
import { PerformancePanel } from '../components/PerformancePanel';
import { SessionControls } from '../components/SessionControls';
import { Sidebar } from '../components/Sidebar';
import { HistoryContent } from '../history/HistoryContent';
import type { DocsState } from '../hooks/useBottomPanel';
import { toSessionBufferPath } from '../session/sessionBridge';
import type { EditorBuffer } from '../types/editor';
import { formatBufferLabel } from './buffers';
import type { useAppSession } from './hooks/useAppSession';
import type { useControlActions, useControlViews } from './hooks/useControls';
import type { useEditorBuffers } from './hooks/useEditorBuffers';
import type { useWorkspace } from './hooks/useWorkspace';

const fileName = (buffer: EditorBuffer) =>
    formatBufferLabel(buffer).split(/[/\\]/).at(-1)!;

type AppSession = ReturnType<typeof useAppSession>;
type ExplorerProps = ComponentProps<typeof FileExplorer>;
type ControlViews = ReturnType<typeof useControlViews>;

/** The app's sidebar: session, explorer, history, performance and control tabs. */
export function AppSidebar({
    activeBufferId,
    config,
    configLoaded,
    controlActions,
    controls,
    controlViews,
    docs,
    files,
    onConfigChange,
    onOpenFile,
    onRenameCommit,
    onSyncUpdate,
    patchCode,
    runningBufferId,
    session: { joinSession, session },
    workspace,
}: {
    activeBufferId: string | undefined;
    config: AppConfig;
    configLoaded: boolean;
    controlActions: ReturnType<typeof useControlActions>;
    controls: ControlViews;
    controlViews: ControlViews['views'];
    docs: DocsState;
    files: ReturnType<typeof useEditorBuffers>;
    onConfigChange: (partial: Partial<AppConfig>) => void;
    onOpenFile: ExplorerProps['onOpenFile'];
    onRenameCommit: ExplorerProps['onRenameCommit'];
    onSyncUpdate: () => void;
    patchCode: string;
    runningBufferId: ExplorerProps['runningBufferId'];
    session: AppSession;
    workspace: ReturnType<typeof useWorkspace>;
}) {
    const { buffers } = files;
    const connected = session.snapshot.status === 'connected';
    return (
        <Sidebar
            docs={docs}
            config={config}
            onConfigChange={onConfigChange}
            configLoaded={configLoaded}
            sessionPeerCount={connected ? session.snapshot.peers.length : 0}
            sessionPendingCount={
                connected
                    ? (session.snapshot.pendingJoinRequests?.length ?? 0)
                    : 0
            }
            sessionContent={
                <SessionControls
                    snapshot={session.snapshot}
                    diverged={session.diverged}
                    hasWorkspace={workspace.root !== null}
                    activeBufferId={activeBufferId}
                    activeCode={patchCode}
                    onHost={session.host}
                    onJoin={joinSession}
                    onLeave={session.leave}
                    onUpdateName={session.updateName}
                    onApproveJoin={session.approveJoin}
                    onDenyJoin={session.denyJoin}
                    onSyncUpdate={onSyncUpdate}
                />
            }
            explorerContent={
                <FileExplorer
                    workspaceRoot={workspace.root}
                    fileTree={workspace.fileTree}
                    buffers={buffers}
                    activeBufferId={activeBufferId}
                    runningBufferId={runningBufferId}
                    renamingPath={files.renamingPath}
                    formatLabel={fileName}
                    onSelectBuffer={files.setActiveBufferId}
                    onOpenFile={onOpenFile}
                    onCreateFile={files.createUntitledFile}
                    onCloseBuffer={files.closeBuffer}
                    onRefreshTree={workspace.refreshFileTree}
                    onRenameCommit={onRenameCommit}
                    onRenameCancel={() => files.setRenamingPath(null)}
                    onKeepBuffer={files.keepBuffer}
                />
            }
            historyContent={
                <HistoryContent
                    activeBufferId={activeBufferId}
                    buffers={buffers}
                    session={session.snapshot}
                    workspaceRoot={workspace.root}
                />
            }
            performContent={<PerformancePanel />}
            controlContent={
                <ControlPanel
                    sliders={controlViews.sliders}
                    buttons={controlViews.buttons}
                    groups={controls.groups}
                    sessionBufferPath={toSessionBufferPath(activeBufferId)}
                    onGroupToggle={controlActions.toggleGroup}
                    onHistory={controlActions.runHistory}
                    onSliderChange={controlActions.changeSlider}
                    onSliderLockChange={controlActions.setSliderLock}
                    onButtonChange={controlActions.changeButton}
                    onJump={controlActions.jumpTo}
                />
            }
        />
    );
}
