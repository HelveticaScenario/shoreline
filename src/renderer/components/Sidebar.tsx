import {
    Activity,
    BookOpen,
    Files,
    type LucideIcon,
    Settings,
    SlidersHorizontal,
    Users,
} from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useState } from 'react';
import { Group, Panel, usePanelRef } from 'react-resizable-panels';
import type { AppConfig } from '../../shared/ipcTypes';
import { registerCommand, unregisterCommand } from '../keybindings/commands';
import { DocsPanel } from './DocsPanel';
import type { DocsState } from '../hooks/useBottomPanel';
import { useStoredPanelSize } from '../hooks/useStoredPanelSize';
import { Sash, SASH_TARGET_SIZE } from './Sash';
import { SettingsPanel } from './SettingsPanel';
import { useSidebarOpen, useSidebarSide } from './sidebarLayout';
import './Sidebar.css';

export type SidebarTab =
    'explorer' | 'control' | 'perform' | 'session' | 'docs' | 'settings';

const OPEN_SETTINGS_COMMAND = 'shoreline.openSettings';
const WIDTH_STORAGE_KEY = 'modular_sidebar_width';
const SIDEBAR_DEFAULT_WIDTH = 280;
const SIDEBAR_MIN_WIDTH = 160;
/** Room kept for the editor column when the sidebar grows. */
const WORKSPACE_MIN_WIDTH = 240;

const TABS: { id: SidebarTab; label: string; icon: LucideIcon }[] = [
    { id: 'explorer', label: 'Explorer', icon: Files },
    { id: 'control', label: 'Control', icon: SlidersHorizontal },
    { id: 'perform', label: 'Perform', icon: Activity },
    { id: 'session', label: 'Session', icon: Users },
    { id: 'docs', label: 'Docs', icon: BookOpen },
    { id: 'settings', label: 'Settings', icon: Settings },
];

interface SidebarProps {
    /** The editor column the sidebar stands beside. */
    children: ReactNode;
    explorerContent: ReactNode;
    controlContent: ReactNode;
    performContent: ReactNode;
    sessionContent: ReactNode;
    /** Number of peers currently in an active multiplayer session (0 when disconnected). */
    sessionPeerCount?: number;
    /** Number of pending join requests awaiting host approval. */
    sessionPendingCount?: number;
    /** The docs show as a tab here while their location is the sidebar. */
    docs: DocsState;
    /** The app's editable copy of the config file. */
    config: AppConfig;
    onConfigChange: (partial: Partial<AppConfig>) => void;
    /** False until the config file has been read. */
    configLoaded: boolean;
}

/**
 * The editor column beside a resizable sidebar panel, with the activity bar
 * on the window's outer edge.
 */
