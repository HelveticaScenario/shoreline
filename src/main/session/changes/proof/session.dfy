include "texts.dfy"
include "edits.dfy"
include "controlEdits.dfy"
include "commits.dfy"
include "rebases.dfy"
include "rediffs.dfy"
include "marks.dfy"
include "stretches.dfy"
include "giveBacks.dfy"
include "reorders.dfy"
include "movedEdits.dfy"

/**
 * What holds in a session, for any text and any steps, whether or not anything
 * in it parses.
 */
module Session {
  import opened Texts
  import opened Edits
  import opened ControlEdits
  import opened Commits
  import opened Rebases
  import opened Rediffs
  import opened Marks
  import Stretches
  import GiveBacks
  import Reorders
  import MovedEdits

  /** Everything that happens to a buffer that plays. */
  datatype Step =
    /** `text` is typed over the text everyone sees from `start` to `end`. */
    | Edit(start: nat, end: nat, text: string, author: string, habits: Habits, told: State)
    /** A control that `author` moved writes `text` there. */
    | ControlEdit(start: nat, end: nat, text: string, author: string, habits: Habits, told: State)
    /** An update plays the changes `pick` picks. */
    | Commit(pick: Change -> bool)
    /** A control sets what plays from `from` to `to` to `value`. */
    | Rebase(from: nat, to: nat, value: string, owner: string, follows: Change -> bool)
    /** Changes `i` up to `j` are told as `cs`, before someone writes beside them. */
    | Rediff(i: nat, j: nat, first: nat, last: nat, cs: seq<Change>)
    /** What is remembered of edits that others took is told as `cs`. */
    | RediffTaken(cs: seq<Change>)
    /** `author` moved options past others, and holds with everyone else what `cs` says. */
    | Reorder(author: string, move: Reorders.Move, carried: seq<Stretches.Tiles>, cs: seq<Change>)
    /** Others are given back what they wrote of what `author` holds, as `cs` says. */
    | GiveBack(author: string, cs: seq<Change>)

  /** Whether a step changes the text everyone sees. */
  predicate IsWriting(step: Step) { step.Edit? || step.ControlEdit? }

  /** Whether a step is all that writing does, and nothing plays or moves. */
  predicate IsOfWriting(step: Step) { IsWriting(step) || step.Rediff? || step.RediffTaken? }

  predicate Can(s: State, step: Step) requires Valid(s) {
    match step
    case Edit(start, end, _, _, _, _) => start <= end <= |Text(s)|
    case ControlEdit(start, end, _, _, _, _) => start <= end <= |Text(s)|
    case Commit(_) => true
    case Rebase(from, to, _, _, _) => from <= to <= |s.playing|
    case Rediff(_, _, _, _, _) => true
    case RediffTaken(_) => true
    case Reorder(_, _, _, _) => true
    case GiveBack(_, _) => true
  }

  function Next(s: State, step: Step): (t: State)
    requires Valid(s) && Can(s, step)
    ensures Valid(t)
  {
    match step
    case Edit(start, end, text, author, habits, told) =>
      EditKeepsText(s, start, end, text, author, habits, told);
      Edits.Edit(s, start, end, text, author, habits, told)
    case ControlEdit(start, end, text, author, habits, told) =>
      ControlEditKeepsText(s, start, end, text, author, habits, told);
      ControlEdits.ControlEdit(s, start, end, text, author, habits, told)
    case Commit(pick) => CommitKeepsText(s, pick); Commits.Commit(s, pick)
    case Rebase(from, to, value, owner, follows) =>
      RebaseKeepsText(s, from, to, value, owner, follows);
      Rebases.Rebase(s, from, to, value, owner, follows)
    case Rediff(i, j, first, last, cs) =>
      RediffKeepsText(s, i, j, first, last, cs);
      Rediffs.Rediff(s, i, j, first, last, cs)
    case RediffTaken(cs) => Rediffs.RediffTaken(s, cs)
    case Reorder(author, move, carried, cs) =>
      Reorders.ReorderKeepsText(s, author, move, carried, cs);
      Reorders.Reorder(s, author, move, carried, cs)
    case GiveBack(author, cs) => GiveBacks.GiveBack(s, author, cs)
  }

  predicate CanAll(s: State, steps: seq<Step>)
    requires Valid(s)
    decreases |steps|
  {
    steps == [] || (Can(s, steps[0]) && CanAll(Next(s, steps[0]), steps[1..]))
  }

