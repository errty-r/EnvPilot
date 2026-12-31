//! CI configuration scanning: GitHub Actions workflows and GitLab CI.

mod github;
mod gitlab;

pub use github::scan_github;
pub use gitlab::scan_gitlab;

use crate::sources::{RawDecl, SourceError};
use crate::yaml::{YKind, YNode};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Default)]
pub struct CiScan {
    pub decls: Vec<RawDecl>,
    pub usages: BTreeSet<String>,
    pub errors: Vec<SourceError>,
    /// True when the workflow appears to run the application, integration or E2E tests.
    pub runtime: bool,
    /// True when a workflow step runs a test runner (which manages e.g. NODE_ENV).
    pub test_runner: bool,
    /// Variables set inline in workflow shell commands (KEY=value cmd, export, GITHUB_ENV).
    pub run_env: BTreeSet<String>,
}

pub(super) fn collect_scalars<'a>(node: &'a YNode, out: &mut Vec<&'a YNode>) {
    match &node.kind {
        YKind::Scalar(_) => out.push(node),
        YKind::Seq(items) => {
            for item in items {
                collect_scalars(item, out);
            }
        }
        YKind::Map(entries) => {
            for (_, value) in entries {
                collect_scalars(value, out);
            }
        }
    }
}
