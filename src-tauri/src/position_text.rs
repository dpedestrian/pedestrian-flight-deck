//! Finds the player's position in the text that the game shows with `r_DisplayInfo 1`, as Windows' text
//! recognition read it.
//!
//! The lines it looks for, white and right-aligned at the upper right (numbers made up):
//! ```text
//! Zone: SolarSystem_123456789012 Pos: 12345678.9012km -2345678.9012km 1234.56m
//! Zone: Root Pos: 12345678.9012km -2345678.9012km 1234.56m
//! ```
//! Other zones, such as a ship, can come before these, with any name. They are passed over: their names can
//! hold ids, and what a station, hangar or planet shows there is not known.
//!
//! Recognition makes slips: 0 read as O or 6, 9 as G, a character too many, a line in two parts. Against them:
//! - The same position stands in two lines, and each is recognised several times, made ready in different ways. Each of
//!   these readings is a witness (see [`agreed`] for how many must agree).
//! - Where they read different digits, each of them is proposed. A letter where a digit belongs only counts if no witness has a
//!   digit there, as the digits it can be.
//!
//! Recognition can make the same slip each time. So what comes out here is only a proposal: `screen_lines::doubts` has
//! to compare it with the picture.
//!
//! No other text leaves this file than those numbers and the name of a star system from [`SYSTEMS`].

