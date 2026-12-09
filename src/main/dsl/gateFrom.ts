import {
    BaseCollection,
    DeferredModuleOutput,
    type GraphBuilder,
    ModuleOutput,
} from './GraphBuilder';
import { outputSetOf } from './outputResolution';
import { chooseOutput } from '../../shared/dsl/outputResolutionRule';

/**
 * The `_gate` of the module playing each lane of `source`, lane for lane:
 * what a gate input marked `gateFrom` reads when a patch leaves it unset.
 * `undefined` unless every lane comes from a module with a gate output named
 * `gate`, so a lane from a constant or a gateless module leaves the input
 * unpatched.
 */
export function sourceGates(
    builder: GraphBuilder,
    source: unknown,
): ModuleOutput[] | undefined {
    const values = Array.isArray(source) ? source : [source];
    // A param the factory leaves unresolved, such as `$quantizer`'s `scale`,
    // can still hold a module's root: it reads as the root's pitch.
    const lanes = values.flatMap((v) => {
        const set = outputSetOf(v);
        const value = set ? set.values[chooseOutput(set.outputs, 'pitch')] : v;
        return value instanceof BaseCollection ? value.items : [value];
    });
    if (lanes.length === 0) {
        return undefined;
    }
    const gates: ModuleOutput[] = [];
    for (const lane of lanes) {
        if (
            !(lane instanceof ModuleOutput) ||
            lane instanceof DeferredModuleOutput
        ) {
            return undefined;
        }
        const gate = builder
            .schemaOf(lane.moduleId)
            ?.outputs.find((o) => o.name === 'gate' && o.outputType === 'gate');
        if (!gate) {
            return undefined;
        }
        gates.push(
            new ModuleOutput(
                builder,
                lane.moduleId,
                'gate',
                gate.polyphonic ? lane.lane : 0,
            ),
        );
    }
    return gates;
}
