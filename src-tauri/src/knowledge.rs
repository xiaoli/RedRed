use crate::locale::{message, Locale};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub(crate) const MAX_FILE_BYTES: u64 = 16 * 1024;
const MAX_AGENT_BYTES: usize = 32 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Document {
    id: String,
    name: String,
    owner_project_id: String,
    shared_with: Vec<String>,
    content: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DocumentSummary {
    id: String,
    name: String,
    owner_project_id: String,
    shared_with: Vec<String>,
    bytes: usize,
}

#[derive(Serialize)]
pub(crate) struct Reference<'a> {
    pub(crate) name: &'a str,
    content: &'a str,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(transparent)]
pub(crate) struct Catalog(Vec<Document>);

impl Document {
    fn accessible_to(&self, project_id: &str) -> bool {
        self.owner_project_id == project_id || self.shared_with.iter().any(|id| id == project_id)
    }
}

fn unavailable(locale: Locale) -> &'static str {
    locale.text(
        "A selected knowledge document is unavailable in this project. Review the Agent’s document selection.",
        "所选知识资料在本项目不可用。请检查 Agent 的资料选择。",
    )
}

impl Catalog {
    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub(crate) fn retain_projects(&mut self, projects: &HashSet<&str>) {
        self.0
            .retain(|doc| projects.contains(doc.owner_project_id.as_str()));
        for doc in &mut self.0 {
            doc.shared_with.retain(|id| projects.contains(id.as_str()));
        }
    }

    pub(crate) fn list(&self, project_id: &str) -> Vec<DocumentSummary> {
        self.0
            .iter()
            .rev()
            .filter(|doc| doc.accessible_to(project_id))
            .map(|doc| DocumentSummary {
                id: doc.id.clone(),
                name: doc.name.clone(),
                owner_project_id: doc.owner_project_id.clone(),
                shared_with: if doc.owner_project_id == project_id {
                    doc.shared_with.clone()
                } else {
                    Vec::new()
                },
                bytes: doc.content.len(),
            })
            .collect()
    }

    fn document(&self, project_id: &str, id: &str, locale: Locale) -> Result<&Document, String> {
        self.0
            .iter()
            .find(|doc| doc.id == id && doc.accessible_to(project_id))
            .ok_or_else(|| unavailable(locale).to_owned())
    }

    pub(crate) fn read(
        &self,
        project_id: &str,
        id: &str,
        locale: Locale,
    ) -> Result<String, String> {
        Ok(self.document(project_id, id, locale)?.content.clone())
    }

    pub(crate) fn import(
        &mut self,
        project_id: String,
        id: String,
        name: String,
        content: String,
        locale: Locale,
    ) -> Result<(), String> {
        if id.is_empty() || self.0.iter().any(|doc| doc.id == id) {
            return Err(locale
                .text("Could not assign a document ID.", "无法分配资料 ID。")
                .into());
        }
        self.0.push(Document {
            id,
            name,
            owner_project_id: project_id,
            shared_with: Vec::new(),
            content,
        });
        Ok(())
    }

    pub(crate) fn share(
        &mut self,
        project_id: &str,
        id: &str,
        target_project_id: String,
        enabled: bool,
        locale: Locale,
    ) -> Result<(), String> {
        let doc = self
            .0
            .iter_mut()
            .find(|doc| doc.id == id && doc.owner_project_id == project_id)
            .ok_or_else(|| unavailable(locale).to_owned())?;
        doc.shared_with.retain(|id| id != &target_project_id);
        if enabled {
            doc.shared_with.push(target_project_id);
        }
        Ok(())
    }

    pub(crate) fn delete(
        &mut self,
        project_id: &str,
        id: &str,
        locale: Locale,
    ) -> Result<(), String> {
        let index = self
            .0
            .iter()
            .position(|doc| doc.id == id && doc.owner_project_id == project_id)
            .ok_or_else(|| unavailable(locale).to_owned())?;
        self.0.remove(index);
        Ok(())
    }

    pub(crate) fn resolve(
        &self,
        project_id: Option<&str>,
        ids: &[String],
        locale: Locale,
    ) -> Result<Vec<Reference<'_>>, String> {
        let mut seen = HashSet::new();
        let mut bytes = 0;
        let mut references = Vec::new();
        for id in ids.iter().filter(|id| seen.insert(id.as_str())) {
            let project_id = project_id.ok_or_else(|| unavailable(locale).to_owned())?;
            let doc = self.document(project_id, id, locale)?;
            bytes += doc.content.len();
            if bytes > MAX_AGENT_BYTES {
                return Err(message!(
                    locale,
                    "Select at most {} KiB of knowledge documents per Agent.",
                    "每个 Agent 最多可选择 {} KiB 的知识资料。",
                    MAX_AGENT_BYTES / 1024
                ));
            }
            references.push(Reference {
                name: &doc.name,
                content: &doc.content,
            });
        }
        Ok(references)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_references_are_scoped_and_revocable() {
        let mut catalog = Catalog::default();
        catalog
            .import(
                "project-a".into(),
                "notes".into(),
                "Notes".into(),
                "Private notes".into(),
                Locale::En,
            )
            .unwrap();
        assert!(catalog
            .resolve(Some("project-b"), &["notes".into()], Locale::En)
            .is_err());

        catalog
            .share("project-a", "notes", "project-b".into(), true, Locale::En)
            .unwrap();
        let refs = catalog
            .resolve(Some("project-b"), &["notes".into()], Locale::En)
            .unwrap();
        assert_eq!(refs[0].content, "Private notes");
        assert!(catalog
            .resolve(None, &["notes".into()], Locale::En)
            .is_err());

        catalog
            .share("project-a", "notes", "project-b".into(), false, Locale::En)
            .unwrap();
        assert!(catalog
            .resolve(Some("project-b"), &["notes".into()], Locale::En)
            .is_err());
    }

    #[test]
    fn project_removal_cleans_owned_documents_and_shares() {
        let mut catalog = Catalog::default();
        catalog
            .import(
                "project-a".into(),
                "notes".into(),
                "Notes".into(),
                "Private notes".into(),
                Locale::En,
            )
            .unwrap();
        catalog
            .share("project-a", "notes", "project-b".into(), true, Locale::En)
            .unwrap();
        catalog.retain_projects(&HashSet::from(["project-a", "project-c"]));
        assert!(catalog
            .resolve(Some("project-b"), &["notes".into()], Locale::En)
            .is_err());
        assert_eq!(
            catalog.list("project-a")[0].shared_with,
            Vec::<String>::new()
        );
    }
}