  function After(s: State, steps: seq<Step>): (t: State)
    requires Valid(s) && CanAll(s, steps)
    ensures Valid(t)
    decreases |steps|
  {
    if steps == [] then s else After(Next(s, steps[0]), steps[1..])
  }

  /** `text` with what a step writes in it. */
  function Written(text: string, step: Step): string {
    if IsWriting(step) && step.start <= step.end <= |text|
    then text[..step.start] + step.text + text[step.end..]
    else text
  }

  /** `text` with only what was typed, or written by a control, done to it. */
  function Typed(text: string, steps: seq<Step>): string
    decreases |steps|
  {
    if steps == [] then text else Typed(Written(text, steps[0]), steps[1..])
  }

  // What a step writes is all that it does to the text, and what plays is as it was.
  lemma WritingKeepsText(s: State, step: Step)
    requires Valid(s) && Can(s, step) && IsWriting(step)
    ensures Next(s, step).playing == s.playing
    ensures Text(Next(s, step)) == Text(s)[..step.start] + step.text + Text(s)[step.end..]
  {
    if step.Edit? {
      EditKeepsText(s, step.start, step.end, step.text, step.author, step.habits, step.told);
    } else {
      ControlEditKeepsText(s, step.start, step.end, step.text, step.author, step.habits, step.told);
    }
  }

  lemma StepWrites(s: State, step: Step)
    requires Valid(s) && Can(s, step)
    ensures Text(Next(s, step)) == Written(Text(s), step)
  {
    match step {
      case Commit(pick) => CommitKeepsText(s, pick);
      case Rebase(from, to, value, owner, follows) => RebaseKeepsText(s, from, to, value, owner, follows);
      case Rediff(i, j, first, last, cs) => RediffKeepsText(s, i, j, first, last, cs);
      case RediffTaken(_) =>
      case Reorder(author, move, carried, cs) => Reorders.ReorderKeepsText(s, author, move, carried, cs);
      case GiveBack(_, _) =>
      case _ => WritingKeepsText(s, step);
    }
  }

  // 1. Nothing is lost, and nothing is added: the text everyone sees is always
  // exactly what was typed and what controls wrote, whoever did either or played it.
  lemma NothingIsLost(s: State, steps: seq<Step>)
    requires Valid(s) && CanAll(s, steps)
    ensures Text(After(s, steps)) == Typed(Text(s), steps)
    decreases |steps|
  {
    if steps != [] {
      StepWrites(s, steps[0]);
      NothingIsLost(Next(s, steps[0]), steps[1..]);
    }
  }

  /**
   * Whether a step is none of yours: someone else types, or a control they moved
   * writes, neither in nor right beside an edit of yours that does not play yet,
   * and what they type gives you back none that someone took; or an update plays
   * that has none of your edits; or a control moves that no edit of yours is to;
   * or edits of someone else's, or any that are remembered, are told otherwise.
   * Rules 12 and 13 say what is yours once someone moves options or gives code back.
   */
  predicate IsOfOthers(s: State, step: Step, you: string)
    requires Valid(s) && Can(s, step)
  {
    match step
    case Edit(start, end, _, author, _, _) =>
      author != you && Elsewhere(s, start, end, you) && !GivesBack(s, Next(s, step), you)
    case ControlEdit(start, end, _, author, _, _) => author != you && Elsewhere(s, start, end, you)
    case Commit(pick) => forall c <- s.changes :: c.owner == you ==> !pick(c)
    case Rebase(from, to, _, owner, follows) => owner != you && forall c <- Under(s, from, to, follows).1 :: c.owner != you
    case Rediff(i, _, _, _, _) => i < |s.changes| ==> s.changes[i].owner != you
    case RediffTaken(_) => true
    case Reorder(_, _, _, _) => false
    case GiveBack(_, _) => false
  }

  predicate AreOfOthers(s: State, steps: seq<Step>, you: string)
    requires Valid(s) && CanAll(s, steps)
    decreases |steps|
  {
    steps == [] || (IsOfOthers(s, steps[0], you) && AreOfOthers(Next(s, steps[0]), steps[1..], you))
  }

