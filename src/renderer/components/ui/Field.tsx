import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { Select as BaseSelect } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import {
    type FocusEventHandler,
    type InputHTMLAttributes,
    type MouseEventHandler,
    type PointerEventHandler,
    type ReactNode,
    useRef,
    useState,
} from 'react';
import {
    focusInEditor,
    useClosePanel,
} from '../../keybindings/surfaceCommands';
import { classNames } from './classNames';

export function TextInput({
    className,
    ...rest
}: InputHTMLAttributes<HTMLInputElement>) {
    return <input className={classNames('ui-input', className)} {...rest} />;
}

interface SelectOption {
    value: string;
    label: string;
}

interface SelectOptionGroup {
    label: string;
    options: readonly SelectOption[];
}

export type SelectItemSpec = SelectOption | SelectOptionGroup;

function isOptionGroup(item: SelectItemSpec): item is SelectOptionGroup {
    return 'options' in item;
}

// Base UI treats `""` as an unselected value.
// Map empty-string options to a private sentinel so options like "System
// Default" (`value=""`) resolve and display their label normally.
const EMPTY_VALUE_SENTINEL = '\u0000__empty__';

function toBaseValue(value: string): string {
    return value === '' ? EMPTY_VALUE_SENTINEL : value;
}

function fromBaseValue(value: string): string {
    return value === EMPTY_VALUE_SENTINEL ? '' : value;
}

function SelectItem({ option }: { option: SelectOption }) {
    return (
        <BaseSelect.Item
            value={toBaseValue(option.value)}
            className="ui-select-item"
            // macOS turns a Ctrl-click into a context menu and sends no click.
            onContextMenu={(e) => {
                if (e.ctrlKey) {
                    e.preventDefault();
                    e.currentTarget.dispatchEvent(
                        new MouseEvent('click', {
                            bubbles: true,
                            ctrlKey: true,
                        }),
                    );
                }
            }}
        >
            <BaseSelect.ItemText className="ui-select-item-text">
                {option.label}
            </BaseSelect.ItemText>
            <BaseSelect.ItemIndicator className="ui-select-item-indicator">
                <Check size={12} aria-hidden="true" />
            </BaseSelect.ItemIndicator>
        </BaseSelect.Item>
    );
}

/** The keys held during a pick. */
interface ModifierKeys {
    ctrlKey: boolean;
    metaKey: boolean;
}

export interface SelectProps {
    value: string;
    options: readonly SelectItemSpec[];
    /** Hears each pick of another option, and whether Ctrl or Cmd was held. */
    onChange: (value: string, keys: ModifierKeys) => void;
    /** `onChange` hears a pick of the option already selected as well. */
    reportsReselect?: boolean;
    disabled?: boolean;
    size?: 'xs' | 'sm' | 'md';
    /**
     * Opened with the pointer, the menu gives the focus back to the code editor
     * when that had it, so a dropdown beside the code never takes the typing.
     */
    returnFocusAfterPress?: boolean;
    className?: string;
    /** Tooltip, and the name read out unless a label is given. */
    title?: string;
    onPointerEnter?: PointerEventHandler<HTMLButtonElement>;
    onFocus?: FocusEventHandler<HTMLButtonElement>;
    /** A right-click on the closed menu. */
    onContextMenu?: MouseEventHandler<HTMLButtonElement>;
    'aria-label'?: string;
    'aria-labelledby'?: string;
}

export function Select({
    value,
    options,
    onChange,
    reportsReselect = false,
    disabled = false,
    size = 'md',
    returnFocusAfterPress = false,
    className,
    title,
    onPointerEnter,
    onFocus,
    onContextMenu,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
}: SelectProps) {
    const [open, setOpen] = useState(false);
    // Register on the panel stack so `shoreline.closePanel` (Escape) closes
    // only this popup rather than an enclosing Dialog.
    useClosePanel(open, () => setOpen(false));
    /** What the press that opened the menu took the focus from in the editor. */
    const focusBeforePress = useRef<HTMLElement | null>(null);

    const flatItems = options
        .flatMap((entry) => (isOptionGroup(entry) ? entry.options : [entry]))
        .map(({ label, value: optionValue }) => ({
            label,
            value: toBaseValue(optionValue),
        }));

    // Base UI prints a value no option has as its own text, so an empty value
    // without an option is passed as unselected, which shows nothing.
    const baseValue = toBaseValue(value);
    const isUnselected =
        value === '' && !flatItems.some((item) => item.value === baseValue);

    const triggerClasses = classNames(
        'ui-select',
        size !== 'md' && `ui-select--${size}`,
        className,
    );

    return (
        <BaseSelect.Root
            value={isUnselected ? null : baseValue}
            items={flatItems}
            disabled={disabled}
            open={open}
            onOpenChange={setOpen}
            onValueChange={(next, { event }) => {
                // Base UI also reports a press on the selected option.
                if (
                    typeof next === 'string' &&
                    (reportsReselect || next !== baseValue)
                ) {
                    const { ctrlKey = false, metaKey = false } =
                        event as Partial<ModifierKeys>;
                    onChange(fromBaseValue(next), { ctrlKey, metaKey });
                }
            }}
        >
            <BaseSelect.Trigger
                className={triggerClasses}
                onPointerDown={() => {
                    if (!open) {
                        focusBeforePress.current = focusInEditor();
                    }
                }}
                onKeyDown={() => {
                    focusBeforePress.current = null;
                }}
                onPointerEnter={onPointerEnter}
                onFocus={onFocus}
                onContextMenu={onContextMenu}
                title={title}
                aria-label={ariaLabel ?? (ariaLabelledBy ? undefined : title)}
                aria-labelledby={ariaLabelledBy}
            >
                <BaseSelect.Value className="ui-select-value" />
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
                    <BaseSelect.Popup
                        className="ui-select-popup"
                        finalFocus={() =>
                            (returnFocusAfterPress &&
                                focusBeforePress.current) ||
                            true
                        }
                    >
                        <BaseSelect.List className="ui-select-list">
                            {options.map((entry) =>
                                isOptionGroup(entry) ? (
                                    <BaseSelect.Group key={entry.label}>
                                        <BaseSelect.GroupLabel className="ui-select-group-label">
                                            {entry.label}
                                        </BaseSelect.GroupLabel>
                                        {entry.options.map((option) => (
                                            <SelectItem
                                                key={option.value}
                                                option={option}
                                            />
                                        ))}
                                    </BaseSelect.Group>
                                ) : (
                                    <SelectItem
                                        key={entry.value}
                                        option={entry}
                                    />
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
    'aria-label'?: string;
    'aria-labelledby'?: string;
}

export function Checkbox({
    checked,
    onCheckedChange,
    label,
    disabled = false,
    wrapperClassName,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
}: CheckboxProps) {
    const wrapperClasses = classNames(
        'ui-checkbox',
        disabled && 'ui-checkbox--disabled',
        wrapperClassName,
    );

    return (
        <label className={wrapperClasses}>
            <BaseCheckbox.Root
                checked={checked}
                disabled={disabled}
                onCheckedChange={(next) => onCheckedChange(Boolean(next))}
                aria-label={ariaLabel}
                aria-labelledby={ariaLabelledBy}
                className="ui-checkbox-box"
            >
                <BaseCheckbox.Indicator className="ui-checkbox-indicator">
                    <Check size={11} strokeWidth={2.5} aria-hidden="true" />
                </BaseCheckbox.Indicator>
            </BaseCheckbox.Root>
            {label && <span>{label}</span>}
        </label>
    );
}
