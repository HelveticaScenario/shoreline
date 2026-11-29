import React from 'react';

export interface PanelBadgesProps {
    /** Shown when the panel cannot write the code. */
    notice: string | null;
    /** False when the call site cannot be edited: changes are live-only. */
    editable: boolean;
}

/** The status badges over a panel's graph. */
export function PanelBadges({
    notice,
    editable,
}: PanelBadgesProps): React.ReactElement {
    return (
        <div className="inline-panel-badges">
            {notice && (
                <span className="inline-panel-badge inline-panel-badge-warn">
                    {notice}
                </span>
            )}
            {!editable && (
                <span
                    className="inline-panel-badge"
                    title="This call runs several times (a loop or helper), so the panel cannot write one set of values into the code"
                >
                    live only
                </span>
            )}
        </div>
    );
}
