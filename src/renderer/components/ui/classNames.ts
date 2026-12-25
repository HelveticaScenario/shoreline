/** Joins the class names that apply, leaving out the empty ones. */
export function classNames(
    ...names: readonly (string | false | undefined)[]
): string {
    return names.filter(Boolean).join(' ');
}
