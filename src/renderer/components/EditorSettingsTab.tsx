import type { AppConfig, MonospaceFont } from '../../shared/ipcTypes';
import type { SidebarSide } from './sidebarLayout';
import {
    CURSOR_STYLES,
    DEFAULT_CURSOR_STYLE,
    type CursorStyle,
} from '../../shared/cursorStyle';
import { BUNDLED_FONTS } from '../../shared/fonts';
import { useInstalledSystemFonts } from './fonts';
import { RangeSetting, SelectSetting, ToggleSetting } from './SettingsControls';

interface EditorSettingsTabProps {
    config: AppConfig;
    onConfigChange: (partial: Partial<AppConfig>) => void;
}

export function EditorSettingsTab({
    config,
    onConfigChange,
}: EditorSettingsTabProps) {
    const availableSystemFonts = useInstalledSystemFonts();

    return (
        <div className="settings-tab-content">
            <SelectSetting
                label="Font"
                value={config.font || 'Fira Code'}
                onChange={(value) =>
                    onConfigChange({
                        font: value as MonospaceFont,
                    })
                }
                options={[
                    {
                        label: 'Bundled',
                        options: BUNDLED_FONTS.map((f) => ({
                            label: f,
                            value: f,
                        })),
                    },
                    ...(availableSystemFonts.length > 0
                        ? [
                              {
                                  label: 'System',
                                  options: availableSystemFonts.map((f) => ({
                                      label: f,
                                      value: f,
                                  })),
                              },
                          ]
                        : []),
                ]}
            />

            <RangeSetting
                label="Font Size"
                min={8}
                max={72}
                step={1}
                value={config.fontSize ?? 17}
                format={(value) => `${value}px`}
                onChange={(fontSize) => onConfigChange({ fontSize })}
            />

            <ToggleSetting
                label="Font Ligatures"
                checked={config.fontLigatures ?? false}
                onChange={(fontLigatures) => onConfigChange({ fontLigatures })}
            />

            <SelectSetting
                label="Cursor Style"
                value={config.cursorStyle ?? DEFAULT_CURSOR_STYLE}
                onChange={(value) =>
                    onConfigChange({
                        cursorStyle: value as CursorStyle,
                    })
                }
                options={CURSOR_STYLES.map((s) => ({ label: s, value: s }))}
            />

            <ToggleSetting
                label="Show Playing Code Beside Edits"
                checked={config.showPlayingCode ?? true}
                onChange={(showPlayingCode) =>
                    onConfigChange({ showPlayingCode })
                }
            />

            <RangeSetting
                label="Code Backing Over Video"
                min={0}
                max={1}
                step={0.01}
                value={config.codeBackdropOpacity ?? 0.6}
                format={(value) => value.toFixed(2)}
                onChange={(codeBackdropOpacity) =>
                    onConfigChange({ codeBackdropOpacity })
                }
            />

            <SelectSetting
                label="Sidebar Side"
                value={config.sidebarSide ?? 'right'}
                onChange={(value) =>
                    onConfigChange({
                        sidebarSide: value as SidebarSide,
                    })
                }
                options={[
                    { label: 'left', value: 'left' },
                    { label: 'right', value: 'right' },
                ]}
            />

            <SelectSetting
                label="Docs Location"
                value={config.docsLocation ?? 'bottom'}
                onChange={(value) =>
                    onConfigChange({
                        docsLocation: value as 'bottom' | 'sidebar',
                    })
                }
                options={[
                    { label: 'bottom', value: 'bottom' },
                    { label: 'sidebar', value: 'sidebar' },
                ]}
            />
        </div>
    );
}
