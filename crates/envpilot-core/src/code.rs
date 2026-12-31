//! Extracts environment variable reads from JavaScript/TypeScript sources using oxc,
//! and dispatches other languages to the regex scanners in `languages.rs`.

use crate::dotenv::{line_starts, offset_to_line_col};
use crate::languages;
use crate::model::ReadRef;
use oxc_allocator::Allocator;
use oxc_ast::ast::{
    Argument, BinaryExpression, BinaryOperator, BindingPattern, CallExpression,
    ComputedMemberExpression, Expression, LogicalExpression, LogicalOperator, ObjectPattern,
    ObjectPropertyKind, PropertyKey, SpreadElement, StaticMemberExpression, VariableDeclarator,
};
use oxc_ast_visit::{Visit, walk};
use oxc_parser::Parser;
use oxc_span::{GetSpan, SourceType, Span};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeRead {
    pub name: String,
    pub file: String,
    pub line: u32,
    pub column: u32,
    pub source: String,
    /// True when the read has a fallback (`??`, `||`, destructuring default, ...).
    #[serde(default)]
    pub optional: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeSection {
    /// Configuration section prefix (e.g. `Booking` for `GetSection("Booking")`).
    pub prefix: String,
    pub file: String,
    pub line: u32,
    pub column: u32,
    pub source: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeScan {
    pub reads: Vec<CodeRead>,
    /// Reads that cannot be resolved statically, e.g. `process.env[name]`.
    pub dynamic: Vec<ReadRef>,
    /// Type hints inferred from how the value is used (variable -> "int" | "bool").
    #[serde(default)]
    pub hints: BTreeMap<String, String>,
    /// Configuration sections bound wholesale (C# `GetSection("Booking")`).
    #[serde(default)]
    pub sections: Vec<CodeSection>,
    /// Config accesses whose key could not be resolved statically.
    #[serde(default)]
    pub unknown_sections: Vec<ReadRef>,
}

struct EnvVisitor<'a> {
    file: &'a str,
    source_text: &'a str,
    line_starts: Vec<usize>,
    reads: Vec<CodeRead>,
    dynamic: Vec<ReadRef>,
    hints: BTreeMap<String, String>,
    optional_depth: usize,
    in_env_schema: bool,
}

fn unwrap_expr<'a>(mut expr: &'a Expression<'a>) -> &'a Expression<'a> {
    loop {
        match expr {
            Expression::ParenthesizedExpression(p) => expr = &p.expression,
            Expression::TSNonNullExpression(t) => expr = &t.expression,
            Expression::TSAsExpression(t) => expr = &t.expression,
            Expression::TSSatisfiesExpression(t) => expr = &t.expression,
            _ => return expr,
        }
    }
}

/// Returns the env source name if `expr` is `process.env`, `Bun.env` or `import.meta.env`.
fn env_root(expr: &Expression) -> Option<&'static str> {
    let Expression::StaticMemberExpression(member) = unwrap_expr(expr) else {
        return None;
    };
    if member.property.name.as_str() != "env" {
        return None;
    }
    match unwrap_expr(&member.object) {
        Expression::Identifier(id) if id.name.as_str() == "process" => Some("process.env"),
        Expression::Identifier(id) if id.name.as_str() == "Bun" => Some("bun.env"),
        Expression::ImportMeta(_) => Some("import.meta.env"),
        _ => None,
    }
}

/// Matches `Deno.env` (the object itself, without the `.get` call).
fn is_deno_env(expr: &Expression) -> bool {
    let Expression::StaticMemberExpression(member) = unwrap_expr(expr) else {
        return false;
    };
    member.property.name.as_str() == "env"
        && matches!(unwrap_expr(&member.object), Expression::Identifier(id) if id.name.as_str() == "Deno")
}

fn static_string(expr: &Expression) -> Option<String> {
    match unwrap_expr(expr) {
        Expression::StringLiteral(s) => s.value.as_str().map(|v| v.to_string()),
        Expression::TemplateLiteral(t) if t.expressions.is_empty() => {
            t.quasis.first().and_then(|q| {
                q.value
                    .cooked
                    .and_then(|c| c.as_str().map(|v| v.to_string()))
            })
        }
        _ => None,
    }
}

