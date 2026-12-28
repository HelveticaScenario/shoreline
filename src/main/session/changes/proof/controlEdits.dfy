include "texts.dfy"
include "edits.dfy"

/** What it makes of the changes when a control writes its value in the text. */
module ControlEdits {
  import opened Texts
  import opened Edits

  /** Whether one of the changes is somebody's, rather than waiting for a control's value. */
  predicate IsHeld(cs: seq<Change>) { exists c <- cs :: c.owner != Nobody }

  /** Whoever holds the last of the changes that somebody holds. */
  function Holder(cs: seq<Change>): string
    requires IsHeld(cs)
    ensures exists c <- cs :: c.owner == Holder(cs) && c.owner != Nobody
  {
    var last := cs[|cs| - 1];
    if last.owner != Nobody then last.owner
    else
      assert forall c <- cs :: c == last || c in cs[..|cs| - 1];
      Holder(cs[..|cs| - 1])
  }

  /** Whose edit it is when a control that `author` moved writes in `cs`. */
  function ControlEditor(cs: seq<Change>, author: string): string {
    if IsHeld(cs) then Holder(cs) else author
  }

  /**
   * A control that `author` moved writes `text`. What it is written in stays with
   * whoever holds it. Where nobody does it is an edit of `author`'s, told as
   * `told`, which is any state at all, if that is fair and others hold the same.
   */
  function ControlEdit(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits, told: State
  ): State
    requires Valid(s) && start <= end <= |Text(s)|
  {
    var mid := Around(s, start, end, h).mid;
    var who := ControlEditor(mid, author);
    Edit(s, start, end, text, who, h, Retold(PlainEdit(s, start, end, text, who, h), author, told, IsHeld(mid)))
  }

  // The text is as it was, with the value written and nothing else. What plays
  // stays as it was.
  lemma ControlEditKeepsText(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits, told: State
  )
    requires Valid(s) && start <= end <= |Text(s)|
    ensures var t := ControlEdit(s, start, end, text, author, h, told);
      Valid(t) && t.playing == s.playing && Text(t) == Text(s)[..start] + text + Text(s)[end..]
  {
    var mid := Around(s, start, end, h).mid;
    var who := ControlEditor(mid, author);
    EditKeepsText(s, start, end, text, who, h,
      Retold(PlainEdit(s, start, end, text, who, h), author, told, IsHeld(mid)));
  }

  function Retold(plain: State, author: string, told: State, isHeld: bool): State {
    if !isHeld && Pick(told.changes, IsNotBy(author)) == Pick(plain.changes, IsNotBy(author))
    then told else plain
  }

  /** Whether `cs` is `left`, one change at most by someone in `mid`, and `right`. */
  predicate IsStillHeld(cs: seq<Change>, left: seq<Change>, mid: seq<Change>, right: seq<Change>) {
    || cs == left + right
    || (&& |cs| == |left| + 1 + |right|
        && cs == left + [cs[|left|]] + right
        && cs[|left|].owner != Nobody
        && exists d <- mid :: d.owner == cs[|left|].owner)
  }

  // Whoever holds what a control writes in still does: that becomes one change at
  // most, by someone who held some of it, and every other change is as it was.
  lemma ControlEditKeepsHolder(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits, told: State
  )
    requires Valid(s) && start <= end <= |Text(s)| && IsHeld(Around(s, start, end, h).mid)
    ensures var r := Around(s, start, end, h);
      IsStillHeld(ControlEdit(s, start, end, text, author, h, told).changes, r.left, r.mid, r.right)
  {
    var r := Around(s, start, end, h);
    var made := Made(s, start, end, text, Holder(r.mid), r);
    var cs := ControlEdit(s, start, end, text, author, h, told).changes;
    assert cs == r.left + made + r.right;
    if made == [] {
      assert cs == r.left + r.right;
    } else {
      assert made == [made[0]] && cs[|r.left|] == made[0];
    }
  }

  lemma RetoldKeeps(plain: State, author: string, told: State, cs: seq<Change>)
    requires cs == Retold(plain, author, told, false).changes || cs == plain.changes
    ensures Pick(cs, IsNotBy(author)) == Pick(plain.changes, IsNotBy(author))
  {}

  // Where nobody holds what a control writes in, others hold what they held.
  lemma ControlEditLeavesOthers(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits, told: State, you: string
  )
    requires Valid(s) && start <= end <= |Text(s)| && !IsHeld(Around(s, start, end, h).mid)
    requires you != author && you != Nobody
    ensures Pick(ControlEdit(s, start, end, text, author, h, told).changes, IsBy(you)) == Pick(s.changes, IsBy(you))
  {
    var r := Around(s, start, end, h);
    var plain := PlainEdit(s, start, end, text, author, h);
    PlainEditLeavesOthers(r.left, r.mid, r.right, Made(s, start, end, text, author, r), author, you);
    var cs := ControlEdit(s, start, end, text, author, h, told).changes;
    EditIsToldOrPlain(s, start, end, text, author, h, Retold(plain, author, told, false));
    RetoldKeeps(plain, author, told, cs);
    SameOfOne(cs, plain.changes, IsNotBy(author), IsBy(you));
  }

  lemma PlainEditLeavesOthers(
    left: seq<Change>, mid: seq<Change>, right: seq<Change>, made: seq<Change>, author: string, you: string
  )
    requires !IsHeld(mid) && you != author && you != Nobody && forall c <- made :: c.owner == author
    ensures Pick(left + made + right, IsBy(you)) == Pick(left + mid + right, IsBy(you))
  {
    PickSwap(left, mid, right, made, IsBy(you));
  }

  lemma SameOfOne(xs: seq<Change>, ys: seq<Change>, others: Change -> bool, mine: Change -> bool)
    requires Pick(xs, others) == Pick(ys, others) && forall c: Change :: mine(c) ==> others(c)
    ensures Pick(xs, mine) == Pick(ys, mine)
  {
    var both := (c: Change) => others(c) && mine(c);
    PickPick(xs, others, mine);
    PickPick(ys, others, mine);
    PickAgree(xs, mine, both);
    PickAgree(ys, mine, both);
  }

  // Beside none of your edits, a control that someone else moves writes in none
  // of them: you hold every change you held, and no other.
  lemma ControlEditElsewhere(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits, told: State, you: string
  )
    requires Valid(s) && start <= end <= |Text(s)| && author != you
    requires Elsewhere(s, start, end, you)
    ensures Pick(ControlEdit(s, start, end, text, author, h, told).changes, IsBy(you)) == Pick(s.changes, IsBy(you))
  {
    var r := Around(s, start, end, h);
    var i := Left(s.changes, 0, start, end, h);
    forall c <- r.mid ensures c.owner != you {
      var n :| 0 <= n < |r.mid| && r.mid[n] == c;
      assert s.changes[i + n] == c;
      EditIsNear(s, start, end, h, i + n);
    }
    var who := ControlEditor(r.mid, author);
    var plain := PlainEdit(s, start, end, text, who, h);
    var cs := ControlEdit(s, start, end, text, author, h, told).changes;
    PlainEditElsewhere(s, start, end, text, who, h, you);
    EditIsToldOrPlain(s, start, end, text, who, h, Retold(plain, author, told, IsHeld(r.mid)));
    if !IsHeld(r.mid) {
      RetoldKeeps(plain, author, told, cs);
      SameOfOne(cs, plain.changes, IsNotBy(author), IsBy(you));
    }
  }
}