/// A word that the text recognition found, with its place in the picture.
#[derive(Clone, Debug)]
pub struct Word {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Position {
    /// In metres, from the centre of the star system.
    pub metres: [f64; 3],
    /// The three numbers as the game writes them, to compare with the picture.
    pub written: String,
    /// From another line, see [`system`].
    pub system: Option<&'static str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// Neither line was found: most likely the game doesn't show them.
    NoLines,
    /// Something was there, but it can't be told for certain what it says.
    Unsure,
}

/// The star systems whose name may leave this file.
const SYSTEMS: [&str; 3] = ["Stanton", "Pyro", "Nyx"];
/// Far more than the size of a star system, in metres.
const FARTHEST_M: f64 = 1e12;

/// What recognition read in one picture of the lines, made ready in one way.
#[derive(Clone, Debug)]
pub enum Look {
    /// The two lines, one under the other.
    Lines(Vec<Word>),
    /// Only what is the same in both: the end, with the numbers.
    Common(Vec<Word>),
}

/// The positions that enough readings agree on. `looks` are of the same moment. The picture itself then has to tell which is true, see `screen_lines::doubts`.
pub fn positions(looks: &[Look]) -> Result<Vec<Position>, Refused> {
    let mut witnesses = Vec::new();
    let mut seen = false;
    for (look, words) in looks.iter().enumerate() {
        let (words, common) = match words {
            Look::Lines(words) => (words, false),
            Look::Common(words) => (words, true),
        };
        let wide = letter_width(words);
        for row in rows(words) {
            let line = if common { None } else { line_of(&row) };
            seen |= line.is_some();
            if common || line.is_some() {
                witnesses.extend(numbers(&row, wide).map(|numbers| Witness { look, line, numbers }));
            }
        }
    }
    // Other lines can end the same too. One of the two names has to be there; the other can be unreadable.
    if !seen {
        return Err(Refused::NoLines);
    }
    let found = agreed(&witnesses);
    if found.is_empty() { Err(Refused::Unsure) } else { Ok(found) }
}

/// How wide a letter is in this picture: the middle one of what the longer words give.
fn letter_width(words: &[Word]) -> f32 {
    let mut each: Vec<f32> = words
        .iter()
        .map(|w| (w.width, w.text.chars().count()))
        .filter(|(_, letters)| *letters >= 6)
        .map(|(width, letters)| width / letters as f32)
        .collect();
    each.sort_by(f32::total_cmp);
    each.get(each.len() / 2).copied().unwrap_or(0.0)
}

/// A line without its spaces, with where each letter starts and ends.
struct Row {
    text: Vec<char>,
    places: Vec<(f32, f32)>,
}

/// The words as lines, from top to bottom. Recognition can give one line in two parts, so what stands at the
/// same height belongs together.
fn rows(words: &[Word]) -> Vec<Row> {
    let middle = |w: &Word| w.y + w.height / 2.0;
    let mut heights: Vec<f32> = words.iter().map(|w| w.height).collect();
    heights.sort_by(f32::total_cmp);
    let near = 0.4 * heights.get(heights.len() / 2).copied().unwrap_or(0.0);
    let mut sorted: Vec<&Word> = words.iter().collect();
    sorted.sort_by(|a, b| middle(a).total_cmp(&middle(b)));
    let mut rows: Vec<Vec<&Word>> = Vec::new();
    for word in sorted {
        match rows.last_mut() {
            Some(row) if row.last().is_some_and(|last| middle(word) - middle(last) < near) => row.push(word),
            _ => rows.push(vec![word]),
        }
    }
    rows.into_iter()
        .map(|mut row| {
            row.sort_by(|a, b| a.x.total_cmp(&b.x));
            let mut whole = Row { text: Vec::new(), places: Vec::new() };
            for word in row {
                let letters: Vec<char> = word.text.chars().filter(|c| !c.is_whitespace()).collect();
                let each = word.width / letters.len().max(1) as f32;
                whole.places.extend((0..letters.len()).map(|i| (word.x + i as f32 * each, word.x + (i + 1) as f32 * each)));
                whole.text.extend(letters);
            }
            whole
        })
        .collect()
}

/// Letters and digits that recognition mixes up are made the same, to compare names and labels.
fn fold(c: char) -> char {
    match c {
        '0' | 'O' | 'o' | 'Q' | 'Ö' | 'ö' | 'Ø' => 'o',
        '1' | 'l' | 'I' | 'i' | '|' | 't' | 'f' => 'l',
        '5' | 'S' | 's' => 's',
        other => other.to_ascii_lowercase(),
    }
}
fn folded(text: &[char]) -> Vec<char> {
    text.iter().filter(|c| c.is_alphanumeric()).map(|c| fold(*c)).collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Line {
    SolarSystem,
    Root,
}

/// Which of the two lines this is.
fn line_of(row: &Row) -> Option<Line> {
    let name = folded(&row.text);
    let has = |with: &str, most: usize, start: usize| {
        let with = folded(&with.chars().collect::<Vec<_>>());
        (0..name.len().min(start)).any(|at| slips(&name[at..], &with) <= most)
    };
    if has("SolarSystem", 3, usize::MAX) {
        Some(Line::SolarSystem)
    } else if has("RootPos", 2, 7) {
        // Only near the start: the end of another zone's id, such as 001, is read like it.
        Some(Line::Root)
    } else {
        None
    }
}

/// How many letters are wrong, missing or too many at the start of `text`, against `wanted`.
fn slips(text: &[char], wanted: &[char]) -> usize {
    let mut costs: Vec<usize> = (0..=wanted.len()).collect();
    let mut best = wanted.len();
    for (i, c) in text.iter().take(wanted.len() + 2).enumerate() {
        let mut corner = costs[0];
        costs[0] = i + 1;
        for (j, w) in wanted.iter().enumerate() {
            let cost = (corner + usize::from(c != w)).min(costs[j] + 1).min(costs[j + 1] + 1);
            corner = std::mem::replace(&mut costs[j + 1], cost);
        }
        best = best.min(costs[wanted.len()]);
    }
    best
}

/// A number as read: each digit as the digits it can be, one bit for each.
#[derive(Clone, Debug, PartialEq)]
struct Number {
    negative: bool,
    whole: Vec<u16>,
    decimals: Vec<u16>,
    kilometres: bool,
}

impl Number {
    fn digits(&self) -> impl Iterator<Item = &u16> {
        self.whole.iter().chain(&self.decimals)
    }
}

const ANY_DIGIT: u16 = 0x3ff;
/// How many letters that could be any digit one line may have.
const UNKNOWN: usize = 2;

/// More digits than this before the point are not a number, but the line's id with "Pos:" read as digits behind it.
const LONGEST: usize = 9;

fn digits_for(c: char) -> Option<u16> {
    let one_of = |digits: &[u16]| digits.iter().fold(0, |all, d| all | 1 << d);
    Some(match c {
        '0'..='9' => 1 << c.to_digit(10)?,
        'O' | 'o' | 'Ö' | 'ö' | 'Ø' => one_of(&[0]),
        'l' | 'I' | '|' => one_of(&[1]),
        'G' => one_of(&[6, 9]),
        'S' | 's' => one_of(&[5, 8]),
        'B' => one_of(&[6, 8]),
        'e' => one_of(&[0, 6, 8]),
        'k' | 'K' | 'm' | 'n' => return None, // Units, and what they are misread as.
        c if c.is_alphabetic() => ANY_DIGIT,
        _ => return None,
    })
}
fn is_minus(c: char) -> bool {
    matches!(c, '-' | '\u{2010}'..='\u{2015}' | '\u{2212}')
}

/// The three numbers at the end of the line. `wide`: how wide a letter is.
fn numbers(row: &Row, wide: f32) -> Option<[Number; 3]> {
    // The first one starts a word, or comes after the colon, whatever that was read as.
    let starts = |at: usize| {
        is_minus(row.text[at]) || row.text[at].is_ascii_digit() || digits_for(row.text[at]).is_some_and(|d| d != ANY_DIGIT)
    };
    let apart = |at: usize| {
        at == 0 || !row.text[at - 1].is_alphanumeric() && !is_minus(row.text[at - 1]) && !matches!(row.text[at - 1], '.' | ',')
            || row.places[at].0 - row.places[at - 1].1 > 0.5 * wide
    };
    let found = (0..row.text.len()).filter(|at| starts(*at) && apart(*at)).find_map(|from| {
        let (mut all, mut at) = (Vec::new(), from);
        while let Some((number, next)) = number(&row.text, at) {
            all.push(number);
            at = next;
        }
        // At most a speck after the last one.
        let rest = &row.text[at..];
        (!all.is_empty() && rest.len() <= 1 && rest.iter().all(|c| !c.is_alphanumeric())).then_some(all)
    })?;
    let found: [Number; 3] = found.try_into().ok()?; // Not the last three of four.
    (found.iter().flat_map(Number::digits).filter(|d| **d == ANY_DIGIT).count() <= UNKNOWN).then_some(found)
}

/// The number that starts at `at`, and where the next one starts. The game writes kilometres with four decimals and
/// metres with two, so the decimals tell the unit where its letters came out wrong.
fn number(text: &[char], mut at: usize) -> Option<(Number, usize)> {
    let skip = |from: usize, which: &dyn Fn(char) -> bool| from + text[from..].iter().take_while(|c| which(**c)).count();
    let begin = at;
    at = skip(at, &is_minus);
    let negative = at > begin;
    let point = skip(at, &|c| digits_for(c).is_some());
    let whole: Vec<u16> = text[at..point].iter().filter_map(|c| digits_for(*c)).collect();
    if whole.is_empty() || whole.len() > LONGEST || (whole.len() > 1 && whole[0] == 1) {
        return None; // No digits, or a zero in front of others.
    }
    at = skip(point, &|c| matches!(c, '.' | ','));
    let after = &text[at..];
    let decimals = |n: usize| after.get(..n)?.iter().map(|c| digits_for(*c)).collect::<Option<Vec<u16>>>();
    let unit = |from: usize, words: &[&str]| {
        words.iter().find(|w| after[from..].iter().copied().take(w.len()).eq(w.chars())).map(|w| at + from + w.len())
    };
    if at == point {
        return None;
    }
    if let Some((decimals, next)) = decimals(4).and_then(|d| Some((d, unit(4, &["km", "kn", "k.", "11m", "1m", "lm", "Im", "k"])?))) {
        return Some((Number { negative, whole, decimals, kilometres: true }, next));
    }
    let (decimals, next) = decimals(2).and_then(|d| Some((d, unit(2, &["m", "rn", "n", "."])?)))?;
    Some((Number { negative, whole, decimals, kilometres: false }, next))
}

/// One line as read in one picture.
#[derive(Clone, Debug)]
struct Witness {
    look: usize,
    /// None: from what both lines have in common.
    line: Option<Line>,
    numbers: [Number; 3],
}

/// Whether two readings have the same signs, units and number of digits.
fn same_form(a: &[Number; 3], b: &[Number; 3]) -> bool {
    let form = |n: &Number| (n.negative, n.kilometres, n.whole.len());
    a.iter().map(form).eq(b.iter().map(form))
}

/// At least this many witnesses must agree on the form, from two pictures, and from both lines or what they have in common.
const WITNESSES: usize = 3;
/// More answers than this are no answer.
const ANSWERS: usize = 16;

/// The positions that enough witnesses speak for, the most likely first. Recognition can read a digit wrong in one of the lines
/// each time, whatever the picture is made ready like. So where they read different digits, each of these is told.
fn agreed(witnesses: &[Witness]) -> Vec<Position> {
    let with = |first: &Witness| witnesses.iter().filter(|w| same_form(&w.numbers, &first.numbers)).collect::<Vec<_>>();
    let enough = |with: &[&Witness]| {
        with.len() >= WITNESSES
            && with.iter().any(|w| w.look != with[0].look)
            && with.iter().any(|w| w.line != with[0].line || w.line.is_none())
    };
    let Some(with) = witnesses.iter().map(with).filter(|with| enough(with)).max_by_key(Vec::len) else { return Vec::new() };
    // For each digit what it was read as, the most often first.
    let digits = with[0].numbers.iter().flat_map(Number::digits).count();
    let read_as: Vec<Vec<(usize, u16)>> = (0..digits)
        .map(|at| {
            let read: Vec<u16> = with.iter().filter_map(|w| w.numbers.iter().flat_map(Number::digits).nth(at).copied()).collect();
            let count = |one: &dyn Fn(u16) -> bool| {
                let mut all: Vec<(usize, u16)> = (0..10).map(|d| 1 << d)
                    .map(|d| (read.iter().filter(|r| one(**r) && **r & d != 0).count(), d))
                    .filter(|(count, _)| *count > 0)
                    .collect();
                all.sort_by_key(|(count, _)| std::cmp::Reverse(*count));
                all
            };
            let sure = count(&|r| r.count_ones() == 1);
            if sure.is_empty() { count(&|r| r != ANY_DIGIT) } else { sure }
        })
        .collect();
    // With too many answers, a digit that was read only once is left out.
    let answers = |least: usize| {
        let some: Vec<Vec<u16>> = read_as.iter().map(|d| d.iter().filter(|(count, _)| *count >= least).map(|(_, d)| *d).collect()).collect();
        (some.iter().try_fold(1usize, |all, d| all.checked_mul(d.len())).is_some_and(|n| (1..=ANSWERS).contains(&n))).then_some(some)
    };
    let Some(answers) = answers(1).or_else(|| answers(2)) else { return Vec::new() };
    let mut all = vec![Vec::new()];
    for digit in &answers {
        all = digit.iter().flat_map(|d| all.iter().map(move |so_far: &Vec<u16>| [so_far.as_slice(), &[*d]].concat())).collect();
    }
    all.into_iter()
        .filter_map(|digits| {
            let mut numbers = with[0].numbers.clone();
            numbers.iter_mut().flat_map(|n| n.whole.iter_mut().chain(&mut n.decimals)).zip(digits).for_each(|(to, d)| *to = d);
            let (metres, written) = metres(&numbers)?;
            Some(Position { metres, written, system: None })
        })
        .collect()
}

/// The numbers in metres, and as the game writes them.
fn metres(numbers: &[Number; 3]) -> Option<([f64; 3], String)> {
    let mut found = [0.0; 3];
    let mut written = Vec::new();
    for (value, number) in found.iter_mut().zip(numbers) {
        let mut text = String::from(if number.negative { "-" } else { "" });
        for (at, digit) in number.digits().enumerate() {
            if at == number.whole.len() {
                text.push('.');
            }
            if digit.count_ones() != 1 {
                return None; // Still open which digit it is.
            }
            text.push(char::from_digit(digit.trailing_zeros(), 10)?);
        }
        *value = text.parse::<f64>().ok()? * if number.kilometres { 1000.0 } else { 1.0 };
        if value.abs() > FARTHEST_M {
            return None;
        }
        written.push(text + if number.kilometres { "km" } else { "m" });
    }
    Some((found, written.join(" ")))
}

/// The star system in "Current player location : PyroSolarSystem", if it is one the deck knows.
pub fn system(words: &[Word]) -> Option<&'static str> {
    rows(words).iter().find_map(|row| system_in(&row.text))
}
fn system_in(row: &[char]) -> Option<&'static str> {
    let row = folded(row);
    let like = |text: &str| folded(&text.chars().collect::<Vec<_>>());
    let name = row.strip_prefix(like("Currentplayerlocation").as_slice())?.strip_suffix(like("SolarSystem").as_slice())?;
    SYSTEMS.into_iter().find(|system| like(system) == name)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CLIENT: &str = "Client: MadeUpPlayer Id: 100000000001";
    const SHIP: &str = "Zone: TEST_Ship_200000000002 Pos: -3.25m 11.60m 4.08m";
    const SOLAR: &str = "Zone: SolarSystem_300000000003 Pos: 12345678.9012km -2345678.0690km 1234.56m";
    const ROOT: &str = "Zone: Root Pos: 12345678.9012km -2345678.0690km 1234.56m";
    const PLACE: &str = "Current player location : PyroSolarSystem";

