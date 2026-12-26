include "texts.dfy"

/** What an edit to the text everyone sees makes of the changes. */
module Edits {
  import opened Texts

  /** Choices about an edit that no theorem depends on. */
  datatype Habits = Habits(
    joins: Change -> bool, precedes: Change -> bool,
    floor: nat -> int, ceiling: nat -> int
  )

  /** How many changes come before an edit from `start` to `end`, from `k` on. */
  function Left(cs: seq<Change>, k: nat, start: int, end: int, h: Habits): (i: nat)
    requires k <= |cs|
    ensures k <= i <= |cs|
    ensures forall n :: k <= n < i ==> End(cs, n) <= start
    ensures i < |cs| ==> End(cs, i) >= start
    decreases |cs| - k
  {
    if k < |cs| && (End(cs, k) < start || (End(cs, k) == start && !h.joins(cs[k])
      && !(Start(cs, k) == end && h.precedes(cs[k]))))
    then Left(cs, k + 1, start, end, h) else k
  }

  /** Where the changes after an edit that ends at `end` begin, from `i` to `k`. */
  function Right(cs: seq<Change>, i: nat, k: nat, end: int, h: Habits): (j: nat)
    requires i <= k <= |cs|
    ensures i <= j <= k
    ensures forall n :: j <= n < k ==> Start(cs, n) >= end
    ensures j > i ==> Start(cs, j - 1) <= end
  {
    if k > i && (Start(cs, k - 1) > end || (Start(cs, k - 1) == end && !h.joins(cs[k - 1])))
    then Right(cs, i, k - 1, end, h) else k
  }

  /** What an edit is made of. */
  datatype Parts = Parts(left: seq<Change>, mid: seq<Change>, right: seq<Change>, from: nat, to: nat, a: nat, b: nat)

  function Most(p: string, right: seq<Change>): nat {
    if right == [] then |p| else right[0].from
  }

  /** The changes around an edit and in it, and the stretch it takes, in the playing text and in the live one. */
  function Around(
    s: State, start: nat, end: nat, h: Habits
  ): (r: Parts)
    requires Valid(s) && start <= end <= |Text(s)|
    ensures r.left + r.mid + r.right == s.changes
    ensures Fits(r.left, 0, r.from) && Fits(r.mid, r.from, r.to) && Fits(r.right, r.to, |s.playing|)
    ensures r.from <= r.to <= |s.playing|
    ensures r.a == r.from + Growth(r.left) <= start
    ensures r.b == r.to + Growth(r.left) + Growth(r.mid) >= end
    ensures r.b <= |Text(s)|
  {
    var (p, cs) := (s.playing, s.changes);
    var i := Left(cs, 0, start, end, h);
    var j := Right(cs, i, |cs|, end, h);
    var (left, mid, right) := (cs[..i], cs[i..j], cs[j..]);
    var (before, within) := (Growth(left), Growth(mid));
    AroundFits(s, start, end, i, j);
    var least := Stop(left, 0);
    var most := Most(p, right);
    var from0 := if mid == [] then start - before else Min(start - before, mid[0].from);
    var to0 := if mid == [] then end - before else Max(end - before - within, Stop(mid, 0));
    var from := Max(least, Min(from0, h.floor(from0)));
    var to := Min(most, Max(to0, h.ceiling(to0)));
    assert mid != [] ==> Stop(mid, 0) == Stop(mid, least);
    GrowthBound(left, 0, least);
    StopIsLast(mid, least, most);
    assert least <= from <= to <= most;
    FitsWiden(left, 0, least, 0, from);
    FitsFrom(mid, least, most, from);
    FitsTo(mid, from, most, to);
    assert Fits(right, to, |p|);
    assert to + before + within <= |Text(s)| by {
      GrowthBound(right, most, |p|);
    }
    Parts(left, mid, right, from, to, from + before, to + before + within)
  }

  /** What an edit makes of the changes it is made in. */
  function Made(s: State, start: nat, end: nat, text: string, author: string, r: Parts): (cs: seq<Change>)
    requires Valid(s) && r.a <= start <= end <= r.b <= |Text(s)| && r.from <= r.to <= |s.playing|
    ensures forall c <- cs :: c.owner == author
  {
    Unless(s.playing, Change(r.from, r.to, Text(s)[r.a..start] + text + Text(s)[end..r.b], author))
  }

  function Edit(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits
  ): State
    requires Valid(s) && start <= end <= |Text(s)|
  {
    var r := Around(s, start, end, h);
    State(s.playing, r.left + Made(s, start, end, text, author, r) + r.right, s.taken)
  }

