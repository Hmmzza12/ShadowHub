//! Deterministic merge of library documents. No prompts: every rule is
//! commutative, associative and idempotent, so all PCs converge whatever order
//! they sync in.
//! - Each value: the later stamp wins (time, then counter, then device).
//! - Games: entries sharing any portable key are one game; keys are united.
//! - Sessions: union by session ID.
//! - Unknown sections from newer versions: united, with a fixed tie-break.
use super::document::{Document, GameEntry, Register, Stamp};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

/// Remote stamps more than this far in the future are clamped on arrival, so a
/// PC with a wrong clock cannot keep winning every conflict.
pub const FUTURE_SLACK_MS: i64 = 86_400_000;

/// The stamp for a value edited on this PC at `edited_at`. It always beats the
/// stamp this PC last saw for the same value: an edit made after seeing another
/// PC's change wins over it even when this PC's clock is behind.
pub fn next(seen: Option<&Stamp>, edited_at: i64, device: &str) -> Stamp {
    match seen {
        Some(seen) if edited_at <= seen.time => Stamp {
            time: seen.time,
            counter: seen.counter.saturating_add(1),
            device: device.into(),
        },
        _ => Stamp {
            time: edited_at.max(0),
            counter: 0,
            device: device.into(),
        },
    }
}

fn serialized<T: Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_default()
}
fn pick<T: Clone + Serialize>(
    a: &Option<Register<T>>,
    b: &Option<Register<T>>,
) -> Option<Register<T>> {
    match (a, b) {
        (Some(x), Some(y)) => Some(
            if (&x.at, serialized(&x.value)) >= (&y.at, serialized(&y.value)) {
                x.clone()
            } else {
                y.clone()
            },
        ),
        (Some(x), None) | (None, Some(x)) => Some(x.clone()),
        (None, None) => None,
    }
}
fn pick_map<T: Clone + Serialize>(
    a: &BTreeMap<String, Register<T>>,
    b: &BTreeMap<String, Register<T>>,
) -> BTreeMap<String, Register<T>> {
    a.keys()
        .chain(b.keys())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter_map(|key| {
            pick(&a.get(key).cloned(), &b.get(key).cloned()).map(|r| (key.clone(), r))
        })
        .collect()
}
/// Values this version cannot interpret: united, and a conflict keeps the
/// larger serialized value so the choice does not depend on merge order.
fn unite<T: Clone + Serialize>(
    a: &BTreeMap<String, T>,
    b: &BTreeMap<String, T>,
) -> BTreeMap<String, T> {
    let mut out = a.clone();
    for (key, value) in b {
        match out.get(key) {
            Some(existing) if serialized(existing) >= serialized(value) => {}
            _ => {
                out.insert(key.clone(), value.clone());
            }
        }
    }
    out
}
fn merge_entry(a: &GameEntry, b: &GameEntry) -> GameEntry {
    GameEntry {
        keys: a.keys.union(&b.keys).cloned().collect(),
        name: pick(&a.name, &b.name),
        favorite: pick(&a.favorite, &b.favorite),
        hidden: pick(&a.hidden, &b.hidden),
        status: pick(&a.status, &b.status),
        fields: pick_map(&a.fields, &b.fields),
        artwork: pick_map(&a.artwork, &b.artwork),
        matches: pick_map(&a.matches, &b.matches),
        extra: unite(&a.extra, &b.extra),
    }
}

/// Groups every entry with the entries it shares a key with, transitively.
fn merge_games<'a>(entries: impl Iterator<Item = &'a GameEntry>) -> BTreeMap<String, GameEntry> {
    let mut groups: Vec<Option<GameEntry>> = Vec::new();
    let mut owner: BTreeMap<String, usize> = BTreeMap::new();
    for entry in entries {
        let mut merged = entry.clone();
        let hits: BTreeSet<usize> = entry
            .keys
            .iter()
            .filter_map(|k| owner.get(k).copied())
            .collect();
        for index in &hits {
            if let Some(group) = groups[*index].take() {
                merged = merge_entry(&group, &merged);
            }
        }
        let index = groups.len();
        for key in &merged.keys {
            owner.insert(key.clone(), index);
        }
        groups.push(Some(merged));
    }
    groups
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.keys.iter().next().cloned().map(|key| (key, entry)))
        .collect()
}