    /// Lines as recognition gives them, 20 apart, each word at its place.
    fn words(lines: &[&str]) -> Vec<Word> {
        let mut words = Vec::new();
        for (row, line) in lines.iter().enumerate() {
            let mut x = 0.0;
            for text in line.split(' ') {
                let width = 10.0 * text.chars().count() as f32;
                words.push(Word { text: text.into(), x, y: row as f32 * 20.0 + (x as i32 % 3) as f32, width, height: 14.0 });
                x += width + 10.0;
            }
        }
        words
    }
    fn lines_of(looks: &[Vec<Word>]) -> Vec<Look> {
        looks.iter().cloned().map(Look::Lines).collect()
    }
    /// The only position that enough readings agree on.
    fn position(looks: &[Vec<Word>]) -> Result<Position, Refused> {
        let mut all = positions(&lines_of(looks))?;
        if all.len() == 1 { Ok(all.remove(0)) } else { Err(Refused::Unsure) }
    }
    /// The same text in two pictures.
    fn found(lines: &[&str]) -> Result<Position, Refused> {
        position(&[words(lines), words(lines)])
    }
    const HERE: [f64; 3] = [12_345_678_901.2, -2_345_678_069.0, 1234.56];
    fn close(result: Result<Position, Refused>) -> bool {
        result.is_ok_and(|p| p.metres.iter().zip(HERE).all(|(a, b)| (a - b).abs() < 0.001))
    }

