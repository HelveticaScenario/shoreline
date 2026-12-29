include "texts.dfy"

/** What a control that changes what plays leaves of the changes. */
module Rebases {
  import opened Texts

  /**
   * How many changes stop by `f`, from `k` on. An insertion there comes after code
   * that a control inserts if `follows` says so, which no theorem depends on.
   */
  function UpTo(cs: seq<Change>, k: nat, f: nat, t: nat, follows: Change -> bool): (i: nat)
    requires k <= |cs|
    ensures k <= i <= |cs| && forall n :: k <= n < i ==> cs[n].to <= f
    decreases |cs| - k
  {
    if k < |cs| && cs[k].to <= f && !(f == t && cs[k].from == f && follows(cs[k]))
    then UpTo(cs, k + 1, f, t, follows) else k
  }

  /** The first change from `k` on that starts at `t` or later. */
  function Since(cs: seq<Change>, k: nat, t: nat): (j: nat)
    requires k <= |cs|
    ensures k <= j <= |cs| && (j < |cs| ==> cs[j].from >= t)
    ensures forall n :: k <= n < j ==> cs[n].from < t
    decreases |cs| - k
  {
    if k < |cs| && cs[k].from < t then Since(cs, k + 1, t) else k
  }

  /** What a control's move is made of: the changes before, around and after it. */
  function Under(s: State, f: nat, t: nat, follows: Change -> bool): (r: (seq<Change>, seq<Change>, seq<Change>, nat, nat))
    requires Valid(s) && f <= t <= |s.playing|
    ensures r.0 + r.1 + r.2 == s.changes && r.3 <= f && t <= r.4 <= |s.playing|
    ensures Fits(r.0, 0, r.3) && Fits(r.1, r.3, r.4) && Fits(r.2, r.4, |s.playing|)
  {
    var cs := s.changes;
    var i := UpTo(cs, 0, f, t, follows);
    var j := Since(cs, i, t);
    var (left, mid, right) := (cs[..i], cs[i..j], cs[j..]);
    var from := if mid == [] then f else Min(f, mid[0].from);
    var to := Max(t, Stop(mid, t));
    UnderFits(s, f, t, i, j, from, to);
    (left, mid, right, from, to)
  }

  /** Changes to text that has moved by `shift`. */
  function Moved(cs: seq<Change>, shift: int, at: nat, end: nat): seq<Change>
    requires Fits(cs, at, end) && at + shift >= 0
  {
    if cs == [] then []
    else
      var c := cs[0];
      [Change(c.from + shift, c.to + shift, c.text, c.owner)] + Moved(cs[1..], shift, c.to, end)
  }

  /** Those of `taken` that a control does not move the code of. */
  function MovedTaken(taken: seq<Change>, f: nat, t: nat, shift: int): (r: seq<Change>)
    requires f <= t && t + shift >= 0 && forall c <- taken :: c.from <= c.to
    ensures forall c <- r :: c.from <= c.to && exists d <- taken :: d.owner == c.owner && d.text == c.text
  {
    if taken == [] then []
    else
      var c := taken[0];
      (if c.to <= f then [c]
       else if c.from >= t then [Change(c.from + shift, c.to + shift, c.text, c.owner)]
       else []) + MovedTaken(taken[1..], f, t, shift)
  }

  /**
   * A control's move by `owner`: what plays from `f` up to `t` is `x` from then
   * on. The text everyone sees stays as it is, so where it reads otherwise,
   * that is a change to what plays.
   */
  function Rebase(s: State, f: nat, t: nat, x: string, owner: string, follows: Change -> bool): State
    requires Valid(s) && f <= t <= |s.playing|
  {
    var (p, r) := (s.playing, Under(s, f, t, follows));
    var q := p[..f] + x + p[t..];
    var shift := |x| - (t - f);
    var live := Read(p, r.1, r.3, r.4);
    var whose := if r.1 == [] then owner else r.1[|r.1| - 1].owner;
    State(
      q,
      r.0 + Unless(q, Change(r.3, r.4 + shift, live, whose)) + Moved(r.2, shift, r.4, |p|),
      MovedTaken(s.taken, f, t, shift)
    )
  }

