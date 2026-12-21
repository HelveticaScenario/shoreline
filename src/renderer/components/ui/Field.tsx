import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { Select as BaseSelect } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import {
    type FocusEventHandler,
    type InputHTMLAttributes,
    type PointerEventHandler,
    type ReactNode,
    useState,
} from 'react';
import { useClosePanel } from '../../keybindings/surfaceCommands';

export function TextInput({
    className,
    ...rest
}: InputHTMLAttributes<HTMLInputElement>) {
    return (
        <input
            className={['ui-input', className ?? ''].filter(Boolean).join(' ')}
            {...rest}
        />
    );
}

interface SelectOption {
    value: string;
    label: string;
    disabled?: boolean;
}

interface SelectOptionGroup {
    label: string;
    options: readonly SelectOption[];
}

export type SelectItemSpec = SelectOption | SelectOptionGroup;

function isOptionGroup(item: SelectItemSpec): item is SelectOptionGroup {
    return 'options' in item;
}

// Base UI treats `""` as an unselected value for placeholder/filled state.
// Map empty-string options to a private sentinel so options like "System
// Default" (`value=""`) resolve and display their label normally.
const EMPTY_VALUE_SENTINEL = '\u0000__empty__';

function toBaseValue(value: string): string {
    return value === '' ? EMPTY_VALUE_SENTINEL : value;
}

function fromBaseValue(value: string): string {
    return value === EMPTY_VALUE_SENTINEL ? '' : value;
}

export interface SelectProps {
    value: string;
    options: readonly SelectItemSpec[];
    onChange: (value: string) => void;
    disabled?: boolean;
    compact?: boolean;
    className?: string;
    placeholder?: string;
    /** Tooltip, and the name read out unless a label is given. */
    title?: string;
    onPointerEnter?: PointerEventHandler<HTMLButtonElement>;
    onFocus?: FocusEventHandler<HTMLButtonElement>;
    'aria-label'?: string;
    'aria-labelledby'?: string;
}

export function Select({
    value,
    options,
    onChange,
    disabled = false,
    compact = false,
    className,
    placeholder,
    title,
    onPointerEnter,
    onFocus,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
}: SelectProps) {
    const [open, setOpen] = useState(false);
    // Register on the panel stack so `shoreline.closePanel` (Escape) closes
    // only this popup rather than an enclosing Dialog.
    useClosePanel(open, () => setOpen(false));

    const flatItems = options.flatMap((entry) =>
        isOptionGroup(entry)
            ? entry.options.map((opt) => ({
                  label: opt.label,
                  value: toBaseValue(opt.value),
              }))
            : [{ label: entry.label, value: toBaseValue(entry.value) }],
    );

    const triggerClasses = [
        'ui-select',
        compact ? 'ui-select--sm' : '',
        className ?? '',
    ]
        .filter(Boolean)
        .join(' ');

    return (
        <BaseSelect.Root
            value={toBaseValue(value)}
            items={flatItems}
            disabled={disabled}
            open={open}
            onOpenChange={setOpen}
            onValueChange={(next) => {
                if (typeof next === 'string') {
                    onChange(fromBaseValue(next));
                }
            }}
        >
            <BaseSelect.Trigger
                className={triggerClasses}
                onPointerEnter={onPointerEnter}
                onFocus={onFocus}
                title={title}
                aria-label={ariaLabel ?? (ariaLabelledBy ? undefined : title)}
                aria-labelledby={ariaLabelledBy}
            >
                <BaseSelect.Value
                    className="ui-select-value"
                    placeholder={placeholder}
                />
                <BaseSelect.Icon className="ui-select-icon">
                    <ChevronDown size={13} aria-hidden="true" />
                </BaseSelect.Icon>
            </BaseSelect.Trigger>
            <BaseSelect.Portal>
                <BaseSelect.Positioner
                    className="ui-select-positioner"
                    alignItemWithTrigger={false}
                    sideOffset={4}
                >
                    <BaseSelect.Popup className="ui-select-popup">
                        <BaseSelect.List className="ui-select-list">
                            {options.map((entry) =>
                                isOptionGroup(entry) ? (
                                    <BaseSelect.Group key={entry.label}>
                                        <BaseSelect.GroupLabel className="ui-select-group-label">
                                            {entry.label}
                                        </BaseSelect.GroupLabel>
                                        {entry.options.map((opt) => {
                                            const itemValue = toBaseValue(
                                                opt.value,
                                            );
                                            return (
                                                <BaseSelect.Item
                                                    key={itemValue}
                                                    value={itemValue}
                                                    disabled={opt.disabled}
                                                    className="ui-select-item"
                                                >
                                                    <BaseSelect.ItemText className="ui-select-item-text">
                                                        {opt.label}
                                                    </BaseSelect.ItemText>
                                                    <BaseSelect.ItemIndicator className="ui-select-item-indicator">
                                                        <Check
                                                            size={12}
                                                            aria-hidden="true"
                                                        />
                                                    </BaseSelect.ItemIndicator>
                                                </BaseSelect.Item>
                                            );
                                        })}
                                    </BaseSelect.Group>
                                ) : (
                                    (() => {
                                        const itemValue = toBaseValue(
                                            entry.value,
                                        );
                                        return (
                                            <BaseSelect.Item
                                                key={itemValue}
                                                value={itemValue}
                                                disabled={entry.disabled}
                                                className="ui-select-item"
                                            >
                                                <BaseSelect.ItemText className="ui-select-item-text">
                                                    {entry.label}
                                                </BaseSelect.ItemText>
                                                <BaseSelect.ItemIndicator className="ui-select-item-indicator">
                                                    <Check
                                                        size={12}
                                                        aria-hidden="true"
                                                    />
                                                </BaseSelect.ItemIndicator>
                                            </BaseSelect.Item>
                                        );
                                    })()
                                ),
                            )}
                        </BaseSelect.List>
                    </BaseSelect.Popup>
                </BaseSelect.Positioner>
            </BaseSelect.Portal>
        </BaseSelect.Root>
    );
}

export interface CheckboxProps {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    label?: ReactNode;
    disabled?: boolean;
    wrapperClassName?: string;
    className?: string;
    'aria-label'?: string;
    'aria-labelledby'?: string;
}

export function Checkbox({
    checked,
    onCheckedChange,
    label,
    disabled = false,
    wrapperClassName,
    className,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
}: CheckboxProps) {
    const wrapperClasses = [
        'ui-checkbox',
        disabled ? 'ui-checkbox--disabled' : '',
        wrapperClassName ?? '',
    ]
        .filter(Boolean)
        .join(' ');
    const boxClasses = ['ui-checkbox-box', className ?? '']
        .filter(Boolean)
        .join(' ');

    return (
        <label className={wrapperClasses}>
            <BaseCheckbox.Root
                checked={checked}
                disabled={disabled}
                onCheckedChange={(next) => onCheckedChange(Boolean(next))}
                aria-label={ariaLabel}
                aria-labelledby={ariaLabelledBy}
                className={boxClasses}
            >
                <BaseCheckbox.Indicator className="ui-checkbox-indicator">
                    <Check size={11} strokeWidth={2.5} aria-hidden="true" />
                </BaseCheckbox.Indicator>
            </BaseCheckbox.Root>
            {label && <span>{label}</span>}
        </label>
    );
}
