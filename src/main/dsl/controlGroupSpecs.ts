import type { ControlGroupSpec, PatchGraph } from '@modular/core';
import type { SliderDefinition } from '../../shared/dsl/sliderTypes';
import type { ButtonDefinition } from '../../shared/dsl/buttonTypes';

function buildControlGroupSpecs(
    sliders: readonly SliderDefinition[],
    buttons: readonly ButtonDefinition[],
    groups: readonly { group: string[]; label: string }[],
): ControlGroupSpec[] {
    const byKey = new Map<string, ControlGroupSpec>();
    const ensureGroup = (path: readonly string[]): ControlGroupSpec | null => {
        if (path.length === 0) {
            return null;
        }
        const key = JSON.stringify(path);
        let spec = byKey.get(key);
        if (!spec) {
            spec = { controlModuleIds: [], path: [...path] };
            byKey.set(key, spec);
        }
        return spec;
    };
    for (const g of groups) {
        ensureGroup([...g.group, g.label]);
    }
    for (const control of [...sliders, ...buttons]) {
        const spec = ensureGroup(control.group);
        if (spec) {
            spec.controlModuleIds.push(control.moduleId);
        }
    }
    return [...byKey.values()];
}

/**
 * Sets `patch.controlGroups` to the control group hierarchy and each group's
 * controls, leaving it unset when no control is grouped.
 */
export function attachControlGroups(
    patch: PatchGraph,
    controls: {
        sliders: readonly SliderDefinition[];
        buttons: readonly ButtonDefinition[];
        groups: readonly { group: string[]; label: string }[];
    },
): void {
    const controlGroups = buildControlGroupSpecs(
        controls.sliders,
        controls.buttons,
        controls.groups,
    );
    if (controlGroups.length > 0) {
        patch.controlGroups = controlGroups;
    }
}