  lemma UnderFits(s: State, f: nat, t: nat, i: nat, j: nat, from: nat, to: nat)
    requires Valid(s) && f <= t <= |s.playing| && i <= j <= |s.changes|
    requires forall n :: 0 <= n < i ==> s.changes[n].to <= f
    requires j < |s.changes| ==> s.changes[j].from >= t
    requires from == (if i == j then f else Min(f, s.changes[i].from))
    requires to == Max(t, Stop(s.changes[i..j], t))
    ensures s.changes[..i] + s.changes[i..j] + s.changes[j..] == s.changes && to <= |s.playing|
    ensures Fits(s.changes[..i], 0, from) && Fits(s.changes[i..j], from, to) && Fits(s.changes[j..], to, |s.playing|)
  {
    var (cs, end) := (s.changes, |s.playing|);
    var (left, mid, right) := (cs[..i], cs[i..j], cs[j..]);
    assert cs == left + (mid + right);
    FitsSplit(left, mid + right, 0, end);
    var m := Stop(left, 0);
    FitsSplit(mid, right, m, end);
    StopIsLast(mid, m, Stop(mid, m));
    FitsWiden(left, 0, m, 0, from);
    if mid != [] {
      assert Stop(mid, m) == Stop(mid, t);
      FitsFrom(mid, m, Stop(mid, m), from);
      FitsWiden(mid, from, Stop(mid, m), from, to);
    }
    if right != [] { FitsFrom(right, Stop(mid, m), end, to); }
  }

  lemma MovedReads(p: string, q: string, cs: seq<Change>, shift: int, at: nat, end: nat)
    requires Fits(cs, at, end) && at + shift >= 0 && at <= end <= |p| && end + shift <= |q|
    requires q[at + shift..end + shift] == p[at..end]
    ensures Fits(Moved(cs, shift, at, end), at + shift, end + shift)
    ensures Read(q, Moved(cs, shift, at, end), at + shift, end + shift) == Read(p, cs, at, end)
  {
    if cs != [] {
      var c := cs[0];
      FitsOrder(cs[1..], c.to, end);
      assert q[c.to + shift..end + shift] == q[at + shift..end + shift][c.to - at..];
      assert p[c.to..end] == p[at..end][c.to - at..];
      MovedReads(p, q, cs[1..], shift, c.to, end);
      assert Moved(cs, shift, at, end)[1..] == Moved(cs[1..], shift, c.to, end);
      assert q[at + shift..c.from + shift] == q[at + shift..end + shift][..c.from - at];
      assert p[at..c.from] == p[at..end][..c.from - at];
    }
  }

  lemma PickMoved(cs: seq<Change>, shift: int, at: nat, end: nat, who: string -> bool, from: nat)
    requires Fits(cs, at, end) && at + shift >= 0 && from <= at && from + shift >= 0
    ensures Fits(Pick(cs, By(who)), from, end)
    ensures Pick(Moved(cs, shift, at, end), By(who)) == Moved(Pick(cs, By(who)), shift, from, end)
  {
    PickFits(cs, By(who), at, end);
    FitsWiden(Pick(cs, By(who)), at, end, from, end);
    if cs != [] {
      var c := cs[0];
      if who(c.owner) {
        PickMoved(cs[1..], shift, c.to, end, who, c.to);
        assert Pick(cs, By(who))[1..] == Pick(cs[1..], By(who));
      } else {
        PickMoved(cs[1..], shift, c.to, end, who, from);
        assert Pick(cs, By(who)) == Pick(cs[1..], By(who));
      }
    }
  }

  // 5. When a control changes what plays, the text everyone sees stays as it
  // is, and every update that holds no change there plays the control's move.
  lemma RebaseKeepsText(s: State, f: nat, t: nat, x: string, owner: string, follows: Change -> bool)
    requires Valid(s) && f <= t <= |s.playing|
    ensures Valid(Rebase(s, f, t, x, owner, follows)) && Text(Rebase(s, f, t, x, owner, follows)) == Text(s)
  {
    var (p, r) := (s.playing, Under(s, f, t, follows));
    var q := p[..f] + x + p[t..];
    var shift := |x| - (t - f);
    var live := Read(p, r.1, r.3, r.4);
    var added := Unless(q, Change(r.3, r.4 + shift, live, if r.1 == [] then owner else r.1[|r.1| - 1].owner));
    RebaseEnds(p, q, f, t, x, r.0, r.2, r.3, r.4);
    UnlessReads(q, Change(r.3, r.4 + shift, live, if r.1 == [] then owner else r.1[|r.1| - 1].owner));
    ThreeRead(p, r.0, r.1, r.2, r.3, r.4);
    ThreeRead(q, r.0, added, Moved(r.2, shift, r.4, |p|), r.3, r.4 + shift);
  }