export function Sidebar({
    children,
    explorerContent,
    controlContent,
    performContent,
    sessionContent,
    sessionPeerCount = 0,
    sessionPendingCount = 0,
    docs,
    config,
    onConfigChange,
    configLoaded,
}: SidebarProps) {
    const [selectedTab, setSelectedTab] = useState<SidebarTab>('explorer');
    const [open, setOpen] = useSidebarOpen();
    const docsHere = docs.location === 'sidebar';
    const [seenReveals, setSeenReveals] = useState(docs.reveals);
    if (docs.reveals !== seenReveals) {
        setSeenReveals(docs.reveals);
        setSelectedTab('docs');
        setOpen(true);
    }
    const tabs = docsHere ? TABS : TABS.filter(({ id }) => id !== 'docs');
    const activeTab =
        selectedTab === 'docs' && !docsHere ? 'explorer' : selectedTab;
    const activeLabel = TABS.find(({ id }) => id === activeTab)?.label;
    const side = useSidebarSide(config.sidebarSide, configLoaded);
    const panelRef = usePanelRef();
    const width = useStoredPanelSize(
        WIDTH_STORAGE_KEY,
        SIDEBAR_DEFAULT_WIDTH,
        panelRef,
    );
    const restoreWidth = width.restore;

    // A closed panel stays mounted at zero width, so the panels inside keep
    // their state. Moving it to the other side lays the group out afresh, so
    // the width is applied again.
    useLayoutEffect(() => {
        if (open) restoreWidth();
        else panelRef.current?.collapse();
    }, [open, side, panelRef, restoreWidth]);

    useEffect(() => {
        registerCommand(
            OPEN_SETTINGS_COMMAND,
            () => {
                setSelectedTab('settings');
                setOpen(true);
            },
            { label: 'Open Settings', category: 'Preferences' },
        );
        return () => {
            unregisterCommand(OPEN_SETTINGS_COMMAND);
        };
    }, [setOpen]);

    const shownTab = open ? activeTab : null;

    // Clicking the shown panel's button closes the sidebar, as in VS Code.
    const onActivityClick = (id: SidebarTab) => {
        setOpen(!open || id !== activeTab);
        setSelectedTab(id);
    };

    const sidebarPanel = (
        <Panel
            style={{ overflow: 'hidden' }}
            key="sidebar"
            id="sidebar"
            className="app-sidebar-panel-frame"
            panelRef={panelRef}
            defaultSize={width.defaultSize}
            minSize={SIDEBAR_MIN_WIDTH}
            // An open panel stops at its smallest size.
            collapsible={!open}
            groupResizeBehavior="preserve-pixel-size"
        >
            <section
                id="app-sidebar-panel"
                className="app-sidebar-panel"
                aria-labelledby="app-sidebar-title"
                hidden={!open}
            >
                <h2 id="app-sidebar-title" className="app-sidebar-title">
                    {activeLabel}
                </h2>
                <div className="app-sidebar-content">
                    {activeTab !== 'docs' &&
                        activeTab !== 'settings' &&
                        activeTab !== 'session' &&
                        {
                            control: controlContent,
                            explorer: explorerContent,
                            perform: performContent,
                        }[activeTab]}
                    {/* Stays mounted so pending connection state and form inputs survive tab switches. */}
                    <div
                        className="app-sidebar-pane"
                        hidden={shownTab !== 'session'}
                    >
                        {sessionContent}
                    </div>
                    {/* Stays mounted so its page, search and expanded types survive tab switches. */}
                    {docsHere && (
                        <DocsPanel
                            target={docs.target}
                            hidden={shownTab !== 'docs'}
                        />
                    )}
                    <SettingsPanel
                        hidden={shownTab !== 'settings'}
                        config={config}
                        onConfigChange={onConfigChange}
                    />
                </div>
            </section>
        </Panel>
    );
    const sash = open && (
        <Sash
            key="sash"
            label="Resize sidebar"
            into={side === 'right' ? 'next' : 'previous'}
            onReset={width.reset}
        />
    );
    const workspace = (
        <Panel
            style={{ overflow: 'hidden' }}
            key="workspace"
            id="workspace"
            minSize={WORKSPACE_MIN_WIDTH}
        >
            {children}
        </Panel>
    );

    return (
        <div className={`app-sidebar ${side}`}>
            <Group
                className="app-sidebar-group"
                orientation="horizontal"
                onLayoutChanged={width.onLayoutChanged}
                resizeTargetMinimumSize={SASH_TARGET_SIZE}
                disabled={!open}
            >
                {side === 'left'
                    ? [sidebarPanel, sash, workspace]
                    : [workspace, sash, sidebarPanel]}
            </Group>
            <nav className="app-activity-bar" aria-label="Sidebar panels">
                {tabs.map(({ id, label, icon: Icon }) => {
                    const shown = shownTab === id;
                    const showBadge =
                        id === 'session' &&
                        (sessionPeerCount > 0 || sessionPendingCount > 0);
                    const hasPending =
                        id === 'session' && sessionPendingCount > 0;
                    const tooltip = hasPending
                        ? `${label} (${sessionPeerCount} connected, ${sessionPendingCount} waiting to join)`
                        : showBadge
                          ? `${label} (${sessionPeerCount} connected)`
                          : label;
                    return (
                        <button
                            key={id}
                            aria-pressed={shown}
                            aria-controls="app-sidebar-panel"
                            aria-label={tooltip}
                            title={tooltip}
                            className={`app-activity-bar-item ${id} ${shown ? 'active' : ''}`}
                            onClick={() => onActivityClick(id)}
                        >
                            <Icon size={22} strokeWidth={1.5} aria-hidden />
                            {showBadge && (
                                <span
                                    className={`app-activity-bar-badge${hasPending ? ' pending' : ''}`}
                                    aria-hidden="true"
                                >
                                    {hasPending
                                        ? `+${sessionPendingCount}`
                                        : sessionPeerCount > 99
                                          ? '99+'
                                          : sessionPeerCount}
                                </span>
                            )}
                        </button>
                    );
                })}
            </nav>
        </div>
    );
}
