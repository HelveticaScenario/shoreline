import type { MixerStripSpec, PatchMixerSpec } from '@modular/core';
import type { VuMeterDef, VuSendDef } from '../../shared/dsl/vuMeterTypes';

/**
 * Collects the engine's mixer spec beside the VU meters: one strip per track,
 * group and bus, which the engine reads to set each strip's mute gate from
 * every strip's mute and solo.
 */
export class MixerSpecBuilder {
    private readonly strips: (MixerStripSpec & { ordinal: number })[] = [];
    private readonly stripByKey = new Map<string, MixerStripSpec>();
    private mainGainModuleId: string | undefined;

    /** Adds the strip of `meter`, whose track gate is `gateModuleId`. */
    addStrip(
        meter: VuMeterDef & { ordinal: number },
        gateModuleId: string,
    ): void {
        const strip: MixerStripSpec & { ordinal: number } = {
            baseChannel: meter.baseChannel,
            channels: meter.channels,
            ...(meter.gain.moduleId
                ? { gainModuleId: meter.gain.moduleId }
                : {}),
            gateModuleId,
            ...(meter.group != null ? { group: meter.group } : {}),
            key: meter.key,
            kind: meter.isBus ? 'bus' : meter.isGroup ? 'group' : 'track',
            mute: meter.mute,
            muteModuleId: meter.muteModuleId,
            ordinal: meter.ordinal,
            ...(meter.pan?.moduleId ? { panModuleId: meter.pan.moduleId } : {}),
            sends: [],
            solo: meter.solo,
            tapModuleId: meter.moduleId,
        };
        this.strips.push(strip);
        this.stripByKey.set(meter.key, strip);
    }

    /** Sets the bus sends of the strip keyed `key`. */
    setSends(key: string, sends: VuSendDef[]): void {
        const strip = this.stripByKey.get(key);
        if (strip) {
            strip.sends = sends.map((s) => ({
                busKey: s.bus,
                level: s.value ?? 0,
                ...(s.moduleId ? { levelModuleId: s.moduleId } : {}),
            }));
        }
    }

    /** Records the `_smoothControl` the master fader drives, if any. */
    setMainGain(moduleId: string | null): void {
        this.mainGainModuleId = moduleId ?? undefined;
    }

    /** The spec, its strips in source order. */
    build(): PatchMixerSpec {
        const strips = [...this.strips].sort((a, b) => a.ordinal - b.ordinal);
        return {
            ...(this.mainGainModuleId
                ? { mainGainModuleId: this.mainGainModuleId }
                : {}),
            outputModuleId: 'ROOT_OUTPUT',
            strips: strips.map(({ ordinal: _ordinal, ...strip }) => strip),
        };
    }
}