  lemma AroundFits(s: State, start: nat, end: nat, i: nat, j: nat)
    requires Valid(s) && start <= end <= |Text(s)| && i <= j <= |s.changes|
    requires forall n :: 0 <= n < i ==> End(s.changes, n) <= start
    requires forall n :: j <= n < |s.changes| ==> Start(s.changes, n) >= end
    ensures var (left, mid, right) := (s.changes[..i], s.changes[i..j], s.changes[j..]);
      && left + mid + right == s.changes
      && Fits(left, 0, Stop(left, 0))
      && Fits(mid, Stop(left, 0), Most(s.playing, right))
      && Fits(right, Most(s.playing, right), |s.playing|)
      && Stop(left, 0) <= Stop(mid, Stop(left, 0)) <= Most(s.playing, right) <= |s.playing|
      && Stop(left, 0) + Growth(left) <= start
      && Most(s.playing, right) + Growth(left) + Growth(mid) >= end
      && Growth(left) + Growth(mid) + Growth(right) + |s.playing| == |Text(s)|
  {
    var (p, cs) := (s.playing, s.changes);
    var (left, mid, right) := (cs[..i], cs[i..j], cs[j..]);
    assert cs == left + (mid + right);
    FitsSplit(left, mid + right, 0, |p|);
    FitsSplit(mid, right, Stop(left, 0), |p|);
    FitsTo(mid, Stop(left, 0), Stop(mid, Stop(left, 0)), Most(p, right)) by {
      if right != [] { assert Fits(right, Stop(mid, Stop(left, 0)), |p|); }
    }
    if right != [] { FitsOrder(right[1..], right[0].to, |p|); }
    if i > 0 { EndIsStop(cs, i - 1); assert left[|left| - 1] == cs[i - 1]; }
    ReadLength(p, cs, 0, |p|);
    GrowthJoin(left, mid + right);
    GrowthJoin(mid, right);
    if right != [] {
      assert cs[..j] == left + mid;
      GrowthJoin(left, mid);
      assert Start(cs, j) >= end;
    }
  }

  lemma EndsInOrder(cs: seq<Change>, i: nat, k: nat, at: nat, end: nat)
    requires i <= k < |cs| && Fits(cs, at, end)
    ensures End(cs, i) <= End(cs, k) && Start(cs, i) <= Start(cs, k)
    decreases k - i
  {
    if i < k {
      EndsInOrder(cs, i, k - 1, at, end);
      EndIsStop(cs, k - 1);
      assert cs == cs[..k - 1] + ([cs[k - 1]] + cs[k..]);
      FitsSplit(cs[..k - 1], [cs[k - 1]] + cs[k..], at, end);
      assert ([cs[k - 1]] + cs[k..])[1..] == cs[k..];
    }
  }

  // Every change an edit is made in has the edit in it or right beside it.
  lemma EditIsNear(s: State, start: nat, end: nat, h: Habits, k: nat)
    requires Valid(s) && start <= end <= |Text(s)| && k < |s.changes|
    requires Left(s.changes, 0, start, end, h) <= k
    requires k < Right(s.changes, Left(s.changes, 0, start, end, h), |s.changes|, end, h)
    ensures Start(s.changes, k) <= end && start <= End(s.changes, k)
  {
    var i := Left(s.changes, 0, start, end, h);
    var j := Right(s.changes, i, |s.changes|, end, h);
    EndsInOrder(s.changes, i, k, 0, |s.playing|);
    EndsInOrder(s.changes, k, j - 1, 0, |s.playing|);
  }

  lemma EditIsValid(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits
  )
    requires Valid(s) && start <= end <= |Text(s)|
    ensures Valid(Edit(s, start, end, text, author, h))
    ensures Edit(s, start, end, text, author, h).playing == s.playing
    // 1. The text is as it was, with the edit made and nothing else.
    ensures Text(Edit(s, start, end, text, author, h))
         == Text(s)[..start] + text + Text(s)[end..]
  {
    var (p, live) := (s.playing, Text(s));
    var r := Around(s, start, end, h);
    var made := live[r.a..start] + text + live[end..r.b];
    var added := Unless(p, Change(r.from, r.to, made, author));
    assert s.changes == r.left + (r.mid + r.right);
    ReadJoin(p, r.mid, r.right, r.from, r.to, |p|);
    ReadJoin(p, r.left, r.mid + r.right, 0, r.from, |p|);
    ReadLength(p, r.left, 0, r.from);
    ReadLength(p, r.mid, r.from, r.to);
    var (x, y, z) := (Read(p, r.left, 0, r.from), Read(p, r.mid, r.from, r.to), Read(p, r.right, r.to, |p|));
    assert live == x + (y + z);
    assert |x| == r.a && |x| + |y| == r.b;
    UnlessReads(p, Change(r.from, r.to, made, author));
    ReadJoin(p, added, r.right, r.from, r.to, |p|);
    ReadJoin(p, r.left, added + r.right, 0, r.from, |p|);
    assert r.left + added + r.right == r.left + (added + r.right);
    assert live[..r.a] == x && live[r.b..] == z;
    calc {
      x + (made + z);
      live[..r.a] + (live[r.a..start] + text + live[end..r.b] + live[r.b..]);
      { assert live[..start] == live[..r.a] + live[r.a..start]; assert live[end..] == live[end..r.b] + live[r.b..]; }
      live[..start] + text + live[end..];
    }
  }