fn string_value(expr: &Expression) -> Option<String> {
    match unwrap_expr(expr) {
        Expression::StringLiteral(s) => s.value.as_str().map(|v| v.to_string()),
        _ => None,
    }
}

/// Unwraps `x ?? fallback` / `x || fallback` to reach the read on the left.
fn unwrap_fallback<'a>(expr: &'a Expression<'a>) -> &'a Expression<'a> {
    let expr = unwrap_expr(expr);
    if let Expression::LogicalExpression(logical) = expr {
        if matches!(
            logical.operator,
            LogicalOperator::Coalesce | LogicalOperator::Or
        ) {
            return unwrap_fallback(&logical.left);
        }
    }
    expr
}

/// Name of a statically addressable env read, optionally with a fallback.
fn env_read_name(expr: &Expression) -> Option<String> {
    match unwrap_fallback(expr) {
        Expression::StaticMemberExpression(member) => {
            env_root(&member.object).map(|_| member.property.name.to_string())
        }
        Expression::ComputedMemberExpression(computed) => {
            env_root(&computed.object).and_then(|_| static_string(&computed.expression))
        }
        _ => None,
    }
}

fn is_env_like_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("env") || lower.contains("config")
}

fn is_env_context_file(file: &str, source_text: &str) -> bool {
    let lower = file.to_ascii_lowercase();
    lower.contains("env")
        || lower.contains("config")
        || source_text.contains("ConfigModule")
        || source_text.contains("validationSchema")
        || source_text.contains("process.env")
        || source_text.contains("import.meta.env")
        || source_text.contains("Bun.env")
        || source_text.contains("Deno.env")
}

fn is_env_key_style(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    first.is_ascii_uppercase() && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn is_zod_identifier(expr: &Expression) -> bool {
    match unwrap_expr(expr) {
        Expression::Identifier(id) => {
            let name = id.name.as_str();
            name == "z" || name.eq_ignore_ascii_case("zod")
        }
        _ => false,
    }
}

/// Returns true when the expression is a call chain with `.optional()`,
/// `.default(...)`, `.nullish()`, `.catch(...)` or `.prefault(...)`.
fn zod_chain_optional(expr: &Expression) -> bool {
    match unwrap_expr(expr) {
        Expression::CallExpression(call) => {
            if let Expression::StaticMemberExpression(member) = unwrap_expr(&call.callee) {
                let prop = member.property.name.as_str();
                if matches!(
                    prop,
                    "optional" | "default" | "nullish" | "catch" | "prefault"
                ) {
                    return true;
                }
                return zod_chain_optional(&member.object);
            }
            false
        }
        Expression::LogicalExpression(logical) if logical.operator == LogicalOperator::Or => {
            // z.string().or(z.literal("")) is not a default, keep walking for optional markers.
            zod_chain_optional(&logical.left) || zod_chain_optional(&logical.right)
        }
        _ => false,
    }
}

fn zod_static_key(prop: &ObjectPropertyKind) -> Option<(String, Span)> {
    let ObjectPropertyKind::ObjectProperty(prop) = prop else {
        return None;
    };
    match &prop.key {
        PropertyKey::StaticIdentifier(id) => Some((id.name.to_string(), id.span)),
        PropertyKey::StaticStringLiteral(s) => s.value.as_str().map(|v| (v.to_string(), s.span)),
        _ => None,
    }
}

fn zod_call_object<'a>(
    call: &'a CallExpression<'a>,
) -> Option<&'a oxc_ast::ast::ObjectExpression<'a>> {
    let Expression::StaticMemberExpression(member) = unwrap_expr(&call.callee) else {
        return None;
    };
    if !matches!(
        member.property.name.as_str(),
        "object" | "strictObject" | "looseObject"
    ) || !is_zod_identifier(&member.object)
    {
        return None;
    }
    call.arguments
        .first()
        .and_then(|arg| arg.as_expression())
        .and_then(|expr| match unwrap_expr(expr) {
            Expression::ObjectExpression(obj) => Some(&**obj),
            _ => None,
        })
}

