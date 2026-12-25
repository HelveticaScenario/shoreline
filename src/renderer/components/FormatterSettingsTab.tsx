import type {
    AppConfig,
    PrettierConfig,
    QuoteStyle,
} from '../../shared/ipcTypes';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import { SelectSetting } from './SettingsControls';
import { Checkbox, TextInput } from './ui';

const TRAILING_COMMA_OPTIONS = ['all', 'es5', 'none'] as const;

const QUOTE_OPTIONS: { label: string; value: QuoteStyle }[] = [
    { label: "Single: 'text'", value: 'single' },
    { label: 'Double: "text"', value: 'double' },
    { label: 'Backtick: `text`', value: 'backtick' },
];

interface FormatterSettingsTabProps {
    config: AppConfig;
    onConfigChange: (partial: Partial<AppConfig>) => void;
}

export function FormatterSettingsTab({
    config,
    onConfigChange,
}: FormatterSettingsTabProps) {
    const prettier = config.prettier ?? {};

    const effective = resolvePrettierOptions(prettier);

    const updatePrettier = (patch: Partial<PrettierConfig>) => {
        onConfigChange({ prettier: { ...prettier, ...patch } });
    };

    return (
        <div className="settings-tab-content">
            <p className="settings-description">
                Configure Prettier formatting options for the patch editor.
                These are merged with built-in defaults.
            </p>

            <div className="settings-section">
                <h3>Print Width</h3>
                <div className="settings-row">
                    <TextInput
                        type="number"
                        className="settings-number-input"
                        min={20}
                        max={200}
                        value={effective.printWidth}
                        onChange={(e) =>
                            updatePrettier({
                                printWidth: Number(e.target.value),
                            })
                        }
                    />
                    <span className="settings-hint">characters per line</span>
                </div>
            </div>

            <div className="settings-section">
                <h3>Tab Width</h3>
                <div className="settings-row">
                    <TextInput
                        type="number"
                        className="settings-number-input"
                        min={1}
                        max={8}
                        value={effective.tabWidth}
                        onChange={(e) =>
                            updatePrettier({ tabWidth: Number(e.target.value) })
                        }
                    />
                    <span className="settings-hint">spaces per indent</span>
                </div>
            </div>

            <div className="settings-section">
                <h3>Semicolons</h3>
                <Checkbox
                    checked={effective.semi}
                    onCheckedChange={(semi) => updatePrettier({ semi })}
                    label="Add semicolons at the end of statements"
                />
            </div>

            <div className="settings-section">
                <h3>Wet Mix</h3>
                <Checkbox
                    checked={effective.wetOnSameLine}
                    onCheckedChange={(wetOnSameLine) =>
                        updatePrettier({ wetOnSameLine })
                    }
                    label={
                        <>
                            Keep <code>.wet()</code> on the line of the effect
                            it mixes
                        </>
                    }
                />
            </div>

            <SelectSetting
                label="Quotes"
                value={effective.quotes}
                onChange={(value) =>
                    updatePrettier({
                        quotes: value as QuoteStyle,
                        singleQuote: undefined,
                    })
                }
                options={QUOTE_OPTIONS}
                note={
                    <span className="settings-hint">
                        Backtick keeps quotes where JavaScript requires them,
                        such as import paths and object keys
                    </span>
                }
            />

            <SelectSetting
                label="Trailing Commas"
                value={effective.trailingComma}
                onChange={(value) =>
                    updatePrettier({
                        trailingComma: value as 'all' | 'es5' | 'none',
                    })
                }
                options={TRAILING_COMMA_OPTIONS.map((opt) => ({
                    label: opt,
                    value: opt,
                }))}
            />
        </div>
    );
}
