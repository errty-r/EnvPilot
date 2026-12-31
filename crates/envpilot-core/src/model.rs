use serde::{Deserialize, Serialize};
use std::fmt;

pub const PROTOCOL_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Error,
    Warning,
    Info,
}

impl Severity {
    pub fn rank(self) -> u8 {
        match self {
            Severity::Error => 0,
            Severity::Warning => 1,
            Severity::Info => 2,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Error => "error",
            Severity::Warning => "warning",
            Severity::Info => "info",
        }
    }
}

impl fmt::Display for Severity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Value type inferred for an environment variable or declared in `envpilot.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ValueType {
    String,
    Int,
    Port,
    Url,
    Bool,
    Email,
    Duration,
    Uuid,
    Csv,
    Json,
    Enum(Vec<String>),
    Regex(String),
    Range {
        min: Option<i64>,
        max: Option<i64>,
    },
    #[serde(rename = "stringLength")]
    StringLength {
        min: Option<usize>,
        max: Option<usize>,
    },
}

impl ValueType {
    pub fn label(&self) -> String {
        match self {
            ValueType::String => "string".into(),
            ValueType::Int => "int".into(),
            ValueType::Port => "port".into(),
            ValueType::Url => "url".into(),
            ValueType::Bool => "bool".into(),
            ValueType::Email => "email".into(),
            ValueType::Duration => "duration".into(),
            ValueType::Uuid => "uuid".into(),
            ValueType::Csv => "csv".into(),
            ValueType::Json => "json".into(),
            ValueType::Enum(values) => format!("enum({})", values.join("|")),
            ValueType::Regex(pattern) => format!("regex({pattern})"),
            ValueType::Range { min, max } => match (min, max) {
                (Some(min), Some(max)) => format!("range({min}..={max})"),
                (Some(min), None) => format!("range(>={min})"),
                (None, Some(max)) => format!("range(<={max})"),
                (None, None) => "int".into(),
            },
            ValueType::StringLength { min, max } => match (min, max) {
                (Some(min), Some(max)) => format!("string({min}..={max})"),
                (Some(min), None) => format!("string(>={min})"),
                (None, Some(max)) => format!("string(<={max})"),
                (None, None) => "string".into(),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFile {
    pub path: String,
    pub kind: String,
    pub git_ignored: bool,
    pub git_tracked: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReadRef {
    pub file: String,
    pub line: u32,
    pub column: u32,
    /// Where the read comes from: `process.env`, `import.meta.env`, `bun.env`, `deno.env`, ...
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Occurrence {
    pub file: String,
    pub line: u32,
    pub column: u32,
    /// `example`, `env`, `compose`, `github`, `gitlab`
    pub source: String,
    /// Env file role (`example`, `local`) when source is a dotenv file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub env_file: Option<String>,
    /// Value, masked when it looks like a secret. `None` when the variable is only referenced.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    /// `value`, `empty`, `placeholder`, `unset`
    pub value_state: String,
    pub secret: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Presence {
    pub example: bool,
    pub local: bool,
    pub ci: bool,
    pub compose: bool,
    pub code: bool,
    #[serde(default)]
    pub dockerfile: bool,
    #[serde(default)]
    pub kubernetes: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VariableReport {
    pub name: String,
    /// Service/project directory relative to the analyzed root when configs are composed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    pub value_type: Option<ValueType>,
    /// `config` or `inferred`
    pub type_source: Option<String>,
    pub occurrences: Vec<Occurrence>,
    pub reads: Vec<ReadRef>,
    pub presence: Presence,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub rule: String,
    pub severity: Severity,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variable: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix_id: Option<String>,
    /// Service/project directory relative to the analyzed root (workspace mode).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    /// Config file that supplied the effective rule settings for this finding.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config_source: Option<String>,
    /// Confidence: `confirmed`, `inferred` or `unresolved`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confidence: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextEdit {
    /// Byte offset in the file where the edit starts.
    pub start: usize,
    /// Byte offset in the file where the edit ends.
    pub end: usize,
    pub new_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fix {
    pub id: String,
    pub rule: String,
    pub title: String,
    pub file: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    /// `safe` or `review`
    pub safety: String,
    pub edits: Vec<TextEdit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub errors: usize,
    pub warnings: usize,
    pub infos: usize,
    pub variables: usize,
    pub files: usize,
    pub reads: usize,
    pub fixes: usize,
    pub dynamic_access: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisResult {
    pub protocol_version: u32,
    pub engine_version: String,
    pub root: String,
    pub summary: Summary,
    pub findings: Vec<Finding>,
    pub variables: Vec<VariableReport>,
    pub files: Vec<SourceFile>,
    pub fixes: Vec<Fix>,
    pub dynamic_access: Vec<ReadRef>,
    /// Config files applied to the analyzed project/workspace.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub config_sources: Vec<String>,
}

impl AnalysisResult {
    pub fn empty(root: &str) -> Self {
        AnalysisResult {
            protocol_version: PROTOCOL_VERSION,
            engine_version: env!("CARGO_PKG_VERSION").to_string(),
            root: root.to_string(),
            summary: Summary {
                errors: 0,
                warnings: 0,
                infos: 0,
                variables: 0,
                files: 0,
                reads: 0,
                fixes: 0,
                dynamic_access: 0,
            },
            findings: Vec::new(),
            variables: Vec::new(),
            files: Vec::new(),
            fixes: Vec::new(),
            dynamic_access: Vec::new(),
            config_sources: Vec::new(),
        }
    }
}