impl<'a> EnvVisitor<'a> {
    fn record(&mut self, name: &str, source: &str, span: Span) {
        self.record_with_optional(name, source, span, self.optional_depth > 0);
    }

    fn record_with_optional(&mut self, name: &str, source: &str, span: Span, optional: bool) {
        if name.is_empty() {
            return;
        }
        let (line, column) =
            offset_to_line_col(self.source_text, &self.line_starts, span.start as usize);
        self.reads.push(CodeRead {
            name: name.to_string(),
            file: self.file.to_string(),
            line,
            column,
            source: source.to_string(),
            optional,
        });
    }

    fn hint(&mut self, name: &str, hint: &str) {
        self.hints
            .entry(name.to_string())
            .or_insert_with(|| hint.to_string());
    }

    fn record_dynamic(&mut self, span: Span) {
        // Avoid duplicate dynamic entries at the same location.
        let (line, column) =
            offset_to_line_col(self.source_text, &self.line_starts, span.start as usize);
        if self
            .dynamic
            .iter()
            .any(|d| d.line == line && d.column == column && d.file == self.file)
        {
            return;
        }
        self.dynamic.push(ReadRef {
            file: self.file.to_string(),
            line,
            column,
            source: "dynamic".to_string(),
        });
    }

    fn record_zod_object<'b>(&mut self, obj: &oxc_ast::ast::ObjectExpression<'b>) {
        for prop in &obj.properties {
            let Some((name, span)) = zod_static_key(prop) else {
                continue;
            };
            if !is_env_key_style(&name) {
                continue;
            }
            let ObjectPropertyKind::ObjectProperty(property) = prop else {
                continue;
            };
            let optional = zod_chain_optional(&property.value);
            self.record_with_optional(&name, "zod", span, optional);
            let value_span = property.value.span();
            let end = (value_span.end as usize).min(self.source_text.len());
            let start = value_span.start as usize;
            if start < end
                && self.source_text.is_char_boundary(start)
                && self.source_text.is_char_boundary(end)
            {
                let value_src = &self.source_text[start..end];
                if value_src.contains("number(") {
                    self.hint(&name, "int");
                } else if value_src.contains("boolean(") {
                    self.hint(&name, "bool");
                }
            }
        }
    }

    fn collect_object_pattern(&mut self, pattern: &ObjectPattern<'a>, source: &str) {
        for prop in &pattern.properties {
            let has_default = matches!(prop.value, BindingPattern::AssignmentPattern(_));
            match &prop.key {
                PropertyKey::StaticIdentifier(id) => {
                    let name = id.name.to_string();
                    self.record_with_optional(&name, source, id.span, has_default);
                }
                PropertyKey::StaticStringLiteral(s) => {
                    let name = match s.value.as_str() {
                        Some(v) => v.to_string(),
                        None => continue,
                    };
                    self.record_with_optional(&name, source, s.span, has_default);
                }
                _ => self.record_dynamic(prop.key.span()),
            }
        }
        if let Some(rest) = &pattern.rest {
            self.record_dynamic(rest.span);
        }
    }
}