  lemma RebaseEnds(p: string, q: string, f: nat, t: nat, x: string, left: seq<Change>, right: seq<Change>, from: nat, to: nat)
    requires from <= f <= t <= to <= |p| && q == p[..f] + x + p[t..]
    requires Fits(left, 0, from) && Fits(right, to, |p|)
    ensures var shift := |x| - (t - f);
      && Fits(Moved(right, shift, to, |p|), to + shift, |q|)
      && Read(q, left, 0, from) == Read(p, left, 0, from)
      && Read(q, Moved(right, shift, to, |p|), to + shift, |q|) == Read(p, right, to, |p|)
  {
    var shift := |x| - (t - f);
    assert q[0..from] == p[0..from];
    SameReads(p, q, left, 0, from);
    assert q[to + shift..|p| + shift] == p[to..|p|];
    MovedReads(p, q, right, shift, to, |p|);
  }

  lemma RebaseReachesOthers(
    s: State, f: nat, t: nat, x: string, owner: string, follows: Change -> bool, who: string -> bool
  )
    requires Valid(s) && f <= t <= |s.playing| && !who(owner)
    requires forall c <- Under(s, f, t, follows).1 :: !who(c.owner)
    ensures Valid(Rebase(s, f, t, x, owner, follows))
    ensures var was := Update(s, By(who));
      exists a: nat, b: nat :: a <= b <= |was| && was[a..b] == s.playing[f..t]
        && Update(Rebase(s, f, t, x, owner, follows), By(who)) == was[..a] + x + was[b..]
  {
    RebaseKeepsText(s, f, t, x, owner, follows);
    var (p, r, pick) := (s.playing, Under(s, f, t, follows), By(who));
    var q := p[..f] + x + p[t..];
    var shift := |x| - (t - f);
    var added := Unless(q, Change(r.3, r.4 + shift, Read(p, r.1, r.3, r.4), if r.1 == [] then owner else r.1[|r.1| - 1].owner));
    var after := Rebase(s, f, t, x, owner, follows);
    var (left, right) := (Pick(r.0, pick), Pick(r.2, pick));
    var moved := Moved(r.2, shift, r.4, |p|);
    PickFits(r.0, pick, 0, r.3);
    PickFits(r.2, pick, r.4, |p|);
    PickMoved(r.2, shift, r.4, |p|, who, r.4);
    RebaseEnds(p, q, f, t, x, left, right, r.3, r.4);
    assert Pick(s.changes, pick) == left + [] + right by {
      PickJoin(r.0 + r.1, r.2, pick); PickJoin(r.0, r.1, pick); PickNone(r.1, pick);
    }
    assert Pick(after.changes, pick) == left + [] + Pick(moved, pick) by {
      PickJoin(r.0 + added, moved, pick); PickJoin(r.0, added, pick); PickNone(added, pick);
    }
    ThreeRead(p, left, [], right, r.3, r.4);
    ThreeRead(q, left, [], Pick(moved, pick), r.3, r.4 + shift);
    var (u, v) := (Read(p, left, 0, r.3), Read(p, right, r.4, |p|));
    var was := Update(s, pick);
    var (m, n) := (p[r.3..r.4], q[r.3..r.4 + shift]);
    assert Read(p, [], r.3, r.4) == m && Read(q, [], r.3, r.4 + shift) == n;
    assert was == u + m + v;
    var (i, j) := (f - r.3, t - r.3);
    SliceOfSlice(p, r.3, r.4, f, t);
    SlicesAround(p, q, f, t, x, r.3, r.4);
    assert n == m[..i] + x + m[j..];
    Inside(u, m, v, x, i, j);
    var (a, b) := (|u| + i, |u| + j);
    assert was[a..b] == p[f..t] && u + n + v == was[..a] + x + was[b..];
  }

