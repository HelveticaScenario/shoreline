/**
 * Bringing a shown patch's controls up to date with the engine. A control
 * edit made while the patch compiled or waited for its bar reaches the
 * engine, which applies it again on top of the patch once it plays, but the
 * patch's UI was built from the older source and shows the value before the
 * edit. These functions show the engine's values instead, on every control
 * the user has not moved since the UI was shown.
 */
import type { VideoMixState } from '@modular/core';
import type { VuMeterDef } from '../../shared/dsl/vuMeterTypes';
import { VIDEO_LEVELS, type VideoStripDef } from '../../shared/video/videoMix';
import type { RunningPatchUi } from './patchUi';

/** Module params as the engine holds them, by module id. */
export type EngineParams = Record<string, object>;

type ShownControls = Pick<RunningPatchUi, 'sliderDefs' | 'buttonDefs'>;

/** `live` when there is one and the user left `current` at `initial`,
 *  otherwise `current`. */
export function adopt<V>(initial: V, current: V, live: V | undefined): V {
    return live !== undefined && current === initial ? live : current;
}

/** The numeric `value` param of module `moduleId` in `params`, if it has one. */
export function paramNumber(
    params: EngineParams,
    moduleId: string | null | undefined,
): number | undefined {
    if (!moduleId) {
        return undefined;
    }
    const value = (params[moduleId] as { value?: unknown } | undefined)?.value;
    return typeof value === 'number' ? value : undefined;
}

/**
 * Module ids of every slider, toggle button and mixer fader, pan knob and
 * send dial in `ui`, whose engine values `syncControls` and `syncOutput` read.
 */
export function syncedModuleIds(
    ui: ShownControls & { vuOutputs: VuMeterDef[] },
): string[] {
    const ids: (string | null)[] = [
        ...ui.sliderDefs.map((s) => s.moduleId),
        ...ui.buttonDefs
            .filter((b) => b.mode === 'toggle')
            .map((b) => b.moduleId),
    ];
    for (const o of ui.vuOutputs) {
        ids.push(
            o.gain.moduleId,
            o.pan?.moduleId ?? null,
            ...(o.sends ?? []).map((s) => s.moduleId),
        );
    }
    return ids.filter((id): id is string => !!id);
}

/** `control` holding the engine's value of its module, when the user left it
 *  at `initial`'s value; the same object when that changes nothing. */
function adoptValue<C extends { value: unknown }>(
    initial: C,
    control: C,
    live: C['value'] | undefined,
): C {
    const value = adopt(initial.value, control.value, live);
    return value === control.value ? control : { ...control, value };
}

const sameItems = <T>(a: T[], b: T[]) => a.every((item, i) => item === b[i]);

/**
 * `shown` with each slider and toggle button that still shows `ui`'s value
 * set to the engine's. A control is matched to `ui`'s by position and module
 * id. Returns `shown` itself when nothing changes, so React skips the render.
 */
export function syncControls<U extends ShownControls>(
    shown: U,
    ui: ShownControls,
    params: EngineParams,
): U {
    const sliderDefs = shown.sliderDefs.map((s, i) => {
        const initial = ui.sliderDefs[i];
        return initial?.moduleId === s.moduleId
            ? adoptValue(initial, s, paramNumber(params, s.moduleId))
            : s;
    });
    const buttonDefs = shown.buttonDefs.map((b, i) => {
        const initial = ui.buttonDefs[i];
        if (b.mode !== 'toggle' || initial?.moduleId !== b.moduleId) {
            return b;
        }
        const live = paramNumber(params, b.moduleId);
        return adoptValue(
            initial,
            b,
            live === undefined ? undefined : live > 0,
        );
    });
    return sameItems(sliderDefs, shown.sliderDefs) &&
        sameItems(buttonDefs, shown.buttonDefs)
        ? shown
        : { ...shown, buttonDefs, sliderDefs };
}

/**
 * `current` with its fader, pan knob and sends set to the engine's values
 * where they still show `initial`'s. A send keeps its value when its bus is
 * not the one `initial` had at its position. Mute and solo are left alone:
 * a track's gate closes for its own mute and for another track's solo
 * alike, so its value cannot tell which the user set; the mixer keeps the
 * mute and solo of each track clicked since the run started instead
 * (`MixerStore.commit`). Returns `current` itself when nothing changes.
 */
export function syncOutput(
    current: VuMeterDef,
    initial: VuMeterDef,
    params: EngineParams,
): VuMeterDef {
    const gain = adoptValue(
        initial.gain,
        current.gain,
        paramNumber(params, current.gain.moduleId),
    );
    const pan =
        current.pan && initial.pan
            ? adoptValue(
                  initial.pan,
                  current.pan,
                  paramNumber(params, current.pan.moduleId),
              )
            : current.pan;
    const sends = current.sends?.map((s, i) => {
        const init = initial.sends?.[i];
        return init?.bus === s.bus
            ? adoptValue(init, s, paramNumber(params, s.moduleId))
            : s;
    });
    if (
        gain === current.gain &&
        pan === current.pan &&
        (!sends || sameItems(sends, current.sends!))
    ) {
        return current;
    }
    return { ...current, gain, pan, sends };
}

/**
 * `current` with its blend and levels set to those of `mix`, the engine's state
 * of the patch, where they still show `initial`'s. Returns `current` itself when
 * nothing changes.
 */
export function syncVideoStrip(
    current: VideoStripDef,
    initial: VideoStripDef,
    mix: VideoMixState,
): VideoStripDef {
    const live: Partial<Pick<VideoStripDef, 'blend' | 'levels'>> | undefined =
        current.main
            ? { levels: { opacity: mix.mainOpacity } }
            : mix.strips.find((strip) => strip.key === current.key);
    if (!live) {
        return current;
    }
    const blend = adopt(initial.blend, current.blend, live.blend);
    const levels = { ...current.levels };
    for (const level of VIDEO_LEVELS) {
        levels[level] = adopt(
            initial.levels[level],
            current.levels[level],
            live.levels?.[level],
        );
    }
    return blend === current.blend &&
        VIDEO_LEVELS.every((level) => levels[level] === current.levels[level])
        ? current
        : { ...current, blend, levels };
}
