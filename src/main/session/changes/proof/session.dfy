include "texts.dfy"
include "edits.dfy"
include "landings.dfy"
include "controls.dfy"

/**
 * What holds in a session, for any text and any steps, whether or not anything
 * in it parses.
 */
module Session {
  import opened Texts
  import opened Edits
  import opened Landings
  import opened Controls

  /** Everything that happens to a buffer that plays. */
  datatype Step =
    /** `text` is typed over the text everyone sees from `start` to `end`. */
    | Typing(start: nat, end: nat, text: string, author: string, habits: Habits, told: State)
    /** An update plays the changes `pick` picks. */
    | Landing(pick: Change -> bool)
    /** A control sets what plays from `from` to `to` to `value`. */
    | Control(from: nat, to: nat, value: string, owner: string)

  predicate Can(s: State, step: Step) requires Valid(s) {
    match step
    case Typing(start, end, _, _, _, _) => start <= end <= |Text(s)|
    case Landing(_) => true
    case Control(from, to, _, _) => from <= to <= |s.playing|
  }

  function Next(s: State, step: Step): (t: State)
    requires Valid(s) && Can(s, step)
    ensures Valid(t)
  {
    match step
    case Typing(start, end, text, author, habits, told) =>
      TypeKeepsText(s, start, end, text, author, habits, told);
      Type(s, start, end, text, author, habits, told)
    case Landing(pick) => PlayKeepsText(s, pick); Play(s, pick)
    case Control(from, to, value, owner) =>
      MoveKeepsText(s, from, to, value, owner);
      Move(s, from, to, value, owner)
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

  /** `text` with only what was typed done to it. */
  function Typed(text: string, steps: seq<Step>): string
    decreases |steps|
  {
    if steps == [] then text
    else match steps[0]
      case Typing(start, end, typed, _, _, _) =>
        if start <= end <= |text| then Typed(text[..start] + typed + text[end..], steps[1..]) else text
      case _ => Typed(text, steps[1..])
  }

  // 1. Nothing is lost, and nothing is added: the text everyone sees is always
  // exactly what was typed, whoever typed it, played it or moved a control.
  lemma NothingIsLost(s: State, steps: seq<Step>)
    requires Valid(s) && CanAll(s, steps)
    ensures Text(After(s, steps)) == Typed(Text(s), steps)
    decreases |steps|
  {
    if steps != [] {
      match steps[0] {
        case Typing(start, end, text, author, habits, told) =>
          TypeKeepsText(s, start, end, text, author, habits, told);
        case Landing(pick) => PlayKeepsText(s, pick);
        case Control(from, to, value, owner) => MoveKeepsText(s, from, to, value, owner);
      }
      NothingIsLost(Next(s, steps[0]), steps[1..]);
    }
  }

  /**
   * Whether a step is none of yours: someone else types, neither in nor right
   * beside an edit of yours that does not play yet, or an update plays that has
   * none of your edits, or a control moves that no edit of yours is to.
   */
  predicate IsOfOthers(s: State, step: Step, you: string)
    requires Valid(s) && Can(s, step)
  {
    match step
    case Typing(start, end, _, author, _, _) => author != you && Elsewhere(s, start, end, you)
    case Landing(pick) => forall c <- s.changes :: c.owner == you ==> !pick(c)
    case Control(from, to, _, owner) => owner != you && forall c <- Under(s, from, to).1 :: c.owner != you
  }

  predicate AreOfOthers(s: State, steps: seq<Step>, you: string)
    requires Valid(s) && CanAll(s, steps)
    decreases |steps|
  {
    steps == [] || (IsOfOthers(s, steps[0], you) && AreOfOthers(Next(s, steps[0]), steps[1..], you))
  }

  /** Nothing of yours is in code that someone else deleted. */
  predicate NoneTaken(s: State, you: string) { forall c <- s.taken :: c.owner != you }

  lemma NoneIsTaken(s: State, step: Step, you: string)
    requires Valid(s) && Can(s, step) && IsOfOthers(s, step, you) && NoneTaken(s, you)
    ensures NoneTaken(Next(s, step), you)
  {
    match step {
      case Typing(start, end, text, author, habits, told) =>
        TypeElsewhere(s, start, end, text, author, habits, told, you);
      case Landing(pick) =>
      case Control(_, _, _, _) =>
    }
  }

  // 2. Your edits stay yours: whatever others do, you still hold each of your
  // edits, it still replaces the same code with the same, and you hold no other.
  lemma YoursStay(s: State, steps: seq<Step>, you: string)
    requires Valid(s) && CanAll(s, steps) && AreOfOthers(s, steps, you) && NoneTaken(s, you)
    ensures Pending(After(s, steps), you) == Pending(s, you) && NoneTaken(After(s, steps), you)
    decreases |steps|
  {
    if steps != [] {
      match steps[0] {
        case Typing(start, end, text, author, habits, told) =>
          TypeElsewhere(s, start, end, text, author, habits, told, you);
        case Landing(pick) => PlayKeepsPending(s, pick, you);
        case Control(from, to, value, owner) => MoveKeepsPending(s, from, to, value, owner, you);
      }
      NoneIsTaken(s, steps[0], you);
      YoursStay(Next(s, steps[0]), steps[1..], you);
    }
  }

  // 3. What others type does not reach your update: it plays the same, to the
  // character, however much they type and however broken it is.
  lemma TypingNeverReachesYou(s: State, steps: seq<Step>, you: string)
    requires Valid(s) && CanAll(s, steps) && AreOfOthers(s, steps, you) && NoneTaken(s, you)
    requires forall step <- steps :: step.Typing?
    ensures After(s, steps).playing == s.playing
    ensures UpdateOf(After(s, steps), you) == UpdateOf(s, you)
    decreases |steps|
  {
    if steps != [] {
      var Typing(start, end, text, author, habits, told) := steps[0];
      TypeKeepsText(s, start, end, text, author, habits, told);
      TypeElsewhere(s, start, end, text, author, habits, told, you);
      TypingNeverReachesYou(Next(s, steps[0]), steps[1..], you);
    }
  }

  // 4. Only updates and controls change what plays, and an update plays what
  // was playing with the changes it picks, and nothing typed since.
  lemma TypingNeverPlays(s: State, steps: seq<Step>)
    requires Valid(s) && CanAll(s, steps) && forall step <- steps :: step.Typing?
    ensures After(s, steps).playing == s.playing
    decreases |steps|
  {
    if steps != [] {
      var Typing(start, end, text, author, habits, told) := steps[0];
      TypeKeepsText(s, start, end, text, author, habits, told);
      TypingNeverPlays(Next(s, steps[0]), steps[1..]);
    }
  }

  // 5. After someone else's update plays, yours plays both: what theirs changed
  // and every edit of yours.
  lemma LandingAddsUp(s: State, pick: Change -> bool, you: string)
    requires Valid(s)
    ensures UpdateOf(Next(s, Landing(pick)), you) == Update(s, (c: Change) => pick(c) || c.owner == you)
  {
    var also := (who: string) => who == you;
    var t := Play(s, pick);
    PlayKeepsOthers(s, pick, also);
    PickAgree(t.changes, By(also), IsBy(you));
    PickAgree(s.changes, (c: Change) => pick(c) || also(c.owner), (c: Change) => pick(c) || c.owner == you);
  }

  /** Whether two steps type the same, however each is told. */
  predicate IsSame(a: Step, b: Step) {
    a.Typing? && b.Typing? && a.start == b.start && a.end == b.end && a.text == b.text
  }

  predicate IsSameTyping(steps: seq<Step>, others: seq<Step>)
    decreases |steps|
  {
    if steps == [] || others == [] then |steps| == |others|
    else IsSame(steps[0], others[0]) && IsSameTyping(steps[1..], others[1..])
  }

  lemma SameText(s: State, t: State, a: Step, b: Step)
    requires Valid(s) && Valid(t) && Text(s) == Text(t) && Can(s, a)
    requires IsSame(a, b)
    ensures Can(t, b) && Text(Next(t, b)) == Text(Next(s, a))
  {
    TypeKeepsText(s, a.start, a.end, a.text, a.author, a.habits, a.told);
    TypeKeepsText(t, b.start, b.end, b.text, b.author, b.habits, b.told);
  }

  lemma SameTyping(s: State, t: State, steps: seq<Step>, others: seq<Step>)
    requires Valid(s) && Valid(t) && Text(s) == Text(t)
    requires CanAll(s, steps) && IsSameTyping(steps, others)
    ensures CanAll(t, others) && Text(After(t, others)) == Text(After(s, steps))
    decreases |steps|
  {
    if steps != [] {
      SameText(s, t, steps[0], others[0]);
      var (x, y) := (Next(s, steps[0]), Next(t, others[0]));
      SameTyping(x, y, steps[1..], others[1..]);
      assert After(s, steps) == After(x, steps[1..]);
      assert After(t, others) == After(y, others[1..]);
    }
  }

  lemma SameKinds(steps: seq<Step>, others: seq<Step>)
    requires IsSameTyping(steps, others)
    ensures forall step <- steps + others :: step.Typing?
    decreases |steps|
  {
    if steps != [] {
      SameKinds(steps[1..], others[1..]);
      assert steps == [steps[0]] + steps[1..] && others == [others[0]] + others[1..];
    }
  }

  // 6. An update that was asked for at `s` and lands once `since` was typed
  // plays what it was asked to, and leaves the text as it is by then: `again`
  // is the same typing, done to what was left of `s`.
  lemma LandingLater(s: State, pick: Change -> bool, since: seq<Step>, again: seq<Step>)
    requires Valid(s) && CanAll(s, since) && IsSameTyping(since, again)
    ensures var left := Next(s, Landing(pick));
      && CanAll(left, again)
      && After(left, again).playing == Update(s, pick)
      && Text(After(left, again)) == Text(After(s, since))
  {
    PlayKeepsText(s, pick);
    SameTyping(s, Next(s, Landing(pick)), since, again);
    SameKinds(since, again);
    TypingNeverPlays(Next(s, Landing(pick)), again);
  }

  // 7. Nobody can put code in your update: whatever others type, even in your
  // edits, every change you hold, or that waits in code they deleted, you made.
  lemma NobodyGivesYouCode(s: State, steps: seq<Step>, you: string, c: Change)
    requires Valid(s) && CanAll(s, steps) && c.owner == you
    requires forall step <- steps :: step.Typing? && step.author != you
    requires c in After(s, steps).changes + After(s, steps).taken
    ensures c in s.changes + s.taken
    decreases |steps|
  {
    if steps != [] {
      var Typing(start, end, text, author, habits, told) := steps[0];
      NobodyGivesYouCode(Next(s, steps[0]), steps[1..], you, c);
      TypeGivesNothing(s, start, end, text, author, habits, told, c);
    }
  }

  // 8. A control that no edit of yours is to moves in your update too, and
  // changes nothing else in it.
  lemma ControlsReachYou(s: State, from: nat, to: nat, value: string, owner: string, you: string)
    requires Valid(s) && from <= to <= |s.playing|
    requires IsOfOthers(s, Control(from, to, value, owner), you)
    ensures var was := UpdateOf(s, you);
      exists a: nat, b: nat :: a <= b <= |was| && was[a..b] == s.playing[from..to]
        && UpdateOf(Next(s, Control(from, to, value, owner)), you) == was[..a] + value + was[b..]
  {
    var who := (each: string) => each == you;
    MoveReachesOthers(s, from, to, value, owner, who);
    OfOne(s, who, you);
    OfOne(Move(s, from, to, value, owner), who, you);
  }

  lemma OfOne(s: State, who: string -> bool, you: string)
    requires Valid(s) && forall each :: who(each) == (each == you)
    ensures Update(s, By(who)) == UpdateOf(s, you)
  {
    PickAgree(s.changes, By(who), IsBy(you));
  }
}
