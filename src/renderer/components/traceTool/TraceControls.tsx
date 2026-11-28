import type { ReactNode } from 'react';
import type { TraceSettings } from './traceSettings';

interface Props {
    settings: TraceSettings;
    onChange: (change: Partial<TraceSettings>) => void;
    /** Controls shown above the tracing controls, such as a video's. */
    before?: ReactNode;
}

export function Group({
    title,
    children,
}: {
    title: string;
    children: ReactNode;
}) {
    return (
        <fieldset className="trace-group">
            <legend>{title}</legend>
            {children}
        </fieldset>
    );
}

export function Slider({
    label,
    value,
    min,
    max,
    step = 1,
    format = String,
    onChange,
}: {
    label: string;
    value: number;
    min: number;
    max: number;
    step?: number;
    format?: (value: number) => string;
    onChange: (value: number) => void;
}) {
    return (
        <label className="trace-field">
            <span className="trace-label">{label}</span>
            <input
                type="range"
                min={min}
                max={max}
                step={step}
                value={value}
                aria-label={label}
                onChange={(e) => onChange(Number(e.target.value))}
            />
            <span className="trace-value">{format(value)}</span>
        </label>
    );
}

export function Choice<T extends string | number>({
    label,
    value,
    options,
    onChange,
}: {
    label: string;
    value: T;
    options: readonly { value: T; label: string }[];
    onChange: (value: T) => void;
}) {
    return (
        <label className="trace-field">
            <span className="trace-label">{label}</span>
            <select
                value={String(value)}
                aria-label={label}
                onChange={(e) => {
                    const picked = options.find(
                        (o) => String(o.value) === e.target.value,
                    );
                    if (picked) onChange(picked.value);
                }}
            >
                {options.map((o) => (
                    <option key={String(o.value)} value={String(o.value)}>
                        {o.label}
                    </option>
                ))}
            </select>
        </label>
    );
}

function Toggle({
    label,
    value,
    onChange,
}: {
    label: string;
    value: boolean;
    onChange: (value: boolean) => void;
}) {
    return (
        <label className="trace-field trace-toggle">
            <input
                type="checkbox"
                checked={value}
                onChange={(e) => onChange(e.target.checked)}
            />
            <span className="trace-label">{label}</span>
        </label>
    );
}

const off = (value: number) => (value === 0 ? 'off' : String(value));
const all = (value: number) => (value === 0 ? 'all' : String(value));

export function TraceControls({ settings: s, onChange, before }: Props) {
    return (
        <div className="trace-controls">
            {before}
            <Group title="Picture">
                <Slider
                    label="Resolution"
                    value={s.resolution}
                    min={256}
                    max={2048}
                    step={128}
                    format={(v) => `${v} px`}
                    onChange={(resolution) => onChange({ resolution })}
                />
                <Toggle
                    label="Invert"
                    value={s.invert}
                    onChange={(invert) => onChange({ invert })}
                />
            </Group>

            <Group title="Shapes">
                <Choice
                    label="Trace"
                    value={s.regions}
                    options={[
                        { label: 'Dark lines', value: 'lines' },
                        { label: 'Regions', value: 'regions' },
                        { label: 'Colours (slow)', value: 'colours' },
                    ]}
                    onChange={(regions) => onChange({ regions })}
                />
                {s.regions === 'lines' && (
                    <>
                        <Toggle
                            label="Adaptive threshold"
                            value={s.adaptive}
                            onChange={(adaptive) => onChange({ adaptive })}
                        />
                        {s.adaptive ? (
                            <Slider
                                label="Sensitivity"
                                value={s.adaptiveSensitivity}
                                min={1}
                                max={50}
                                format={(v) => `${v}%`}
                                onChange={(adaptiveSensitivity) =>
                                    onChange({ adaptiveSensitivity })
                                }
                            />
                        ) : (
                            <Slider
                                label="Threshold"
                                value={s.threshold}
                                min={1}
                                max={254}
                                onChange={(threshold) =>
                                    onChange({ threshold })
                                }
                            />
                        )}
                    </>
                )}
                {s.regions === 'regions' && (
                    <Slider
                        label="Detail"
                        value={s.detail}
                        min={0}
                        max={255}
                        onChange={(detail) => onChange({ detail })}
                    />
                )}
                {s.regions === 'colours' && (
                    <>
                        <Slider
                            label="Colour precision"
                            value={s.colourPrecision}
                            min={1}
                            max={8}
                            onChange={(colourPrecision) =>
                                onChange({ colourPrecision })
                            }
                        />
                        <Slider
                            label="Layer difference"
                            value={s.layerDifference}
                            min={1}
                            max={128}
                            onChange={(layerDifference) =>
                                onChange({ layerDifference })
                            }
                        />
                    </>
                )}
                <Slider
                    label="Speckle"
                    value={s.speckle}
                    min={0}
                    max={64}
                    format={(v) => `${v} px`}
                    onChange={(speckle) => onChange({ speckle })}
                />
            </Group>

            <Group title="Strokes">
                <Slider
                    label="Shortest"
                    value={s.minStrokeLength}
                    min={0}
                    max={500}
                    step={5}
                    format={(v) => `${v} px`}
                    onChange={(minStrokeLength) =>
                        onChange({ minStrokeLength })
                    }
                />
                <Slider
                    label="Most"
                    value={s.maxStrokes}
                    min={0}
                    max={200}
                    format={all}
                    onChange={(maxStrokes) => onChange({ maxStrokes })}
                />
            </Group>

            <Group title="Curves">
                <Choice
                    label="Fit"
                    value={s.curves}
                    options={[
                        { label: 'Smooth curves', value: 'spline' },
                        { label: 'Straight edges', value: 'polygon' },
                        { label: 'Pixels', value: 'pixel' },
                    ]}
                    onChange={(curves) => onChange({ curves })}
                />
                {s.curves === 'spline' && (
                    <>
                        <Slider
                            label="Corners"
                            value={s.cornerThreshold}
                            min={0}
                            max={180}
                            format={(v) => `${v}°`}
                            onChange={(cornerThreshold) =>
                                onChange({ cornerThreshold })
                            }
                        />
                        <Slider
                            label="Segment length"
                            value={s.lengthThreshold}
                            min={3.5}
                            max={10}
                            step={0.5}
                            format={(v) => `${v} px`}
                            onChange={(lengthThreshold) =>
                                onChange({ lengthThreshold })
                            }
                        />
                        <Slider
                            label="Splice"
                            value={s.spliceThreshold}
                            min={0}
                            max={180}
                            format={(v) => `${v}°`}
                            onChange={(spliceThreshold) =>
                                onChange({ spliceThreshold })
                            }
                        />
                        <Slider
                            label="Simplify"
                            value={s.simplify}
                            min={0}
                            max={10}
                            step={0.5}
                            format={off}
                            onChange={(simplify) => onChange({ simplify })}
                        />
                    </>
                )}
            </Group>
        </div>
    );
}
