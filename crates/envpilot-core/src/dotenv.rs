//! A tolerant dotenv parser that keeps byte offsets so findings can point at exact
//! lines and fixes can edit files without reformatting them.

#[derive(Debug, Clone)]
pub struct DotenvEntry {
    pub key: String,
    pub value: String,
    pub line: u32,
    pub column: u32,
    pub key_start: usize,
    pub key_end: usize,
    /// Byte offset of the beginning of the first line of the entry.
    pub line_start: usize,
    /// Byte offset just past the newline of the last line of the entry.
    pub line_end: usize,
    /// Byte offset where the value token starts (after `=` and spaces, or at the quote).
    pub value_start: usize,
}

#[derive(Debug, Clone)]
pub struct DotenvError {
    pub line: u32,
    pub column: u32,
    pub message: String,
}

#[derive(Debug, Clone, Default)]
pub struct DotenvFile {
    pub entries: Vec<DotenvEntry>,
    pub errors: Vec<DotenvError>,
}

pub fn line_starts(content: &str) -> Vec<usize> {
    let mut starts = vec![0usize];
    for (i, b) in content.bytes().enumerate() {
        if b == b'\n' {
            starts.push(i + 1);
        }
    }
    starts
}

/// Returns 1-based line and column for a byte offset.
pub fn offset_to_line_col(content: &str, starts: &[usize], offset: usize) -> (u32, u32) {
    let offset = offset.min(content.len());
    let idx = starts.partition_point(|&s| s <= offset).saturating_sub(1);
    let line_start = starts[idx];
    let col = content[line_start..offset].chars().count() + 1;
    (idx as u32 + 1, col as u32)
}

fn is_key_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_key_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'.'
}

fn skip_line(content: &str, from: usize) -> usize {
    match content[from..].find('\n') {
        Some(i) => from + i + 1,
        None => content.len(),
    }
}

fn is_space(b: u8) -> bool {
    b == b' ' || b == b'\t'
}

#[derive(Debug, Clone)]
pub struct DotenvAlternative {
    pub key: String,
    pub value: String,
    pub line: u32,
    pub column: u32,
}

/// Extracts commented-out assignments such as `# DATABASE_URL=postgres://...`
/// from example files. They document optional alternatives without activating them.
pub fn parse_alternatives(content: &str) -> Vec<DotenvAlternative> {
    let mut out = Vec::new();
    for (idx, line) in content.lines().enumerate() {
        let trimmed = line.trim_start();
        let Some(after_hash) = trimmed.strip_prefix('#') else {
            continue;
        };
        let after_hash_trim = after_hash.trim_start();
        if after_hash_trim.is_empty() || after_hash_trim.starts_with('#') {
            continue;
        }
        let parsed = parse(after_hash_trim);
        if !parsed.errors.is_empty() || parsed.entries.len() != 1 {
            continue;
        }
        let entry = &parsed.entries[0];
        let candidate_col0 =
            line.len() - trimmed.len() + 1 + (after_hash.len() - after_hash_trim.len());
        out.push(DotenvAlternative {
            key: entry.key.clone(),
            value: entry.value.clone(),
            line: idx as u32 + 1,
            column: candidate_col0 as u32 + entry.column,
        });
    }
    out
}

