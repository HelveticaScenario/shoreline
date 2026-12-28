/**
 * Which of a text is code, and which brackets, strings and comments are open in
 * it. As it runs in `scans.ts`: change the two together.
 */
module Scans {
  datatype Mode =
    | Code
    | Slash // After a slash, which can start a comment.
    | Line
    | Block
    | Star // After a star in a block comment.
    | Quote(quote: char)
    | Escape(quote: char)
    | Dollar // After a dollar in a template.
    | Pattern
    | Set // In square brackets in a pattern, where a slash does not end it.
    | PatternEscape
    | SetEscape

  /** What a text starts with, as far as it is read. */
  datatype Head = Nothing | Name | Named | Option | Other

  /**
   * How a text ends. `open` is the brackets that it leaves open. `lead` is the
   * commas before its first code and `trail` those after its last, outside of any
   * brackets. `last` is its last code or comma, and `end` its last code.
   * `word` is the word or the signs in a row that it ends with, and a space if one
   * follows.
   */
  datatype Scan = Scan(
    mode: Mode, open: seq<char>, bad: bool, head: Head, lead: nat, trail: nat, last: char, end: char, word: string)

  const Clean := Scan(Code, [], false, Nothing, 0, 0, ' ', ' ', "")

  predicate EndsLine(c: char) { c in "\r\n\u2028\u2029" }

  predicate IsSpace(c: char) { c in " \t\r\n" }

  /** Space that is none to `IsSpace`, as code pasted from elsewhere can have. */
  predicate IsOddSpace(c: char) {
    c in "\u00A0\u1680\u2028\u2029\u202F\u205F\u3000\uFEFF" || '\u2000' <= c <= '\u200A'
  }

  predicate IsDigit(c: char) { '0' <= c <= '9' }

  predicate IsName(c: char) {
    'a' <= c <= 'z' || 'A' <= c <= 'Z' || IsDigit(c) || c in "_$" || (c > '\u007F' && !IsOddSpace(c))
  }

  /** Whether code can end in it. */
  predicate IsEnd(c: char) { IsName(c) || c in "'\"`)]}" }

  /** The words that a value comes after. */
  const BeforeValue := [
    "await", "case", "delete", "do", "else", "in", "instanceof", "new", "of", "return", "throw", "typeof", "void", "yield"]

  function Trimmed(word: string): string {
    if word != "" && word[|word| - 1] == ' ' then word[..|word| - 1] else word
  }

  /** Whether a slash after it divides. After anything else, one starts a pattern. */
  predicate CanDivide(s: Scan) {
    if IsEnd(s.last) then Trimmed(s.word) !in BeforeValue else Trimmed(s.word) in ["++", "--"]
  }

  /** `word` with `c` after it. */
  function WordWith(word: string, c: char): string {
    if (IsName(c) && word != "" && IsName(word[|word| - 1])) || (c in "+-" && word == [c]) then word + [c]
    else if IsName(c) || c in "+-" then [c]
    else ""
  }

  function HeadWith(head: Head, c: char): Head {
    match head
    case Nothing => if IsName(c) then Name else if c in "'\"" then Named else Other
    case Name => if IsName(c) then Name else if c == ':' then Option else Other
    case Named => if c == ':' then Option else Other
    case _ => head
  }

  function Coded(s: Scan, c: char): Scan {
    // The point in `5.` ends a number.
    var end := if c == '.' && IsDigit(s.last) then s.last else c;
    s.(mode := Code, head := if s.open == [] then HeadWith(s.head, c) else s.head, trail := 0,
       last := end, end := end, word := WordWith(s.word, c))
  }

  /** `$` is what opens a hole in a template. */
  function Closes(open: char): char {
    if open == '(' then ')' else if open == '[' then ']' else '}'
  }

  function InCode(s: Scan, c: char): Scan {
    if c == '/' then s.(mode := Slash)
    else if c in "'\"`" then Coded(s, c).(mode := Quote(c))
    else if c == ',' && s.open == [] then
      if s.head == Nothing then s.(mode := Code, lead := s.lead + 1, last := c, word := "")
      else s.(mode := Code, head := if s.head == Option then Option else Other, trail := s.trail + 1, last := c, word := "")
    else if IsSpace(c) then
      s.(mode := Code, head := if s.open == [] && s.head == Name then Named else s.head,
         word := if s.word == "" then "" else Trimmed(s.word) + " ")
    else if c in "([{" then Coded(s, c).(open := s.open + [c])
    else if c in ")]}" then
      if s.open == [] || Closes(s.open[|s.open| - 1]) != c then s.(bad := true)
      else
        var rest := s.open[..|s.open| - 1];
        Coded(s, c).(open := rest, mode := if s.open[|s.open| - 1] == '$' then Quote('`') else Code)
    else Coded(s, c)
  }

