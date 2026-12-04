const COMMAND_DESCRIPTION =
    'The command to run. Start it with "-" to remove a binding; null turns the key off.';

/**
 * JSON schema of the user's keybindings.json, as Main reads it: an entry the
 * schema rejects is one Main drops.
 */
export const KEYBINDINGS_SCHEMA = {
    items: {
        // Only a command that is no string is held to this branch, so null is
        // never suggested among the command ids.
        else: {
            properties: {
                command: {
                    description: COMMAND_DESCRIPTION,
                    errorMessage:
                        'Incorrect type. Expected a command id or null.',
                    type: 'null',
                },
            },
        },
        if: {
            properties: {
                command: { description: COMMAND_DESCRIPTION, type: 'string' },
            },
        },
        properties: {
            args: {
                description: 'Passed to the command as it is.',
            },
            key: {
                description:
                    'Keys in VS Code syntax, such as "cmd+k", with the chords of a sequence separated by spaces.',
                minLength: 1,
                type: 'string',
            },
            when: {
                description:
                    'The binding works only while this is true. Uses && || ! == != and ( ).',
                type: 'string',
            },
        },
        required: ['key', 'command'],
        type: 'object',
    },
    type: 'array',
};
