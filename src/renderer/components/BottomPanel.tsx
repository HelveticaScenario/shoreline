import type { ReactNode } from 'react';
import { Group, Panel } from 'react-resizable-panels';
import {
    BOTTOM_PANEL_DEFAULT_HEIGHT,
    BOTTOM_PANEL_MIN_HEIGHT,
    type BottomPanelState,
} from '../hooks/useBottomPanel';
import { usePanelSize } from '../hooks/usePanelSize';
import { DocsPanel } from './DocsPanel';
import { Sash, SASH_GROUP_PROPS } from './Sash';
import './BottomPanel.css';

/** Room kept for the editor when the panel grows. */
const EDITOR_MIN_HEIGHT = 160;

interface BottomPanelProps {
    state: BottomPanelState;
    /** Mounted only while the mixer shows, so its meters stop drawing when hidden. */
    mixer: ReactNode;
    /** The editor the panel sits under. */
    children: ReactNode;
}

/** The editor with the panel under it, showing the mixer or the docs. */
export function BottomPanel({ state, mixer, children }: BottomPanelProps) {
    const { tab, docs, height, commitHeight } = state;
    const open = tab !== null;
    // A closed panel stays mounted, so the docs keep their state.
    const { groupRef, panelRef, onLayoutChanged } = usePanelSize({
        size: height,
        open,
        onSizeChange: commitHeight,
    });

    return (
        <Group
            className="app-workspace"
            orientation="vertical"
            {...SASH_GROUP_PROPS}
            elementRef={groupRef}
            onLayoutChanged={onLayoutChanged}
            // The edge of a closed panel is no divider.
            disabled={!open}
        >
            <Panel
                style={{ overflow: 'hidden' }}
                id="editor"
                className="app-workspace-editor"
                minSize={EDITOR_MIN_HEIGHT}
            >
                {children}
            </Panel>
            {open && (
                <Sash
                    label="Resize bottom panel"
                    into="next"
                    onReset={() => commitHeight(BOTTOM_PANEL_DEFAULT_HEIGHT)}
                />
            )}
            <Panel
                style={{ overflow: 'visible' }}
                id="bottom-panel"
                className="app-bottom-panel-frame"
                panelRef={panelRef}
                minSize={BOTTOM_PANEL_MIN_HEIGHT}
                // An open panel stops at its smallest size.
                collapsible={!open}
                groupResizeBehavior="preserve-pixel-size"
            >
                <section
                    id="app-bottom-panel"
                    className="app-bottom-panel"
                    aria-label={tab === 'docs' ? 'Docs' : 'Mixer'}
                    hidden={!open}
                >
                    {tab === 'mixer' && mixer}
                    {/* Stays mounted so its page, search and expanded types survive tab switches. */}
                    {docs.location === 'bottom' && (
                        <DocsPanel
                            target={docs.target}
                            hidden={tab !== 'docs'}
                        />
                    )}
                </section>
            </Panel>
        </Group>
    );
}
