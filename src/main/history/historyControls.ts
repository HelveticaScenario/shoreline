import { isLiveAppliedControlIntent } from '../../shared/liveControlSlotSync';
import type { SemanticControlIntent } from '../../shared/sessionTypes';

/**
 * The control `intent` edits, without the value it sets, so consecutive edits
 * of one control share a key; null for an edit that leaves audio alone. EQ,
 * keyframe and scope edits are told apart by their call's anchor.
 */
export function controlKeyOf(intent: SemanticControlIntent): string | null {
    if (!isLiveAppliedControlIntent(intent)) {
        return null;
    }
    switch (intent.kind) {
        case 'slider':
        case 'button':
        case 'groupCollapse':
            return JSON.stringify([
                intent.kind,
                intent.bufferPath,
                intent.group,
                intent.label,
            ]);
        case 'mixer': {
            const { action } = intent;
            return JSON.stringify([
                intent.kind,
                intent.bufferPath,
                intent.trackKey,
                intent.main ?? false,
                action.type,
                action.type === 'state' ? action.prop : null,
                'target' in action ? action.target : null,
            ]);
        }
        case 'eq':
        case 'keyframes':
        case 'scope':
            return JSON.stringify([
                intent.kind,
                intent.bufferPath,
                intent.anchorRelPos ?? intent.anchorOffset ?? null,
            ]);
    }
}