pub fn parse(content: &str) -> DotenvFile {
    let bytes = content.as_bytes();
    let starts = line_starts(content);
    let mut out = DotenvFile::default();
    let len = bytes.len();
    let mut pos = if content.starts_with('\u{feff}') {
        3
    } else {
        0
    };

    while pos < len {
        let line_start = pos;
        let mut i = pos;
        while i < len && is_space(bytes[i]) {
            i += 1;
        }
        if i >= len {
            break;
        }
        if bytes[i] == b'\n' || bytes[i] == b'\r' {
            pos = skip_line(content, i);
            continue;
        }
        if bytes[i] == b'#' {
            pos = skip_line(content, i);
            continue;
        }

        // Optional `export ` prefix.
        let mut k = i;
        if content[k..].starts_with("export") && k + 6 < len && is_space(bytes[k + 6]) {
            k += 6;
            while k < len && is_space(bytes[k]) {
                k += 1;
            }
        }

        if k >= len || !is_key_start(bytes[k]) {
            let (line, column) = offset_to_line_col(content, &starts, k.min(len.saturating_sub(1)));
            out.errors.push(DotenvError {
                line,
                column,
                message: "expected a variable name starting with a letter or underscore".into(),
            });
            pos = skip_line(content, line_start);
            continue;
        }

        let key_start = k;
        k += 1;
        while k < len && is_key_char(bytes[k]) {
            k += 1;
        }
        let key_end = k;
        let key = content[key_start..key_end].to_string();

        while k < len && is_space(bytes[k]) {
            k += 1;
        }
        if k >= len || bytes[k] != b'=' {
            let (line, column) = offset_to_line_col(content, &starts, key_start);
            out.errors.push(DotenvError {
                line,
                column,
                message: format!("expected '=' after `{key}`"),
            });
            pos = skip_line(content, line_start);
            continue;
        }
        k += 1;
        while k < len && is_space(bytes[k]) {
            k += 1;
        }
        let value_start = k;
        let (line, column) = offset_to_line_col(content, &starts, key_start);

        let mut value = String::new();
        let entry_line_end;

        if k < len && (bytes[k] == b'"' || bytes[k] == b'\'') {
            let quote = bytes[k];
            let mut j = k + 1;
            let mut closed = false;
            while j < len {
                let b = bytes[j];
                if quote == b'\'' {
                    if b == b'\'' {
                        j += 1;
                        closed = true;
                        break;
                    }
                    let ch = content[j..].chars().next().unwrap();
                    value.push(ch);
                    j += ch.len_utf8();
                } else if b == b'"' {
                    j += 1;
                    closed = true;
                    break;
                } else if b == b'\\' {
                    j += 1;
                    if j >= len {
                        break;
                    }
                    let ch = content[j..].chars().next().unwrap();
                    match ch {
                        'n' => value.push('\n'),
                        'r' => value.push('\r'),
                        't' => value.push('\t'),
                        '\\' => value.push('\\'),
                        '"' => value.push('"'),
                        '$' => value.push('$'),
                        '\n' => {}
                        other => {
                            value.push('\\');
                            value.push(other);
                        }
                    }
                    j += ch.len_utf8();
                } else {
                    let ch = content[j..].chars().next().unwrap();
                    value.push(ch);
                    j += ch.len_utf8();
                }
            }
            if !closed {
                let (eline, ecolumn) = offset_to_line_col(content, &starts, value_start);
                out.errors.push(DotenvError {
                    line: eline,
                    column: ecolumn,
                    message: format!("unterminated quoted value for `{key}`"),
                });
                pos = len;
                continue;
            }
            // Only whitespace or a comment may follow a closing quote.
            let mut rest = j;
            while rest < len && is_space(bytes[rest]) {
                rest += 1;
            }
            let line_end = skip_line(content, rest);
            if rest < len && bytes[rest] != b'#' && bytes[rest] != b'\n' && bytes[rest] != b'\r' {
                let (eline, ecolumn) = offset_to_line_col(content, &starts, rest);
                out.errors.push(DotenvError {
                    line: eline,
                    column: ecolumn,
                    message: format!("unexpected characters after quoted value for `{key}`"),
                });
            }
            entry_line_end = line_end;
        } else {
            let raw_end = content[value_start..]
                .find('\n')
                .map(|i| value_start + i)
                .unwrap_or(len);
            let mut end = raw_end;
            if end > value_start && bytes[end - 1] == b'\r' {
                end -= 1;
            }
            // Inline comment: `#` preceded by whitespace.
            let mut cut = end;
            let mut idx = value_start;
            while idx < end {
                if bytes[idx] == b'#' && (idx == value_start || is_space(bytes[idx - 1])) {
                    cut = idx;
                    break;
                }
                idx += 1;
            }
            while cut > value_start && is_space(bytes[cut - 1]) {
                cut -= 1;
            }
            value = content[value_start..cut].to_string();
            entry_line_end = skip_line(content, raw_end);
        }

        out.entries.push(DotenvEntry {
            key,
            value,
            line,
            column,
            key_start,
            key_end,
            line_start,
            line_end: entry_line_end,
            value_start,
        });
        pos = entry_line_end;
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_basic_entries() {
        let f = parse(
            "PORT=3000\n# comment\nAPI_URL=\"https://example.com\" # trailing\nexport DEBUG=true\nEMPTY=\n",
        );
        assert!(f.errors.is_empty(), "{:?}", f.errors);
        assert_eq!(f.entries.len(), 4);
        assert_eq!(f.entries[0].key, "PORT");
        assert_eq!(f.entries[0].value, "3000");
        assert_eq!(f.entries[0].line, 1);
        assert_eq!(f.entries[1].value, "https://example.com");
        assert_eq!(f.entries[1].line, 3);
        assert_eq!(f.entries[2].key, "DEBUG");
        assert_eq!(f.entries[2].value, "true");
        assert_eq!(f.entries[3].value, "");
    }

    #[test]
    fn parses_commented_alternatives() {
        let alts = parse_alternatives(
            "PORT=3000\n# DATABASE_URL=postgres://user:pass@localhost/db\n#export DEBUG=true\n# just a note\n#KEY=\n",
        );
        let keys: Vec<&str> = alts.iter().map(|a| a.key.as_str()).collect();
        assert_eq!(keys, vec!["DATABASE_URL", "DEBUG", "KEY"]);
        assert_eq!(alts[0].value, "postgres://user:pass@localhost/db");
        assert_eq!(alts[0].line, 2);
        assert_eq!(alts[0].column, 3);
    }

    #[test]
    fn keeps_line_spans_for_removal() {
        let content = "A=1\nB=2\nC=3\n";
        let f = parse(content);
        let b = &f.entries[1];
        assert_eq!(&content[b.line_start..b.line_end], "B=2\n");
    }

    #[test]
    fn handles_multiline_quoted_values() {
        let content = "CERT=\"line1\nline2\"\nNEXT=1\n";
        let f = parse(content);
        assert!(f.errors.is_empty());
        assert_eq!(f.entries[0].value, "line1\nline2");
        assert_eq!(f.entries[0].line, 1);
        assert_eq!(f.entries[1].key, "NEXT");
        assert_eq!(f.entries[1].line, 3);
    }

    #[test]
    fn reports_invalid_lines_and_continues() {
        let f = parse("GOOD=1\nthis is not env\nALSO=2\n1BAD=x\n");
        assert_eq!(f.entries.len(), 2);
        assert_eq!(f.errors.len(), 2);
        assert_eq!(f.errors[0].line, 2);
        assert_eq!(f.errors[1].line, 4);
    }

    #[test]
    fn inline_comment_requires_space() {
        let f = parse("A=foo#bar\nB=foo #bar\nC=\"x#y\"\n");
        assert_eq!(f.entries[0].value, "foo#bar");
        assert_eq!(f.entries[1].value, "foo");
        assert_eq!(f.entries[2].value, "x#y");
    }
}
