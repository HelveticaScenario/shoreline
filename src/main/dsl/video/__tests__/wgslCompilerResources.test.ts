import { describe, expect, it } from 'vitest';
import type {
    VideoGraph,
    VideoNode,
    VideoPass,
    VideoValue,
} from '../../../../shared/video/videoGraph';
import { compileVideoGraph } from '../wgslCompiler';
import { rampInputs, showing, stripes } from './wgslFixtures';

const constant = (value: number) => ({ kind: 'const', value }) as const;
const node = (id: string) => ({ kind: 'node', id }) as const;

const screenOf = (graph: VideoGraph) => compileVideoGraph(graph).screen!;

/** `graph` with the screen's node `id` changed. */
const withNode = (
    graph: VideoGraph,
    id: string,
    change: Partial<VideoNode>,
): VideoGraph => ({
    ...graph,
    screen: {
        ...graph.screen!,
        nodes: graph.screen!.nodes.map((n) =>
            n.id === id ? { ...n, ...change } : n,
        ),
    },
});

const prev: VideoNode = {
    id: 'prev',
    kind: 'feedbackRead',
    inputs: {
        zoom: constant(1.01),
        rotate: constant(0),
        shiftX: constant(0),
        shiftY: constant(0),
    },
    params: { edge: 'mirror' },
    resource: { kind: 'delay', key: 'v/1/1' },
};

const mixed: VideoNode = {
    id: 'frame',
    kind: 'mix',
    inputs: { a: node('prev'), b: node('prev'), amount: constant(0.5) },
};

describe('compileVideoGraph frame delays', () => {
    const base = showing([prev, mixed], 'frame');
    const loop: VideoGraph = {
        ...base,
        screen: {
            ...base.screen!,
            delays: [{ input: node('frame'), key: 'v/1/1' }],
        },
    };

    it('reads and stores a delay through a texture and a color target', () => {
        const { delays, textures, wgsl } = screenOf(loop);
        expect(delays).toEqual(['v/1/1']);
        expect(textures).toEqual([{ kind: 'delay', key: 'v/1/1' }]);
        expect(wgsl).toContain('@group(0) @binding(1) var tex_sampler');
        expect(wgsl).toContain(
            '@group(0) @binding(2) var tex_0: texture_2d<f32>;',
        );
        expect(wgsl).toContain('@location(0) picture: vec4f');
        expect(wgsl).toContain('@location(1) delay_0: vec4f');
        expect(wgsl).toContain('feedback_mirror(video_transform(uv, 1.01');
        expect(wgsl).toContain(
            'return FragOut(video_display(v1), clamp(v1, vec4f(0.0), vec4f(1.0)));',
        );
    });

    it('stores delays alone in a pass without a picture', () => {
        const { delays, screen } = compileVideoGraph({
            ...loop,
            delays: { ...loop.screen!, output: null },
            screen: null,
        });
        expect(screen).toBeNull();
        expect(delays!.wgsl).toContain('-> @location(0) vec4f');
        expect(delays!.wgsl).toContain(
            'return clamp(v1, vec4f(0.0), vec4f(1.0));',
        );
        expect(delays!.wgsl).not.toContain('video_display');
    });

    it('writes the same shader whatever the delay is called', () => {
        const renamed = withNode(loop, 'prev', {
            resource: { kind: 'delay', key: 'other/2/1' },
        });
        expect(screenOf(renamed).wgsl).toBe(screenOf(loop).wgsl);
    });

    it('binds no textures for a pass that reads none', () => {
        const { delays, textures, wgsl } = screenOf(stripes);
        expect(delays).toEqual([]);
        expect(textures).toEqual([]);
        expect(wgsl).not.toContain('texture_2d');
    });
});

describe('compileVideoGraph resources', () => {
    it('rejects a node without the resource its module reads', () => {
        expect(() =>
            compileVideoGraph(
                withNode(showing([prev, mixed], 'frame'), 'prev', {
                    resource: undefined,
                }),
            ),
        ).toThrow(/video node "prev".*module reads delay, got none/);
    });

    it('rejects a resource of another kind, and one on a module that reads none', () => {
        const resource = { kind: 'source', index: 0 } as const;
        expect(() =>
            compileVideoGraph(
                withNode(showing([prev, mixed], 'frame'), 'prev', { resource }),
            ),
        ).toThrow(/module reads delay, got source/);
        expect(() =>
            compileVideoGraph(withNode(stripes, 'x', { resource })),
        ).toThrow(/module reads no texture, got source/);
    });
});

