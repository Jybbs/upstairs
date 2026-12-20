//! Holds the grid's count of the satellites above each spot to the answers.

use orbit::Grid;

use crate::{ANSWERS, RECORDS, SKIES, append, id, orbits, start};

#[test]
fn counts_the_satellites_above_each_spot() {
    let grid = ANSWERS.grid.grid(&orbits(&RECORDS));
    for sky in &*SKIES {
        let sighting = sky.spot.sight(&grid);
        let risen: Vec<u64> = sighting.risen.into_iter().map(id).collect();
        assert_eq!(sighting.counts, sky.grid.counts, "{:?}", sky.spot);
        assert_eq!(risen, sky.grid.risen, "{:?}", sky.spot);
    }
}

#[test]
fn places_the_same_satellites_when_filled_in_chunks_past_the_last_row() {
    let orbits = orbits(&RECORDS);
    let window = &ANSWERS.grid;
    let mut grid = Grid::new(&orbits, start(), window.samples(), window.step).unwrap();
    for row in (0..orbits.size()).step_by(5) {
        grid.fill(&orbits, row, row + 5);
    }
    let sighting = ANSWERS.spot.sight(&grid);
    assert_eq!(sighting.counts, SKIES[0].grid.counts);
}

#[test]
fn places_only_the_rows_a_grid_was_built_for_once_the_orbits_grow() {
    let (first, rest) = RECORDS.split_at(RECORDS.len() / 2);
    let mut orbits = orbits(first);
    let window = &ANSWERS.grid;
    let mut grid = Grid::new(&orbits, start(), window.samples(), window.step).unwrap();
    let expected = ANSWERS.spot.sight(&window.grid(&orbits));
    append(&mut orbits, rest);
    grid.fill(&orbits, 0, orbits.size());
    let sighting = ANSWERS.spot.sight(&grid);
    grid.fill(&orbits, first.len(), orbits.size());
    grid.fill(&orbits, orbits.size(), usize::MAX);
    grid.fill(&orbits, usize::MAX, 0);
    assert_eq!(sighting.counts, expected.counts);
    assert_eq!(ANSWERS.spot.sight(&grid).risen, expected.risen);
}

#[test]
fn fills_and_reads_an_empty_window() {
    let orbits = orbits(&RECORDS);
    let mut grid = Grid::new(&orbits, start(), 0, 0.0).unwrap();
    grid.fill(&orbits, 0, orbits.size());
    let sighting = ANSWERS.spot.sight(&grid);
    assert!(sighting.counts.is_empty());
    assert!(sighting.risen.is_empty());
}
