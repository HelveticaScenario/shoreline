import type {
    CompiledVideoPass,
    VideoGraph,
    VideoInputKind,
    VideoNode,
    VideoPass,
    VideoResource,
    VideoValue,
} from '../../../shared/video/videoGraph';
import {
    FIRST_TEXTURE_BINDING,
    REPEAT_SAMPLER_BINDING,
    SAMPLER_BINDING,
} from '../../../shared/video/uniformLayout';
import { VIDEO_MODULES } from './modules';
import { gray, LUMA_HELPER } from './modules/rgba';
import { scaledForm } from './modules/scaled';
import type { BoundResource, VideoModuleDef } from './modules/types';
import { drawnInputs, type ScaledColors } from './scaledColors';
import { type ColorStore, storedColor } from './storedColor';
import { checkEvaluations, textureKey } from './videoLimits';

/** What the WGSL of a node is made from. */
interface NodeRecord {
    index: number;
    node: VideoNode;
    def: VideoModuleDef;
    params: Record<string, string>;
    resource: BoundResource;
    /** The form of the module for colors scaled by their alpha, where the node has one. */
    scaled: ReturnType<typeof scaledForm>;
}

/** The WGSL of a node's value, as an RGBA `vec4f`. */
function emitRgba(
    { def, params, resource, scaled }: Omit<NodeRecord, 'index' | 'node'>,
    args: Record<string, string>,
): string {
    if (scaled) return scaled.emit(args, resource);
    const value = def.emit(args, params, resource);
    return def.output === 'gray' ? gray(value) : value;
}

function wgslFloat(value: number): string {
    if (!Number.isFinite(Math.fround(value))) {
        throw new Error(
            `video constant must be finite and within the f32 range, got ${value}`,
        );
    }
    const text = String(value);
    return /^-?\d+$/.test(text) ? `${text}.0` : text;
}

/** How many times a node's expression names each input. */
function inputUses(
    record: Parameters<typeof emitRgba>[0],
): Map<string, number> {
    const names = Object.keys(record.def.inputs);
    const token = (name: string) => `\u0000${name}\u0000`;
    const text = emitRgba(
        record,
        Object.fromEntries(names.map((name) => [name, token(name)])),
    );
    return new Map(
        names.map((name) => [name, text.split(token(name)).length - 1]),
    );
}

/** Checks that a node names a resource of the kind its module reads, and one the patch has. */
function checkResource(
    def: VideoModuleDef,
    resource: VideoResource | undefined,
    { histories, sampledSourceCount, scopes }: VideoGraph,
): void {
    if (def.resource !== resource?.kind) {
        throw new Error(
            `module reads ${def.resource ?? 'no texture'}, got ${resource?.kind ?? 'none'}`,
        );
    }
    const check = (kind: string, index: number, count: number) => {
        if (!Number.isInteger(index) || index < 0 || index >= count) {
            throw new Error(`${kind} ${index} is out of range`);
        }
    };
    switch (resource?.kind) {
        case 'history':
            return check(resource.kind, resource.row, histories.length);
        case 'source':
            return check(resource.kind, resource.index, sampledSourceCount);
        case 'scope':
            return check(resource.kind, resource.index, scopes.length);
    }
}

/**
 * Compiles one pass of `graph` to a WGSL module with a fullscreen-triangle
 * vertex stage and a fragment stage that evaluates every node per pixel. Its
 * first color target takes the picture, when it has one, held as `store` says, and
 * the rest the frame delays it stores. `colors` are the nodes of the patch whose
 * color is scaled by its alpha.
 *
 * The shader numbers its uniform slots, textures and nodes for itself, by first
 * use, so its text depends on the pass alone and a pass an edit leaves as it
 * was keeps its pipeline. Rows of the audio history are numbered for the
 * whole patch.
 */