  /** Where all of what an edit is in or right beside starts. */
  function ReachStart(cs: seq<Change>, shift: int, start: int, end: int): (r: int)
    ensures r <= start
  {
    if cs == [] then start
    else
      var first := cs[0].from + shift;
      var rest := ReachStart(cs[1..], shift + Growth([cs[0]]), start, end);
      if first <= end && start <= first + |cs[0].text| && first < rest then first else rest
  }

  /** Where all of what an edit is in or right beside ends. */
  function ReachEnd(cs: seq<Change>, shift: int, start: int, end: int): (r: int)
    ensures end <= r
  {
    if cs == [] then end
    else
      var last := cs[0].from + shift + |cs[0].text|;
      var rest := ReachEnd(cs[1..], shift + Growth([cs[0]]), start, end);
      if cs[0].from + shift <= end && start <= last && rest < last then last else rest
  }

  /**
   * Whether `you` hold no change that an edit is in or right beside, nor one
   * right beside a change that it is in or right beside.
   */
  predicate Elsewhere(s: State, start: nat, end: nat, you: string) {
    forall k :: 0 <= k < |s.changes| && s.changes[k].owner == you ==>
      End(s.changes, k) < ReachStart(s.changes, 0, start, end)
      || ReachEnd(s.changes, 0, start, end) < Start(s.changes, k)
  }

  lemma EditElsewhere(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits, you: string
  )
    requires Valid(s) && start <= end <= |Text(s)| && author != you
    requires Elsewhere(s, start, end, you)
    ensures Pick(Edit(s, start, end, text, author, h).changes, IsBy(you)) == Pick(s.changes, IsBy(you))
  {
    var r := Around(s, start, end, h);
    var i := Left(s.changes, 0, start, end, h);
    forall c <- r.mid ensures c.owner != you {
      var n :| 0 <= n < |r.mid| && r.mid[n] == c;
      assert s.changes[i + n] == c;
      EditIsNear(s, start, end, h, i + n);
    }
    PickSwap(r.left, r.mid, r.right, Made(s, start, end, text, author, r), IsBy(you));
  }

  /** The changes that are neither in nor right beside a stretch of the text. */
  function Apart(cs: seq<Change>, shift: int, start: int, end: int): seq<Change> {
    if cs == [] then []
    else
      var first := cs[0].from + shift;
      (if first + |cs[0].text| < start || end < first then [cs[0]] else [])
        + Apart(cs[1..], shift + Growth([cs[0]]), start, end)
  }

  /** The changes that are neither in nor right beside what an edit reaches. */
  function ApartFrom(s: State, start: nat, end: nat): seq<Change> {
    Apart(s.changes, 0, ReachStart(s.changes, 0, start, end), ReachEnd(s.changes, 0, start, end))
  }

  /**
   * Those that others than `author` hold of them, and any that is the same as
   * one of those.
   */
  function KeptFrom(s: State, start: nat, end: nat, author: string): seq<Change> {
    var far := ApartFrom(s, start, end);
    Pick(s.changes, (c: Change) => c.owner != author && c in far)
  }

  // It is all that you hold when an edit is elsewhere.
  lemma KeptHas(s: State, start: nat, end: nat, author: string, you: string)
    requires author != you && Elsewhere(s, start, end, you)
    ensures Pick(KeptFrom(s, start, end, author), IsBy(you)) == Pick(s.changes, IsBy(you))
  {
    var far := ApartFrom(s, start, end);
    var isKept := (c: Change) => c.owner != author && c in far;
    ApartHas(s.changes, 0, ReachStart(s.changes, 0, start, end), ReachEnd(s.changes, 0, start, end), you);
    PickIn(s.changes, IsBy(you));
    PickIn(far, IsBy(you));
    forall c <- s.changes ensures (isKept(c) && c.owner == you) == IsBy(you)(c) {
      if c.owner == you {
        assert c in Pick(s.changes, IsBy(you));
        assert c in Pick(far, IsBy(you));
      }
    }
    PickPick(s.changes, isKept, IsBy(you));
    PickAgree(s.changes, IsBy(you), (c: Change) => isKept(c) && IsBy(you)(c));
  }

