import { describe, expect, it } from 'vitest';
import {
    VIDEO_CHAIN_EXAMPLES,
    VIDEO_DOCS,
    VIDEO_INTRO,
} from '../../../../shared/dsl/videoDocs';
import type {
    VideoGraph,
    VideoResource,
} from '../../../../shared/video/videoGraph';
import { VIDEO_MODULES } from '../modules';
import { compileVideoGraph } from '../wgslCompiler';
import { shaderErrors } from './gpuValidation';
import { exec } from './videoExec';
import { rampInputs } from './wgslFixtures';

/** Every choice of `params`, one value per param. */
function paramCombinations(
    params: Record<string, { values: readonly string[] }> = {},
): Record<string, string>[] {
    return Object.entries(params).reduce(
        (combos, [name, { values }]) =>
            combos.flatMap((combo) =>
                values.map((value) => ({ ...combo, [name]: value })),
            ),
        [{}],
    );
}

/** One of each resource a node can read. */
const RESOURCES: Record<VideoResource['kind'], VideoResource> = {
    delay: { key: 'd', kind: 'delay' },
    group: { index: 0, kind: 'group' },
    history: { kind: 'history', row: 0 },
    mix: { kind: 'mix' },
    picture: { kind: 'picture', number: 1 },
    scope: { index: 0, kind: 'scope' },
    source: { index: 0, kind: 'source' },
    last: { key: 't', kind: 'last' },
    own: { key: 't', kind: 'own' },
    track: { key: 't', kind: 'track' },
};

/**
 * A graph of one node of `kind` with `params`, its warped inputs reading a
 * ramp and the rest constant, that shows the node and stores it in a delay.
 */
function moduleGraph(kind: string, params: Record<string, string>): VideoGraph {
    const def = VIDEO_MODULES[kind];
    const setting = { kind: 'const', value: 0.5 } as const;
    const shown = { kind: 'node', id: 'm' } as const;
    return {
        tracks: [
            {
                key: kind,
                pass: {
                    delays: [{ key: 'd', input: shown }],
                    label: kind,
                    nodes: [
                        { id: 'x', kind: 'ramp', inputs: rampInputs },
                        {
                            id: 'm',
                            kind,
                            params,
                            inputs: Object.fromEntries(
                                Object.keys(def.inputs).map((name) => [
                                    name,
                                    def.warped?.includes(name)
                                        ? { kind: 'node', id: 'x' }
                                        : setting,
                                ]),
                            ),
                            ...(def.resource && {
                                resource: RESOURCES[def.resource],
                            }),
                        },
                    ],
                    output: shown,
                },
                picture: 0,
                signals: {},
            },
        ],
        drawOrder: [0],
        main: { pass: null },
        delays: null,
        uniforms: [],
        previews: [],
        histories: [{ samples: 512, tap: 0, trigger: true }],
        playheads: [],
        sounds: [],
        sampledSourceCount: 1,
        sources: [{ kind: 'image', path: 'picture.png' }],
        scopes: [
            {
                fit: 'cover',
                intensity: setting,
                key: 's',
                lineWidth: setting,
                persistence: setting,
                samples: 512,
                traces: [{ x: 0, y: 0 }],
                upsample: false,
                xRange: [-5, 5],
                yRange: [-5, 5],
            },
        ],
    };
}

const MODULE_CASES = Object.entries(VIDEO_MODULES).flatMap(([kind, def]) =>
    paramCombinations(def.params).map(
        (params) => [kind, JSON.stringify(params), params] as const,
    ),
);

const EXAMPLES = [
    ...VIDEO_INTRO.examples,
    ...VIDEO_DOCS.flatMap((doc) => doc.examples),
    ...VIDEO_CHAIN_EXAMPLES,
];

describe('WGSL the GPU accepts', () => {
    it.each(MODULE_CASES)('compiles %s with %s', async (kind, _, params) => {
        expect(
            await shaderErrors(compileVideoGraph(moduleGraph(kind, params))),
        ).toEqual([]);
    });

    it.each(EXAMPLES)('compiles the example %s', async (source) => {
        const { video } = exec(source);
        expect(video).not.toBeNull();
        expect(await shaderErrors(video!)).toEqual([]);
    });

    it('compiles a playhead-only video with no output', async () => {
        const { video } = exec(
            `const p = $v.video('/clips/loop.mp4')._playhead.scope()`,
        );
        expect(video).not.toBeNull();
        expect(video!.tracks).toEqual([]);
        expect(await shaderErrors(video!)).toEqual([]);
    });
});
