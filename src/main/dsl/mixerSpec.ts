import type { PatchMixerSpec, VideoMixerSpec } from '@modular/core';
import type { VuMeterDef } from '../../shared/dsl/vuMeterTypes';

/**
 * The engine's mixer spec for `meters`: one strip per track, group and bus,
 * which the engine reads to set each strip's mute gate from every strip's
 * mute and solo. The master meter has no gate, so it has no strip. `video`
 * holds the strips of the patch's video tracks, when it has any.
 */
export function mixerSpecOf(
    meters: readonly VuMeterDef[],
    video: VideoMixerSpec | undefined,
): PatchMixerSpec {
    return {
        strips: meters.flatMap((meter) =>
            meter.muteModuleId === undefined
                ? []
                : [
                      {
                          ...(meter.group != null
                              ? { group: meter.group }
                              : {}),
                          key: meter.key,
                          kind: meter.isBus
                              ? 'bus'
                              : meter.isGroup
                                ? 'group'
                                : 'track',
                          mute: meter.mute,
                          muteModuleId: meter.muteModuleId,
                          solo: meter.solo,
                      },
                  ],
        ),
        ...(video && { video }),
    };
}
