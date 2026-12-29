import type React from 'react';
import type { MixerController } from '../mixer/MixerController';
import { isJumpGesture } from './controlPanel/controlChrome';

const NAMES = { mute: 'Mute', solo: 'Solo' } as const;

/**
 * A track's mute or solo button. The outer ring shows the code's state and
 * the inner core what plays; they differ only while a code-only edit awaits a
 * patch update. On macOS Ctrl+click arrives as a contextmenu event, so the
 * code-only gesture is detected on that path too.
 */
export function StripStateButton({
    mixer,
    trackKey,
    label,
    prop,
    pressed,
    codePressed,
    children,
}: {
    mixer: MixerController;
    trackKey: string;
    /** The track's name as its strip shows it. */
    label: string;
    prop: 'mute' | 'solo';
    pressed: boolean;
    codePressed: boolean;
    children: React.ReactNode;
}) {
    const gesture = prop === 'mute' && pressed ? 'Unmute' : NAMES[prop];
    return (
        <button
            className={`vu-btn vu-btn-${prop}`}
            aria-label={`${label}: ${NAMES[prop]}`}
            aria-pressed={pressed}
            data-code-pressed={codePressed}
            title={`${gesture} (⌃/⌘-click: edit code only)`}
            onClick={(e) =>
                mixer.tracks.toggle(trackKey, prop, isJumpGesture(e))
            }
            onContextMenu={(e) => {
                if (e.ctrlKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    mixer.tracks.toggle(trackKey, prop, true);
                }
            }}
        >
            <span className="vu-btn-inner">{children}</span>
        </button>
    );
}