    #[test]
    fn reads_the_lines() {
        let all = found(&[CLIENT, SHIP, SOLAR, ROOT, "FPS 100.0 - 11.1ms [10.2ms]", PLACE]);
        assert!(close(all.clone()), "{all:?}");
        assert_eq!(system(&words(&[SOLAR, ROOT, PLACE])), Some("Pyro"));
        assert_eq!(system(&words(&[&PLACE.replace("Pyro", "MadeUp")])), None);
        // Any other zones, in any number, and none at all.
        assert!(close(found(&[SOLAR, ROOT])));
        assert!(close(found(&["Zone: Some-New.Zone Pos: 1.00m 2.00m 3.00m", "Zone: ??? Pos: x", "Zone: a:b Pos: 1", SOLAR, ROOT])));
        // The numbers of a ship are never taken for the player's.
        assert_eq!(found(&[CLIENT, SHIP]), Err(Refused::NoLines));
        assert_eq!(found(&[]), Err(Refused::NoLines));
    }

    #[test]
    fn a_line_in_two_parts_is_put_together() {
        let mut parts = words(&[CLIENT, SHIP, SOLAR, ROOT]);
        // Recognition gives the second half of each line after all the first halves.
        parts.sort_by_key(|w| w.x as i32 / 300);
        assert!(close(position(&[parts.clone(), parts])));
    }

