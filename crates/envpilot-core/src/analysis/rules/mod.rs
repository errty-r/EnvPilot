mod ci;
mod env;
mod security;
mod sources;

use super::ctx::Ctx;

impl Ctx {
    pub(super) fn run_rules(&mut self) {
        self.check_sources();
        self.check_public_secrets();
        self.check_compose();
        self.check_missing_example();
        self.check_missing_ci();
        self.check_missing_local();
        self.check_required();
        self.check_unused_example();
        self.check_occurrences();
        self.check_ci_debug();
    }
}