pub fn merge(a: &Document, b: &Document) -> Document {
    Document {
        schema: a.schema.clone(),
        version: a.version,
        games: merge_games(a.games.values().chain(b.games.values())),
        settings: pick_map(&a.settings, &b.settings),
        sessions: unite(&a.sessions, &b.sessions),
        extra: unite(&a.extra, &b.extra),
    }
}

/// Clamps stamps from another PC that lie too far in the future.
pub fn clamp_future(document: &mut Document, now: i64) {
    let limit = now.saturating_add(FUTURE_SLACK_MS);
    let fix = |at: &mut Stamp| {
        if at.time > limit {
            at.time = limit;
        }
    };
    for entry in document.games.values_mut() {
        if let Some(r) = entry.name.as_mut() {
            fix(&mut r.at);
        }
        if let Some(r) = entry.favorite.as_mut() {
            fix(&mut r.at);
        }
        if let Some(r) = entry.hidden.as_mut() {
            fix(&mut r.at);
        }
        if let Some(r) = entry.status.as_mut() {
            fix(&mut r.at);
        }
        entry.fields.values_mut().for_each(|r| fix(&mut r.at));
        entry.artwork.values_mut().for_each(|r| fix(&mut r.at));
        entry.matches.values_mut().for_each(|r| fix(&mut r.at));
    }
    document.settings.values_mut().for_each(|r| fix(&mut r.at));
}

#[cfg(test)]
mod tests {
    use super::super::document::{Artwork, Session};
    use super::*;
    use serde_json::json;

    fn at(time: i64, device: &str) -> Stamp {
        Stamp {
            time,
            counter: 0,
            device: device.into(),
        }
    }
    fn entry(keys: &[&str]) -> GameEntry {
        GameEntry {
            keys: keys.iter().map(|k| k.to_string()).collect(),
            ..Default::default()
        }
    }
    fn doc(entries: Vec<GameEntry>) -> Document {
        Document {
            games: merge_games(entries.iter()),
            ..Default::default()
        }
    }

    #[test]
    fn later_values_win_per_field_and_keys_join_games_across_stores() {
        let mut a = entry(&["store:steam:1"]);
        a.favorite = Some(Register::new(true, at(10, "pc-a")));
        a.status = Some(Register::new(Some("playing".into()), at(5, "pc-a")));
        let mut b = entry(&["store:steam:1", "store:epic:x"]);
        b.favorite = Some(Register::new(false, at(4, "pc-b")));
        b.status = Some(Register::new(Some("completed".into()), at(20, "pc-b")));
        let merged = merge(&doc(vec![a]), &doc(vec![b]));
        assert_eq!(merged.games.len(), 1);
        let game = &merged.games["store:epic:x"];
        assert_eq!(game.keys.len(), 2);
        // Each field keeps its own latest value: one PC's favorite does not
        // overwrite the other PC's status change.
        assert!(game.favorite.as_ref().unwrap().value);
        assert_eq!(
            game.status.as_ref().unwrap().value.as_deref(),
            Some("completed")
        );
    }

    #[test]
    fn a_shared_key_joins_entries_transitively() {
        let merged = merge(
            &doc(vec![entry(&["store:steam:1", "store:gog:2"])]),
            &doc(vec![
                entry(&["store:gog:2", "store:epic:3"]),
                entry(&["store:epic:3", "store:ea:4"]),
            ]),
        );
        assert_eq!(merged.games.len(), 1);
        assert_eq!(merged.games["store:ea:4"].keys.len(), 4);
    }

    #[test]
    fn an_edit_made_after_seeing_a_change_wins_even_with_a_slow_clock() {
        let seen = at(1_000, "pc-fast");
        let edit = next(Some(&seen), 500, "pc-slow");
        assert!(edit > seen);
        assert_eq!((edit.time, edit.counter), (1_000, 1));
        assert_eq!(next(Some(&seen), 2_000, "pc-slow"), at(2_000, "pc-slow"));
        assert_eq!(next(None, -5, "pc"), at(0, "pc"));
    }

