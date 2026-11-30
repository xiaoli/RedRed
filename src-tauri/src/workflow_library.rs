use crate::{knowledge::Catalog, locale::Locale};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, BufReader, BufWriter, ErrorKind, Write},
    path::Path,
};

const FILE_NAME: &str = "workflows.json";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum SelectionKind {
    Workflow,
    Example,
    Project,
}

#[derive(Serialize, Deserialize)]
struct Selection {
    kind: SelectionKind,
    id: String,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Contents {
    selection: Option<Selection>,
    workflows: Vec<Value>,
    workspace: Map<String, Value>,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Library {
    pub revision: u32,
    #[serde(flatten)]
    contents: Contents,
}

#[derive(Default, Serialize, Deserialize)]
struct StoredLibrary {
    #[serde(flatten)]
    library: Library,
    #[serde(default, skip_serializing_if = "Catalog::is_empty")]
    knowledge: Catalog,
}

impl Contents {
    fn project_ids(&self) -> HashSet<&str> {
        let mut ids = HashSet::from(["personal"]);
        if let Some(projects) = self.workspace.get("projects").and_then(Value::as_array) {
            ids.extend(
                projects
                    .iter()
                    .filter_map(|project| project.get("id")?.as_str()),
            );
        }
        ids.remove("examples");
        ids
    }
}

fn read_stored(directory: &Path) -> io::Result<StoredLibrary> {
    let file = match File::open(directory.join(FILE_NAME)) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(StoredLibrary::default()),
        Err(error) => return Err(error),
    };
    serde_json::from_reader(BufReader::new(file))
        .map_err(|error| io::Error::new(ErrorKind::InvalidData, error))
}

pub fn read(directory: &Path) -> io::Result<Library> {
    Ok(read_stored(directory)?.library)
}

pub(crate) fn read_knowledge(directory: &Path, locale: Locale) -> Result<Catalog, String> {
    Ok(read_stored(directory)
        .map_err(|_| knowledge_io_error(locale))?
        .knowledge)
}

pub(crate) fn edit_knowledge<T>(
    directory: &Path,
    locale: Locale,
    update: impl FnOnce(&mut Catalog, &HashSet<&str>) -> Result<T, String>,
) -> Result<T, String> {
    let _lock = lock(directory).map_err(|_| knowledge_io_error(locale))?;
    let mut stored = read_stored(directory).map_err(|_| knowledge_io_error(locale))?;
    let result = update(
        &mut stored.knowledge,
        &stored.library.contents.project_ids(),
    )?;
    write_json(directory, FILE_NAME, &stored).map_err(|_| knowledge_io_error(locale))?;
    Ok(result)
}

fn knowledge_io_error(locale: Locale) -> String {
    locale
        .text(
            "Could not access the local knowledge base.",
            "无法访问本地知识库。",
        )
        .into()
}

pub fn save(
    directory: &Path,
    revision: u32,
    contents: Contents,
    locale: Locale,
) -> io::Result<u32> {
    let _lock = lock(directory)?;
    let mut stored = read_stored(directory)?;
    if stored.library.revision != revision {
        return Err(io::Error::other(
            locale.text(
                "Another window updated the workflow library. Export any unsaved workflows, then reopen RedRed.",
                "另一个窗口已更新工作流列表。请导出未保存的工作流，再重新打开 RedRed。",
            ),
        ));
    }

    let revision = revision.checked_add(1).ok_or_else(|| {
        io::Error::other(locale.text(
            "The workflow library has reached its revision limit.",
            "工作流列表的保存次数已达上限",
        ))
    })?;
    stored.knowledge.retain_projects(&contents.project_ids());
    stored.library = Library { revision, contents };
    write_json(directory, FILE_NAME, &stored)?;
    Ok(revision)
}

pub fn lock(directory: &Path) -> io::Result<File> {
    fs::create_dir_all(directory)?;
    // The lock has a stable path while each successful save atomically replaces the JSON file.
    let lock = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join("workflows.lock"))?;
    lock.lock()?;
    Ok(lock)
}

pub fn write_json(directory: &Path, filename: &str, value: &impl Serialize) -> io::Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    {
        let mut writer = BufWriter::new(file.as_file_mut());
        serde_json::to_writer(&mut writer, value).map_err(io::Error::other)?;
        writer.flush()?;
    }
    file.as_file().sync_all()?;
    file.persist(directory.join(filename))
        .map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn saves_workflow_library_and_rejects_an_outdated_writer() {
        let directory = tempfile::tempdir().unwrap();
        let workflow = json!({
            "id": "workflow-1",
            "nodes": [{ "type": "condition", "data": { "field": "has_actions" } }],
            "edges": [{ "sourceHandle": "true" }],
        });
        let workspace: Map<String, Value> = serde_json::from_value(json!({
            "projects": [{ "id": "project-1", "name": "Notes" }],
            "placements": {},
            "viewports": {
                "project-1": { "x": -200, "y": 0, "zoom": 0.6 },
                "examples": { "x": 10, "y": 30, "zoom": 0.8 }
            },
            "links": []
        }))
        .unwrap();
        let contents = Contents {
            selection: Some(Selection {
                kind: SelectionKind::Workflow,
                id: "workflow-1".into(),
            }),
            workflows: vec![workflow.clone()],
            workspace: workspace.clone(),
        };
        let fresh = read(directory.path()).unwrap();
        assert_eq!(fresh.revision, 0);
        assert!(fresh.contents.workspace.is_empty());
        assert_eq!(save(directory.path(), 0, contents, Locale::En).unwrap(), 1);
        assert!(save(directory.path(), 0, Contents::default(), Locale::En).is_err());
        let library = read(directory.path()).unwrap();
        assert_eq!(library.revision, 1);
        assert_eq!(library.contents.selection.unwrap().id, "workflow-1");
        assert_eq!(library.contents.workflows, [workflow]);
        assert_eq!(library.contents.workspace, workspace);

        assert_eq!(
            save(directory.path(), 1, Contents::default(), Locale::En).unwrap(),
            2
        );
        assert!(read(directory.path())
            .unwrap()
            .contents
            .workflows
            .is_empty());
    }

    #[test]
    fn preserves_an_unreadable_library() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(FILE_NAME);
        fs::write(&path, "{").unwrap();
        assert_eq!(
            save(directory.path(), 0, Contents::default(), Locale::En)
                .unwrap_err()
                .kind(),
            ErrorKind::InvalidData
        );
        assert_eq!(fs::read_to_string(path).unwrap(), "{");
    }

    #[test]
    fn workspace_saves_preserve_local_knowledge() {
        let directory = tempfile::tempdir().unwrap();
        let initial = Contents::default();
        assert_eq!(save(directory.path(), 0, initial, Locale::En).unwrap(), 1);
        edit_knowledge(directory.path(), Locale::En, |catalog, _| {
            catalog.import(
                "personal".into(),
                "document-1".into(),
                "Notes".into(),
                "Locally stored text".into(),
                Locale::En,
            )
        })
        .unwrap();

        assert_eq!(read(directory.path()).unwrap().revision, 1);
        assert_eq!(
            read_knowledge(directory.path(), Locale::En)
                .unwrap()
                .read("personal", "document-1", Locale::En)
                .unwrap(),
            "Locally stored text"
        );
        assert_eq!(
            save(directory.path(), 1, Contents::default(), Locale::En).unwrap(),
            2
        );
        assert_eq!(
            read_knowledge(directory.path(), Locale::En)
                .unwrap()
                .read("personal", "document-1", Locale::En)
                .unwrap(),
            "Locally stored text"
        );
    }
}
