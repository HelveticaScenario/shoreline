import type { AppConfig, MonospaceFont } from '../../shared/ipcTypes';
import {
    DEFAULT_PERFORMANCE_VIEW,
    scrollEaseMs,
} from '../performance/settings';
import { RangeSetting, SelectSetting, ToggleSetting } from './SettingsControls';

interface PerformanceSettingsProps {
    config: AppConfig;
    /** The font options, grouped as the editor's font menu groups them. */
    fontGroups: { label: string; fonts: readonly string[] }[];
    onConfigChange: (partial: Partial<AppConfig>) => void;
}

/**
 * The performance window's settings: its shape and resolution, and how the
 * code looks there, apart from the editor's own look.
 */
export function PerformanceSettings({
    config,
    fontGroups,
    onConfigChange,
}: PerformanceSettingsProps) {
    const d = DEFAULT_PERFORMANCE_VIEW;
    const fixed = (digits: number) => (value: number) => value.toFixed(digits);
    return (
        <>
            <SelectSetting
                label="Window Shape"
                value={config.performanceAspect ?? 'free'}
                onChange={(value) =>
                    onConfigChange({
                        performanceAspect: value as NonNullable<
                            AppConfig['performanceAspect']
                        >,
                    })
                }
                options={[
                    { label: 'Free', value: 'free' },
                    { label: '16:9', value: '16:9' },
                    { label: '4:3', value: '4:3' },
                    { label: '1:1', value: '1:1' },
                    { label: '9:16', value: '9:16' },
                ]}
            />

            <SelectSetting
                label="Window Resolution"
                value={String(config.performanceScale ?? 1)}
                onChange={(value) =>
                    onConfigChange({
                        performanceScale: Number(value),
                    })
                }
                options={[
                    { label: '100%', value: '1' },
                    { label: '75%', value: '0.75' },
                    { label: '50%', value: '0.5' },
                    { label: '25%', value: '0.25' },
                ]}
            />

            <ToggleSetting
                label="Show Code"
                checked={config.performanceCodeVisible ?? d.codeVisible}
                onChange={(performanceCodeVisible) =>
                    onConfigChange({ performanceCodeVisible })
                }
            />
            <RangeSetting
                label="Code Opacity"
                min={0}
                max={1}
                step={0.01}
                value={config.performanceCodeOpacity ?? d.codeOpacity}
                format={fixed(2)}
                onChange={(performanceCodeOpacity) =>
                    onConfigChange({ performanceCodeOpacity })
                }
            />
            <RangeSetting
                label="Code Backing"
                min={0}
                max={1}
                step={0.01}
                value={config.performanceCodeBacking ?? d.backing}
                format={fixed(2)}
                onChange={(performanceCodeBacking) =>
                    onConfigChange({ performanceCodeBacking })
                }
            />

            <SelectSetting
                label="Code Font"
                value={config.performanceFont ?? d.font}
                onChange={(value) =>
                    onConfigChange({
                        performanceFont: value as MonospaceFont,
                    })
                }
                options={fontGroups
                    .filter(({ fonts }) => fonts.length > 0)
                    .map(({ label, fonts }) => ({
                        label,
                        options: fonts.map((f) => ({ label: f, value: f })),
                    }))}
            />

            <RangeSetting
                label="Code Font Size"
                min={8}
                max={160}
                step={1}
                value={config.performanceFontSize ?? d.fontSize}
                format={(value) => `${value}px`}
                onChange={(performanceFontSize) =>
                    onConfigChange({ performanceFontSize })
                }
            />
            <RangeSetting
                label="Code Line Height"
                min={1}
                max={3}
                step={0.05}
                value={config.performanceLineHeight ?? d.lineHeight}
                format={fixed(2)}
                onChange={(performanceLineHeight) =>
                    onConfigChange({ performanceLineHeight })
                }
            />
            <ToggleSetting
                label="Code Ligatures"
                checked={config.performanceFontLigatures ?? d.ligatures}
                onChange={(performanceFontLigatures) =>
                    onConfigChange({ performanceFontLigatures })
                }
            />
            <ToggleSetting
                label="Code Line Numbers"
                checked={config.performanceLineNumbers ?? d.lineNumbers}
                onChange={(performanceLineNumbers) =>
                    onConfigChange({ performanceLineNumbers })
                }
            />
            <RangeSetting
                label="Scroll Speed"
                min={0}
                max={1}
                step={0.01}
                value={config.performanceScrollSpeed ?? d.scrollSpeed}
                format={(value) =>
                    value >= 1
                        ? 'Instant'
                        : `${Math.round(scrollEaseMs(value))} ms`
                }
                onChange={(performanceScrollSpeed) =>
                    onConfigChange({ performanceScrollSpeed })
                }
            />
        </>
    );
}
