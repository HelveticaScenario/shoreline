import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup } from '@base-ui/react/toggle-group';
import type { ReactNode } from 'react';

export interface SegmentedOption<T extends string> {
    value: T;
    label: ReactNode;
    title?: string;
}

export interface SegmentedControlProps<T extends string> {
    options: readonly SegmentedOption<T>[];
    value: T;
    onChange: (value: T) => void;
    size?: 'sm' | 'md';
    fullWidth?: boolean;
    disabled?: boolean;
    ariaLabel: string;
    className?: string;
}

export function SegmentedControl<T extends string>({
    options,
    value,
    onChange,
    size = 'md',
    fullWidth = false,
    disabled = false,
    ariaLabel,
    className,
}: SegmentedControlProps<T>) {
    const classes = [
        'ui-seg',
        size === 'sm' ? 'ui-seg--sm' : '',
        fullWidth ? 'ui-seg--full' : '',
        className ?? '',
    ]
        .filter(Boolean)
        .join(' ');

    return (
        <ToggleGroup
            className={classes}
            aria-label={ariaLabel}
            disabled={disabled}
            value={[value]}
            onValueChange={(next) => {
                const picked = next[0];
                if (picked !== undefined && picked !== value) {
                    onChange(picked);
                }
            }}
        >
            {options.map((opt) => (
                <Toggle
                    key={opt.value}
                    value={opt.value}
                    className="ui-seg-btn"
                    title={opt.title}
                >
                    {opt.label}
                </Toggle>
            ))}
        </ToggleGroup>
    );
}

export interface TabOption<T extends string> {
    id: T;
    label: ReactNode;
}

export interface TabsProps<T extends string> {
    tabs: readonly TabOption<T>[];
    value: T;
    onChange: (value: T) => void;
    ariaLabel?: string;
    className?: string;
}

export function Tabs<T extends string>({
    tabs,
    value,
    onChange,
    ariaLabel,
    className,
}: TabsProps<T>) {
    return (
        <BaseTabs.Root
            value={value}
            onValueChange={(next) => {
                if (typeof next === 'string') {
                    onChange(next as T);
                }
            }}
        >
            <BaseTabs.List
                className={['ui-tabs', className ?? '']
                    .filter(Boolean)
                    .join(' ')}
                aria-label={ariaLabel}
            >
                {tabs.map((tab) => (
                    <BaseTabs.Tab
                        key={tab.id}
                        value={tab.id}
                        className="ui-tab"
                    >
                        {tab.label}
                    </BaseTabs.Tab>
                ))}
            </BaseTabs.List>
        </BaseTabs.Root>
    );
}
