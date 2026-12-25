# Whose edit is whose

Performers in a session type in one text at once, and any of it can be broken at
any time. This is what tells their edits apart, so that one performer's code,
broken or not, never affects another's update. That is proved, not only tested.

**Covers:** `src/main/session/changes/`, `scripts/prove/`

## The model

A buffer is the text that plays and a list of **changes** to it that do not play
yet. A change is a stretch of the playing text, what it reads as instead, and
the one performer who holds it. The text everyone sees is the playing text with
every change made. An update is the playing text with its sender's changes made.

Nobody's edits are ever undone to work out an update, so nothing has to parse
for one to be worked out.

`changes.ts` holds this and nothing else. It has three ways to a new state:

- **`type`**: someone edits the text. The edit becomes their change. If it is in
  or right beside a change of someone else's, it can take that one over.
- **`play`**: an update lands. Its changes are playing, and the rest stay.
- **`move`**: a control changes what plays.

## What is proved

`proof/session.dfy` states it, for every text, every edit and any number of
steps:

1. **Nothing is lost.** The text is always exactly what was typed.
2. **Your edits stay yours** while others type anywhere but in or right beside
   them, land updates or move controls. Each still replaces the same code with
   the same.
3. **What others type never reaches your update.** It plays the same, to the
   character.
4. **Typing never changes what plays.**
5. **Updates add up.** After someone else's lands, yours plays both.
6. **An update can land late.** It plays what it was asked to, and what was typed
   since is still in the text and still waiting.
7. **Nobody can put code in your update** by typing, even in your edits.
8. **A control reaches everyone.** Its new value is in every update that has no
   edit to it, and changes nothing else there.

An edit of yours in code that someone else deletes goes with that code. The buffer
remembers it (`taken`), and it is yours again if they put the code back.

The proof is in [Dafny](https://dafny.org), about its own copy of the functions in
`changes.ts`. `pnpm prove` checks the proof, checks that it assumes nothing,
and runs both copies side by side on random steps to check that they do the same.
Run it after any change to `changes.ts` or `proof/`. The unit tests do not.

`proof/texts.dfy` is about texts with changes to them, `proof/edits.dfy` about
`type`, `proof/landings.dfy` about `play` and `proof/controls.dfy` about `move`.

## What is not proved

Everything that reads the language is outside the proof, so a mistake in it can
divide edits badly but cannot break the rules above:

- **How an edit is told.** `typing.ts` picks which changes an edit joins, then
  offers a tidier way to tell the result: `placing.ts` says which side of a
  deletion new code goes, `settle.ts` divides an author's changes into one for
  each thing they edited (`units.ts`, `dividing.ts`, `hunks.ts`), and
  `telling.ts` holds the ways to retell them. `type` takes it only if the text
  is the same and nobody gained or lost a change by it (`isFair`), and keeps the
  plain change otherwise.
- **What a claim is.** A track or a module that has never played is one change, so
  whoever edits any of it takes all of it. So is a chain whose modules someone
  put in another order. In code that plays, each value is its own.
- **Whether an update can play.** `needs.ts` refuses one whose own code does not
  parse, and finds the changes of others that it makes no sense without.
  Nothing of anyone else's plays unless the sender asks to bring it in.
- **What is outlined.** `owners.ts` says who holds each part of a statement.
- **What a control changed.** `moments.ts` works out the moves from the
  statements that play. It also holds the buffer as it was when each update was
  asked for, and types what came after on top once it lands.

`src/main/session/__tests__/brokenCode.test.ts` checks rule 3 through all of
this, and `src/main/session/__tests__/facetFuzz.test.ts` and
`src/main/session/__tests__/trackFuzz.test.ts` check who ends up holding what.
