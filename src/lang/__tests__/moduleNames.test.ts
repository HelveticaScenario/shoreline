import { expect, test } from 'vitest';
import { buildScopes, moduleNames, parseShoreline } from '@shoreline/lang';

test('a module name ignores what sits between the dots, and casts', () => {
    const namesOf = (text: string) => {
        const { program } = parseShoreline(text, { recover: false });
        const [statement] = program.body;
        return statement.type === 'ExpressionStatement'
            ? moduleNames(statement.expression, buildScopes(program))
            : null;
    };
    const voice = namesOf('$tr808\n  // voice\n  .kick');
    expect(voice?.direct).toBe('$tr808.kick');
    expect(voice?.methods.map(({ name }) => name)).toEqual(['kick']);
    expect(namesOf('($tr808 as any).kick')?.direct).toBe('$tr808.kick');
    const chained = namesOf('f().mi.chorus');
    expect(chained?.direct).toBeNull();
    expect(chained?.methods.map(({ name }) => name)).toEqual([
        'chorus',
        'mi.chorus',
    ]);
});

test('a name the patch declares is no module', () => {
    const { program } = parseShoreline('const $osc = { sine: 1 }; $osc.sine');
    const statement = program.body[1];
    expect(
        statement.type === 'ExpressionStatement' &&
            moduleNames(statement.expression, buildScopes(program)).direct,
    ).toBeNull();
});
