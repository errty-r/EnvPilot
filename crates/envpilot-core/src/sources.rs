use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Example,
    Local,
    Compose,
    Github,
    Gitlab,
    Dockerfile,
    Kubernetes,
}

impl Origin {
    pub fn as_str(self) -> &'static str {
        match self {
            Origin::Example => "example",
            Origin::Local => "env",
            Origin::Compose => "compose",
            Origin::Github => "github",
            Origin::Gitlab => "gitlab",
            Origin::Dockerfile => "dockerfile",
            Origin::Kubernetes => "kubernetes",
        }
    }

    pub fn is_ci(self) -> bool {
        matches!(self, Origin::Github | Origin::Gitlab)
    }
}

/// A declaration of a variable found in some configuration source.
#[derive(Debug, Clone)]
pub struct RawDecl {
    pub var: String,
    pub file: String,
    pub line: u32,
    pub column: u32,
    pub origin: Origin,
    /// Literal value; `None` for pass-through/reference declarations.
    pub value: Option<String>,
    /// `${{ secrets.X }}`, `${{ vars.X }}`, Compose pass-through entry, etc.
    pub reference: bool,
    pub service: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Interp {
    pub var: String,
    pub file: String,
    pub line: u32,
    pub column: u32,
    pub has_default: bool,
    pub default: Option<String>,
}

#[derive(Debug, Clone)]
pub struct SourceError {
    pub file: String,
    pub line: u32,
    pub column: u32,
    pub message: String,
}
