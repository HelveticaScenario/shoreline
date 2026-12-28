include "texts.dfy"
include "gaps.dfy"
include "scans.dfy"

/** Code cut into stretches that move whole, and what each is to anyone. */
module Stretches {
  import opened Texts
  import opened Gaps
  import opened Scans

  /** A stretch that moves whole, such as an option or what is between two, with others' changes in it. */
  datatype Tile = Tile(from: nat, to: nat, cs: seq<Change>)

  /** The same tiles, where they were and where they are. */
  datatype Tiles = Tiles(was: seq<Tile>, now: seq<Tile>)

  predicate IsTile(t: Tile) { t.from <= t.to && Fits(t.cs, t.from, t.to) }

  /** Whether tiles cover a text from `at` up to `end`, one after the other. */
  predicate Covers(tiles: seq<Tile>, at: nat, end: nat) {
    if tiles == [] then at == end
    else tiles[0].from == at && IsTile(tiles[0]) && Covers(tiles[1..], tiles[0].to, end)
  }

  function In(tiles: seq<Tile>): seq<Change> {
    if tiles == [] then [] else tiles[0].cs + In(tiles[1..])
  }

  lemma CoversOne(tiles: seq<Tile>, at: nat, end: nat)
    requires Covers(tiles, at, end)
    ensures at <= end && Fits(In(tiles), at, end)
    ensures tiles != [] ==> tiles[0].to <= end
  {
    if tiles != [] {
      var t := tiles[0];
      CoversOne(tiles[1..], t.to, end);
      FitsJoin(t.cs, In(tiles[1..]), at, t.to, end);
    }
  }

  /** What each tile is, but for commas and space around it, without those that are only that. */
  function Things(p: string, tiles: seq<Tile>, at: nat, end: nat): seq<seq<Part>>
    requires Covers(tiles, at, end) && end <= |p|
  {
    if tiles == [] then []
    else
      CoversOne(tiles, at, end);
      var one := Meant(PartsOf(p, tiles[0].cs, at, tiles[0].to));
      (if one == [] then [] else [one]) + Things(p, tiles[1..], tiles[0].to, end)
  }

  /** What tiles read as with the changes of those that `who` picks. */
  function Said(p: string, tiles: seq<Tile>, at: nat, end: nat, who: string -> bool): seq<string>
    requires Covers(tiles, at, end) && end <= |p|
  {
    if tiles == [] then []
    else
      CoversOne(tiles, at, end);
      PickFits(tiles[0].cs, By(who), at, tiles[0].to);
      [Read(p, Pick(tiles[0].cs, By(who)), at, tiles[0].to)] + Said(p, tiles[1..], tiles[0].to, end, who)
  }

  function Join(texts: seq<string>): string {
    if texts == [] then "" else texts[0] + Join(texts[1..])
  }

  function Owners(cs: seq<Change>): seq<string> {
    if cs == [] then []
    else
      var rest := Owners(cs[1..]);
      if cs[0].owner in rest then rest else [cs[0].owner] + rest
  }

  function Each(sets: seq<set<string>>, owner: string): seq<set<string>> {
    if sets == [] then [] else [sets[0] + {owner}] + Each(sets[1..], owner)
  }

  /** Each set of some of `owners`: whose changes an update can have. */
  function Readers(owners: seq<string>): seq<set<string>> {
    if owners == [] then [{}] else Readers(owners[1..]) + Each(Readers(owners[1..]), owners[0])
  }

  /** Whether a tile is options, or no code, with whoever's changes to it. */
  predicate IsSound(p: string, t: Tile)
    requires IsTile(t) && t.to <= |p|
  {
    forall some <- Readers(Owners(t.cs)) ::
      var who := (each: string) => each in some;
      PickFits(t.cs, By(who), t.from, t.to);
      AreOptions(Read(p, Pick(t.cs, By(who)), t.from, t.to))
  }

  predicate AreSound(p: string, tiles: seq<Tile>, at: nat, end: nat)
    requires Covers(tiles, at, end) && end <= |p|
  {
    tiles == [] || (
      CoversOne(tiles, at, end);
      IsSound(p, tiles[0]) && AreSound(p, tiles[1..], tiles[0].to, end))
  }

  lemma OwnersHave(cs: seq<Change>)
    ensures forall c <- cs :: c.owner in Owners(cs)
  {}

  lemma EachHas(sets: seq<set<string>>, owner: string, one: set<string>)
    requires one in sets
    ensures one + {owner} in Each(sets, owner)
  {
    if sets[0] != one { EachHas(sets[1..], owner, one); }
    else { assert Each(sets, owner)[0] == one + {owner}; }
  }

  lemma ReadersHave(owners: seq<string>, who: string -> bool) returns (some: set<string>)
    ensures some in Readers(owners) && forall one <- owners :: one in some <==> who(one)
    ensures forall one <- some :: one in owners
  {
    if owners == [] { some := {}; }
    else {
      var rest := ReadersHave(owners[1..], who);
      if who(owners[0]) {
        EachHas(Readers(owners[1..]), owners[0], rest);
        some := rest + {owners[0]};
      } else {
        some := rest;
      }
    }
  }

