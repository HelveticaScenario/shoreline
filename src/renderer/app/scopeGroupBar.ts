import type { ScopeActiveMode } from '@modular/core';
import { createElement } from 'react';
import {
    SCOPE_GROUP_BAR_HEIGHT,
    type ScopeTimebase,
} from '../../shared/dsl/scopeConstants';
import type { ScopeControlHandlers } from './scopeChromeDom';
import { ScopeControlState } from './scopeControlState';
import { mountScopeControls } from './scopeControlsRoot';
import {
    ScopeGroupBarControls,
    type ScopeTriggerOption,
} from './ScopeControlsView';
import { ScopeChordStabilizer } from './scopeSignalStabilizer';

export interface ScopeGroupBarOptions {
    triggerOptions: ScopeTriggerOption[];
    initialTimebase?: ScopeTimebase;
    initialRange?: [number, number];
    rangeExplicit?: boolean;
    initialTriggerSourceKey?: string | null;
}

/**
 * Slim header toolbar rendered once above a split `.scope()` zone:
 * left chord badge and right-aligned controls for `Timebase`, `Range`,
 * `Auto`, `Trigger` source, and `Single` capture.
 */
export class ScopeGroupBar {
    readonly root: HTMLDivElement;
    private readonly state: ScopeControlState;
    private readonly chordStabilizer = new ScopeChordStabilizer();
    private handlers: ScopeControlHandlers | null = null;
    private readonly unmount: () => void;

    constructor({
        triggerOptions,
        initialTimebase,
        initialRange = [-5, 5],
        rangeExplicit = false,
        initialTriggerSourceKey = null,
    }: ScopeGroupBarOptions) {
        this.root = document.createElement('div');
        this.root.className = 'scope-group-bar';
        this.root.style.height = `${SCOPE_GROUP_BAR_HEIGHT}px`;
        this.state = new ScopeControlState(
            initialTimebase,
            initialRange,
            rangeExplicit,
            initialTriggerSourceKey,
        );
        this.unmount = mountScopeControls(
            this.root,
            createElement(ScopeGroupBarControls, {
                getHandlers: () => this.handlers,
                state: this.state,
                triggerOptions,
            }),
        );
    }

    dispose(): void {
        this.unmount();
    }

    bind(handlers: ScopeControlHandlers): void {
        this.handlers = handlers;
    }

    setTimebase(timebase: ScopeTimebase): void {
        this.state.setTimebase(timebase);
    }

    syncTimebaseFromStats(
        msPerFrame: number,
        timebaseLabel: string | null,
    ): void {
        this.state.syncTimebaseFromStats(msPerFrame, timebaseLabel);
    }

    setRange(range: [number, number]): void {
        this.state.setRange(range);
    }

    syncRangeFromDefault(range: [number, number]): void {
        this.state.syncRangeFromDefault(range);
    }

    /** Show the scale a run configured, as a freshly built bar would. */
    resetScale(
        timebase: ScopeTimebase | undefined,
        range: [number, number],
        rangeExplicit: boolean,
    ): void {
        this.state.reset(timebase, range, rangeExplicit);
    }

    setTriggerSource(laneKey: string | null): void {
        this.state.setTriggerSource(laneKey);
    }

    setActiveMode(mode: ScopeActiveMode): void {
        this.state.setMode(mode);
    }

    setChordName(chordName: string | null, immediate = false): void {
        this.state.setChordName(
            this.chordStabilizer.update(
                chordName,
                performance.now(),
                immediate,
            ) || null,
        );
    }
}