export function compilePass(
    graph: VideoGraph,
    pass: VideoPass,
    store: ColorStore,
    colors: ScaledColors,
): CompiledVideoPass {
    const names = new Map<string, string>();
    const helpers = new Set<string>();
    /** Each node's WGSL statement, in dependency order. */
    const statements: string[] = [];
    /** The patch's slot behind each slot of this shader. */
    const slots: number[] = [];
    const textures: VideoResource[] = [];
    /** The WGSL name of each texture, by {@link textureKey}. */
    const textureNames = new Map<string, string>();

    /**
     * Each node as a function of the coordinate, `fn node<index>(uv) -> vec4f`, for
     * modules that re-evaluate an input at other coordinates. Written on
     * demand; the statement per node above is the same node at the pixel's own
     * coordinate, computed once and shared.
     */
    const records = new Map<string, NodeRecord>();
    /** Evaluations one call of each node's coordinate function costs, its inputs' included. */
    const callCosts = new Map<string, number>();
    let pixelCost = 0;
    const functions: string[] = [];
    const functionsDone = new Set<string>();
    const constantFunctions = new Map<string, string>();
    const isIn = (nodes: ReadonlySet<string>, value: VideoValue | undefined) =>
        value?.kind === 'node' && nodes.has(value.id);
    const checkNode = (id: string) => {
        if (!names.has(id)) throw new Error(`unknown or forward node "${id}"`);
    };

    /** A node's color, `rgba`, read whole or as its luma. */
    const readColor = (color: string, kind: VideoInputKind): string => {
        if (kind === 'rgba') return color;
        helpers.add(LUMA_HELPER);
        return `video_luma(${color})`;
    };

    /** The `f32` WGSL of an input that is not a node. */
    const number = (value: Exclude<VideoValue, { kind: 'node' }>): string => {
        if (value.kind === 'const') return wgslFloat(value.value);
        if (value.kind === 'time') return 'u.time';
        if (!(value.slot in graph.uniforms)) {
            throw new Error(`uniform slot ${value.slot} is out of range`);
        }
        let slot = slots.indexOf(value.slot);
        if (slot < 0) slot = slots.push(value.slot) - 1;
        return `u.slots[${slot >> 2}][${slot & 3}]`;
    };

    /** Where `resource` is bound, binding it on first use. */
    const bind = (resource: VideoResource): BoundResource => {
        const key = textureKey(resource);
        let texture = textureNames.get(key);
        if (texture === undefined) {
            texture = `tex_${textures.push(resource) - 1}`;
            textureNames.set(key, texture);
        }
        return { row: resource.kind === 'history' ? resource.row : 0, texture };
    };

    /** The WGSL for an input. */
    const resolve = (value: VideoValue, kind: VideoInputKind): string => {
        if (value.kind === 'node') {
            checkNode(value.id);
            return readColor(names.get(value.id)!, kind);
        }
        const level = number(value);
        return kind === 'number' ? level : gray(level);
    };

    /** An input read at the coordinate `uv` of the function it appears in. */
    const resolveInFunction = (
        value: VideoValue,
        kind: VideoInputKind,
    ): string => {
        if (value.kind !== 'node') return resolve(value, kind);
        checkNode(value.id);
        defineFunction(value.id);
        return readColor(`node${records.get(value.id)!.index}(uv)`, kind);
    };

    /** An input handed to a module as a function from coordinates to its color. */
    const resolveAsFunction = (value: VideoValue): string => {
        if (value.kind === 'node') {
            checkNode(value.id);
            defineFunction(value.id);
            return `node${records.get(value.id)!.index}`;
        }
        const expression = resolve(value, 'rgba');
        let name = constantFunctions.get(expression);
        if (name === undefined) {
            name = `k${constantFunctions.size}`;
            constantFunctions.set(expression, name);
            functions.push(
                `fn ${name}(uv: vec2f) -> vec4f {\n    return ${expression};\n}`,
            );
        }
        return name;
    };

    /**
     * The WGSL of each input of `node`: warped inputs as functions of the
     * coordinate, the rest through `read`.
     */
    function argsOf(
        node: VideoNode,
        def: VideoModuleDef,
        read: typeof resolve,
    ): Record<string, string> {
        const args: Record<string, string> = {};
        for (const [name, kind] of Object.entries(def.inputs)) {
            const value = node.inputs[name];
            if (value === undefined) throw new Error(`missing input "${name}"`);
            args[name] = def.warped?.includes(name)
                ? resolveAsFunction(value)
                : read(value, kind);
        }
        return args;
    }

    function defineFunction(id: string): void {
        if (functionsDone.has(id)) return;
        functionsDone.add(id);
        const record = records.get(id)!;
        const args = argsOf(record.node, record.def, resolveInFunction);
        functions.push(
            `fn node${record.index}(uv: vec2f) -> vec4f {\n    return ${emitRgba(record, args)};\n}`,
        );
    }

    pass.nodes.forEach((node, index) => {
        const def = VIDEO_MODULES[node.kind];
        if (def === undefined) {
            throw new Error(`unknown video module "${node.kind}"`);
        }
        if (names.has(node.id)) {
            throw new Error(`duplicate node id "${node.id}"`);
        }
        try {
            const args = argsOf(node, def, resolve);
            for (const name of Object.keys(node.inputs)) {
                if (!(name in def.inputs))
                    throw new Error(`unknown input "${name}"`);
            }
            const params: Record<string, string> = {};
            for (const [name, spec] of Object.entries(def.params ?? {})) {
                const chosen = node.params?.[name] ?? spec.default;
                if (!spec.values.includes(chosen)) {
                    throw new Error(
                        `param "${name}" must be one of ${spec.values.join(', ')}, got "${chosen}"`,
                    );
                }
                params[name] = chosen;
            }
            for (const name of Object.keys(node.params ?? {})) {
                if (!(name in (def.params ?? {})))
                    throw new Error(`unknown param "${name}"`);
            }
            checkResource(def, node.resource, graph);
            const drawnFrom = (nodes: ReadonlySet<string>) =>
                drawnInputs(def).filter((name) =>
                    isIn(nodes, node.inputs[name]),
                );
            const scaled = colors.scaled.has(node.id)
                ? scaledForm(
                      node.kind,
                      def,
                      drawnFrom(colors.scaled),
                      drawnFrom(colors.fading),
                      params,
                  )
                : null;
            const own =
                typeof def.helpers === 'function'
                    ? def.helpers(params)
                    : (def.helpers ?? []);
            for (const helper of scaled?.helpers ?? own) {
                helpers.add(helper);
            }
            const local = `v${index}`;
            const resource = node.resource
                ? bind(node.resource)
                : { row: 0, texture: '' };
            const record = { def, index, node, params, resource, scaled };
            records.set(node.id, record);
            let callCost = 1;
            let statementCost = 1;
            for (const [name, uses] of inputUses(record)) {
                const value = node.inputs[name];
                if (value.kind !== 'node') continue;
                const inputCost = uses * callCosts.get(value.id)!;
                callCost += inputCost;
                if (def.warped?.includes(name)) statementCost += inputCost;
            }
            callCosts.set(node.id, callCost);
            pixelCost += statementCost;
            const text = `    let ${local}: vec4f = ${emitRgba(record, args)};`;
            statements.push(text);
            names.set(node.id, local);
        } catch (error) {
            const message =
                error instanceof Error ? error.message : String(error);
            throw new Error(
                `video node "${node.id}" (${node.kind}): ${message}`,
                { cause: error },
            );
        }
    });

    checkEvaluations(pass.label, pixelCost);

    /** What each color target takes. */
    const targets: { name: string; value: string }[] = [];
    const stored = (value: VideoValue, as: ColorStore): string =>
        storedColor(
            resolve(value, 'rgba'),
            isIn(colors.scaled, value),
            isIn(colors.fading, value),
            as,
            helpers,
        );
    if (pass.output !== null) {
        targets.push({ name: 'picture', value: stored(pass.output, store) });
    }
    pass.delays.forEach(({ input }, k) => {
        // Each frame is held 0 to 1 per channel, as in Hydra's 8-bit buffers, so
        // values beyond that cannot build up through a loop.
        targets.push({ name: `delay_${k}`, value: stored(input, 'kept') });
    });

    const slotVecs = Math.max(1, Math.ceil(slots.length / 4));
    const single = targets.length === 1;
    const outputStruct = single
        ? ''
        : `
struct FragOut {
${targets.map(({ name }, k) => `    @location(${k}) ${name}: vec4f,`).join('\n')}
}
`;
    const result = single
        ? targets[0].value
        : `FragOut(${targets.map(({ value }) => value).join(', ')})`;
    const wgsl = `struct Uniforms {
    time: f32,
    resolution: vec2f,
    slots: array<vec4f, ${slotVecs}>,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(${SAMPLER_BINDING}) var tex_sampler: sampler;
@group(0) @binding(${REPEAT_SAMPLER_BINDING}) var repeat_sampler: sampler;
${textures.map((_, k) => `@group(0) @binding(${FIRST_TEXTURE_BINDING + k}) var tex_${k}: texture_2d<f32>;\n`).join('')}${outputStruct}${[...helpers].map((h) => `\n${h}\n`).join('')}${functions.map((f) => `\n${f}\n`).join('')}
@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) frag: vec4f) -> ${single ? '@location(0) vec4f' : 'FragOut'} {
    let uv = vec2f(frag.x / u.resolution.x, 1.0 - frag.y / u.resolution.y);
${statements.map((s) => `${s}\n`).join('')}    return ${result};
}
`;
    return {
        delays: pass.delays.map(({ key }) => key),
        label: pass.label,
        slots,
        textures,
        wgsl,
    };
}
