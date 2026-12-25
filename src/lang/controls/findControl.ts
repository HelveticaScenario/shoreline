/** What tells a control or control group apart from the others in its code. */
export interface ControlName {
    callStart: number;
    label: string;
    group: string[];
}

/** A key only one control, or one group, of a patch has. */
export function controlKey({
    group,
    label,
}: Pick<ControlName, 'group' | 'label'>): string {
    return JSON.stringify([...group, label]);
}

/**
 * The one of `current`, read from the code just now, that `control` is: the
 * one with its label and groups, or with its place if they were edited. A
 * control at its place that is another of the panel's `shown` ones is not it.
 */
export function findControl<C extends ControlName>(
    current: readonly C[],
    control: ControlName,
    shown: readonly ControlName[],
): C | undefined {
    const key = controlKey(control);
    const found = current.find((c) => controlKey(c) === key);
    if (found) {
        return found;
    }
    const placed = current.find((c) => c.callStart === control.callStart);
    const taken =
        placed && shown.some((s) => controlKey(s) === controlKey(placed));
    return taken ? undefined : placed;
}