  // 2. Your edits stay yours: whatever others do, you still hold each of your
  // edits, it still replaces the same code with the same, and you hold no other.
  lemma YoursStay(s: State, steps: seq<Step>, you: string)
    requires Valid(s) && CanAll(s, steps) && AreOfOthers(s, steps, you)
    ensures Pending(After(s, steps), you) == Pending(s, you)
    decreases |steps|
  {
    if steps != [] {
      match steps[0] {
        case Edit(start, end, text, author, habits, told) =>
          EditElsewhere(s, start, end, text, author, habits, told, you);
        case ControlEdit(start, end, text, author, habits, told) =>
          ControlEditElsewhere(s, start, end, text, author, habits, told, you);
        case Commit(pick) => CommitKeepsPending(s, pick, you);
        case Rebase(from, to, value, owner, follows) => RebaseKeepsPending(s, from, to, value, owner, follows, you);
        case Rediff(i, j, first, last, cs) => RediffKeepsPending(s, i, j, first, last, cs, you);
        case RediffTaken(_) =>
        case Reorder(_, _, _, _) =>
        case GiveBack(_, _) =>
      }
      YoursStay(Next(s, steps[0]), steps[1..], you);
    }
  }

  lemma YoursStayBy(s: State, step: Step, you: string)
    requires Valid(s) && Can(s, step) && IsOfOthers(s, step, you) && IsOfWriting(step)
    ensures Pick(Next(s, step).changes, IsBy(you)) == Pick(s.changes, IsBy(you))
  {
    if step.Rediff? {
      RediffKeepsPending(s, step.i, step.j, step.first, step.last, step.cs, you);
    } else if step.Edit? {
      EditElsewhere(s, step.start, step.end, step.text, step.author, step.habits, step.told, you);
    } else if step.ControlEdit? {
      ControlEditElsewhere(s, step.start, step.end, step.text, step.author, step.habits, step.told, you);
    }
  }

  // When they give you back an edit, you still hold all you held, and nothing but
  // that was not yours.
  lemma GivingBackTakesNothing(s: State, step: Step, you: string, c: Change)
    requires Valid(s) && Can(s, step) && step.Edit? && step.author != you && c.owner == you
    requires Elsewhere(s, step.start, step.end, you)
    ensures c in s.changes ==> c in Next(s, step).changes
    ensures c in Next(s, step).changes ==> c in s.changes || c in s.taken
  {
    if c in s.changes {
      EditTakesNothing(s, step.start, step.end, step.text, step.author, step.habits, step.told, c);
    }
    if c in Next(s, step).changes {
      EditGivesNothing(s, step.start, step.end, step.text, step.author, step.habits, step.told, c);
    }
  }

  // 3. What others type does not reach your update: it plays the same, to the
  // character, however much they type and however broken it is. Nor does what
  // their controls write, other than in your edits.
  lemma TypingNeverReachesYou(s: State, steps: seq<Step>, you: string)
    requires Valid(s) && CanAll(s, steps) && AreOfOthers(s, steps, you)
    requires forall step <- steps :: IsOfWriting(step)
    ensures After(s, steps).playing == s.playing
    ensures UpdateOf(After(s, steps), you) == UpdateOf(s, you)
    decreases |steps|
  {
    if steps != [] {
      WritingKeepsPlaying(s, steps[0]);
      YoursStayBy(s, steps[0], you);
      TypingNeverReachesYou(Next(s, steps[0]), steps[1..], you);
    }
  }

  lemma WritingKeepsPlaying(s: State, step: Step)
    requires Valid(s) && Can(s, step) && IsOfWriting(step)
    ensures Next(s, step).playing == s.playing
  {
    if IsWriting(step) { WritingKeepsText(s, step); }
  }

  // 4. Only updates and controls change what plays, and an update plays what
  // was playing with the changes it picks, and nothing typed since.
  lemma TypingNeverPlays(s: State, steps: seq<Step>)
    requires Valid(s) && CanAll(s, steps) && forall step <- steps :: IsOfWriting(step)
    ensures After(s, steps).playing == s.playing
    decreases |steps|
  {
    if steps != [] {
      WritingKeepsPlaying(s, steps[0]);
      TypingNeverPlays(Next(s, steps[0]), steps[1..]);
    }
  }