    #[test]
    fn repairs_slips_that_have_one_meaning() {
        for (from, to) in [("Pos:", "POE:"), ("Pos:", "P0s:"), ("Pos:", "Po•."), ("System", "Sysfem"), ("SolarSystem", "So1arSystem"), ("0690", "O69o"), ("Zone", "Z0ne"), (".9012", ",9012"), ("1234.56", "1234..56"), ("-234", "\u{2014}234"), ("1234.", "l234."), ("0690km", "0690kn"), ("0690km", "06901m"), ("1234.56m", "1234.56."), ("5678", "56A8"), ("Pos:", "Posi"), ("Pos:", "POE"), ("Pos:", "Pos")] {
            let line = SOLAR.replace(from, to);
            assert_ne!(line, SOLAR);
            assert!(close(found(&[&line, ROOT])), "{line}");
        }
        assert!(close(found(&[SOLAR, &ROOT.replace("Root", "R00t")])));
        // G is 6 or 9: the other line settles it.
        assert!(close(found(&[&SOLAR.replace("9012", "G012"), ROOT])));
        assert!(close(found(&[&SOLAR.replace("0690", "0G90"), ROOT])));
    }

    #[test]
    fn refuses_doubt() {
        let unsure = |lines: &[&str]| assert_eq!(found(lines), Err(Refused::Unsure), "{lines:?}");
        unsure(&[SOLAR]);
        unsure(&[ROOT]);
        // One picture alone is not enough, nor are two of only one of the lines.
        assert_eq!(position(&[words(&[SOLAR, ROOT])]), Err(Refused::Unsure));
        assert_eq!(position(&[words(&[SOLAR, ROOT]), Vec::new()]), Err(Refused::Unsure));
        // In both lines the same letter that can be two digits.
        unsure(&[&SOLAR.replace("9012", "G012"), &ROOT.replace("9012", "G012")]);
        // In both lines letters that say nothing.
        unsure(&[&SOLAR.replace("5678", "56A8"), &ROOT.replace("5678", "56A8")]);
        for (from, to) in [
            ("0690", "6690"), ("9012", "90122"), ("9012", "912"), ("12345678", "112345678"), ("1234.56", "123456"), ("-2345678", "2345678"),
            ("1234.56m", "1234.56km"), ("1234.56m", "1234.56"), ("5678.9", "ABCD.9"), ("1234.56m", ""), ("1234.56m", "1234.56m 7.00m"), ("9012km", "9012m"),
            ("5678", "567?"), ("12345678", "02345678"), ("1234.56", "1234.5"),
        ] {
            let line = SOLAR.replace(from, to);
            assert_ne!(line, SOLAR);
            unsure_or_none(&[&line, ROOT]);
            // The same slip in both lines still has to be a number of the game's form.
            if !["6690", "112345678", "2345678", "02345678"].contains(&to) {
                unsure_or_none(&[&line, &ROOT.replace(from, to)]);
            }
        }
        let far = |line: &str| line.replace("12345678.9012km", "912345678901.9012km");
        unsure(&[&far(SOLAR), &far(ROOT)]);
    }
    fn unsure_or_none(lines: &[&str]) {
        assert!(found(lines).is_err(), "{lines:?}");
    }

