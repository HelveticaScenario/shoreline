import type { ScopeActiveMode } from '@modular/core';
import {
    SCOPE_GROUP_BAR_HEIGHT,
    type ScopeTimebase,
    type ScopeTriggerSource,
} from '../../shared/dsl/scopeConstants';
import {
    type ScopeControlHandlers,
    makeSelect,
    setData,
    setText,
} from './scopeChromeDom';
import { ScopeScaleControls } from './scopeScaleControls';
import { ScopeChordStabilizer } from './scopeSignalStabilizer';
import { ScopeSingleControls } from './scopeSingleControls';

export interface ScopeTriggerOption {
    laneKey: string;
    label: string;
    spec: ScopeTriggerSource;
}

export interface ScopeGroupBarOptions {
    triggerOptions: ScopeTriggerOption[];
    initialTimebase?: ScopeTimebase;
    initialRange?: [number, number];
    rangeExplicit?: boolean;
    initialTriggerSourceKey?: string | null;
}

function makeGroup(
    labelText: string,
    ...children: HTMLElement[]
): HTMLDivElement {
    const group = document.createElement('div');
    group.className = 'scope-group-bar-group';
    const label = document.createElement('span');
    label.className = 'scope-group-bar-label';
    label.textContent = labelText;
    group.appendChild(label);
    for (const child of children) {
        group.appendChild(child);
    }
    return group;
}

/**
 * Slim header toolbar rendered once above a split `.scope()` zone:
 * left chord badge and right-aligned controls for `Timebase`, `Range`,
 * `Auto`, `Trigger` source, and `Single` capture.
 */
export class ScopeGroupBar {
    readonly root: HTMLDivElement;
    private readonly chordBadge: HTMLSpanElement;
    private readonly scaleControls: ScopeScaleControls;
    private readonly singleControls: ScopeSingleControls | null;
    private readonly triggerSelect: HTMLSelectElement | null;
    private readonly triggerOptions: ScopeTriggerOption[];
    private readonly chordStabilizer = new ScopeChordStabilizer();
    private handlers: ScopeControlHandlers | null = null;

    constructor({
        triggerOptions,
        initialTimebase,
        initialRange = [-5, 5],
        rangeExplicit = false,
        initialTriggerSourceKey = null,
    }: ScopeGroupBarOptions) {
        this.triggerOptions = triggerOptions;

        this.root = document.createElement('div');
        this.root.className = 'scope-group-bar';
        this.root.style.height = `${SCOPE_GROUP_BAR_HEIGHT}px`;

        this.chordBadge = document.createElement('span');
        this.chordBadge.className = 'scope-group-bar-chord';
        setData(this.chordBadge, 'empty', 'true');
        this.root.appendChild(this.chordBadge);

        this.scaleControls = new ScopeScaleControls(
            initialTimebase,
            initialRange,
            rangeExplicit,
            {
                onAutoScale: () => this.handlers?.onAutoScale(),
                onSelectRange: (range) => this.handlers?.onSelectRange(range),
                onSelectTimebase: (tb) => this.handlers?.onSelectTimebase(tb),
            },
        );

        this.root.appendChild(
            makeGroup('Timebase', this.scaleControls.timebaseSelect),
        );
        this.root.appendChild(
            makeGroup(
                'Range',
                this.scaleControls.rangeSelect,
                this.scaleControls.polarityBtn,
                this.scaleControls.autoBtn,
            ),
        );

        if (triggerOptions.length > 0) {
            const sep = document.createElement('span');
            sep.className = 'scope-group-bar-sep';
            this.root.appendChild(sep);

            const trigSelect = makeSelect({
                className:
                    'scope-overlay-btn scope-overlay-select scope-overlay-trigger',
                onChange: (val) => {
                    if (!val) {
                        this.setTriggerSource(null);
                        this.handlers?.onSelectTriggerSource(null, null);
                        return;
                    }
                    const matched = this.triggerOptions.find(
                        (o) => o.laneKey === val,
                    );
                    this.setTriggerSource(val);
                    this.handlers?.onSelectTriggerSource(
                        val,
                        matched?.spec ?? null,
                    );
                },
                options: [
                    { label: 'Per lane', value: '' },
                    ...triggerOptions.map((o) => ({
                        label: o.label,
                        value: o.laneKey,
                    })),
                ],
                title: 'Align all panes to one trigger source, or trigger each lane independently',
            });
            this.triggerSelect = trigSelect;
            this.setTriggerSource(initialTriggerSourceKey);

            this.singleControls = new ScopeSingleControls({
                onRearmSingle: () => this.handlers?.onRearmSingle(),
                onToggleSingleMode: () => this.handlers?.onToggleSingleMode(),
            });

            this.root.appendChild(
                makeGroup(
                    'Trigger',
                    trigSelect,
                    this.singleControls.singleBtn,
                    this.singleControls.rearmBtn,
                ),
            );
        } else {
            this.triggerSelect = null;
            this.singleControls = null;
        }
    }

    bind(handlers: ScopeControlHandlers): void {
        this.handlers = handlers;
    }

    setTimebase(timebase: ScopeTimebase): void {
        this.scaleControls.setTimebase(timebase);
    }

    syncTimebaseFromStats(
        msPerFrame: number,
        timebaseLabel: string | null,
    ): void {
        this.scaleControls.syncTimebaseFromStats(msPerFrame, timebaseLabel);
    }

    setRange(range: [number, number]): void {
        this.scaleControls.setRange(range);
    }

    syncRangeFromDefault(range: [number, number]): void {
        this.scaleControls.syncRangeFromDefault(range);
    }

    /** Show the scale a run configured, as a freshly built bar would. */
    resetScale(
        timebase: ScopeTimebase | undefined,
        range: [number, number],
        rangeExplicit: boolean,
    ): void {
        this.scaleControls.reset(timebase, range, rangeExplicit);
    }

    setTriggerSource(laneKey: string | null): void {
        if (!this.triggerSelect) {
            return;
        }
        const val = laneKey ?? '';
        this.triggerSelect.value = val;
        setData(this.triggerSelect, 'active', val ? 'true' : 'false');
    }

    setActiveMode(mode: ScopeActiveMode): void {
        this.singleControls?.setActiveMode(mode);
    }

    setChordName(chordName: string | null, immediate = false): void {
        const stable = this.chordStabilizer.update(
            chordName,
            performance.now(),
            immediate,
        );
        setText(this.chordBadge, stable ?? '');
        setData(this.chordBadge, 'empty', stable ? 'false' : 'true');
        this.chordBadge.title = stable
            ? `Detected chord across lanes: ${stable}`
            : '';
    }
}
