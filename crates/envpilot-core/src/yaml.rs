//! Thin YAML loader built on `yaml-rust2` events that keeps source positions.
//! Supports anchors, aliases and merge keys (`<<`), which Docker Compose files
//! commonly use for shared service definitions.

use yaml_rust2::parser::{Event, Parser};
use yaml_rust2::scanner::{Marker, ScanError};

#[derive(Debug, Clone)]
pub struct YKey {
    pub name: String,
    pub line: u32,
    pub col: u32,
}

#[derive(Debug, Clone)]
pub enum YKind {
    Scalar(String),
    Seq(Vec<YNode>),
    Map(Vec<(YKey, YNode)>),
}

#[derive(Debug, Clone)]
pub struct YNode {
    pub kind: YKind,
    pub line: u32,
    pub col: u32,
}

#[derive(Debug, Clone)]
pub struct YamlError {
    pub line: u32,
    pub col: u32,
    pub message: String,
}

impl From<ScanError> for YamlError {
    fn from(e: ScanError) -> Self {
        let m = e.marker();
        YamlError {
            line: m.line() as u32,
            col: m.col() as u32,
            message: e.info().to_string(),
        }
    }
}

impl YNode {
    pub fn scalar(&self) -> Option<&str> {
        match &self.kind {
            YKind::Scalar(s) => Some(s),
            _ => None,
        }
    }

    pub fn as_map(&self) -> Option<&[(YKey, YNode)]> {
        match &self.kind {
            YKind::Map(m) => Some(m),
            _ => None,
        }
    }

    pub fn as_seq(&self) -> Option<&[YNode]> {
        match &self.kind {
            YKind::Seq(s) => Some(s),
            _ => None,
        }
    }

    pub fn get(&self, key: &str) -> Option<&YNode> {
        self.as_map()?
            .iter()
            .find(|(k, _)| k.name == key)
            .map(|(_, v)| v)
    }

    pub fn get_entry(&self, key: &str) -> Option<(&YKey, &YNode)> {
        self.as_map()?
            .iter()
            .find(|(k, _)| k.name == key)
            .map(|(k, v)| (k, v))
    }

    /// True when this node represents YAML null (`~`, `null`, or an empty value).
    pub fn is_null(&self) -> bool {
        match &self.kind {
            YKind::Scalar(s) => matches!(s.as_str(), "" | "~" | "null" | "Null" | "NULL"),
            _ => false,
        }
    }
}

fn next_event(
    parser: &mut Parser<std::str::Chars<'_>>,
    peeked: &mut Option<(Event, Marker)>,
) -> Result<(Event, Marker), YamlError> {
    if let Some(ev) = peeked.take() {
        Ok(ev)
    } else {
        Ok(parser.next_token()?)
    }
}

fn build_node(
    parser: &mut Parser<std::str::Chars<'_>>,
    ev: (Event, Marker),
    peeked: &mut Option<(Event, Marker)>,
    anchors: &mut std::collections::HashMap<usize, YNode>,
) -> Result<YNode, YamlError> {
    let (event, marker) = ev;
    let line = marker.line() as u32;
    let col = marker.col() as u32;
    match event {
        Event::Scalar(value, _, anchor, _) => {
            let node = YNode {
                kind: YKind::Scalar(value),
                line,
                col,
            };
            if anchor != 0 {
                anchors.insert(anchor, node.clone());
            }
            Ok(node)
        }
        Event::Alias(id) => anchors.get(&id).cloned().ok_or(YamlError {
            line,
            col,
            message: "unknown YAML alias".into(),
        }),
        Event::SequenceStart(anchor, _) => {
            let mut items = Vec::new();
            loop {
                let next = next_event(parser, peeked)?;
                if matches!(next.0, Event::SequenceEnd) {
                    break;
                }
                items.push(build_node(parser, next, peeked, anchors)?);
            }
            let node = YNode {
                kind: YKind::Seq(items),
                line,
                col,
            };
            if anchor != 0 {
                anchors.insert(anchor, node.clone());
            }
            Ok(node)
        }
        Event::MappingStart(anchor, _) => {
            let mut entries: Vec<(YKey, YNode)> = Vec::new();
            let mut merges: Vec<YNode> = Vec::new();
            loop {
                let next = next_event(parser, peeked)?;
                if matches!(next.0, Event::MappingEnd) {
                    break;
                }
                let (k_marker, key_name) = match &next.0 {
                    Event::Scalar(name, ..) => (next.1.clone(), name.clone()),
                    _ => {
                        return Err(YamlError {
                            line: next.1.line() as u32,
                            col: next.1.col() as u32,
                            message: "unsupported non-scalar YAML mapping key".into(),
                        });
                    }
                };
                let value_ev = next_event(parser, peeked)?;
                let value = build_node(parser, value_ev, peeked, anchors)?;
                if key_name == "<<" {
                    merges.push(value);
                    continue;
                }
                entries.push((
                    YKey {
                        name: key_name,
                        line: k_marker.line() as u32,
                        col: k_marker.col() as u32,
                    },
                    value,
                ));
            }
            // Merge keys: explicit entries win; earlier merge sources win over later ones.
            for merge in &merges {
                let sources: Vec<&YNode> = match &merge.kind {
                    YKind::Seq(seq) => seq.iter().collect(),
                    _ => vec![merge],
                };
                for src in sources {
                    if let YKind::Map(pairs) = &src.kind {
                        for (k, v) in pairs {
                            if !entries.iter().any(|(existing, _)| existing.name == k.name) {
                                entries.push((k.clone(), v.clone()));
                            }
                        }
                    }
                }
            }
            let node = YNode {
                kind: YKind::Map(entries),
                line,
                col,
            };
            if anchor != 0 {
                anchors.insert(anchor, node.clone());
            }
            Ok(node)
        }
        other => Err(YamlError {
            line,
            col,
            message: format!("unexpected YAML event: {other:?}"),
        }),
    }
}

