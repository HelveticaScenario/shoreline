import type {
    MixerControlAction,
    SemanticControlIntent,
    SessionControlApplyEvent,
} from './sessionTypes';

/** Canonical lock ID for a `$slider` control (injective across nested groups). */
export function sliderControlLockId(
    group: readonly string[],
    label: string,
): string {
    return `slider:${[...group, label].map(encodeURIComponent).join('/')}`;
}

/** Canonical lock ID for a mixer fader, knob, or send dial, of sound or of picture. */
export function mixerControlLockId(trackKey: string, control: string): string {
    return `mixer:${encodeURIComponent(trackKey)}:${encodeURIComponent(control)}`;
}

/** Control sub-key for a `MixerControlAction`, or null for non-drag actions (mute/solo/blend). */
export function mixerControlKeyForAction(
    action: MixerControlAction,
): string | null {
    switch (action.type) {
        case 'gain':
            return 'gain';
        case 'pan':
            return 'pan';
        case 'send':
        case 'removeSend':
            return `send:${action.target}`;
        case 'video':
            return action.level;
        case 'blend':
        case 'state':
            return null;
    }
}

/** Canonical lock ID for a live control-apply event, or null if unlocked-by-design. */
export function controlLockIdForApplyEvent(
    event: SessionControlApplyEvent,
): string | null {
    if (event.kind === 'slider') {
        return sliderControlLockId(event.group, event.label);
    }
    if (event.kind === 'mixer') {
        const sub = mixerControlKeyForAction(event.action);
        return sub ? mixerControlLockId(event.trackKey, sub) : null;
    }
    return null;
}

/** Canonical lock ID for a semantic control commit intent, or null if not lockable. */
export function controlLockIdForCommitIntent(
    intent: SemanticControlIntent,
): string | null {
    if (intent.kind === 'slider') {
        return sliderControlLockId(intent.group, intent.label);
    }
    if (intent.kind === 'mixer') {
        const sub = mixerControlKeyForAction(intent.action);
        return sub ? mixerControlLockId(intent.trackKey, sub) : null;
    }
    return null;
}
