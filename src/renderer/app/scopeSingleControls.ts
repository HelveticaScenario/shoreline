import type { ScopeActiveMode } from '@modular/core';
import { makeButton, setData, setVisible } from './scopeChromeDom';

/**
 * Shared single-shot controls (`Single` toggle + `↻` re-arm button) composed
 * into both `ScopeGroupBar` and single-pane `ScopeChrome`.
 */
export class ScopeSingleControls {
    readonly singleBtn: HTMLButtonElement;
    readonly rearmBtn: HTMLButtonElement;

    constructor(handlers: {
        onToggleSingleMode: () => void;
        onRearmSingle: () => void;
    }) {
        this.singleBtn = makeButton({
            className: 'scope-overlay-btn scope-overlay-single',
            hidden: true,
            onClick: () => handlers.onToggleSingleMode(),
            text: 'Single',
            title: 'Single-shot trigger (capture one frame and hold)',
        });
        setData(this.singleBtn, 'active', 'false');

        this.rearmBtn = makeButton({
            className: 'scope-overlay-btn scope-overlay-rearm',
            hidden: true,
            onClick: () => handlers.onRearmSingle(),
            text: '↻',
            title: 'Re-arm single-shot capture',
        });
    }

    setActiveMode(mode: ScopeActiveMode): void {
        const inTrig = mode !== 'roll';
        const isSingle = mode === 'arm' || mode === 'single';
        setVisible(this.singleBtn, inTrig);
        setData(this.singleBtn, 'active', isSingle ? 'true' : 'false');
        this.singleBtn.title = isSingle
            ? 'Single-shot active — click for continuous TRIG'
            : 'Single-shot trigger (capture one frame and hold)';
        setVisible(this.rearmBtn, mode === 'single');
    }
}
