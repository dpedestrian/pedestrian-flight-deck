//! From many readings to the one number that counts. All rules for that are here.
//!
//! Pictures without a reading say nothing: the next ones will do. A number counts when it repeats, and stands until
//! another one takes its place or until it wasn't read for a while. Two numbers that look alike may be one tag and a misread
//! digit, so one of them has to lead clearly. They may be two tags as well: then the second repeats for itself.

use super::NotRead;

/// Readings count for so many milliseconds. After as long without one, a number is gone.
const SPELL: u64 = 3000;
/// So many equal readings make a number count: one that is on the list, and one that isn't.
const LISTED: usize = 2;
const UNLISTED: usize = 3;
/// A number needs so many readings more than one that looks like it.
const LEAD: usize = 2;
/// Numbers of the same length that differ in so many digits look alike.
const ALIKE: usize = 2;

/// What stands on the tag, as far as the deck is concerned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Standing {
    pub number: u32,
    /// Whether it is one of the possible numbers. True if there is no list.
    pub listed: bool,
}

/// Feed it with every reading, in order.
#[derive(Default, Debug)]
pub struct Repeat {
    /// The readings of the last few seconds, and when they came.
    heard: Vec<(Standing, u64)>,
    standing: Option<Standing>,
}

impl Repeat {
    /// `at`: milliseconds of any clock that only goes forward. Gives what stands after this reading.
    pub fn push(&mut self, reading: Result<u32, NotRead>, at: u64) -> Option<Standing> {
        self.heard.retain(|h| at.saturating_sub(h.1) < SPELL);
        match reading {
            Ok(number) => self.heard.push((Standing { number, listed: true }, at)),
            Err(NotRead::NotPossible(number)) => self.heard.push((Standing { number, listed: false }, at)),
            Err(_) => {}
        }
        let was = self.standing.filter(|s| self.times(s.number) > 0);
        // The newest reading alone can change something for the better.
        let new = self.heard.last().map(|h| h.0).filter(|n| self.counts(*n, was));
        self.standing = new.or(was.filter(|s| !self.doubted(s.number)));
        self.standing
    }

    fn times(&self, number: u32) -> usize {
        self.heard.iter().filter(|h| h.0.number == number).count()
    }

    /// How often it was read since the other one was read last.
    fn times_since(&self, number: u32, other: u32) -> usize {
        self.heard.iter().rev().take_while(|h| h.0.number != other).filter(|h| h.0.number == number).count()
    }

    fn counts(&self, new: Standing, was: Option<Standing>) -> bool {
        let number = new.number;
        if let Some(was) = was.filter(|s| s.number == number) {
            return !self.doubted(was.number);
        }
        let need = if new.listed { LISTED } else { UNLISTED };
        // What stands is not given up for a reading in between.
        if was.is_some_and(|s| self.times_since(number, s.number) < need) {
            return false;
        }
        self.times(number) >= need
            && self.heard.iter().map(|h| h.0.number).filter(|other| alike(*other, number)).all(|other| {
                self.times(number) >= self.times(other) + LEAD || self.times_since(number, other) >= need + LEAD
            })
    }

    /// Whether one that looks like it was read as often and more than once.
    fn doubted(&self, number: u32) -> bool {
        let rival = self.heard.iter().map(|h| h.0.number).filter(|other| alike(*other, number)).map(|other| self.times(other)).max();
        rival.is_some_and(|times| times > 1 && times >= self.times(number))
    }
}

fn alike(a: u32, b: u32) -> bool {
    let (mut a, mut b, mut off) = (a, b, 0);
    while a > 0 && b > 0 {
        off += usize::from(a % 10 != b % 10);
        (a, b) = (a / 10, b / 10);
    }
    a == b && (1..=ALIKE).contains(&off)
}

#[cfg(test)]
mod tests {
    use super::*;
    use NotRead::*;

    /// What stands after each reading, four a second.
    fn row(readings: &[Result<u32, NotRead>]) -> Vec<Option<u32>> {
        let mut repeat = Repeat::default();
        readings.iter().enumerate().map(|(i, r)| repeat.push(*r, i as u64 * 250).map(|s| s.number)).collect()
    }