    #[test]
    fn two_answers_are_both_told() {
        let wrong = |line: &str| line.replace("0690", "6690");
        let (good, bad) = (words(&[SOLAR, ROOT]), words(&[&wrong(SOLAR), &wrong(ROOT)]));
        let all = positions(&lines_of(&[good.clone(), good.clone(), good, bad.clone(), bad.clone()])).unwrap();
        assert_eq!(all.iter().map(|p| p.written.contains("0690")).collect::<Vec<_>>(), [true, false]);
        // The same digit wrong in one of the lines each time.
        let one = words(&[SOLAR, &wrong(ROOT)]);
        assert_eq!(positions(&lines_of(&[one.clone(), one.clone(), one])).unwrap().len(), 2);
        // One line alone never gives an answer, however often.
        let only = words(&[SOLAR, &ROOT.replace("0690", "069")]);
        assert_eq!(positions(&lines_of(&[only.clone(), only.clone(), only])), Err(Refused::Unsure));
    }

    #[test]
    fn what_both_lines_have_in_common_speaks_for_them() {
        let lines = |lines: &[&str]| Look::Lines(words(lines));
        let end = || Look::Common(words(&[ROOT.strip_prefix("Zone: Root ").unwrap()]));
        assert!(positions(&[lines(&[ROOT]), end(), end()]).is_ok_and(|all| all.len() == 1));
        // Two lines without either name are other lines, whatever they end with.
        assert_eq!(positions(&[lines(&[SHIP, SHIP]), end(), end(), end()]), Err(Refused::NoLines));
        // One picture alone is not enough.
        assert_eq!(positions(&[lines(&[SOLAR, ROOT])]), Err(Refused::Unsure));
    }

    #[test]
    fn every_single_wrong_digit_is_refused() {
        for at in SOLAR.find("Pos:").unwrap() + 4..SOLAR.len() {
            for digit in "0123456789".chars() {
                let mut line: Vec<char> = SOLAR.chars().collect();
                if !line[at].is_ascii_digit() || line[at] == digit {
                    continue;
                }
                line[at] = digit;
                let line: String = line.into_iter().collect();
                assert!(found(&[&line, ROOT]).is_err(), "{line}");
            }
        }
    }

    /// What leaves the file has no room for a name or an id: numbers, and a system from a fixed list.
    #[test]
    fn no_name_or_id_comes_out() {
        let lines = [CLIENT, SHIP, SOLAR, ROOT, "Current player location : MadeUpPlayerSolarSystem", "Server: made-up-server-100000000001"];
        for skip in 0..=lines.len() {
            let some: Vec<&str> = lines.iter().enumerate().filter(|(i, _)| *i != skip).map(|(_, l)| *l).collect();
            let said = format!("{:?}", found(&some));
            for secret in ["MadeUp", "TEST_Ship", "00000000000", "made-up"] {
                assert!(!said.contains(secret), "{said}");
            }
        }
        // The player's own line is not a zone, whatever it is called.
        assert_eq!(found(&["Client: Zone: Root Pos: 1.00m 2.00m 3.00m Id: 5"]), Err(Refused::NoLines));
    }
}
