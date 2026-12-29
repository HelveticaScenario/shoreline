/**
 * Makes reading each name of `messages` from `object` an error with its message.
 * Nothing that lists the members of `object` finds them.
 */
export function refuseMembers<T extends object>(
    object: T,
    messages: ReadonlyMap<string, string>,
): T {
    for (const [name, message] of messages) {
        Object.defineProperty(object, name, {
            get() {
                throw new Error(message);
            },
        });
    }
    return object;
}
