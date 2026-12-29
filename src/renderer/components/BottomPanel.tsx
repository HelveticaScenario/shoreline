import type { ReactNode } from 'react';
import {
    BOTTOM_PANEL_MIN_HEIGHT,
    BOTTOM_TAB_LABELS,
    type BottomPanelState,
    bottomPanelMaxHeight,
    bottomPanelStyle,
    useDraftHeight,
} from '../hooks/useBottomPanel';
import { DocsPanel } from './DocsPanel';
import { Sash } from './Sash';
import './BottomPanel.css';

interface BottomPanelProps {
    state: BottomPanelState;
    /** Mounted only while the audio mixer shows, so its meters stop drawing when hidden. */
    mixer: ReactNode;
    /** Mounted only while the video mixer shows. */
    videoMixer: ReactNode;
}

/** The panel under the editor, showing a mixer or the docs. */
export function BottomPanel({ state, mixer, videoMixer }: BottomPanelProps) {
    const { tab, docs } = state;
    const [height, setHeight] = useDraftHeight(
        state.height,
        state.commitHeight,
    );
    return (
        <section
            id="app-bottom-panel"
            className="app-bottom-panel"
            aria-label={tab === null ? undefined : BOTTOM_TAB_LABELS[tab]}
            hidden={tab === null}
            style={bottomPanelStyle(height)}
        >
            <Sash
                panelId="app-bottom-panel"
                axis="y"
                grow={-1}
                min={BOTTOM_PANEL_MIN_HEIGHT}
                max={bottomPanelMaxHeight}
                label="Resize bottom panel"
                className="app-bottom-panel-sash"
                onSizeChange={setHeight}
            />
            {tab === 'mixer' && mixer}
            {tab === 'videoMixer' && videoMixer}
            {/* Stays mounted so its page, search and expanded types survive tab switches. */}
            {docs.location === 'bottom' && (
                <DocsPanel target={docs.target} hidden={tab !== 'docs'} />
            )}
        </section>
    );
}
