import type { PatchGraph } from '@modular/core';
import type { VuMeterDef } from '../../../shared/dsl/vuMeterTypes';
import { runPatch } from './runPatch';

/** The graph the app plays for `source`. */
export function execPatch(source: string): PatchGraph {
    return runPatch(source).patch;
}

/** The modules of `moduleType` the patch builds, without the VU meter chain
 *  (`__vu*` ids) the output stage adds per track. */
export function findModules(patch: PatchGraph, moduleType: string) {
    return patch.modules.filter(
        (m) => m.moduleType === moduleType && !m.id.startsWith('__vu'),
    );
}

/** The params of the first module of `moduleType`, without argument spans. */
export function params(
    patch: PatchGraph,
    moduleType: string,
): Record<string, unknown> {
    const [module] = findModules(patch, moduleType);
    if (!module) {
        throw new Error(`the patch builds no ${moduleType}`);
    }
    return stripSpans(module.params) as Record<string, unknown>;
}

/** A cable from lane `lane` of `module`'s `port`, as a param holds it. */
export function cable(module: string, port = 'output', lane = 0) {
    return { lane, module, port, type: 'cable' };
}

/** `value` without its `__argument_spans`, which depend on the source text
 *  rather than the graph. */
export function stripSpans(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(stripSpans);
    }
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) {
            if (k !== '__argument_spans') {
                out[k] = stripSpans(v);
            }
        }
        return out;
    }
    return value;
}

/** $signal modules the DSL lifted from plain values, without the built-in
 *  I/O signals and the VU mute gates. */
export function liftedSignals(patch: PatchGraph) {
    const builtIns = new Set(['ROOT_INPUT', 'ROOT_OUTPUT']);
    return patch.modules.filter(
        (m) =>
            m.moduleType === '$signal' &&
            !builtIns.has(m.id) &&
            !m.id.startsWith('__vu'),
    );
}

/** The modules the patch builds besides the built-in clock and I/O. */
export function userModules(patch: PatchGraph) {
    const builtIns = new Set(['ROOT_CLOCK', 'ROOT_INPUT', 'ROOT_OUTPUT']);
    return patch.modules.filter((m) => !builtIns.has(m.id));
}

/** The types of the modules that the meter of track `key` reads, through any cables. */
export function heard(patch: PatchGraph, key: string): Set<string> {
    const byId = new Map(patch.modules.map((m) => [m.id, m]));
    const meter = (patch.vuMeters as unknown as VuMeterDef[]).find(
        (m) => m.key === key,
    )!;
    const types = new Set<string>();
    const seen = new Set<string>();
    const visit = (id: string) => {
        const module = byId.get(id);
        if (!module || seen.has(id)) {
            return;
        }
        seen.add(id);
        types.add(module.moduleType);
        JSON.stringify(module.params, (_key, value: unknown) => {
            const link = value as { type?: string; module?: string } | null;
            if (link?.type === 'cable' && link.module) {
                visit(link.module);
            }
            return value;
        });
    };
    visit(meter.moduleId);
    return types;
}