impl<'a> Visit<'a> for EnvVisitor<'a> {
    fn visit_logical_expression(&mut self, it: &LogicalExpression<'a>) {
        // Left side of `??` / `||` has a fallback, so reads there are optional.
        if matches!(it.operator, LogicalOperator::Coalesce | LogicalOperator::Or) {
            self.optional_depth += 1;
            self.visit_expression(&it.left);
            self.optional_depth -= 1;
            self.visit_expression(&it.right);
        } else {
            walk::walk_logical_expression(self, it);
        }
    }

    fn visit_binary_expression(&mut self, it: &BinaryExpression<'a>) {
        // `process.env.DEBUG === "true"` hints that the variable is a boolean.
        if matches!(
            it.operator,
            BinaryOperator::Equality
                | BinaryOperator::Inequality
                | BinaryOperator::StrictEquality
                | BinaryOperator::StrictInequality
        ) {
            let bool_literal = |expr: &Expression| {
                matches!(string_value(expr).as_deref(), Some("true") | Some("false"))
            };
            if let Some(name) = env_read_name(&it.left) {
                if bool_literal(&it.right) {
                    self.hint(&name, "bool");
                }
            }
            if let Some(name) = env_read_name(&it.right) {
                if bool_literal(&it.left) {
                    self.hint(&name, "bool");
                }
            }
        }
        walk::walk_binary_expression(self, it);
    }

    fn visit_static_member_expression(&mut self, it: &StaticMemberExpression<'a>) {
        if let Some(source) = env_root(&it.object) {
            let name = it.property.name.to_string();
            self.record(&name, source, it.property.span);
        }
        walk::walk_static_member_expression(self, it);
    }

    fn visit_computed_member_expression(&mut self, it: &ComputedMemberExpression<'a>) {
        if let Some(source) = env_root(&it.object) {
            match static_string(&it.expression) {
                Some(name) => {
                    let span = it.expression.span();
                    self.record(&name, source, span);
                }
                None => self.record_dynamic(it.span),
            }
        }
        walk::walk_computed_member_expression(self, it);
    }

    fn visit_spread_element(&mut self, it: &SpreadElement<'a>) {
        if env_root(&it.argument).is_some() {
            self.record_dynamic(it.span);
        }
        walk::walk_spread_element(self, it);
    }

    fn visit_variable_declarator(&mut self, it: &VariableDeclarator<'a>) {
        if let Some(init) = &it.init {
            if let Some(source) = env_root(init) {
                match &it.id {
                    BindingPattern::ObjectPattern(pattern) => {
                        self.collect_object_pattern(pattern, source);
                    }
                    _ => self.record_dynamic(it.span),
                }
            }
        }
        let env_name = match &it.id {
            BindingPattern::BindingIdentifier(id) => is_env_like_name(id.name.as_str()),
            _ => false,
        };
        let previous = self.in_env_schema;
        if env_name {
            self.in_env_schema = true;
        }
        walk::walk_variable_declarator(self, it);
        self.in_env_schema = previous;
    }

    fn visit_call_expression(&mut self, it: &CallExpression<'a>) {
        if self.in_env_schema {
            if let Some(obj) = zod_call_object(it) {
                self.record_zod_object(obj);
            }
        }
        // Number(process.env.PORT) / parseInt(...) / Boolean(...) type hints.
        if let Expression::Identifier(id) = unwrap_expr(&it.callee) {
            let hint = match id.name.as_str() {
                "Number" | "parseInt" | "parseFloat" => Some("int"),
                "Boolean" => Some("bool"),
                _ => None,
            };
            if let Some(hint) = hint {
                if let Some(argument) = it.arguments.first().and_then(|arg| arg.as_expression()) {
                    if let Some(name) = env_read_name(argument) {
                        self.hint(&name, hint);
                    }
                }
            }
        }
        // Deno.env.get("NAME")
        if let Expression::StaticMemberExpression(callee) = unwrap_expr(&it.callee) {
            if callee.property.name.as_str() == "get" && is_deno_env(&callee.object) {
                match it.arguments.first() {
                    Some(Argument::StringLiteral(s)) => {
                        if let Some(name) = s.value.as_str() {
                            let name = name.to_string();
                            self.record(&name, "deno.env", s.span);
                        }
                    }
                    Some(arg) => self.record_dynamic(arg.span()),
                    None => self.record_dynamic(it.span),
                }
            }
        }
        // Passing the whole env object around (`Object.keys(process.env)`, `{...process.env}`).
        for arg in &it.arguments {
            let expr = match arg {
                Argument::SpreadElement(s) => &s.argument,
                _ => match arg.as_expression() {
                    Some(e) => e,
                    None => continue,
                },
            };
            if env_root(expr).is_some() {
                self.record_dynamic(arg.span());
            }
        }
        walk::walk_call_expression(self, it);
    }
}

