# The patch tree

A patch as a tree that several performers edit at once. Whatever they do, in
whatever order it reaches each of them, two things hold:

- **The patch is never broken.** Every state prints as code that parses.
- **An update plays one performer's edits.** It holds what was playing plus
  their own changes, and nothing anyone else has yet to play.

The editor uses it for one performer while Structural Editing is on in the
settings. Files stay ordinary Shoreline, and sessions work on text. It depends only on `@shoreline/lang`, and uses no Node, Electron or DOM
API.

**Covers:** `src/structure/`

## The language

The tree holds Shoreline with the TypeScript taken out:

- `name = value` and `name(a, b) = value` declare. A name means the nearest
  declaration above it, so a name can be declared again.
- `label: value` is a track, and any call can be a line of its own.
- `_` is a hole. A hole never plays: what was playing there goes on.
- Code that is commented out is still in the tree, switched off. Comments that
  hold no code are notes.

`kinds.ts` is the grammar: which pieces there are, what each holds and where it
fits. `parser.ts` reads any text at all, today's Shoreline included, and
reports what it had to leave out. `print.ts` writes a tree back, either as this
language or as the Shoreline the app compiles; for the second, `redeclare.ts`
gives repeated names names of their own.

## An edit

1. `guard.ts` turns what was typed into text that is whole, by closing
   brackets, stepping over what is there or refusing the edit.
2. `replica.ts` parses only the lines that were edited, so no edit can reach
   into the lines around them.
3. `diff.ts` compares them with the tree and makes edits (`ops.ts`), each of
   one field of one node: its value, its place, or whether it is off. Code that
   moved keeps its nodes, so what others do to it follows it.
4. Every copy adds the edits to its log and builds the tree from it
   (`tree.ts`). For each field the latest edit wins, by a clock all copies
   agree on.

`buildTree` accepts any edits: it leaves out a node that does not fit and a
move into itself. This is why no merge can fail.

## An update

`composeRun` (`run.ts`) builds what plays from what is playing and the
performer's own edits. Then it takes back, one field at a time, the edits that
leave a hole or use a name only someone else's waiting edit declares. What
plays has no holes, so this always ends at something that does. The edits taken
back are returned in `heldBack`.

An update also settles the performer's edits to code that is not playing yet,
so two performers who built something together each update once. A few edits
only make sense together, such as one performer moving code into a call the
other has just put around it. Those wait until both update as one, which
`composeRun` does for any number of authors.

## In the editor

`src/renderer/components/patchEditor/structuralEdits.ts` hands each edit to
`settle.ts`, which completes it, leaves it or takes it back.

- `typing.ts` does this for Shoreline text. It tries what the edit could mean,
  the likeliest first, and takes the first that `@shoreline/lang` parses, with a
  `_` at the caret where code is missing. It works on the statements the edit
  touches, and those around them stay as they are.
- A key typed at a `_` takes its place. `holes.ts` finds them for the editor.
- A patch that does not parse, such as an old file, takes any edit, until it
  parses.
- `playable.ts` decides what Update runs. Where a `_` is left, it builds a run as
  above from what is playing and the text. The editor's text is sent along, so
  errors and scopes land in it.

## Limits

- Shoreline text declares each name once, so the editor does not offer a second
  `const` of a name.
- A patch with code the tree has no place for, such as a loop, runs as written,
  so a `_` in it is an error.

- One value, such as a pattern or a string, is one field: when two performers
  change the same one at once, the later edit wins whole.
- The log keeps every author's last edit of every field, deleted code included.

## Tests

`__tests__/jam.test.ts` has performers type, delete, move and switch off code over a
network that delays and repeats, and checks both promises at every step. Set
`FUZZ_SEEDS` and `FUZZ_FROM` to run more of them.
