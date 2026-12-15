import { useEffect, useState } from 'react';
import { useEditableConfig } from '../hooks/useEditableConfig';
import { useTheme } from '../themes/ThemeContext';
import { performanceOutput } from '../video/PerformanceOutput';
import { BUNDLED_FONTS } from '../../shared/fonts';
import { useInstalledSystemFonts } from './fonts';
import { PerformanceSettings } from './PerformanceSettings';
import './Settings.css';
import './PerformancePanel.css';

/**
 * The performance window's settings in the sidebar, beside the editor, so they
 * can be changed while watching the preview of that window.
 */
export function PerformancePanel() {
    const [config, change] = useEditableConfig(true);
    const { themes } = useTheme();
    const systemFonts = useInstalledSystemFonts();
    const [open, setOpen] = useState(performanceOutput.isOpen);
    const [locked, setLocked] = useState(performanceOutput.isLocked);

    useEffect(
        () =>
            performanceOutput.subscribe(() => {
                setOpen(performanceOutput.isOpen);
                setLocked(performanceOutput.isLocked);
            }),
        [],
    );

    return (
        <div className="performance-panel">
            <button
                className="performance-panel-toggle"
                disabled={locked && open}
                title={
                    locked && open
                        ? 'Stop video recording before closing the Performance window'
                        : undefined
                }
                onClick={() => performanceOutput.toggle()}
            >
                {locked && open
                    ? 'Performance Window Locked (Recording)'
                    : open
                      ? 'Close Performance Window'
                      : 'Open Performance Window'}
            </button>
            <PerformanceSettings
                config={config}
                themes={themes}
                sizeLocked={locked}
                fontGroups={[
                    { fonts: BUNDLED_FONTS, label: 'Bundled' },
                    { fonts: systemFonts, label: 'System' },
                ]}
                onConfigChange={change}
            />
        </div>
    );
}
