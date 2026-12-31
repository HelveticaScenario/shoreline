import React from 'react';
import { toKeyChipGroups } from '../../shared/keybindings/accelerator';
import electronAPI from '../electronAPI';
import { useCommandBinding } from '../keybindings/useCommandBinding';
import './KeyChips.css';

// Glyphs on macOS, text elsewhere.
const PLATFORM = electronAPI.platform === 'darwin' ? 'darwin' : 'other';

/** A binding as key chips, one group per press of a chord. */
export const KeyChips: React.FC<{ binding: string }> = ({ binding }) => (
    <span className="key-chips">
        {toKeyChipGroups(binding, PLATFORM).map((group, gi) => (
            <span key={gi} className="key-chip-group">
                {group.map((key, ki) => (
                    <kbd key={ki} className="key-chip">
                        {key}
                    </kbd>
                ))}
            </span>
        ))}
    </span>
);

/** A command's current shortcut as plain text, or null when it has none. */
export function useCommandKeysText(command: string): string | null {
    const binding = useCommandBinding(command);
    return binding
        ? toKeyChipGroups(binding, PLATFORM)
              .map((group) => group.join(PLATFORM === 'darwin' ? '' : '+'))
              .join(' ')
        : null;
}

/** A command's current shortcut as key chips. */
export const CommandKeyChips: React.FC<{ command: string }> = ({ command }) => {
    const binding = useCommandBinding(command);
    return binding ? <KeyChips binding={binding} /> : <em>no shortcut</em>;
};
