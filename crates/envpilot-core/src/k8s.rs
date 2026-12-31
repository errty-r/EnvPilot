//! Kubernetes workload scanning: container `env` declarations with literal
//! values or `valueFrom` references (Secret/ConfigMap).

use crate::sources::{Origin, RawDecl};
use crate::yaml::{self, YNode};

const WORKLOAD_KINDS: &[&str] = &[
    "Pod",
    "Deployment",
    "StatefulSet",
    "DaemonSet",
    "ReplicaSet",
    "ReplicationController",
    "Job",
    "CronJob",
];

fn pod_spec(doc: &YNode) -> Option<&YNode> {
    let kind = doc.get("kind").and_then(YNode::scalar)?;
    if !WORKLOAD_KINDS.contains(&kind) {
        return None;
    }
    if kind == "Pod" {
        return doc.get("spec");
    }
    if kind == "CronJob" {
        return doc
            .get("spec")?
            .get("jobTemplate")?
            .get("spec")?
            .get("template")?
            .get("spec");
    }
    doc.get("spec")?.get("template")?.get("spec")
}

fn collect_container(container: &YNode, file: &str, service: Option<&str>, out: &mut Vec<RawDecl>) {
    let Some(env) = container.get("env").and_then(YNode::as_seq) else {
        return;
    };
    for item in env {
        let Some(name) = item.get("name").and_then(YNode::scalar) else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        if let Some(value) = item.get("value").and_then(YNode::scalar) {
            out.push(RawDecl {
                var: name.to_string(),
                file: file.to_string(),
                line: item.line,
                column: item.col,
                origin: Origin::Kubernetes,
                value: Some(value.to_string()),
                reference: false,
                service: service.map(str::to_string),
            });
        } else if item.get("valueFrom").is_some() {
            out.push(RawDecl {
                var: name.to_string(),
                file: file.to_string(),
                line: item.line,
                column: item.col,
                origin: Origin::Kubernetes,
                value: None,
                reference: true,
                service: service.map(str::to_string),
            });
        }
    }
}

/// Extracts env declarations from Kubernetes workload manifests. Parse errors
/// are ignored because the file may be a template (Helm/Kustomize).
pub fn scan(file: &str, content: &str) -> Vec<RawDecl> {
    let Ok(docs) = yaml::parse_all(content) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for doc in &docs {
        let Some(spec) = pod_spec(doc) else {
            continue;
        };
        let workload_name = doc
            .get("metadata")
            .and_then(|m| m.get("name"))
            .and_then(YNode::scalar);
        for key in ["containers", "initContainers"] {
            let Some(containers) = spec.get(key).and_then(YNode::as_seq) else {
                continue;
            };
            for container in containers {
                let container_name = container.get("name").and_then(YNode::scalar);
                collect_container(container, file, container_name.or(workload_name), &mut out);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_deployments_and_cronjobs_with_references() {
        let src = r#"
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  template:
    spec:
      containers:
        - name: app
          env:
            - name: DATABASE_URL
              value: postgres://db/app
            - name: API_TOKEN
              valueFrom:
                secretKeyRef:
                  name: app-secrets
                  key: token
---
apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly
spec:
  jobTemplate:
    spec:
      template:
        spec:
          containers:
            - name: job
              env:
                - name: REPORT_EMAIL
                  value: ops@example.com
"#;
        let decls = scan("k8s/deploy.yaml", src);
        let vars: Vec<&str> = decls.iter().map(|d| d.var.as_str()).collect();
        assert_eq!(vars, vec!["DATABASE_URL", "API_TOKEN", "REPORT_EMAIL"]);
        assert_eq!(decls[0].value.as_deref(), Some("postgres://db/app"));
        assert!(decls[1].reference);
        assert_eq!(decls[0].service.as_deref(), Some("app"));
        assert_eq!(decls[0].origin, Origin::Kubernetes);
    }
}