  // 5. After someone else's update plays, yours plays both: what theirs changed
  // and every edit of yours.
  lemma CommitAddsUp(s: State, pick: Change -> bool, you: string)
    requires Valid(s)
    ensures UpdateOf(Next(s, Commit(pick)), you) == Update(s, (c: Change) => pick(c) || c.owner == you)
  {
    var also := (who: string) => who == you;
    var t := Commits.Commit(s, pick);
    CommitKeepsOthers(s, pick, also);
    PickAgree(t.changes, By(also), IsBy(you));
    PickAgree(s.changes, (c: Change) => pick(c) || also(c.owner), (c: Change) => pick(c) || c.owner == you);
  }

  /** Whether two steps write the same, however each is told. */
  predicate IsSame(a: Step, b: Step) {
    IsWriting(a) && IsWriting(b) && a.start == b.start && a.end == b.end && a.text == b.text
  }

  /** The steps that write, without what is told otherwise between them. */
  function Writes(steps: seq<Step>): seq<Step>
    decreases |steps|
  {
    if steps == [] then []
    else (if IsWriting(steps[0]) then [steps[0]] else []) + Writes(steps[1..])
  }

  /** Whether everything in `steps` is written in the text there is by then. */
  predicate CanWrite(text: string, steps: seq<Step>)
    decreases |steps|
  {
    steps == [] || (
      && (IsWriting(steps[0]) ==> steps[0].start <= steps[0].end <= |text|)
      && CanWrite(Written(text, steps[0]), steps[1..])
    )
  }

  ghost predicate IsSameTyping(steps: seq<Step>, others: seq<Step>) {
    && (forall step <- steps :: IsOfWriting(step))
    && (forall step <- others :: IsOfWriting(step))
    && AreSame(Writes(steps), Writes(others))
  }

  predicate AreSame(steps: seq<Step>, others: seq<Step>)
    decreases |steps|
  {
    if steps == [] || others == [] then |steps| == |others|
    else IsSame(steps[0], others[0]) && AreSame(steps[1..], others[1..])
  }

  lemma OnlyWritesMatter(text: string, steps: seq<Step>)
    requires forall step <- steps :: IsOfWriting(step)
    ensures CanWrite(text, steps) == CanWrite(text, Writes(steps))
    ensures Typed(text, steps) == Typed(text, Writes(steps))
    decreases |steps|
  {
    if steps != [] {
      OnlyWritesMatter(Written(text, steps[0]), steps[1..]);
      if IsWriting(steps[0]) {
        assert Writes(steps)[1..] == Writes(steps[1..]);
      } else {
        assert Writes(steps) == Writes(steps[1..]);
      }
    }
  }

  lemma SameWrites(text: string, steps: seq<Step>, others: seq<Step>)
    requires AreSame(steps, others)
    ensures CanWrite(text, steps) == CanWrite(text, others)
    ensures Typed(text, steps) == Typed(text, others)
    decreases |steps|
  {
    if steps != [] {
      SameWrites(Written(text, steps[0]), steps[1..], others[1..]);
    }
  }

  // Whether steps can be taken depends on nothing but the text.
  lemma CanWriteIsCan(s: State, steps: seq<Step>)
    requires Valid(s) && forall step <- steps :: IsOfWriting(step)
    ensures CanAll(s, steps) == CanWrite(Text(s), steps)
    decreases |steps|
  {
    if steps != [] {
      assert steps[0] in steps;
      assert Can(s, steps[0]) == (IsWriting(steps[0]) ==> steps[0].start <= steps[0].end <= |Text(s)|);
      if Can(s, steps[0]) {
        StepWrites(s, steps[0]);
        CanWriteIsCan(Next(s, steps[0]), steps[1..]);
      }
    }
  }

  // Typing the same again leaves the same text, whatever it is typed over.
  lemma SameTypingDoesTheSame(s: State, since: seq<Step>, again: seq<Step>)
    requires Valid(s) && CanAll(s, since) && IsSameTyping(since, again)
    ensures DoesTheSame(s, since, again)
  {
    OnlyWritesMatter(Text(s), since);
    OnlyWritesMatter(Text(s), again);
    SameWrites(Text(s), Writes(since), Writes(again));
    CanWriteIsCan(s, since);
  }

  /** Whether `again` can be typed where `since` was, and leaves the same text. */
  ghost predicate DoesTheSame(s: State, since: seq<Step>, again: seq<Step>) requires Valid(s) {
    && (forall step <- again :: IsOfWriting(step))
    && CanWrite(Text(s), again)
    && Typed(Text(s), again) == Typed(Text(s), since)
  }

