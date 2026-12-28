include "texts.dfy"

/** Code, and the commas and space around it. */
module Gaps {
  import opened Texts

  predicate IsGap(c: char) { c in " \t\r\n," }

  function TrimStart(s: string): string {
    if s != "" && IsGap(s[0]) then TrimStart(s[1..]) else s
  }

  function TrimEnd(s: string): string {
    if s == "" then ""
    else
      var rest := TrimEnd(s[1..]);
      if rest == "" && IsGap(s[0]) then "" else [s[0]] + rest
  }

  /** A text without the commas and space around it, but with those in it. */
  function Core(s: string): string { TrimEnd(TrimStart(s)) }

  /** Code that plays and that nobody holds, or that `owner` made something else. */
  datatype Part = Kept(text: string) | Held(was: string, made: string, owner: string)

  function Keep(text: string): seq<Part> { if text == "" then [] else [Kept(text)] }

  /** What plays from `at` up to `end`, and what others made of it. */
  function PartsOf(p: string, cs: seq<Change>, at: nat, end: nat): seq<Part>
    requires Fits(cs, at, end) && end <= |p|
  {
    if cs == [] then Keep(p[at..end])
    else
      FitsOrder(cs[1..], cs[0].to, end);
      Keep(p[at..cs[0].from]) + [Held(p[cs[0].from..cs[0].to], cs[0].text, cs[0].owner)]
        + PartsOf(p, cs[1..], cs[0].to, end)
  }

  function SaysOne(part: Part, who: string -> bool): string {
    match part
    case Kept(text) => text
    case Held(was, made, owner) => if who(owner) then made else was
  }

  /** What parts read as with the changes of those that `who` picks. */
  function Says(parts: seq<Part>, who: string -> bool): string {
    if parts == [] then "" else SaysOne(parts[0], who) + Says(parts[1..], who)
  }

  function StartOf(part: Part): seq<Part> {
    match part
    case Kept(text) => Keep(TrimStart(text))
    case Held(was, made, owner) =>
      if TrimStart(was) == "" && TrimStart(made) == "" then [] else [Held(TrimStart(was), TrimStart(made), owner)]
  }

  function EndOf(part: Part): seq<Part> {
    match part
    case Kept(text) => Keep(TrimEnd(text))
    case Held(was, made, owner) =>
      if TrimEnd(was) == "" && TrimEnd(made) == "" then [] else [Held(TrimEnd(was), TrimEnd(made), owner)]
  }

  function WithoutStart(parts: seq<Part>): seq<Part> {
    if parts == [] then []
    else if StartOf(parts[0]) == [] then WithoutStart(parts[1..])
    else StartOf(parts[0]) + parts[1..]
  }

  function WithoutEnd(parts: seq<Part>): seq<Part> {
    if parts == [] then []
    else
      var rest := WithoutEnd(parts[1..]);
      if rest == [] then EndOf(parts[0]) else [parts[0]] + rest
  }

  /** Parts without the commas and space around them, nor who changed only those. */
  function Meant(parts: seq<Part>): seq<Part> { WithoutEnd(WithoutStart(parts)) }

  lemma StartJoin(a: string, b: string)
    ensures TrimStart(a + b) == if TrimStart(a) == "" then TrimStart(b) else TrimStart(a) + b
  {
    if a == "" { assert a + b == b; }
    else { assert (a + b)[1..] == a[1..] + b; if IsGap(a[0]) { StartJoin(a[1..], b); } }
  }

  lemma EndJoin(a: string, b: string)
    ensures TrimEnd(a + b) == if TrimEnd(b) == "" then TrimEnd(a) else a + TrimEnd(b)
  {
    if a == "" { assert a + b == b; }
    else {
      assert (a + b)[1..] == a[1..] + b;
      EndJoin(a[1..], b);
      if TrimEnd(b) != "" { assert [a[0]] + (a[1..] + TrimEnd(b)) == a + TrimEnd(b); }
    }
  }

  lemma StartTwice(a: string) ensures TrimStart(TrimStart(a)) == TrimStart(a) {}

  lemma EndTwice(a: string) ensures TrimEnd(TrimEnd(a)) == TrimEnd(a) {}

  lemma EitherFirst(s: string)
    ensures TrimEnd(TrimStart(s)) == TrimStart(TrimEnd(s))
  {
    if s != "" && !IsGap(s[0]) { assert TrimEnd(s)[0] == s[0]; }
    else if s != "" { EitherFirst(s[1..]); }
  }

  lemma SaysJoin(xs: seq<Part>, ys: seq<Part>, who: string -> bool)
    ensures Says(xs + ys, who) == Says(xs, who) + Says(ys, who)
  {
    if xs == [] { assert xs + ys == ys; }
    else { assert (xs + ys)[1..] == xs[1..] + ys; SaysJoin(xs[1..], ys, who); }
  }

  lemma WithoutStartSays(parts: seq<Part>, who: string -> bool)
    ensures TrimStart(Says(WithoutStart(parts), who)) == TrimStart(Says(parts, who))
  {
    if parts != [] {
      var (first, rest) := (parts[0], parts[1..]);
      var one := SaysOne(first, who);
      StartJoin(one, Says(rest, who));
      if StartOf(first) == [] {
        assert TrimStart(one) == "";
        WithoutStartSays(rest, who);
      } else {
        var now := StartOf(first)[0];
        assert StartOf(first) == [now] && SaysOne(now, who) == TrimStart(one);
        assert ([now] + rest)[1..] == rest;
        StartTwice(one);
        StartJoin(TrimStart(one), Says(rest, who));
      }
    }
  }

