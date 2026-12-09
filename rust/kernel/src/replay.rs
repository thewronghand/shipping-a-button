//! Port of `services/kernel/src/replay.ts`: a projection's replay position
//! per topic, and the constant-space check that a re-join replays the same
//! prefix it applied before.

use std::collections::HashMap;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::error::{Error, Result};

fn fingerprint(hash: &mut Sha256, offset: i64, payload: &[u8]) {
    hash.update(format!("{offset}:{}:", payload.len()));
    hash.update(payload);
}

fn hex(hash: Sha256) -> String {
    hash.finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

struct Prefix {
    topic: String,
    end: i64,
    expected: String,
    hash: Sha256,
    next: i64,
}

pub struct ReplayProgress {
    // The startup topics in their given order (the TypeScript Maps' order).
    order: Vec<String>,
    targets: HashMap<String, i64>,
    positions: HashMap<String, i64>,
    ends: HashMap<String, i64>,
    exact_counts: HashMap<String, i64>,
    source_failure: Option<Error>,
    hashes: HashMap<String, Sha256>,
    verifying: Vec<Prefix>,
    pub joined: bool,
    pub failure: Option<String>,
}

impl ReplayProgress {
    pub fn new(startup: &[(&str, i64)], exact_counts: &[(&str, i64)]) -> Self {
        let exact_counts: HashMap<String, i64> = exact_counts
            .iter()
            .map(|(topic, count)| ((*topic).to_owned(), *count))
            .collect();
        let mut progress = Self {
            order: Vec::new(),
            targets: HashMap::new(),
            positions: HashMap::new(),
            ends: startup
                .iter()
                .map(|(topic, end)| ((*topic).to_owned(), *end))
                .collect(),
            exact_counts,
            source_failure: None,
            hashes: HashMap::new(),
            verifying: Vec::new(),
            joined: false,
            failure: None,
        };
        for (topic, end) in startup {
            let target = progress.exact_counts.get(*topic).copied().unwrap_or(*end);
            if !progress.order.iter().any(|known| known == topic) {
                progress.order.push((*topic).to_owned());
            }
            progress.targets.insert((*topic).to_owned(), target);
            progress.positions.insert((*topic).to_owned(), 0);
            progress.hashes.insert((*topic).to_owned(), Sha256::new());
        }
        progress
    }

    fn fail(&mut self, message: String) -> Error {
        let error = Error::new(message);
        self.source_failure = Some(error.clone());
        error
    }

    pub fn includes(&self, topic: &str, offset: i64) -> bool {
        offset < self.next_offset(topic)
    }

    pub fn applied(&mut self, topic: &str, offset: i64, payload: &[u8]) -> Result<()> {
        let hash = self
            .hashes
            .get_mut(topic)
            .ok_or_else(|| Error::new(format!("Unexpected projection topic {topic}")))?;
        fingerprint(hash, offset, payload);
        self.positions.insert(topic.to_owned(), offset + 1);
        Ok(())
    }

    pub fn next_offset(&self, topic: &str) -> i64 {
        self.positions.get(topic).copied().unwrap_or(0)
    }

    /// Every group assignment replays every topic from offset 0 (`seek`) and
    /// verifies the retained prefix, as KafkaJS's GROUP_JOIN handler did.
    pub fn group_joined(&mut self, mut seek: impl FnMut(&str, i64)) -> Result<()> {
        self.begin_replay()?;
        for topic in &self.order {
            seek(topic, 0);
        }
        self.joined = true;
        Ok(())
    }

    pub fn begin_replay(&mut self) -> Result<()> {
        if let Some(error) = &self.source_failure {
            return Err(error.clone());
        }
        self.joined = false;
        self.verifying.clear();
        for topic in &self.order {
            let end = self.next_offset(topic);
            if end > 0 {
                let expected = hex(self.hashes[topic].clone());
                self.verifying.push(Prefix {
                    topic: topic.clone(),
                    end,
                    expected,
                    hash: Sha256::new(),
                    next: 0,
                });
            }
        }
        Ok(())
    }

    pub fn should_apply(&mut self, topic: &str, offset: i64, payload: &[u8]) -> Result<bool> {
        if let Some(error) = &self.source_failure {
            return Err(error.clone());
        }
        let Some(index) = self
            .verifying
            .iter()
            .position(|prefix| prefix.topic == topic)
        else {
            if let Some(expected) = self.exact_counts.get(topic).copied() {
                if offset >= expected {
                    return Err(self.fail(format!(
                        "{topic}: log exceeds the exact input count {expected}"
                    )));
                }
            }
            if self.includes(topic, offset) {
                return Ok(false);
            }
            if offset != self.next_offset(topic) {
                return Err(self.fail(format!("{topic}: log skipped an unapplied offset")));
            }
            return Ok(true);
        };
        let prefix = &mut self.verifying[index];
        if offset < prefix.next {
            return Ok(false);
        }
        if offset != prefix.next {
            return Err(self.fail(format!(
                "{topic}: replay skipped the old prefix; restart after restoring history"
            )));
        }
        fingerprint(&mut prefix.hash, offset, payload);
        prefix.next += 1;
        if prefix.next == prefix.end {
            let prefix = self.verifying.remove(index);
            if hex(prefix.hash) != prefix.expected {
                return Err(self.fail(format!("{topic}: replay prefix changed; restore history or acknowledge a reset, then restart this projection")));
            }
        }
        Ok(false)
    }

    /// `checkEnd(topic, end)`: compared with the position now.
    pub fn check_end(&mut self, topic: &str, end: i64) -> Result<()> {
        let applied = self.next_offset(topic);
        self.check_end_sampled(topic, end, applied)
    }

    /// `checkEnd(topic, end, appliedBeforeRequest)`: consumption can advance
    /// while the end offset request is in flight.
    pub fn check_end_sampled(
        &mut self,
        topic: &str,
        end: i64,
        applied_before_request: i64,
    ) -> Result<()> {
        self.ends.insert(topic.to_owned(), end);
        if end < applied_before_request && self.source_failure.is_none() {
            self.fail(format!("{topic}: log was truncated; restore history or acknowledge a reset, then restart this projection"));
        }
        if let Some(expected) = self.exact_counts.get(topic).copied() {
            if end > expected && self.source_failure.is_none() {
                self.fail(format!(
                    "{topic}: log exceeds the exact input count {expected}"
                ));
            }
        }
        match &self.source_failure {
            Some(error) => Err(error.clone()),
            None => Ok(()),
        }
    }

    pub fn ready(&self) -> bool {
        self.joined
            && self.failure.is_none()
            && self.source_failure.is_none()
            && self.verifying.is_empty()
            && self.order.iter().all(|topic| {
                let end = self.targets[topic];
                if self.exact_counts.contains_key(topic) {
                    self.ends.get(topic) == Some(&end) && self.next_offset(topic) == end
                } else {
                    self.next_offset(topic) >= end
                }
            })
    }

    /// `status()`: offsets as decimal strings, as the BigInt `toString()`s were.
    pub fn status(&self) -> Value {
        let failure = self
            .source_failure
            .as_ref()
            .map(|error| error.message().to_owned())
            .or_else(|| self.failure.clone());
        let verifying: Vec<Value> = self
            .verifying
            .iter()
            .map(|prefix| json!({"topic": prefix.topic, "next": prefix.next.to_string(), "end": prefix.end.to_string()}))
            .collect();
        let topics: Vec<Value> = self
            .order
            .iter()
            .map(|topic| {
                json!({
                    "topic": topic,
                    "target": self.targets[topic].to_string(),
                    "end": self.ends.get(topic).map(i64::to_string),
                    "next": self.next_offset(topic).to_string(),
                })
            })
            .collect();
        json!({"joined": self.joined, "failure": failure, "verifying": verifying, "topics": topics})
    }
}

// The tests of services/kernel/src/replay.test.ts, one for one.
#[cfg(test)]
mod tests {
    use super::*;

    fn message(result: Result<impl std::fmt::Debug>) -> String {
        result.expect_err("expected an error").message().to_owned()
    }

    #[test]
    fn readiness_waits_for_every_startup_offset_and_exact_fixed_input_end_and_applied_counts() {
        let mut replay = ReplayProgress::new(&[("nodes", 2), ("ledger", 3)], &[("ledger", 4)]);
        assert!(!replay.ready());
        replay.joined = true;
        replay.applied("nodes", 1, b"").unwrap();
        replay.applied("ledger", 2, b"").unwrap();
        assert!(!replay.ready());
        replay.applied("ledger", 3, b"").unwrap();
        assert!(!replay.ready());
        replay.check_end("ledger", 4).unwrap();
        assert!(replay.ready());
        assert!(replay.includes("ledger", 3));
        assert!(!replay.includes("ledger", 4));
        replay.failure = Some("projection failed".into());
        assert!(!replay.ready());
    }

    #[test]
    fn over_complete_ledger_node_and_edge_topics_never_become_ready() {
        let counts = [("nodes", 2), ("edges", 1), ("ledger", 3)];
        for (corrupted, corrupted_count) in counts {
            for extra_at_startup in [true, false] {
                let startup: Vec<(&str, i64)> = counts
                    .iter()
                    .map(|(topic, count)| {
                        (
                            *topic,
                            count + i64::from(extra_at_startup && *topic == corrupted),
                        )
                    })
                    .collect();
                let mut replay = ReplayProgress::new(&startup, &counts);
                replay.group_joined(|_, _| {}).unwrap();
                for (topic, count) in counts {
                    for offset in 0..count {
                        replay.applied(topic, offset, b"").unwrap();
                    }
                }
                assert_eq!(replay.ready(), !extra_at_startup, "{corrupted}");
                assert!(message(replay.check_end(corrupted, corrupted_count + 1))
                    .contains("exact input count"));
                assert!(!replay.ready());
            }
        }
    }

    #[test]
    fn extra_input_records_fail_before_mutating_a_projection() {
        let mut replay = ReplayProgress::new(&[("ledger", 1)], &[("ledger", 1)]);
        replay.applied("ledger", 0, b"").unwrap();
        assert!(
            message(replay.should_apply("ledger", 1, b"duplicate transaction"))
                .contains("exact input count")
        );
        assert_eq!(replay.next_offset("ledger"), 1);
        assert!(!replay.ready());
    }

    #[test]
    fn an_empty_interaction_topic_is_ready_only_after_joining_the_consumer_group() {
        let mut replay = ReplayProgress::new(&[("presses", 0)], &[]);
        assert!(!replay.ready());
        replay.joined = true;
        assert!(replay.ready());
    }

    #[test]
    fn offset_deduplication_keeps_constant_space_and_a_shortened_source_log_fails_closed() {
        let mut replay = ReplayProgress::new(&[("presses", 0)], &[]);
        replay.applied("presses", 200_000, b"").unwrap();
        assert!(replay.includes("presses", 199_999));
        assert!(message(replay.check_end("presses", 0)).contains("log was truncated"));
        // New records reaching the old offset cannot prove that deleted history
        // was restored; this process must stay failed even after the log regrows.
        assert!(message(replay.check_end("presses", 200_001)).contains("log was truncated"));
        replay.joined = true;
        replay.failure = None;
        assert!(!replay.ready());
    }

    #[test]
    fn an_admin_offset_response_is_compared_with_the_applied_position_before_its_request() {
        let mut replay = ReplayProgress::new(&[("presses", 0)], &[]);
        replay.joined = true;
        replay.applied("presses", 0, b"").unwrap();
        let captured = replay.next_offset("presses");
        replay.applied("presses", 1, b"").unwrap();
        replay.check_end_sampled("presses", 1, captured).unwrap();
        assert!(replay.ready());
    }

    #[test]
    fn reconnection_verifies_the_old_prefix_in_constant_space_before_readiness_or_applying_new_records(
    ) {
        let mut replay = ReplayProgress::new(&[("presses", 0)], &[]);
        replay.applied("presses", 0, b"original-press-1").unwrap();
        replay.applied("presses", 1, b"original-press-2").unwrap();
        replay.begin_replay().unwrap();
        replay.joined = true;
        assert!(!replay.ready());
        assert!(!replay
            .should_apply("presses", 0, b"original-press-1")
            .unwrap());
        assert!(!replay.ready());
        assert!(!replay
            .should_apply("presses", 1, b"original-press-2")
            .unwrap());
        assert!(replay.ready());
        assert!(replay.should_apply("presses", 2, b"new-press").unwrap());
    }

    #[test]
    fn a_recreated_topic_at_the_old_length_cannot_replace_an_applied_prefix_even_if_no_shrink_was_sampled(
    ) {
        let mut replay = ReplayProgress::new(&[("presses", 0)], &[]);
        replay.applied("presses", 0, b"old-event").unwrap();
        replay.begin_replay().unwrap();
        replay.joined = true;
        replay.check_end("presses", 1).unwrap();
        assert!(
            message(replay.should_apply("presses", 0, b"different-event"))
                .contains("prefix changed")
        );
        replay.failure = None;
        assert!(!replay.ready());
        assert!(message(replay.begin_replay()).contains("prefix changed"));
    }

    #[test]
    fn every_internal_group_re_join_seeks_to_zero_and_verifies_every_applied_prefix() {
        let mut replay = ReplayProgress::new(&[("nodes", 0), ("presses", 0)], &[]);
        let mut seeks: Vec<(String, i64)> = Vec::new();
        let join = |replay: &mut ReplayProgress, seeks: &mut Vec<(String, i64)>| {
            replay
                .group_joined(|topic, offset| seeks.push((topic.to_owned(), offset)))
                .unwrap();
        };
        join(&mut replay, &mut seeks);
        replay.applied("nodes", 0, b"node").unwrap();
        replay.applied("presses", 0, b"press").unwrap();
        for _ in 0..3 {
            join(&mut replay, &mut seeks);
            assert!(!replay.ready());
            assert!(!replay.should_apply("nodes", 0, b"node").unwrap());
            assert!(!replay.ready());
            assert!(!replay.should_apply("presses", 0, b"press").unwrap());
            assert!(replay.ready());
        }
        let expected: Vec<(String, i64)> = (0..4)
            .flat_map(|_| [("nodes".to_owned(), 0), ("presses".to_owned(), 0)])
            .collect();
        assert_eq!(seeks, expected);
        // A second re-join during verification must start that verification over.
        join(&mut replay, &mut seeks);
        assert!(!replay.should_apply("nodes", 0, b"node").unwrap());
        join(&mut replay, &mut seeks);
        assert!(!replay.should_apply("presses", 0, b"press").unwrap());
        assert!(!replay.ready());
        assert!(!replay.should_apply("nodes", 0, b"node").unwrap());
        assert!(replay.ready());
        join(&mut replay, &mut seeks);
        assert!(
            message(replay.should_apply("presses", 0, b"regrown replacement"))
                .contains("prefix changed")
        );
        assert!(!replay.ready());
    }

    #[test]
    fn a_re_join_cannot_skip_straight_past_the_retained_prefix() {
        let mut replay = ReplayProgress::new(&[("presses", 0)], &[]);
        replay.applied("presses", 0, b"old").unwrap();
        replay.group_joined(|_, _| {}).unwrap();
        assert!(
            message(replay.should_apply("presses", 1, b"new")).contains("skipped the old prefix")
        );
        assert!(!replay.ready());
    }

    #[test]
    fn status_reports_offsets_as_strings() {
        let mut replay = ReplayProgress::new(&[("presses", 2)], &[]);
        replay.applied("presses", 0, b"x").unwrap();
        replay.begin_replay().unwrap();
        assert_eq!(
            replay.status(),
            json!({"joined": false, "failure": null, "verifying": [{"topic": "presses", "next": "0", "end": "1"}],
                "topics": [{"topic": "presses", "target": "2", "end": "2", "next": "1"}]})
        );
    }
}