  // 6. An update that was asked for at `s` and lands once `since` was typed
  // plays what it was asked to, but for what `rebases` set, and leaves the text as
  // it is by then: `again` does to what was left of `s` what `since` did, in as
  // many edits or in fewer.
  lemma CommitLater(s: State, pick: Change -> bool, rebases: seq<Step>, since: seq<Step>, again: seq<Step>)
    requires Valid(s) && CanAll(s, since) && DoesTheSame(s, since, again)
    requires (forall step <- rebases :: step.Rebase?) && CanAll(Next(s, Commit(pick)), rebases)
    ensures var left := After(Next(s, Commit(pick)), rebases);
      && (rebases == [] ==> left.playing == Update(s, pick))
      && CanAll(left, again)
      && After(left, again).playing == left.playing
      && Text(After(left, again)) == Text(After(s, since))
  {
    var left := After(Next(s, Commit(pick)), rebases);
    CommitKeepsText(s, pick);
    RebasesKeepText(Next(s, Commit(pick)), rebases);
    CanWriteIsCan(left, again);
    NothingIsLost(s, since);
    NothingIsLost(left, again);
    TypingNeverPlays(left, again);
  }

  lemma RebasesKeepText(s: State, rebases: seq<Step>)
    requires Valid(s) && CanAll(s, rebases) && forall step <- rebases :: step.Rebase?
    ensures Text(After(s, rebases)) == Text(s)
    decreases |rebases|
  {
    if rebases != [] {
      assert rebases[0] in rebases;
      StepWrites(s, rebases[0]);
      RebasesKeepText(Next(s, rebases[0]), rebases[1..]);
    }
  }

  /**
   * Whether a change is one of yours, or does to the code that plays just what
   * one does, or nothing.
   */
  predicate IsYours(s: State, c: Change) {
    || c in s.changes + s.taken
    || IsNoCode(s.playing, c)
    || exists d <- s.changes + s.taken :: IsAsGood(s.playing, d, c)
  }

  // 7. Nobody can put code in your update: whatever others type, even in your
  // edits, every change you hold, or that is remembered as yours, you made, or
  // does to the code that plays just what one that you made does, or nothing.
  lemma NobodyGivesYouCode(s: State, steps: seq<Step>, you: string, c: Change)
    requires Valid(s) && CanAll(s, steps) && c.owner == you
    requires forall step <- steps :: step.RediffTaken? || (step.Edit? && step.author != you)
    requires c in After(s, steps).changes + After(s, steps).taken
    ensures IsYours(s, c)
    decreases |steps|
  {
    if steps != [] {
      var step := steps[0];
      assert step in steps;
      var t := Next(s, step);
      WritingKeepsPlaying(s, step);
      NobodyGivesYouCode(t, steps[1..], you, c);
      if IsNoCode(s.playing, c) { return; }
      var d :| d in t.changes + t.taken && (d == c || IsAsGood(s.playing, d, c));
      if d != c { assert IsAsGood(s.playing, d, c); }
      assert d.owner == you;
      if step.Edit? {
        EditGivesNothing(s, step.start, step.end, step.text, step.author, step.habits, step.told, d);
        assert d in s.changes + s.taken;
      } else if d !in s.changes + s.taken {
        if IsNoCode(s.playing, d) {
          if d != c { AsGoodAsNoCode(s.playing, d, c); }
          return;
        }
        var e :| e in s.taken && IsAsGood(s.playing, e, d);
        assert e in s.changes + s.taken;
        if d != c { AsGoodJoin(s.playing, e, d, c); }
      }
    }
  }

  // 8. A control that no edit of yours is to moves in your update too, and
  // changes nothing else in it.
  lemma ControlsReachYou(
    s: State, from: nat, to: nat, value: string, owner: string, follows: Change -> bool, you: string
  )
    requires Valid(s) && from <= to <= |s.playing|
    requires IsOfOthers(s, Rebase(from, to, value, owner, follows), you)
    ensures var was := UpdateOf(s, you);
      exists a: nat, b: nat :: a <= b <= |was| && was[a..b] == s.playing[from..to]
        && UpdateOf(Next(s, Rebase(from, to, value, owner, follows)), you) == was[..a] + value + was[b..]
  {
    var who := (each: string) => each == you;
    var t := Rebases.Rebase(s, from, to, value, owner, follows);
    assert Next(s, Rebase(from, to, value, owner, follows)) == t;
    RebaseReachesOthers(s, from, to, value, owner, follows, who);
    OfOne(s, who, you);
    OfOne(t, who, you);
  }