  /**
   * Whether `told` is another way to tell `plain`, which an edit to `s` by
   * `author` left. The text is the same, others keep every change that is not
   * beside what the edit reaches, and nobody holds one that was not theirs.
   */
  predicate IsFair(
    s: State, start: nat, end: nat, author: string, h: Habits, plain: State, told: State
  )
    requires Valid(s) && Valid(plain) && start <= end <= |Text(s)|
  {
    var theirs := Pick(told.changes, IsNotBy(author));
    var kept := KeptFrom(s, start, end, author);
    && told.playing == s.playing
    && Fits(told.changes, 0, |s.playing|)
    && Read(s.playing, told.changes, 0, |s.playing|) == Text(plain)
    && Pick(theirs, (c: Change) => c in kept) == kept
    && forall c <- theirs :: c in s.changes || c in s.taken
  }

  function IsNotBy(who: string): Change -> bool { (c: Change) => c.owner != who }

  /** Whether one of `cs`, whoever holds it, makes the same change as `c`. */
  predicate IsMadeIn(c: Change, cs: seq<Change>) {
    exists d <- cs :: d.from == c.from && d.to == c.to && d.text == c.text
  }

  /** How many changes that others took are remembered. */
  const Remembered: nat := 256

  function Latest(cs: seq<Change>): (r: seq<Change>)
    ensures forall c <- r :: c in cs
  {
    if |cs| > Remembered then cs[|cs| - Remembered..] else cs
  }

  /**
   * An edit by `author`, told as `told` if that is fair. Here `told` is any
   * state at all, so nothing depends on how it is arrived at.
   */
  function Type(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits, told: State
  ): State
    requires Valid(s) && start <= end <= |Text(s)|
  {
    EditIsValid(s, start, end, text, author, h);
    var plain := Edit(s, start, end, text, author, h);
    var changes := if IsFair(s, start, end, author, h, plain, told) then told.changes else plain.changes;
    State(s.playing, changes, Latest(Pick(
      s.taken + Pick(s.changes, IsNotBy(author)),
      (c: Change) => !IsMadeIn(c, changes)
    )))
  }

  lemma TypeIsToldOrPlain(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits, told: State
  )
    requires Valid(s) && start <= end <= |Text(s)|
    ensures var cs := Type(s, start, end, text, author, h, told).changes;
      cs == told.changes || cs == Edit(s, start, end, text, author, h).changes
  {}

  // The text is as it was, with the edit made and nothing else. What plays
  // stays as it was.
  lemma TypeKeepsText(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits, told: State
  )
    requires Valid(s) && start <= end <= |Text(s)|
    ensures var t := Type(s, start, end, text, author, h, told);
      Valid(t) && t.playing == s.playing && Text(t) == Text(s)[..start] + text + Text(s)[end..]
  {
    EditIsValid(s, start, end, text, author, h);
    ChangesInOrder(s.changes, 0, |s.playing|);
    PickIn(s.changes, IsNotBy(author));
    var changes := Type(s, start, end, text, author, h, told).changes;
    PickIn(s.taken + Pick(s.changes, IsNotBy(author)), (c: Change) => !IsMadeIn(c, changes));
  }

  lemma ApartHas(cs: seq<Change>, shift: int, start: int, end: int, you: string)
    requires forall k :: 0 <= k < |cs| && cs[k].owner == you ==>
      End(cs, k) + shift < start || end < Start(cs, k) + shift
    ensures Pick(Apart(cs, shift, start, end), IsBy(you)) == Pick(cs, IsBy(you))
  {
    if cs != [] {
      var (c, tail) := (cs[0], cs[1..]);
      var next := shift + Growth([c]);
      forall k | 0 <= k < |tail| && tail[k].owner == you
        ensures End(tail, k) + next < start || end < Start(tail, k) + next
      {
        assert cs[..k + 1] == [c] + tail[..k];
        GrowthJoin([c], tail[..k]);
        assert cs[k + 1] == tail[k];
      }
      ApartHas(tail, next, start, end, you);
      assert cs[..0] == [];
      assert Start(cs, 0) == c.from;
      PickJoin(if c.from + shift + |c.text| < start || end < c.from + shift then [c] else [], Apart(tail, next, start, end), IsBy(you));
      assert Pick([c], IsBy(you)) == if c.owner == you then [c] else [];
    }
  }

