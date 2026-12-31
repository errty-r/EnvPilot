use super::super::ctx::Ctx;
use crate::model::Severity;
use crate::values::{is_secret_name, looks_like_secret};

impl Ctx {
    pub(super) fn check_public_secrets(&mut self) {
        // --- Secrets exposed through public/client prefixes ----------------------
        const PUBLIC_PREFIXES: &[&str] = &[
            "VITE_",
            "NEXT_PUBLIC_",
            "REACT_APP_",
            "EXPO_PUBLIC_",
            "NUXT_PUBLIC_",
            "VUE_APP_",
            "PUBLIC_",
        ];
        let mut public_secrets: Vec<(String, String, String, u32, u32, String)> = Vec::new();
        for (name, acc) in &self.vars {
            let Some(prefix) = PUBLIC_PREFIXES.iter().find(|p| name.starts_with(**p)) else {
                continue;
            };
            let secret_name = is_secret_name(name);
            let secret_occ = acc
                .items
                .iter()
                .find(|(_, raw)| raw.as_deref().is_some_and(looks_like_secret));
            if !secret_name && secret_occ.is_none() {
                continue;
            }
            let location = secret_occ
                .map(|(occ, _)| (occ.file.clone(), occ.line, occ.column, occ.source.clone()))
                .or_else(|| {
                    acc.items.first().map(|(occ, _)| {
                        (occ.file.clone(), occ.line, occ.column, occ.source.clone())
                    })
                })
                .or_else(|| {
                    acc.report
                        .reads
                        .first()
                        .map(|r| (r.file.clone(), r.line, r.column, "code".to_string()))
                })
                .unwrap_or_else(|| ("envpilot.toml".to_string(), 1, 1, "config".to_string()));
            public_secrets.push((
                name.clone(),
                prefix.to_string(),
                location.0,
                location.1,
                location.2,
                location.3,
            ));
        }
        for (name, prefix, file, line, column, source) in public_secrets {
            self.push(
                "public-secret",
                Severity::Error,
                Some(&name),
                Some(&file),
                Some(line),
                Some(column),
                Some(&source),
                format!(
                    "`{name}` is exposed to clients because of the `{prefix}` prefix and looks like a secret"
                ),
                Some(
                    "Remove the secret from the public variable, move it to a server-only name, and rotate it",
                ),
            );
        }
    }
}