  // 9. A control never changes who holds the code. What `author`'s writes in edits
  // of others becomes one edit at most, by someone who held some of it, and every
  // other edit is as it was. Where nobody holds any of it, it is an edit of
  // `author`'s, and you hold what you held.
  lemma ControlsTakeNothing(s: State, step: Step, you: string)
    requires Valid(s) && step.ControlEdit? && Can(s, step) && you != step.author && you != Nobody
    ensures var (r, t) := (Around(s, step.start, step.end, step.habits), Next(s, step));
      if IsHeld(r.mid) then IsStillHeld(t.changes, r.left, r.mid, r.right)
      else Pick(t.changes, IsBy(you)) == Pick(s.changes, IsBy(you))
  {
    var ControlEdit(start, end, text, author, habits, told) := step;
    if IsHeld(Around(s, start, end, habits).mid) {
      ControlEditKeepsHolder(s, start, end, text, author, habits, told);
    } else {
      ControlEditLeavesOthers(s, start, end, text, author, habits, told, you);
    }
  }

  // 10. Telling edits otherwise changes nothing that anyone sees or plays, not
  // even the one whose they are.
  lemma RediffChangesNothing(s: State, step: Step, you: string)
    requires Valid(s) && step.Rediff? && Can(s, step)
    ensures Text(Next(s, step)) == Text(s) && Next(s, step).playing == s.playing
    ensures UpdateOf(Next(s, step), you) == UpdateOf(s, you)
  {
    var Rediff(i, j, first, last, cs) := step;
    var who := (each: string) => each == you;
    RediffKeepsText(s, i, j, first, last, cs);
    RediffKeepsUpdates(s, i, j, first, last, cs, who);
    OfOne(s, who, you);
    OfOne(Next(s, step), who, you);
  }

  // 11. Nothing but space, commas and braces of others' is in your update unless
  // you agreed to it: without those, it plays what is playing with your changes
  // made, those that are nobody's and those you agreed to.
  lemma OnlyMarksGoUnasked(
    s: State, pick: Change -> bool, source: string, agreed: Change -> bool, you: string
  )
    requires Valid(s)
    requires forall c <- s.changes :: pick(c) ==> c.owner == you || agreed(c) || IsUnasked(s, c)
    ensures var known := (c: Change) => pick(c) && (c.owner == you || agreed(c) || c.owner == Nobody);
      Code(Marked(s, pick, source)) == Code(Update(s, known))
  {
    var known := (c: Change) => pick(c) && (c.owner == you || agreed(c) || c.owner == Nobody);
    MarksAreNoCode(s.playing, s.changes, pick, known, 0, |s.playing|);
  }

  // 12. Reordering a call's options is nobody's edit. What plays has the same ones in
  // another order, and so does your update if someone else reorders them, with what
  // you are given back, unless your own code is broken before them. You hold each
  // edit that you held, to the same code, and gain only what was remembered as yours,
  // but for edits of commas and space. The update of whoever reorders them, with the
  // edits of those given any back, reads as it did, but for commas and space right in
  // braces.
  lemma MovingIsNoEdit(s: State, step: Step, you: string)
    requires Valid(s) && step.Reorder? && you != step.author && Next(s, step) != s
    ensures var (t, was) := (Next(s, step), Reorders.WasHeld(step.move));
      var held := Pick(was, IsBy(you));
      && Reorders.IsSameOptions(s.playing, t.playing)
      && Fits(held, 0, |s.playing|) && Reorders.IsSameFor(Read(s.playing, held, 0, |s.playing|), UpdateOf(t, you))
      && (held == Pick(s.changes, IsBy(you)) ==> Reorders.IsSameFor(UpdateOf(s, you), UpdateOf(t, you)))
      && IsNoLess(s, t, you) && IsNoMore(s, t, you)
      && GiveBacks.IsAuthorsSame(s, t, step.author, was)
  {
    var Reorder(author, move, carried, cs) := step;
    var (t, who) := (Next(s, step), Reorders.Only(you));
    Reorders.ReorderKeepsText(s, author, move, carried, cs);
    Reorders.ReorderPlaysTheSame(s, author, move, carried, cs);
    Reorders.ReorderKeepsYours(s, author, move, carried, cs, you);
    PickAgree(Reorders.WasHeld(move), By(who), IsBy(you));
    OfOne(s, who, you);
    OfOne(t, who, you);
    MovedEdits.ReorderKeepsEdits(s, author, move, carried, cs, you);
    var plain := State(move.q, cs, []);
    var some := GiveBacks.WithGiven(s, author, Reorders.WasHeld(move));
    assert Update(plain, By(some)) == Update(t, By(some));
  }

