//! Environment-read extraction for non-JS/TS source languages using focused regex
//! scanners. These run only on files that pass the content prefilter in `code.rs`.

mod csharp;
mod go;
mod jvm;
mod php;
mod python;
mod ruby;
mod rust;
mod sveltekit;

pub use csharp::{
    CsharpOptions, collect_csharp_constants, collect_csharp_options, scan_csharp,
    scan_csharp_with_constants, scan_csharp_with_metadata,
};
pub use go::scan_go;
pub use jvm::scan_jvm;
pub use php::scan_php;
pub use python::scan_python;
pub use ruby::scan_ruby;
pub use rust::scan_rust;
pub use sveltekit::scan_sveltekit;

use crate::code::{CodeRead, CodeScan};
use crate::dotenv::offset_to_line_col;

fn add_read(
    scan: &mut CodeScan,
    content: &str,
    starts: &[usize],
    start: usize,
    name: &str,
    source: &str,
    optional: bool,
) {
    let (line, column) = offset_to_line_col(content, starts, start);
    scan.reads.push(CodeRead {
        name: name.to_string(),
        file: String::new(),
        line,
        column,
        source: source.to_string(),
        optional,
    });
}

fn prefix_window(content: &str, start: usize) -> &str {
    let from = start.saturating_sub(40);
    // Move to a char boundary.
    let mut from = from;
    while from < start && !content.is_char_boundary(from) {
        from += 1;
    }
    &content[from..start]
}

fn suffix_window<'a>(content: &'a str, end: usize, len: usize) -> &'a str {
    let mut to = (end + len).min(content.len());
    while to > end && !content.is_char_boundary(to) {
        to -= 1;
    }
    &content[end..to]
}

fn hint_for(scan: &mut CodeScan, name: &str, hint: &'static str) {
    scan.hints
        .entry(name.to_string())
        .or_insert_with(|| hint.to_string());
}

fn normalize(file: &str, mut scan: CodeScan) -> CodeScan {
    for read in &mut scan.reads {
        read.file = file.to_string();
    }
    scan.reads.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.name.cmp(&b.name))
    });
    scan.reads.dedup_by(|a, b| {
        a.file == b.file && a.line == b.line && a.column == b.column && a.name == b.name
    });
    for section in &mut scan.sections {
        section.file = file.to_string();
    }
    scan.sections.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.prefix.cmp(&b.prefix))
    });
    scan.sections.dedup_by(|a, b| {
        a.file == b.file && a.line == b.line && a.column == b.column && a.prefix == b.prefix
    });
    for unknown in &mut scan.unknown_sections {
        unknown.file = file.to_string();
    }
    scan.unknown_sections.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.source.cmp(&b.source))
    });
    scan.unknown_sections.dedup_by(|a, b| {
        a.file == b.file && a.line == b.line && a.column == b.column && a.source == b.source
    });
    scan
}
