//! Port of `services/counter/src/projection.ts`: presses counted once per
//! `event_id` within a bounded window of the most recently seen IDs.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use acme_kernel::events::ButtonPressed;
use acme_kernel::figures::Counter;
use acme_kernel::{Error, Result};

/// One full 200,001-user cohort plus 62,143 more distinct presses fits in memory.
pub const PRESS_DEDUPE_WINDOW: usize = 262_144;

/// The TypeScript `Set` in insertion order: `seen` maps an ID to its
/// position, `order` lists the positions oldest first. A repeated ID moves
/// to the newest position (`delete` then `add`).
pub struct PressCounter {
    value: Counter,
    seen: HashMap<Arc<str>, u64>,
    order: BTreeMap<u64, Arc<str>>,
    next: u64,
    capacity: usize,
}

impl PressCounter {
    pub fn new(capacity: usize) -> Result<Self> {
        if capacity < 1 {
            return Err(Error::new("Invalid press dedupe window"));
        }
        Ok(Self {
            value: Counter::default(),
            seen: HashMap::new(),
            order: BTreeMap::new(),
            next: 0,
            capacity,
        })
    }

    pub fn value(&self) -> &Counter {
        &self.value
    }

    /// `retainedIds`, which only the tests read.
    #[cfg(test)]
    pub fn retained_ids(&self) -> usize {
        self.seen.len()
    }

    pub fn apply(&mut self, event: &ButtonPressed) {
        let position = self.next;
        self.next += 1;
        let id: Arc<str> = Arc::from(event.event_id.as_str());
        let duplicate = self.seen.insert(Arc::clone(&id), position);
        if let Some(previous) = duplicate {
            self.order.remove(&previous);
        }
        self.order.insert(position, id);
        if duplicate.is_some() {
            return;
        }
        if self.seen.len() > self.capacity {
            if let Some((_, oldest)) = self.order.pop_first() {
                self.seen.remove(&oldest);
            }
        }
        self.value.increment(&event.merchant_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn press(event_id: &str, merchant_id: &str) -> ButtonPressed {
        ButtonPressed::new(
            event_id.to_owned(),
            merchant_id.to_owned(),
            "2026-07".to_owned(),
            "2026-10-21T00:00:00.000Z".to_owned(),
        )
    }

    // projection.test.ts "a retry at another offset or producer session counts
    // once by event_id".
    #[test]
    fn a_retry_counts_once_by_event_id() {
        let mut counter = PressCounter::new(PRESS_DEDUPE_WINDOW).unwrap();
        counter.apply(&press("first", "M001"));
        counter.apply(&press("second", "M002"));
        counter.apply(&press("first", "M001"));
        assert_eq!(
            acme_kernel::json::stringify(counter.value()),
            r#"{"total":2,"by_merchant":{"M001":1,"M002":1}}"#
        );
    }

    // projection.test.ts "dedupe has a bounded LRU window and deterministic
    // replay semantics".
    #[test]
    fn dedupe_has_a_bounded_lru_window() {
        let mut counter = PressCounter::new(3).unwrap();
        for id in ["a", "b", "c", "a", "d", "a"] {
            counter.apply(&press(id, "M001"));
        }
        assert_eq!(counter.value().total, 4);
        assert_eq!(counter.retained_ids(), 3);
        // An evicted ID is outside the documented guarantee.
        counter.apply(&press("b", "M001"));
        assert_eq!(counter.value().total, 5);
        assert_eq!(counter.retained_ids(), 3);
    }

    // projection.test.ts "the production window retains a full 200,001-user
    // cohort and never exceeds its bound".
    #[test]
    fn the_production_window_retains_a_full_cohort() {
        let mut counter = PressCounter::new(PRESS_DEDUPE_WINDOW).unwrap();
        for index in 0..200_001 {
            counter.apply(&press(&format!("press-{index}"), "M001"));
        }
        counter.apply(&press("press-0", "M001"));
        assert_eq!(counter.value().total, 200_001);
        for index in 200_001..=PRESS_DEDUPE_WINDOW {
            counter.apply(&press(&format!("press-{index}"), "M001"));
        }
        assert_eq!(counter.retained_ids(), PRESS_DEDUPE_WINDOW);
        counter.apply(&press("press-0", "M001"));
        assert_eq!(counter.value().total, PRESS_DEDUPE_WINDOW as u64 + 1);
    }

    #[test]
    fn the_window_is_at_least_one() {
        assert!(PressCounter::new(0).is_err());
    }
}
