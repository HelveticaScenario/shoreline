import { type ReactNode, useId } from 'react';
import { Checkbox, Select, type SelectItemSpec } from './ui';

/** A titled dropdown with accessible association to its heading. */
export function SelectSetting({
    label,
    value,
    disabled,
    onChange,
    onApproach,
    note,
    options,
}: {
    label: string;
    value: string | number;
    disabled?: boolean;
    onChange: (value: string) => void;
    /**
     * Runs as the pointer or focus reaches the dropdown, ahead of the click
     * or key that opens it.
     */
    onApproach?: () => void;
    /** Shown under the dropdown. */
    note?: ReactNode;
    options: readonly SelectItemSpec[];
}) {
    const headingId = useId();
    return (
        <div className="settings-section">
            <h3 id={headingId}>{label}</h3>
            <Select
                className="device-select"
                aria-labelledby={headingId}
                onPointerEnter={onApproach}
                onFocus={onApproach}
                value={String(value)}
                options={options}
                onChange={onChange}
                disabled={disabled}
            />
            {note}
        </div>
    );
}

export function RangeSetting({
    label,
    min,
    max,
    step,
    value,
    format,
    onChange,
}: {
    label: string;
    min: number;
    max: number;
    step: number;
    value: number;
    format: (value: number) => string;
    onChange: (value: number) => void;
}) {
    return (
        <div className="settings-section">
            <h3>{label}</h3>
            <div className="settings-row">
                <input
                    type="range"
                    className="settings-range"
                    min={min}
                    max={max}
                    step={step}
                    value={value}
                    onChange={(e) => onChange(Number(e.target.value))}
                />
                <span className="settings-range-value">{format(value)}</span>
            </div>
        </div>
    );
}

export function ToggleSetting({
    label,
    checked,
    onChange,
}: {
    label: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
}) {
    const headingId = useId();
    return (
        <div className="settings-section">
            <h3 id={headingId}>{label}</h3>
            <Checkbox
                aria-labelledby={headingId}
                checked={checked}
                onCheckedChange={onChange}
            />
        </div>
    );
}