    #[test]
    fn a_number_has_to_repeat() {
        assert_eq!(row(&[Ok(4000), Ok(4000)]), [None, Some(4000)]);
        // Pictures without a reading say nothing, before or after.
        assert_eq!(row(&[Ok(4000), Err(Disturbed), Err(Unsure), Err(NoTag), Ok(4000), Err(NoTag), Err(NoTag)])[3..], [None, Some(4000), Some(4000), Some(4000)]);
    }

    #[test]
    fn one_reading_in_between_is_dropped() {
        assert_eq!(row(&[Ok(4000), Ok(12_740), Ok(4000), Ok(12_740), Ok(4000)]), [None, None, Some(4000), Some(4000), Some(4000)]);
        assert_eq!(row(&[Ok(4000), Ok(4000), Ok(4800), Ok(4000)])[1..], [Some(4000); 3]);
    }

    #[test]
    fn another_number_takes_the_place() {
        assert_eq!(row(&[Ok(4000), Ok(4000), Ok(12_740), Ok(12_740)])[1..], [Some(4000), Some(4000), Some(12_740)]);
        // Two tags that look alike, one after the other: the second needs two readings more, however long the first was there.
        let mut long = vec![Ok(4000); 8];
        long.extend([Ok(8000); 4]);
        assert_eq!(row(&long)[7..], [Some(4000), Some(4000), Some(4000), Some(4000), Some(8000)]);
    }

    #[test]
    fn numbers_that_take_turns_need_a_clear_lead() {
        let turns = [Ok(17_140), Ok(17_080), Ok(17_140), Ok(17_080), Ok(17_140), Ok(17_080)];
        assert_eq!(row(&turns), [None; 6]);
        let mut then = turns.to_vec();
        then.extend([Ok(17_140), Ok(17_140), Ok(17_140)]);
        assert_eq!(row(&then)[6..], [None, Some(17_140), Some(17_140)]);
        // What stood already falls into doubt too.
        assert_eq!(row(&[Ok(17_140), Ok(17_140), Ok(17_080), Ok(17_080)])[1..], [Some(17_140), Some(17_140), None]);
    }

    #[test]
    fn one_that_is_not_listed_is_told_after_three() {
        let mut repeat = Repeat::default();
        let mut push = |r, at| repeat.push(r, at);
        assert_eq!([push(Err(NotPossible(32_610)), 0), push(Err(NotPossible(32_610)), 250)], [None; 2]);
        assert_eq!(push(Err(NotPossible(32_610)), 500), Some(Standing { number: 32_610, listed: false }));
        // The player adds it to the list.
        assert_eq!(push(Ok(32_610), 750), Some(Standing { number: 32_610, listed: true }));
        // A misread digit now and then does not hide the listed number.
        assert_eq!(row(&[Ok(4000), Err(NotPossible(4001)), Ok(4000), Ok(4000), Err(NotPossible(4001))]), [None, None, None, Some(4000), Some(4000)]);
    }

    #[test]
    fn a_number_goes_three_seconds_after_its_last_reading() {
        let mut repeat = Repeat::default();
        repeat.push(Ok(4000), 0);
        assert!(repeat.push(Ok(4000), 1000).is_some());
        assert!(repeat.push(Err(NoTag), 3900).is_some());
        assert!(repeat.push(Err(Disturbed), 4000).is_none());
        // Readings that far apart don't belong together.
        assert_eq!([repeat.push(Ok(4000), 5000), repeat.push(Ok(4000), 8000)], [None; 2]);
        // A clock that goes back does no harm.
        assert!(repeat.push(Ok(4000), 100).is_some());
    }

    #[test]
    fn tells_what_looks_alike() {
        assert!(alike(17_140, 17_080) && alike(4000, 8000) && alike(4000, 4001));
        assert!(!alike(4000, 4000) && !alike(4000, 40_000) && !alike(12_345, 54_321) && !alike(4000, 5110));
    }
}
