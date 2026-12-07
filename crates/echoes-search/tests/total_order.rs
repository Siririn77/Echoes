//! `sort_by` panics when a comparator is not a total order, and the old banded
//! comparator was exactly that: A≈B on score, B≈C on wording, A≠C on support.
//! This test feeds pseudo-random rows and expects an ordinary sort.

use echoes_domain::{Memory, MemoryKind};
use echoes_search::{SearchMatch, compare_match};

/// Small deterministic generator: no dev-dependency, same sequence every run.
fn noise(seed: &mut u64) -> f64 {
    *seed = seed
        .wrapping_mul(6364136223846793005)
        .wrapping_add(1442695040888963407);
    ((*seed >> 11) as f64) / ((1u64 << 53) as f64)
}

fn entry(seed: &mut u64, index: usize) -> SearchMatch {
    let mut memory = Memory {
        id: format!("M:{index:012x}"),
        kind: MemoryKind::Fact,
        ..Memory::default()
    };
    memory.importance = noise(seed);
    SearchMatch {
        memory,
        score: noise(seed) * 0.01,
        relevance: noise(seed),
        cosine: if noise(seed) > 0.5 { noise(seed) } else { 0.0 },
        wording: noise(seed) * 0.03,
        identifier: noise(seed) > 0.7,
        has_path: noise(seed) > 0.5,
        recency: noise(seed),
        support: noise(seed),
        snippet: None,
    }
}

#[test]
fn banded_scores_still_sort_without_panicking() {
    let mut seed = 42u64;
    for round in 0..200 {
        let mut rows: Vec<SearchMatch> = (0..17)
            .map(|index| entry(&mut seed, round * 17 + index))
            .collect();
        rows.sort_by(compare_match);
        assert_eq!(rows.len(), 17);
    }
}

#[test]
fn equal_rows_keep_a_stable_id_order() {
    let memory = |id: &str| SearchMatch {
        memory: Memory {
            id: id.into(),
            kind: MemoryKind::Fact,
            ..Memory::default()
        },
        score: 0.5,
        relevance: 0.5,
        cosine: 0.0,
        wording: 0.0,
        identifier: false,
        has_path: false,
        recency: 0.5,
        support: 0.0,
        snippet: None,
    };
    let mut rows = [memory("M:b"), memory("M:a"), memory("M:c")];
    rows.sort_by(compare_match);
    let ids: Vec<_> = rows.iter().map(|row| row.memory.id.as_str()).collect();
    assert_eq!(ids, vec!["M:a", "M:b", "M:c"]);
}
