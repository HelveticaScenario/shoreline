import type { ModuleSpec, PatchGraph } from '@modular/core';

type Cable = { module: string; type: 'cable' };

/**
 * What bus `a` (index 0) or `b` (index 1) mixes, as `stages` or
 * `stages@level` per send. `stages` names each mixer stage the send passed
 * through, its own track first and then each group it plays into, as
 * `kick>drums>kit`; each stage is a gain gated by that track's mute and solo.
 * Each bus is found from the filter chained on it.
 */
export function busSends(patch: PatchGraph, index: number): string[] {
    const byId = new Map(patch.modules.map((m) => [m.id, m]));
    const filter = patch.modules.find(
        (m) => m.moduleType === (index === 0 ? '$lpf' : '$hpf'),
    )!;
    const source = (cables: unknown) =>
        byId.get((cables as Cable[])[0].module)!;
    /** The track whose mute gate `module` is, if it is one. */
    const gateOf = (module: ModuleSpec) => {
        if (module.moduleType !== '$amp') {
            return null;
        }
        const cables = module.params.factor;
        if (!Array.isArray(cables) || cables[0]?.type !== 'cable') {
            return null;
        }
        const factor = source(cables).id;
        return factor.startsWith('__vuSlew_')
            ? factor.slice('__vuSlew_'.length)
            : null;
    };
    const stages = (id: string) => {
        const names: string[] = [];
        let module = byId.get(id)!;
        for (let name = gateOf(module); name !== null; name = gateOf(module)) {
            names.push(name);
            module = source(module.params.input);
            while (!module.id.startsWith('__vuTap_') && !gateOf(module)) {
                module = source(module.params.input);
            }
        }
        return names.length > 0 ? names.reverse().join('>') : id;
    };
    const lanes = source(filter.params.input);
    if (lanes.moduleType !== '$setLanes') {
        return [];
    }
    const mix = source(lanes.params.input);
    const inputs = (mix.params as { inputs: (Cable | Cable[])[] }).inputs;
    return inputs.map((input) => {
        const cable = Array.isArray(input) ? input[0] : input;
        const from = byId.get(cable.module)!;
        if (from.moduleType !== '$amp' || gateOf(from) !== null) {
            return stages(from.id);
        }
        const { input: sent, factor } = from.params as {
            input: Cable[];
            factor: unknown;
        };
        // A numeric level is a dial's _smoothControl, shown by its value.
        const control = Array.isArray(factor)
            ? byId.get((factor as Cable[])[0]?.module)
            : undefined;
        const level =
            control?.moduleType === '_smoothControl'
                ? control.params.value
                : factor;
        return `${stages(sent[0].module)}@${JSON.stringify(level)}`;
    });
}
