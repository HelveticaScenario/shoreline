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

The tree is written as Shoreline, with two additions: `_` is a hole, and code
that is commented out is still in the tree, switched off. A hole stops
its author's updates and nobody else's. Comments that hold no code are notes.

A name can be given a new value with `let` and `name = value`. Every such line
is a declaration in the tree, whichever word it starts with, and a name means
the nearest one above it. `naming.ts` picks the words when a patch is written:
the first line of a name says `let` if a later one gives it another value, and
`const` if none does. So taking out the first line, or two performers declaring
the same name, leaves code that runs.

A line inside a function can give a new value only to a name the function
declares. What a function did to a variable outside it would depend on when it
is called, so no one line of the patch would say what a name means, and one
performer's edits could not be told apart.

`kinds.ts` is the grammar: which pieces there are, what each holds and where it
fits. `parser.ts` reads any text at all and reports what it had to leave out.
`print.ts` writes a tree back, either whole or only the code that runs.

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
performer's own edits. If those leave a hole, or use a name only someone else's
waiting edit declares, it returns the `problems` and nothing changes: an update
plays all of a performer's work or none of it. Nobody else's code can refuse it,
finished or not.

An edit can also have no place yet, because it is inside code someone else has
still to play. Such edits are taken back one field at a time, which always ends
at something that plays, and are returned in `heldBack`.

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
- A `_` left in the text refuses Update, which says where it is.

## Limits

- The tree has no place for some code, such as a loop or a function that changes
  a variable outside it.
- The engine can still refuse an update the tree allows, such as one that leaves
  out an argument a module needs.

## Prior work

The code here is Shoreline's own; these ideas come from others.

- [Hazel](https://hazel.org/): holes, which keep an unfinished program whole. Hazel runs
  a program around its holes; here a hole refuses its author's update.
- [tylr](https://tylr.fun), Hazel's editor: typing almost as in plain text while
  the editor supplies what is missing.
- [Grove](https://arxiv.org/abs/2412.18116): a shared program as pieces with
  permanent IDs, whose edits can arrive in any order. Grove keeps conflicting
  edits for people to settle; here the latest wins.
- Fractional indexing, as David Greenspan describes it and the
  `fractional-indexing` package implements it: `order.ts` puts an item between two
  others without renumbering any.
- Edits ordered by logical clocks, and moves into oneself left out, are common in
  research on replicated trees.

## Tests

`__tests__/jam.test.ts` has performers type, delete, move and switch off code over a
network that delays and repeats, and checks both promises at every step. Set
`FUZZ_SEEDS` and `FUZZ_FROM` to run more of them.