  function InQuote(s: Scan, quote: char, c: char): Scan {
    if c == '\\' then s.(mode := Escape(quote))
    else if c == quote then s.(mode := Code)
    else if quote == '`' && c == '$' then s.(mode := Dollar)
    else if quote != '`' && EndsLine(c) then s.(bad := true)
    else s.(mode := Quote(quote))
  }

  function InPattern(s: Scan, c: char, inSet: bool): Scan {
    if EndsLine(c) then s.(bad := true)
    else if c == '\\' then s.(mode := if inSet then SetEscape else PatternEscape)
    // Code can end in a pattern, as it can in brackets.
    else if c == '/' && !inSet then s.(mode := Code, last := ')', end := ')')
    else s.(mode := if c == '[' then Set else if c == ']' || !inSet then Pattern else Set)
  }

  function Step(s: Scan, c: char): Scan {
    if s.bad then s
    else
      match s.mode
      case Code => InCode(s, c)
      case Slash =>
        if c == '/' then s.(mode := Line)
        else if c == '*' then s.(mode := Block)
        else if CanDivide(s) then InCode(Coded(s, '/'), c)
        else InPattern(Coded(s, '/'), c, false)
      case Line => if EndsLine(c) then s.(mode := Code) else s
      case Block => if c == '*' then s.(mode := Star) else s
      case Star => if c == '/' then s.(mode := Code) else if c == '*' then s else s.(mode := Block)
      case Quote(quote) => InQuote(s, quote, c)
      case Escape(quote) => s.(mode := Quote(quote))
      case Dollar =>
        if c == '{' then s.(mode := Code, open := s.open + ['$'], last := '{', word := "") else InQuote(s, '`', c)
      case Pattern => InPattern(s, c, false)
      case Set => InPattern(s, c, true)
      case PatternEscape => if EndsLine(c) then s.(bad := true) else s.(mode := Pattern)
      case SetEscape => if EndsLine(c) then s.(bad := true) else s.(mode := Set)
  }

  function Run(s: Scan, text: string): Scan
    decreases |text|
  {
    if text == "" then s else Run(Step(s, text[0]), text[1..])
  }

  /** A text without the commas and the space right in braces, as between options. */
  function Letters(text: string): string { LettersFrom(Clean, text) }

  function LettersFrom(s: Scan, text: string): string
    decreases |text|
  {
    if text == "" then ""
    else
      var inBraces := !s.bad && s.mode == Code && s.open != [] && s.open[|s.open| - 1] == '{';
      (if inBraces && (IsSpace(text[0]) || text[0] == ',') then "" else [text[0]]) + LettersFrom(Step(s, text[0]), text[1..])
  }

  /** Whether a text closes what it does not open, or has a string without its end. */
  predicate IsBroken(text: string) { Run(Clean, text).bad }

  /** Whether a text closes all that it opens, and nothing else. */
  predicate IsWhole(text: string) {
    var s := Run(Clean, text);
    !s.bad && s.mode == Code && s.open == []
  }

  /** Whether a text is whole, and is options or no code. */
  predicate AreOptions(text: string) {
    var s := Run(Clean, text);
    IsWhole(text) && (s.head == Nothing || (s.head == Option && IsEnd(s.end)))
  }

  /**
   * Whether there is a comma between the code of any two texts. `needs` is
   * whether there was code and no comma since.
   */
  predicate AreApart(texts: seq<string>, needs: bool) {
    texts == [] || (
      var s := Run(Clean, texts[0]);
      if s.head == Nothing then AreApart(texts[1..], needs && s.lead == 0)
      else (needs ==> s.lead > 0) && AreApart(texts[1..], s.trail == 0))
  }

  /**
   * Whether there is just one comma between the code of any two texts, and none
   * before the first. `room` is how many there can be, and `more` whether one
   * comes after the last.
   */
  predicate AreEven(texts: seq<string>, room: nat, more: bool) {
    if texts == [] then more ==> room == 1
    else
      var s := Run(Clean, texts[0]);
      && s.lead <= room
      && (if s.head == Nothing then AreEven(texts[1..], room - s.lead, more)
          else s.lead == room && s.trail <= 1 && AreEven(texts[1..], 1 - s.trail, more))
  }

  /** Whether code can come after `text` as the first in brackets, or after a comma. */
  predicate IsBefore(text: string) {
    var s := Run(Clean, text);
    !s.bad && s.mode == Code && s.last in ",([{"
  }

  /** Whether `text` starts with a comma, or closes the brackets that it is in. */
  predicate IsAfter(text: string) {
    text != "" && (text[0] in ",)]}" || (IsSpace(text[0]) && IsAfter(text[1..])))
  }

