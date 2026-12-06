import type { ScopeActiveMode } from '@modular/core';
import { setData, suppressBtn } from './scopeChromeDom';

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
        this.singleBtn = document.createElement('button');
        this.singleBtn.type = 'button';
        this.singleBtn.className = 'scope-overlay-btn scope-overlay-single';
        this.singleBtn.textContent = 'Single';
        this.singleBtn.style.display = 'none';
        setData(this.singleBtn, 'active', 'false');
        this.singleBtn.title =
            'Single-shot trigger (capture one frame and hold)';
        this.singleBtn.addEventListener?.('mousedown', suppressBtn);
        this.singleBtn.addEventListener?.('click', (e) => {
            e.stopPropagation();
            handlers.onToggleSingleMode();
        });

        this.rearmBtn = document.createElement('button');
        this.rearmBtn.type = 'button';
        this.rearmBtn.className = 'scope-overlay-btn scope-overlay-rearm';
        this.rearmBtn.textContent = '↻';
        this.rearmBtn.style.display = 'none';
        this.rearmBtn.title = 'Re-arm single-shot capture';
        this.rearmBtn.addEventListener?.('mousedown', suppressBtn);
        this.rearmBtn.addEventListener?.('click', (e) => {
            e.stopPropagation();
            handlers.onRearmSingle();
        });
    }

    setActiveMode(mode: ScopeActiveMode): void {
        const inTrig = mode !== 'roll';
        const isSingle = mode === 'arm' || mode === 'single';
        const singleDisplay = inTrig ? '' : 'none';
        if (this.singleBtn.style.display !== singleDisplay) {
            this.singleBtn.style.display = singleDisplay;
        }
        setData(this.singleBtn, 'active', isSingle ? 'true' : 'false');
        this.singleBtn.title = isSingle
            ? 'Single-shot active — click for continuous TRIG'
            : 'Single-shot trigger (capture one frame and hold)';

        const rearmDisplay = mode === 'single' ? '' : 'none';
        if (this.rearmBtn.style.display !== rearmDisplay) {
            this.rearmBtn.style.display = rearmDisplay;
        }
    }
}
