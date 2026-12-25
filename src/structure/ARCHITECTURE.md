# Structural Editing

Completes what is typed, so that a patch still parses after most keys. It is on
while Structural Editing is on in the settings, and in every file shared in a
session. Files stay ordinary Shoreline: a `_` marks code still to be written, and
nothing else is added to the language.

It only helps whoever is typing. That one performer's code never affects
another's update does not depend on it: see
[whose edit is whose](../main/session/changes/ARCHITECTURE.md).

**Covers:** `src/structure/`

## An edit

`src/renderer/components/patchEditor/structuralEdits.ts` hands each edit to
`settle.ts`, which completes it or leaves it.

- `typing.ts` works on the statements the edit touches, and those around them
  stay as they are. It tries what the edit could mean, the likeliest first, and
  takes the first that `@shoreline/lang` parses, with a `_` at the caret where
  code is missing.
- `guard.ts` says what an edit could mean: closing a bracket, putting it around
  the code after it, or stepping over what is there. `marks.ts` pairs brackets
  and quotes, `commentMarks.ts` comments, and `tokens.ts` reads any text at all.
- An edit that nothing completes stays as it was made, and the editor marks where
  it stops making sense. Its brackets and quotes are still closed where they can
  be, so the statements around it are read as before and typing in them is
  completed as usual. Only a paste is taken back instead, all of it.
- A key typed at a `_` takes its place. `holes.ts` finds them for the editor.
- A statement that does not parse, such as one in an old file, takes any edit.
- A `_` left in the text refuses Update, which says where it is.

## Prior work

The code here is Shoreline's own; these ideas come from others.

- [Hazel](https://hazel.org/): holes, which keep an unfinished program whole. Hazel
  runs a program around its holes; here a hole refuses its author's update.
- [tylr](https://tylr.fun), Hazel's editor: typing almost as in plain text while
  the editor supplies what is missing.