  predicate HasComma(text: string) {
    text != "" && (text[0] == ',' || (IsSpace(text[0]) && HasComma(text[1..])))
  }

  lemma RunJoin(s: Scan, x: string, y: string)
    ensures Run(s, x + y) == Run(Run(s, x), y)
    decreases |x|
  {
    if x == "" { assert x + y == y; }
    else { assert (x + y)[1..] == x[1..] + y; RunJoin(Step(s, x[0]), x[1..], y); }
  }

  /** Whether `t` is before what an option's name has after it, or in no option. */
  predicate IsEarly(t: Scan) { t.head in {Nothing, Name, Named} && t.open == [] }

  /** Whether `s` is as `t` is, with `base` open around it. */
  predicate IsUnder(s: Scan, t: Scan, base: seq<char>) {
    && !s.bad && !t.bad && s.mode == t.mode && s.open == base + t.open
    && (IsEarly(t) || (s.word == t.word && (IsEnd(s.last) || IsEnd(t.last) ==> s.last == t.last)))
  }

  lemma BadStays(s: Scan, text: string)
    requires s.bad
    ensures Run(s, text).bad
  {
    if text != "" { BadStays(Step(s, text[0]), text[1..]); }
  }

  // Once a text is no option, it is none whatever follows.
  lemma OtherStays(s: Scan, text: string)
    requires s.head == Other
    ensures Run(s, text).head == Other
    decreases |text|
  {
    if text != "" { OtherStays(Step(s, text[0]), text[1..]); }
  }

  lemma CodeUnder(s: Scan, t: Scan, base: seq<char>, c: char)
    requires IsUnder(s, t, base) && !InCode(t, c).bad && InCode(t, c).head != Other
    ensures IsUnder(InCode(s, c), InCode(t, c), base)
  {
    if c in "([{" { assert base + (t.open + [c]) == (base + t.open) + [c]; }
    if c in ")]}" {
      assert t.open != [];
      assert s.open[|s.open| - 1] == t.open[|t.open| - 1];
      assert s.open[..|s.open| - 1] == base + t.open[..|t.open| - 1];
    }
  }

  lemma StepUnder(s: Scan, t: Scan, base: seq<char>, c: char)
    requires IsUnder(s, t, base) && !Step(t, c).bad && Step(t, c).head != Other
    ensures IsUnder(Step(s, c), Step(t, c), base)
  {
    match t.mode
    case Code => CodeUnder(s, t, base, c);
    case Slash =>
      if c != '/' && c != '*' {
        assert !IsEarly(t);
        assert CanDivide(s) == CanDivide(t);
        if CanDivide(t) { CodeUnder(Coded(s, '/'), Coded(t, '/'), base, c); }
      }
    case Dollar => if c == '{' { assert base + (t.open + ['$']) == (base + t.open) + ['$']; }
    case _ =>
  }

  lemma RunUnder(s: Scan, t: Scan, base: seq<char>, text: string)
    requires IsUnder(s, t, base) && !Run(t, text).bad && Run(t, text).head != Other
    ensures IsUnder(Run(s, text), Run(t, text), base)
    decreases |text|
  {
    if text != "" {
      if Step(t, text[0]).bad { BadStays(Step(t, text[0]), text[1..]); }
      if Step(t, text[0]).head == Other { OtherStays(Step(t, text[0]), text[1..]); }
      StepUnder(s, t, base, text[0]);
      RunUnder(Step(s, text[0]), Step(t, text[0]), base, text[1..]);
    }
  }

  function Joined(texts: seq<string>): string {
    if texts == [] then "" else texts[0] + Joined(texts[1..])
  }

  // Whatever is before them, options start and end in code, with the same
  // brackets open: no comment, string or bracket goes on from one to another.
  lemma OptionsStay(x: string, texts: seq<string>, i: nat)
    requires i <= |texts| && forall text <- texts :: AreOptions(text)
    requires !Run(Clean, x).bad && Run(Clean, x).mode == Code
    ensures var (s, t) := (Run(Clean, x), Run(Clean, x + Joined(texts[..i])));
      !t.bad && t.mode == Code && t.open == s.open
    decreases i
  {
    if i == 0 { assert x + Joined(texts[..0]) == x; }
    else {
      var s := Run(Clean, x);
      assert AreOptions(texts[0]) && forall text <- texts[1..] :: text in texts;
      RunJoin(Clean, x, texts[0]);
      RunUnder(s, Clean, s.open, texts[0]);
      OptionsStay(x + texts[0], texts[1..], i - 1);
      assert texts[..i][0] == texts[0] && texts[..i][1..] == texts[1..][..i - 1];
      assert x + Joined(texts[..i]) == (x + texts[0]) + Joined(texts[1..][..i - 1]);
    }
  }
}
