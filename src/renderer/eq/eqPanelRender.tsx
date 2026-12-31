/** Renders a panel's current state into its view zone. */
import React from 'react';

import { EqPanel } from './EqPanel';
import { type PanelRuntime, shownSections } from './eqPanelRuntime';

export function renderEqPanel(
    panel: PanelRuntime,
    opts: { editable: boolean; sampleRate: number },
): void {
    if (!panel.zone) {
        return;
    }
    const { ghosts, laneLists, sections } = shownSections(panel);
    panel.zone.root.render(
        <EqPanel
            adaptiveQ={panel.params.adaptiveQ === true}
            lane={panel.lane}
            laneLists={laneLists}
            editable={opts.editable}
            ghosts={ghosts}
            notice={panel.notice}
            sampleRate={opts.sampleRate}
            sections={sections}
            selected={panel.selected}
            spectrum={panel.spectrum}
            {...panel.callbacks}
        />,
    );
}