    #[test]
    fn far_future_stamps_are_clamped_on_arrival() {
        let mut a = entry(&["store:steam:1"]);
        a.hidden = Some(Register::new(true, at(10_000_000_000_000, "bad-clock")));
        let mut document = doc(vec![a]);
        document.settings.insert(
            "theme".into(),
            Register::new(json!("x"), at(i64::MAX, "bad-clock")),
        );
        clamp_future(&mut document, 1_000);
        assert_eq!(
            document.games["store:steam:1"]
                .hidden
                .as_ref()
                .unwrap()
                .at
                .time,
            1_000 + FUTURE_SLACK_MS
        );
        assert_eq!(document.settings["theme"].at.time, 1_000 + FUTURE_SLACK_MS);
    }

    // A small deterministic generator: no extra test dependency.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }
        fn below(&mut self, n: u64) -> u64 {
            self.next() % n
        }
    }
    fn random_doc(rng: &mut Rng, device: &str) -> Document {
        let keys = [
            "store:steam:1",
            "store:epic:a",
            "store:gog:2",
            "catalogue:igdb:3",
            "rom:snes:9:x.sfc",
            "personal:p",
        ];
        let mut entries = Vec::new();
        for _ in 0..rng.below(5) {
            let mut e = entry(&[keys[rng.below(6) as usize]]);
            if rng.below(2) == 0 {
                e.keys.insert(keys[rng.below(6) as usize].into());
            }
            if rng.below(2) == 0 {
                e.favorite = Some(Register::new(
                    rng.below(2) == 0,
                    at(rng.below(8) as i64, device),
                ));
            }
            if rng.below(2) == 0 {
                e.status = Some(Register::new(
                    Some(["backlog", "playing"][rng.below(2) as usize].into()),
                    at(rng.below(8) as i64, device),
                ));
            }
            if rng.below(2) == 0 {
                e.fields.insert(
                    "title".into(),
                    Register::new(
                        Some(format!("\"t{}\"", rng.below(3))),
                        at(rng.below(8) as i64, device),
                    ),
                );
            }
            if rng.below(3) == 0 {
                e.artwork.insert(
                    "cover".into(),
                    Register::new(
                        Some(Artwork {
                            provider: "steamgriddb".into(),
                            url: format!("u{}", rng.below(3)),
                        }),
                        at(rng.below(8) as i64, device),
                    ),
                );
            }
            if rng.below(4) == 0 {
                e.extra.insert("notes".into(), json!(rng.below(3)));
            }
            entries.push(e);
        }
        let mut d = doc(entries);
        if rng.below(2) == 0 {
            d.settings.insert(
                "theme".into(),
                Register::new(json!(rng.below(3)), at(rng.below(8) as i64, device)),
            );
        }
        for _ in 0..rng.below(3) {
            let id = format!("s{}", rng.below(4));
            d.sessions.insert(
                id,
                Session {
                    game: keys[rng.below(6) as usize].into(),
                    started_at: 1,
                    ended_at: 2,
                    device: device.into(),
                },
            );
        }
        if rng.below(4) == 0 {
            d.extra.insert("collections".into(), json!(rng.below(3)));
        }
        d
    }

    #[test]
    fn merging_converges_whatever_the_order() {
        let mut rng = Rng(0x5eed_1234_abcd_0001);
        for round in 0..2_000 {
            let (a, b, c) = (
                random_doc(&mut rng, "pc-a"),
                random_doc(&mut rng, "pc-b"),
                random_doc(&mut rng, "pc-c"),
            );
            assert_eq!(merge(&a, &b), merge(&b, &a), "commutative, round {round}");
            assert_eq!(
                merge(&merge(&a, &b), &c),
                merge(&a, &merge(&b, &c)),
                "associative, round {round}"
            );
            let ab = merge(&a, &b);
            assert_eq!(merge(&ab, &ab), ab, "idempotent, round {round}");
            assert_eq!(
                merge(&ab, &a),
                ab,
                "absorbs what it already holds, round {round}"
            );
            ab.validate().unwrap();
        }
    }
}
