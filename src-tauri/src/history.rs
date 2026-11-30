use crate::{
    locale::Locale,
    workflow::{RunStatus, RunSummary, WorkflowRun},
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, BufReader, BufWriter, ErrorKind, Write},
    path::{Path, PathBuf},
};

#[derive(Deserialize, Serialize)]
pub struct RunHistory {
    pub runs: Vec<RunSummary>,
    pub unreadable: usize,
    #[serde(
        default,
        rename = "backgroundUnavailable",
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub background_unavailable: bool,
}

pub fn validate_id(id: &str, locale: Locale) -> Result<(), String> {
    if id
        .strip_prefix("run-elixir-")
        .or_else(|| id.strip_prefix("run-"))
        .is_some_and(|suffix| {
            suffix.len() == 32
                && suffix
                    .bytes()
                    .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        })
    {
        Ok(())
    } else {
        Err(locale.text("The run ID is invalid.", "运行 ID 无效").into())
    }
}

fn run_path(directory: &Path, id: &str, locale: Locale) -> Result<PathBuf, String> {
    validate_id(id, locale)?;
    Ok(directory.join(format!("{id}.json")))
}

pub fn exists(directory: &Path, id: &str) -> bool {
    run_path(directory, id, Locale::En).is_ok_and(|path| path.is_file())
}

pub fn save(directory: &Path, run: &WorkflowRun, replace: bool) -> io::Result<()> {
    let path = run_path(directory, &run.summary.id, Locale::En)
        .map_err(|error| io::Error::new(ErrorKind::InvalidInput, error))?;
    fs::create_dir_all(directory)?;
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    let mut writer = BufWriter::new(file.as_file_mut());
    serde_json::to_writer(&mut writer, run).map_err(io::Error::other)?;
    writer.flush()?;
    drop(writer);
    let saved = if replace {
        file.persist(path)
    } else {
        file.persist_noclobber(path)
    };
    saved.map(|_| ()).map_err(|error| error.error)
}

pub fn list(directory: &Path, active_id: Option<&str>) -> Result<RunHistory, String> {
    let mut history = RunHistory {
        runs: Vec::new(),
        unreadable: 0,
        background_unavailable: false,
    };
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(history),
        Err(error) => return Err(error.to_string()),
    };
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let filename = entry.file_name();
        let Some(id) = filename
            .to_str()
            .and_then(|filename| filename.strip_suffix(".json"))
        else {
            continue;
        };
        if validate_id(id, Locale::En).is_err() {
            continue;
        }
        let summary = File::open(entry.path())
            .map_err(serde_json::Error::io)
            .and_then(|file| serde_json::from_reader::<_, RunSummary>(BufReader::new(file)));
        match summary {
            Ok(mut summary) if summary.id == id => {
                if summary.status == RunStatus::Running && active_id != Some(id) {
                    summary.status = RunStatus::Interrupted;
                }
                history.runs.push(summary);
            }
            _ => history.unreadable += 1,
        }
    }
    history.runs.sort_unstable_by(|left, right| {
        right
            .started_at
            .cmp(&left.started_at)
            .then_with(|| right.id.cmp(&left.id))
    });
    Ok(history)
}

pub fn read(
    directory: &Path,
    id: &str,
    active_id: Option<&str>,
    locale: Locale,
) -> Result<WorkflowRun, String> {
    let file = File::open(run_path(directory, id, locale)?).map_err(|error| error.to_string())?;
    let mut run: WorkflowRun =
        serde_json::from_reader(BufReader::new(file)).map_err(|error| error.to_string())?;
    if run.summary.id != id {
        return Err(locale
            .text(
                "The run ID does not match its filename.",
                "运行记录的 ID 与文件名不一致",
            )
            .into());
    }
    if active_id != Some(id) {
        run.interrupt();
    }
    Ok(run)
}

pub fn delete(directory: &Path, id: &str, locale: Locale) -> Result<(), String> {
    match fs::remove_file(run_path(directory, id, locale)?) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}