  lemma SlicesAround(p: string, q: string, f: nat, t: nat, x: string, from: nat, to: nat)
    requires from <= f <= t <= to <= |p| && q == p[..f] + x + p[t..]
    ensures var shift := |x| - (t - f);
      && |q| == |p| + shift && to + shift >= from
      && q[0..from] == p[0..from]
      && q[from..to + shift] == p[from..to][..f - from] + x + p[from..to][t - from..]
      && q[to + shift..|p| + shift] == p[to..|p|]
  {
    var shift := |x| - (t - f);
    assert q[from..to + shift] == p[from..f] + x + p[t..to];
    assert p[from..to][..f - from] == p[from..f] && p[from..to][t - from..] == p[t..to];
  }

  lemma Inside(u: string, m: string, v: string, x: string, i: nat, j: nat)
    requires i <= j <= |m|
    ensures (u + m + v)[|u| + i..|u| + j] == m[i..j]
    ensures u + (m[..i] + x + m[j..]) + v == (u + m + v)[..|u| + i] + x + (u + m + v)[|u| + j..]
  {
    var was := u + m + v;
    assert was[|u| + i..|u| + j] == m[i..j];
    assert was[..|u| + i] == u + m[..i];
    assert was[|u| + j..] == m[j..] + v;
  }

  lemma MovedSwaps(p: string, q: string, cs: seq<Change>, shift: int, at: nat, end: nat, you: string)
    requires Fits(cs, at, end) && at + shift >= 0 && at <= end <= |p| && end + shift <= |q|
    requires q[at + shift..end + shift] == p[at..end]
    ensures forall c <- Pick(cs, IsBy(you)) :: c.from <= c.to <= |p|
    ensures forall c <- Pick(Moved(cs, shift, at, end), IsBy(you)) :: c.from <= c.to <= |q|
    ensures Swaps(q, Pick(Moved(cs, shift, at, end), IsBy(you))) == Swaps(p, Pick(cs, IsBy(you)))
  {
    if cs != [] {
      var (c, tail) := (cs[0], cs[1..]);
      FitsOrder(tail, c.to, end);
      assert q[c.to + shift..end + shift] == q[at + shift..end + shift][c.to - at..];
      assert p[c.to..end] == p[at..end][c.to - at..];
      MovedSwaps(p, q, tail, shift, c.to, end, you);
      var moved := Change(c.from + shift, c.to + shift, c.text, c.owner);
      var rest := Moved(tail, shift, c.to, end);
      assert Moved(cs, shift, at, end) == [moved] + rest;
      assert cs == [c] + tail;
      SliceOfSlice(q, at + shift, end + shift, moved.from, moved.to);
      SliceOfSlice(p, at, end, c.from, c.to);
      SwapsStep(p, c, tail, q, moved, rest, you);
    }
  }

  lemma PickAround(left: seq<Change>, mid: seq<Change>, right: seq<Change>, pick: Change -> bool)
    requires forall c <- mid :: !pick(c)
    ensures Pick(left + mid + right, pick) == Pick(left, pick) + Pick(right, pick)
  {
    PickJoin(left + mid, right, pick);
    PickJoin(left, mid, pick);
    PickNone(mid, pick);
  }

  lemma SwapsBoth(p: string, q: string, left: seq<Change>, right: seq<Change>, moved: seq<Change>)
    requires forall c <- left :: c.from <= c.to <= |p| && c.to <= |q|
    requires forall c <- right :: c.from <= c.to <= |p|
    requires forall c <- moved :: c.from <= c.to <= |q|
    requires Swaps(q, left) == Swaps(p, left) && Swaps(q, moved) == Swaps(p, right)
    ensures forall c <- left + right :: c.from <= c.to <= |p|
    ensures forall c <- left + moved :: c.from <= c.to <= |q|
    ensures Swaps(q, left + moved) == Swaps(p, left + right)
  {
    SwapsJoin(p, left, right);
    SwapsJoin(q, left, moved);
  }

  lemma PendingIs(s: State, you: string, cs: seq<Change>)
    requires Valid(s) && cs == Pick(s.changes, IsBy(you))
    ensures forall c <- cs :: c.from <= c.to <= |s.playing|
    ensures Pending(s, you) == Swaps(s.playing, cs)
  {
    ChangesInOrder(s.changes, 0, |s.playing|);
    PickIn(s.changes, IsBy(you));
  }