/// Scans one JS/TS source file. `file` is the path relative to the project root.
pub fn scan_file(file: &str, source_text: &str, source_type: SourceType) -> CodeScan {
    let allocator = Allocator::default();
    let ret = Parser::new(&allocator, source_text, source_type).parse();
    let mut visitor = EnvVisitor {
        file,
        source_text,
        line_starts: line_starts(source_text),
        reads: Vec::new(),
        dynamic: Vec::new(),
        hints: BTreeMap::new(),
        optional_depth: 0,
        in_env_schema: is_env_context_file(file, source_text),
    };
    visitor.visit_program(&ret.program);
    let mut reads = visitor.reads;
    if source_text.contains("$env/") {
        let svelte = languages::scan_sveltekit(file, source_text);
        reads.extend(svelte.reads);
        for (name, hint) in svelte.hints {
            visitor.hints.entry(name).or_insert(hint);
        }
    }
    reads.sort_by(|a, b| {
        a.file
            .cmp(&b.file)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
            .then(a.name.cmp(&b.name))
    });
    reads.dedup_by(|a, b| {
        a.file == b.file && a.line == b.line && a.column == b.column && a.name == b.name
    });
    CodeScan {
        reads,
        dynamic: visitor.dynamic,
        hints: visitor.hints,
        sections: Vec::new(),
        unknown_sections: Vec::new(),
    }
}

/// Scans any supported source language. JS/TS uses oxc; Python, Go, Rust and C#
/// use the focused regex scanners in `languages.rs`.
pub fn scan_any(
    file: &str,
    source_text: &str,
    source_type: SourceType,
    csharp_constants: &BTreeMap<String, String>,
    csharp_options: &languages::CsharpOptions,
) -> CodeScan {
    match std::path::Path::new(file)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("py") => languages::scan_python(file, source_text),
        Some("go") => languages::scan_go(file, source_text),
        Some("rs") => languages::scan_rust(file, source_text),
        Some("cs") => languages::scan_csharp_with_metadata(
            file,
            source_text,
            csharp_constants,
            csharp_options,
        ),
        Some("php") => languages::scan_php(file, source_text),
        Some("rb") => languages::scan_ruby(file, source_text),
        Some("java") | Some("kt") => languages::scan_jvm(file, source_text),
        _ => scan_file(file, source_text, source_type),
    }
}