describe('compileVideoGraph previews', () => {
    const previewing = (
        output: VideoValue,
        nodes = stripes.screen!.nodes,
    ): VideoGraph => ({
        ...stripes,
        previews: [
            {
                pass: {
                    delays: [],
                    label: 'a preview',
                    nodes,
                    output,
                } satisfies VideoPass,
            },
        ],
    });

    it('compiles each preview to a shader of its own, keeping its alpha', () => {
        const { previews, screen } = compileVideoGraph(
            previewing(node('wave')),
        );
        expect(previews).toHaveLength(1);
        expect(previews[0].pass.wgsl).toContain(
            'return clamp(v1, vec4f(0.0), vec4f(1.0));',
        );
        expect(previews[0].pass.wgsl).not.toContain('video_display');
        expect(screen!.wgsl).toBe(screenOf(stripes).wgsl);
    });

    it('previews a constant or a time input directly', () => {
        const wgslOf = (value: VideoValue) =>
            compileVideoGraph(previewing(value, [])).previews[0].pass.wgsl;
        expect(wgslOf({ kind: 'time' })).toContain(
            'return clamp(vec4f(vec3f(u.time), 1.0), vec4f(0.0), vec4f(1.0));',
        );
        expect(wgslOf(constant(0.25))).toContain(
            'return clamp(vec4f(vec3f(0.25), 1.0), vec4f(0.0), vec4f(1.0));',
        );
    });

    it('rejects a preview of a node its pass does not have', () => {
        expect(() => compileVideoGraph(previewing(node('nope')))).toThrow(
            /unknown or forward node "nope"/,
        );
    });
});

describe('compileVideoGraph audio history', () => {
    const wave = (id: string, row: number): VideoNode => ({
        id,
        kind: 'audioHistory',
        resource: { kind: 'history', row },
        inputs: { position: node('x'), samples: constant(512) },
    });
    const ramp: VideoNode = { id: 'x', kind: 'ramp', inputs: rampInputs };
    const histories = [
        { samples: 512, tap: 3, trigger: true },
        { samples: 512, tap: 4, trigger: false },
    ];
    const history = showing([ramp, wave('wave', 1)], 'wave', { histories });

    it('reads a row of the history texture, as the patch numbers it', () => {
        const { textures, wgsl } = screenOf(history);
        expect(textures).toEqual([{ kind: 'history', row: 1 }]);
        expect(wgsl).toContain(
            'history_sample(tex_0, 1, video_luma(v0), 512.0)',
        );
        expect(compileVideoGraph(history).histories).toEqual(histories);
    });

    it('binds one texture for every row, after those read before it', () => {
        const { textures, wgsl } = screenOf(
            showing(
                [
                    prev,
                    ramp,
                    wave('left', 0),
                    wave('right', 1),
                    {
                        ...mixed,
                        inputs: {
                            a: node('left'),
                            b: node('right'),
                            amount: node('prev'),
                        },
                    },
                ],
                'frame',
                { histories },
            ),
        );
        expect(textures.map(({ kind }) => kind)).toEqual(['delay', 'history']);
        expect(wgsl).toContain('history_sample(tex_1, 0,');
        expect(wgsl).toContain('history_sample(tex_1, 1,');
        expect(wgsl).not.toContain('tex_2');
    });

    it('rejects a row beyond the declared histories', () => {
        const resource = { kind: 'history', row: 2 } as const;
        expect(() =>
            compileVideoGraph(withNode(history, 'wave', { resource })),
        ).toThrow(/history 2 is out of range/);
    });
});

describe('compileVideoGraph warped inputs', () => {
    const warpGraph = showing(
        [
            { id: 'x', kind: 'ramp', inputs: rampInputs },
            {
                id: 'shifted',
                kind: 'pixelate',
                inputs: { input: node('x'), x: constant(8), y: constant(8) },
            },
        ],
        'shifted',
    );

    it('hands a warped input to the module as a function name', () => {
        const { wgsl } = screenOf(warpGraph);
        expect(wgsl).toContain(
            'fn node0(uv: vec2f) -> vec4f {\n    return vec4f(vec3f(uv.x), 1.0);',
        );
        expect(wgsl).toContain(
            'let v1: vec4f = node0(video_pixelate(uv, vec2f(8.0, 8.0)));',
        );
    });

    it('writes no functions for a graph without warps', () => {
        expect(screenOf(stripes).wgsl).not.toMatch(/fn node\d+\(/);
    });
});