  /** What a control leaves of the changes, and the text beside those it moves. */
  lemma RebaseParts(s: State, f: nat, t: nat, x: string, owner: string, follows: Change -> bool) returns (added: seq<Change>)
    requires Valid(s) && f <= t <= |s.playing|
    ensures var (r, q, shift) := (Under(s, f, t, follows), Rebase(s, f, t, x, owner, follows).playing, |x| - (t - f));
      && r.3 <= f <= t <= r.4 <= |s.playing| && Fits(r.0, 0, r.3) && Fits(r.2, r.4, |s.playing|)
      && |q| == |s.playing| + shift && r.4 + shift >= 0
      && s.changes == r.0 + r.1 + r.2
      && Rebase(s, f, t, x, owner, follows).changes == r.0 + added + Moved(r.2, shift, r.4, |s.playing|)
      && q[0..r.3] == s.playing[0..r.3]
      && q[r.4 + shift..|s.playing| + shift] == s.playing[r.4..|s.playing|]
      && forall c <- added :: c.owner == owner || exists d <- r.1 :: d.owner == c.owner
  {
    var (p, r) := (s.playing, Under(s, f, t, follows));
    var shift := |x| - (t - f);
    var q := p[..f] + x + p[t..];
    var whose := if r.1 == [] then owner else r.1[|r.1| - 1].owner;
    added := Unless(q, Change(r.3, r.4 + shift, Read(p, r.1, r.3, r.4), whose));
    SlicesAround(p, q, f, t, x, r.3, r.4);
  }

  lemma PartsKeepSwaps(
    p: string, q: string, left: seq<Change>, mid: seq<Change>, right: seq<Change>,
    added: seq<Change>, from: nat, to: nat, shift: int, you: string
  )
    requires Fits(left, 0, from) && Fits(right, to, |p|) && from <= to <= |p|
    requires |q| == |p| + shift && 0 <= to + shift && from <= |q|
    requires q[0..from] == p[0..from] && q[to + shift..|p| + shift] == p[to..|p|]
    requires forall c <- mid :: c.owner != you
    requires forall c <- added :: c.owner != you
    ensures forall c <- Pick(left + mid + right, IsBy(you)) :: c.from <= c.to <= |p|
    ensures var after := left + added + Moved(right, shift, to, |p|);
      && (forall c <- Pick(after, IsBy(you)) :: c.from <= c.to <= |q|)
      && Swaps(q, Pick(after, IsBy(you))) == Swaps(p, Pick(left + mid + right, IsBy(you)))
  {
    var (mine, moved) := (IsBy(you), Moved(right, shift, to, |p|));
    MovedSwaps(p, q, left, 0, 0, from, you);
    MovedNowhere(left, 0, from);
    MovedSwaps(p, q, right, shift, to, |p|, you);
    SwapsBoth(p, q, Pick(left, mine), Pick(right, mine), Pick(moved, mine));
    PickAround(left, mid, right, mine);
    PickAround(left, added, moved, mine);
  }

  // A control leaves you every edit you made, unless it moves the code of one.
  lemma RebaseKeepsPending(
    s: State, f: nat, t: nat, x: string, owner: string, follows: Change -> bool, you: string
  )
    requires Valid(s) && f <= t <= |s.playing| && owner != you
    requires forall c <- Under(s, f, t, follows).1 :: c.owner != you
    ensures Valid(Rebase(s, f, t, x, owner, follows)) && Pending(Rebase(s, f, t, x, owner, follows), you) == Pending(s, you)
  {
    RebaseKeepsText(s, f, t, x, owner, follows);
    var added := RebaseParts(s, f, t, x, owner, follows);
    var r := Under(s, f, t, follows);
    var after := Rebase(s, f, t, x, owner, follows);
    PartsKeepSwaps(s.playing, after.playing, r.0, r.1, r.2, added, r.3, r.4, |x| - (t - f), you);
    PendingIs(s, you, Pick(s.changes, IsBy(you)));
    PendingIs(after, you, Pick(after.changes, IsBy(you)));
  }

  lemma MovedNowhere(cs: seq<Change>, at: nat, end: nat)
    requires Fits(cs, at, end)
    ensures Moved(cs, 0, at, end) == cs
  {}
}