/// Parses the first YAML document of `source`. Returns `Ok(None)` for an empty document.
pub fn parse(source: &str) -> Result<Option<YNode>, YamlError> {
    let mut parser = Parser::new_from_str(source);
    let mut peeked: Option<(Event, Marker)> = None;
    let mut anchors = std::collections::HashMap::new();
    loop {
        let ev = next_event(&mut parser, &mut peeked)?;
        match ev.0 {
            Event::StreamStart
            | Event::StreamEnd
            | Event::DocumentStart
            | Event::DocumentEnd
            | Event::Nothing => continue,
            _ => return build_node(&mut parser, ev, &mut peeked, &mut anchors).map(Some),
        }
    }
}

/// Parses all YAML documents in `source` (separated by `---`).
pub fn parse_all(source: &str) -> Result<Vec<YNode>, YamlError> {
    let mut parser = Parser::new_from_str(source);
    let mut peeked: Option<(Event, Marker)> = None;
    let mut anchors = std::collections::HashMap::new();
    let mut docs = Vec::new();
    loop {
        let ev = next_event(&mut parser, &mut peeked)?;
        match ev.0 {
            Event::StreamStart | Event::DocumentStart | Event::DocumentEnd | Event::Nothing => {
                continue;
            }
            Event::StreamEnd => return Ok(docs),
            _ => {
                let doc = build_node(&mut parser, ev, &mut peeked, &mut anchors)?;
                docs.push(doc);
            }
        }
    }
}

/// Convenience for parsing a whole file where YAML errors must not abort the analysis.

/// Convenience for parsing a whole file where YAML errors must not abort the analysis.
pub fn parse_lenient(source: &str) -> Result<Option<YNode>, YamlError> {
    parse(source)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nested_map_with_positions() {
        let y =
            parse("services:\n  web:\n    image: nginx\n    environment:\n      - DEBUG=true\n")
                .unwrap()
                .unwrap();
        let web = y.get("services").unwrap().get("web").unwrap();
        let env = web.get("environment").unwrap().as_seq().unwrap();
        assert_eq!(env[0].scalar().unwrap(), "DEBUG=true");
        assert_eq!(env[0].line, 5);
    }

    #[test]
    fn resolves_anchors_and_merges() {
        let src = "x-common: &common\n  restart: always\n  environment:\n    A: '1'\nservices:\n  web:\n    <<: *common\n    environment:\n      B: '2'\n    restart: unless-stopped\n";
        let y = parse(src).unwrap().unwrap();
        let web = y.get("services").unwrap().get("web").unwrap();
        assert_eq!(
            web.get("environment").unwrap().get("B").unwrap().scalar(),
            Some("2")
        );
        assert_eq!(web.get("restart").unwrap().scalar(), Some("unless-stopped"));
    }

    #[test]
    fn reports_errors_with_position() {
        let err = parse("a: [1, 2\n").unwrap_err();
        assert!(err.line >= 1);
    }

    #[test]
    fn parses_multiple_documents_with_positions() {
        let docs = parse_all(
            "apiVersion: v1\nkind: ConfigMap\n---\napiVersion: apps/v1\nkind: Deployment\n",
        )
        .unwrap();
        assert_eq!(docs.len(), 2);
        assert_eq!(docs[0].get("kind").unwrap().scalar(), Some("ConfigMap"));
        assert_eq!(docs[1].get("kind").unwrap().scalar(), Some("Deployment"));
        assert_eq!(docs[1].get("kind").unwrap().line, 5);
    }
}