  /** Whether going from `s` to `t` gives `you` back a change that someone took. */
  predicate GivesBack(s: State, t: State, you: string) {
    exists c <- t.changes :: c.owner == you && c !in s.changes && c in s.taken
  }

  // Whatever anyone types, and however it is told, you hold every change you
  // held, unless they type in or right beside one, and no other, unless they put
  // back one that was taken.
  lemma TypeElsewhere(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits, told: State, you: string
  )
    requires Valid(s) && start <= end <= |Text(s)| && author != you
    requires Elsewhere(s, start, end, you) && !GivesBack(s, Type(s, start, end, text, author, h, told), you)
    ensures Pick(Type(s, start, end, text, author, h, told).changes, IsBy(you)) == Pick(s.changes, IsBy(you))
  {
    EditIsValid(s, start, end, text, author, h);
    var (plain, mine, others) := (Edit(s, start, end, text, author, h), IsBy(you), IsNotBy(author));
    var t := Type(s, start, end, text, author, h, told);
    if IsFair(s, start, end, author, h, plain, told) {
      var theirs := Pick(told.changes, others);
      var kept := KeptFrom(s, start, end, author);
      var isKept := (c: Change) => c in kept;
      KeptHas(s, start, end, author, you);
      PickIn(s.changes, mine);
      PickIn(kept, mine);
      PickIn(told.changes, others);
      forall c <- theirs ensures (isKept(c) && mine(c)) == mine(c) {
        if mine(c) { assert c in s.changes; assert c in Pick(kept, mine); }
      }
      calc {
        Pick(told.changes, mine);
        { PickPick(told.changes, others, mine);
          PickAgree(told.changes, mine, (c: Change) => others(c) && mine(c)); }
        Pick(theirs, mine);
        { PickPick(theirs, isKept, mine);
          PickAgree(theirs, mine, (c: Change) => isKept(c) && mine(c)); }
        Pick(kept, mine);
        Pick(s.changes, mine);
      }
    } else {
      EditElsewhere(s, start, end, text, author, h, you);
    }
  }

  // An edit that gives you back a change takes none from you, unless it is in or
  // right beside it.
  lemma TypeTakesNothing(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits, told: State, c: Change
  )
    requires Valid(s) && start <= end <= |Text(s)| && author != c.owner
    requires Elsewhere(s, start, end, c.owner) && c in s.changes
    ensures c in Type(s, start, end, text, author, h, told).changes
  {
    EditIsValid(s, start, end, text, author, h);
    var (plain, mine, others) := (Edit(s, start, end, text, author, h), IsBy(c.owner), IsNotBy(author));
    PickIn(s.changes, mine);
    assert c in Pick(s.changes, mine);
    if IsFair(s, start, end, author, h, plain, told) {
      var theirs := Pick(told.changes, others);
      var kept := KeptFrom(s, start, end, author);
      KeptHas(s, start, end, author, c.owner);
      PickIn(kept, mine);
      assert c in kept;
      PickIn(theirs, (d: Change) => d in kept);
      PickIn(told.changes, others);
    } else {
      EditElsewhere(s, start, end, text, author, h, c.owner);
      PickIn(plain.changes, mine);
    }
  }

  // Nobody's typing puts code in your name: you hold only changes you held.
  lemma TypeGivesNothing(
    s: State, start: nat, end: nat, text: string, author: string, h: Habits, told: State, c: Change
  )
    requires Valid(s) && start <= end <= |Text(s)| && author != c.owner
    requires var t := Type(s, start, end, text, author, h, told); c in t.changes || c in t.taken
    ensures c in s.changes || c in s.taken
  {
    EditIsValid(s, start, end, text, author, h);
    var (plain, others) := (Edit(s, start, end, text, author, h), IsNotBy(author));
    var t := Type(s, start, end, text, author, h, told);
    if c !in t.changes {
      PickIn(s.taken + Pick(s.changes, others), (d: Change) => !IsMadeIn(d, t.changes));
      PickIn(s.changes, others);
    } else if IsFair(s, start, end, author, h, plain, told) {
      PickIn(told.changes, others);
      assert c in Pick(told.changes, others);
    } else {
      var r := Around(s, start, end, h);
      var made := Made(s, start, end, text, author, r);
      assert plain.changes == r.left + made + r.right && c !in made;
      assert c in r.left || c in r.right;
      assert s.changes == r.left + r.mid + r.right;
    }
  }
}