  // Each set of people was looked at, or one that reads the same.
  lemma {:induction false} SoundToAll(p: string, tiles: seq<Tile>, at: nat, end: nat, who: string -> bool)
    requires Covers(tiles, at, end) && end <= |p| && AreSound(p, tiles, at, end)
    ensures forall text <- Said(p, tiles, at, end, who) :: AreOptions(text)
    decreases |tiles|
  {
    if tiles != [] {
      var t := tiles[0];
      CoversOne(tiles, at, end);
      SoundToAll(p, tiles[1..], t.to, end, who);
      var some := ReadersHave(Owners(t.cs), who);
      var one := (each: string) => each in some;
      OwnersHave(t.cs);
      assert forall c <- t.cs :: one(c.owner) == who(c.owner);
      PickAgree(t.cs, By(one), By(who));
      assert IsSound(p, t);
      PickFits(t.cs, By(one), at, t.to);
      assert AreOptions(Read(p, Pick(t.cs, By(one)), at, t.to));
      assert Said(p, tiles, at, end, who)
        == [Read(p, Pick(t.cs, By(who)), at, t.to)] + Said(p, tiles[1..], t.to, end, who);
    }
  }

  /** Texts without the commas and space around each, nor those that are only that. */
  function Cores(texts: seq<string>): seq<string> {
    if texts == [] then []
    else (if Core(texts[0]) == "" then [] else [Core(texts[0])]) + Cores(texts[1..])
  }

  /** Whether both have the same code in some order, with any commas and space around each. */
  predicate AreSameThings(some: seq<string>, others: seq<string>) {
    multiset(Cores(some)) == multiset(Cores(others))
  }

  function CoresOf(things: seq<seq<Part>>, who: string -> bool): seq<string> {
    if things == [] then []
    else (if Core(Says(things[0], who)) == "" then [] else [Core(Says(things[0], who))]) + CoresOf(things[1..], who)
  }

  lemma {:induction false} SaidOfCover(p: string, tiles: seq<Tile>, at: nat, end: nat, who: string -> bool)
    requires Covers(tiles, at, end) && end <= |p|
    ensures Fits(Pick(In(tiles), By(who)), at, end)
    ensures Read(p, Pick(In(tiles), By(who)), at, end) == Join(Said(p, tiles, at, end, who))
  {
    if tiles != [] {
      var (t, rest) := (tiles[0], tiles[1..]);
      CoversOne(tiles, at, end);
      SaidOfCover(p, rest, t.to, end, who);
      PickJoin(t.cs, In(rest), By(who));
      PickFits(t.cs, By(who), at, t.to);
      ReadJoin(p, Pick(t.cs, By(who)), Pick(In(rest), By(who)), at, t.to, end);
      var one := Read(p, Pick(t.cs, By(who)), at, t.to);
      assert Said(p, tiles, at, end, who)[1..] == Said(p, rest, t.to, end, who);
      assert Join(Said(p, tiles, at, end, who)) == one + Join(Said(p, rest, t.to, end, who));
    }
  }

  lemma {:induction false} ThingsSay(p: string, tiles: seq<Tile>, at: nat, end: nat, who: string -> bool)
    requires Covers(tiles, at, end) && end <= |p|
    ensures CoresOf(Things(p, tiles, at, end), who) == Cores(Said(p, tiles, at, end, who))
  {
    if tiles != [] {
      var (t, rest) := (tiles[0], tiles[1..]);
      CoversOne(tiles, at, end);
      ThingsSay(p, rest, t.to, end, who);
      var parts := PartsOf(p, t.cs, at, t.to);
      PartsRead(p, t.cs, at, t.to, who);
      MeantSays(parts, who);
      var (one, more) := (Meant(parts), Things(p, rest, t.to, end));
      var said := Read(p, Pick(t.cs, By(who)), at, t.to);
      assert Said(p, tiles, at, end, who)[1..] == Said(p, rest, t.to, end, who);
      if one == [] {
        assert Things(p, tiles, at, end) == more;
        assert Core(said) == "";
      } else {
        assert Things(p, tiles, at, end) == [one] + more;
        assert ([one] + more)[1..] == more;
      }
    }
  }

  lemma CoresJoin(xs: seq<seq<Part>>, ys: seq<seq<Part>>, who: string -> bool)
    ensures CoresOf(xs + ys, who) == CoresOf(xs, who) + CoresOf(ys, who)
  {
    if xs == [] { assert xs + ys == ys; }
    else { assert (xs + ys)[1..] == xs[1..] + ys; CoresJoin(xs[1..], ys, who); }
  }

  /** Where `t` is in `ys`, which has the same as `xs`, and that the rest are the same. */
  lemma {:induction false} SameRest<T>(xs: seq<T>, ys: seq<T>) returns (k: nat)
    requires xs != [] && multiset(xs) == multiset(ys)
    ensures k < |ys| && ys == ys[..k] + [xs[0]] + ys[k + 1..]
    ensures multiset(xs[1..]) == multiset(ys[..k] + ys[k + 1..])
  {
    assert xs == [xs[0]] + xs[1..];
    assert xs[0] in multiset(ys);
    k :| 0 <= k < |ys| && ys[k] == xs[0];
    assert ys == ys[..k] + [xs[0]] + ys[k + 1..];
    assert multiset(ys[..k] + ys[k + 1..]) == multiset(ys) - multiset{xs[0]};
    assert multiset(xs[1..]) == multiset(xs) - multiset{xs[0]};
  }

  lemma {:induction false} SameCores(xs: seq<seq<Part>>, ys: seq<seq<Part>>, who: string -> bool)
    requires multiset(xs) == multiset(ys)
    ensures multiset(CoresOf(xs, who)) == multiset(CoresOf(ys, who))
    decreases |xs|
  {
    if xs == [] { assert |ys| == |multiset(ys)| == 0; }
    else {
      var k := SameRest(xs, ys);
      SameCores(xs[1..], ys[..k] + ys[k + 1..], who);
      CoresJoin(ys[..k], ys[k + 1..], who);
      CoresJoin(ys[..k] + [xs[0]], ys[k + 1..], who);
      CoresJoin(ys[..k], [xs[0]], who);
      CoresJoin([xs[0]], xs[1..], who);
      assert xs == [xs[0]] + xs[1..];
    }
  }
}
