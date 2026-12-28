import type React from 'react';
import type { MixerController } from '../mixer/MixerController';
import { isJumpGesture } from './controlPanel/controlChrome';

/**
 * A track's mute or solo button. The outer ring shows the code's state and
 * the inner core the audio's; they differ only while a code-only edit awaits
 * a patch update. On macOS Ctrl+click arrives as a contextmenu event, so the
 * code-only gesture is detected on that path too.
 */
export function StripStateButton({
    mixer,
    trackKey,
    prop,
    pressed,
    codePressed,
    title,
    children,
}: {
    mixer: MixerController;
    trackKey: string;
    prop: 'mute' | 'solo';
    pressed: boolean;
    codePressed: boolean;
    title: string;
    children: React.ReactNode;
}) {
    return (
        <button
            className={`vu-btn vu-btn-${prop}`}
            aria-pressed={pressed}
            data-code-pressed={codePressed}
            title={title}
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