  /** Whether each edit that `you` hold in `s` you do in `t`, to the same code. */
  predicate IsNoLess(s: State, t: State, you: string) {
    multiset(MovedEdits.MadeBy(s.playing, s.changes, you)) <= multiset(MovedEdits.MadeBy(t.playing, t.changes, you))
  }

  /** Whether each that you hold or that is remembered as yours in `t` was in `s`, as many times. */
  predicate IsNoMore(s: State, t: State, you: string) {
    multiset(MovedEdits.MadeBy(t.playing, t.changes, you)) + multiset(MovedEdits.MadeBy(t.playing, t.taken, you))
      <= multiset(MovedEdits.MadeBy(s.playing, s.changes, you)) + multiset(MovedEdits.MadeBy(s.playing, s.taken, you))
  }

  // 13. Giving code back changes nothing that plays. You hold what you held if
  // someone else gives it back, and gain only edits that are remembered as yours, each
  // once. The update of whoever gives it back, with the edits of those given any,
  // reads as it did, but for commas and space right in braces.
  lemma GivingBackIsNoEdit(s: State, step: Step, you: string)
    requires Valid(s) && step.GiveBack? && you != step.author
    ensures var t := Next(s, step);
      && t.playing == s.playing && (forall c <- t.taken :: c in s.taken)
      && multiset(Pick(s.changes, IsBy(you))) <= multiset(Pick(t.changes, IsBy(you)))
      && (forall c <- t.changes :: c.owner == you ==>
            c in s.changes || (GiveBacks.IsIn(s.playing, c) && GiveBacks.IsRemembered(s.playing, c, s.taken)))
      && |Pick(t.changes, IsBy(you))| + |Pick(t.taken, IsBy(you))|
        == |Pick(s.changes, IsBy(you))| + |Pick(s.taken, IsBy(you))|
      && (t != s ==> GiveBacks.IsAuthorsSame(s, t, step.author, Pick(t.changes, IsNotBy(step.author))))
  {
    var (t, others) := (Next(s, step), IsNotBy(step.author));
    GiveBacks.GiveBackKeepsHeld(s, step.author, step.cs, you);
    PickIn(s.changes, others);
    PickIn(t.changes, others);
    GiveBacks.YoursOfOthers(s.changes, step.author, you);
    GiveBacks.YoursOfOthers(t.changes, step.author, you);
    PickLess(Pick(s.changes, others), Pick(t.changes, others), IsBy(you));
    if t != s {
      var some := GiveBacks.WithGiven(s, step.author, Pick(t.changes, others));
      assert Update(s.(changes := step.cs), By(some)) == Update(t, By(some));
    }
  }

  lemma PickLess(xs: seq<Change>, ys: seq<Change>, pick: Change -> bool)
    requires multiset(xs) <= multiset(ys)
    ensures multiset(Pick(xs, pick)) <= multiset(Pick(ys, pick))
  {
    forall c ensures multiset(Pick(xs, pick))[c] <= multiset(Pick(ys, pick))[c] {
      PickCounts(xs, pick, c);
      PickCounts(ys, pick, c);
      assert multiset(xs)[c] <= multiset(ys)[c];
    }
  }

  lemma PickCounts(cs: seq<Change>, pick: Change -> bool, c: Change)
    ensures multiset(Pick(cs, pick))[c] == if pick(c) then multiset(cs)[c] else 0
  {
    if cs != [] {
      assert cs == [cs[0]] + cs[1..];
      PickCounts(cs[1..], pick, c);
      assert multiset(cs) == multiset{cs[0]} + multiset(cs[1..]);
    }
  }

  lemma OfOne(s: State, who: string -> bool, you: string)
    requires Valid(s) && forall each :: who(each) == (each == you)
    ensures Update(s, By(who)) == UpdateOf(s, you)
  {
    PickAgree(s.changes, By(who), IsBy(you));
  }
}