  lemma WithoutEndSays(parts: seq<Part>, who: string -> bool)
    ensures TrimEnd(Says(WithoutEnd(parts), who)) == TrimEnd(Says(parts, who))
  {
    if parts != [] {
      var (first, rest) := (parts[0], parts[1..]);
      var one := SaysOne(first, who);
      WithoutEndSays(rest, who);
      EndJoin(one, Says(rest, who));
      if WithoutEnd(rest) == [] {
        assert TrimEnd(Says(rest, who)) == "";
        EndTwice(one);
        if EndOf(first) != [] {
          var now := EndOf(first)[0];
          assert EndOf(first) == [now] && SaysOne(now, who) == TrimEnd(one);
          assert Says([now], who) == TrimEnd(one) + "";
          assert WithoutEnd(parts) == [now];
          assert Says(WithoutEnd(parts), who) == TrimEnd(one);
        } else {
          assert TrimEnd(one) == "";
          assert Says(WithoutEnd(parts), who) == "";
        }
      } else {
        assert ([first] + WithoutEnd(rest))[1..] == WithoutEnd(rest);
        EndJoin(one, Says(WithoutEnd(rest), who));
      }
    }
  }

  // Whoever's changes are made, parts read as they did but for commas and space
  // around them.
  lemma MeantSays(parts: seq<Part>, who: string -> bool)
    ensures Core(Says(Meant(parts), who)) == Core(Says(parts, who))
  {
    var some := WithoutStart(parts);
    WithoutStartSays(parts, who);
    WithoutEndSays(some, who);
    EitherFirst(Says(Meant(parts), who));
    EitherFirst(Says(some, who));
  }

  lemma PartsRead(p: string, cs: seq<Change>, at: nat, end: nat, who: string -> bool)
    requires Fits(cs, at, end) && end <= |p|
    ensures Fits(Pick(cs, By(who)), at, end)
    ensures Says(PartsOf(p, cs, at, end), who) == Read(p, Pick(cs, By(who)), at, end)
  {
    PickFits(cs, By(who), at, end);
    if cs != [] {
      var (c, rest) := (cs[0], cs[1..]);
      FitsOrder(rest, c.to, end);
      PartsRead(p, rest, c.to, end, who);
      PickFits(rest, By(who), c.to, end);
      var held := Held(p[c.from..c.to], c.text, c.owner);
      var (keep, more) := (Keep(p[at..c.from]), PartsOf(p, rest, c.to, end));
      SaysJoin(keep + [held], more, who);
      SaysJoin(keep, [held], who);
      assert Says([held], who) == SaysOne(held, who) + "";
      assert Says(keep, who) == p[at..c.from] by { if keep != [] { assert Says(keep, who) == p[at..c.from] + ""; } }
      if who(c.owner) {
        assert Pick(cs, By(who)) == [c] + Pick(rest, By(who));
      } else {
        assert Pick(cs, By(who)) == Pick(rest, By(who));
        ReadFrom(p, Pick(rest, By(who)), at, c.to, end);
        assert p[at..c.to] == p[at..c.from] + p[c.from..c.to];
      }
    }
  }

  /** What `you` made of code, without the commas and space around either. */
  function EditsOf(parts: seq<Part>, you: string): seq<(string, string)> {
    if parts == [] then []
    else EditOf(parts[0], you) + EditsOf(parts[1..], you)
  }

  function EditOf(part: Part, you: string): seq<(string, string)> {
    if part.Held? && part.owner == you && (Core(part.was), Core(part.made)) != ("", "")
    then [(Core(part.was), Core(part.made))] else []
  }

  lemma MeantEdits(parts: seq<Part>, you: string)
    ensures EditsOf(Meant(parts), you) == EditsOf(parts, you)
  {
    StartEdits(parts, you);
    EndEdits(WithoutStart(parts), you);
  }

  lemma StartEdits(parts: seq<Part>, you: string)
    ensures EditsOf(WithoutStart(parts), you) == EditsOf(parts, you)
  {
    if parts != [] {
      var (first, rest) := (parts[0], parts[1..]);
      if first.Held? { StartTwice(first.was); StartTwice(first.made); }
      if StartOf(first) == [] { StartEdits(rest, you); }
      else {
        var now := StartOf(first)[0];
        assert StartOf(first) + rest == [now] + rest && ([now] + rest)[1..] == rest;
        assert EditOf(now, you) == EditOf(first, you);
      }
    }
  }

  lemma EndEdits(parts: seq<Part>, you: string)
    ensures EditsOf(WithoutEnd(parts), you) == EditsOf(parts, you)
  {
    if parts != [] {
      var (first, rest) := (parts[0], parts[1..]);
      EndEdits(rest, you);
      if first.Held? {
        CoreOfEnd(first.was);
        CoreOfEnd(first.made);
      }
      if WithoutEnd(rest) == [] {
        assert EditsOf(EndOf(first), you) == EditOf(first, you);
      } else {
        assert ([first] + WithoutEnd(rest))[1..] == WithoutEnd(rest);
      }
    }
  }

  lemma CoreOfEnd(s: string)
    ensures Core(TrimEnd(s)) == Core(s)
    ensures TrimEnd(s) == "" ==> Core(s) == ""
  {
    EitherFirst(s);
    EitherFirst(TrimEnd(s));
    EndTwice(s);
  }
}