/// A cheap content prefilter: files without any of these substrings cannot contain
/// environment reads we understand, so they never reach the parser.
pub fn may_read_env(content: &str) -> bool {
    const MARKERS: &[&str] = &[
        "process.env",
        "process?.env",
        "import.meta.env",
        "$env/",
        "Bun.env",
        "Deno.env",
        "process[\"env\"]",
        "process['env']",
        "os.environ",
        "os.getenv",
        "os.Getenv",
        "os.LookupEnv",
        "env::var",
        "env(",
        "getenv(",
        "$_ENV",
        "$_SERVER",
        "ENV[",
        "ENV.fetch",
        "GetEnvironmentVariable",
        "z.object",
        "z.strictObject",
        "z.looseObject",
        "from \"zod\"",
        "from 'zod'",
        "GetSection(",
        "GetRequiredSection(",
        "GetConnectionString(",
        "GetValue<",
        "System.getenv",
        "@Value(",
        "@ConfigurationProperties",
        "onfiguration[",
    ];
    MARKERS.iter().any(|m| content.contains(m))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scan(src: &str) -> CodeScan {
        scan_file("src/app.ts", src, SourceType::ts())
    }

    fn names(s: &CodeScan) -> Vec<&str> {
        s.reads.iter().map(|r| r.name.as_str()).collect()
    }

    #[test]
    fn finds_static_and_computed_reads() {
        let s = scan(
            r#"
            const port = Number(process.env.PORT);
            const url = process.env["API_URL"];
            const db = import.meta.env.VITE_DB;
            const token = Bun.env.TOKEN;
            const deno = Deno.env.get("DENO_VAR");
            "#,
        );
        assert_eq!(
            names(&s),
            vec!["PORT", "API_URL", "VITE_DB", "TOKEN", "DENO_VAR"]
        );
        assert!(s.dynamic.is_empty());
        assert_eq!(s.reads[0].line, 2);
        assert_eq!(s.reads[0].source, "process.env");
        assert_eq!(s.reads[2].source, "import.meta.env");
        assert_eq!(s.reads[4].source, "deno.env");
    }

    #[test]
    fn marks_optional_reads_from_fallbacks_and_defaults() {
        let s = scan(
            r#"
            const a = process.env.A ?? "x";
            const b = process.env.B || "y";
            const c = process.env.C ?? process.env.C_FALLBACK;
            const { D = "z", E } = process.env;
            const f = process.env.F;
            "#,
        );
        let flags: Vec<(&str, bool)> = s
            .reads
            .iter()
            .map(|r| (r.name.as_str(), r.optional))
            .collect();
        assert!(flags.contains(&("A", true)));
        assert!(flags.contains(&("B", true)));
        assert!(flags.contains(&("C", true)));
        assert!(flags.contains(&("C_FALLBACK", false)));
        assert!(flags.contains(&("D", true)));
        assert!(flags.contains(&("E", false)));
        assert!(flags.contains(&("F", false)));
    }

    #[test]
    fn extracts_type_hints_from_usage() {
        let s = scan(
            r#"
            const count = Number(process.env.COUNT);
            const parsed = parseInt(process.env.LIMIT ?? "10");
            const debug = Boolean(process.env.DEBUG);
            const prod = process.env.PROD === "true";
            const flag = process.env.FLAG !== "false";
            "#,
        );
        assert_eq!(s.hints.get("COUNT").map(String::as_str), Some("int"));
        assert_eq!(s.hints.get("LIMIT").map(String::as_str), Some("int"));
        assert_eq!(s.hints.get("DEBUG").map(String::as_str), Some("bool"));
        assert_eq!(s.hints.get("PROD").map(String::as_str), Some("bool"));
        assert_eq!(s.hints.get("FLAG").map(String::as_str), Some("bool"));
    }

    #[test]
    fn finds_destructured_reads() {
        let s = scan(r#"const { PORT, HOST: h, "API_URL": api } = process.env;"#);
        assert_eq!(names(&s), vec!["PORT", "HOST", "API_URL"]);
    }

    #[test]
    fn reports_dynamic_access() {
        let s = scan(
            r#"
            const key = "A";
            const a = process.env[key];
            const b = process.env[`PREFIX_${key}`];
            const c = { ...process.env };
            "#,
        );
        assert!(s.reads.is_empty());
        assert_eq!(s.dynamic.len(), 3);
    }

    #[test]
    fn ignores_unrelated_code() {
        let s = scan("const x = process.arguments; const env = { FOO: 1 }; console.log(env.FOO);");
        assert!(s.reads.is_empty());
        assert!(s.dynamic.is_empty());
    }

    #[test]
    fn recognizes_zod_env_schema_keys() {
        let s = scan_file(
            "src/config/env.ts",
            r#"
            import { z } from "zod";
            export const envSchema = z.object({
              PORT: z.coerce.number().default(3000),
              DATABASE_URL: z.string().url(),
              DEBUG: z.coerce.boolean().optional(),
              email: z.string(),
            });
            "#,
            SourceType::ts(),
        );
        let flags: Vec<(&str, bool)> = s
            .reads
            .iter()
            .map(|r| (r.name.as_str(), r.optional))
            .collect();
        assert_eq!(
            flags,
            vec![("PORT", true), ("DATABASE_URL", false), ("DEBUG", true),]
        );
        assert!(s.reads.iter().all(|r| r.source == "zod"));
        assert_eq!(s.hints.get("PORT").map(String::as_str), Some("int"));
        assert_eq!(s.hints.get("DEBUG").map(String::as_str), Some("bool"));
    }

    #[test]
    fn ignores_unrelated_zod_request_schema() {
        let s = scan_file(
            "src/routes/users.ts",
            r#"
            import { z } from "zod";
            export const userSchema = z.object({ name: z.string(), email: z.string() });
            "#,
            SourceType::ts(),
        );
        assert!(s.reads.is_empty());
    }

    #[test]
    fn prefilter_works() {
        assert!(may_read_env("const a = process.env.A;"));
        assert!(!may_read_env("console.log('hello');"));
    }
}
