use crate::{
    elixir_backend::{Backend, Error, Service},
    history,
    locale::Locale,
    workflow::{self, RunIdentity, RunStatus, RunTrigger, WorkflowRequest},
    workflow_library, ActiveWorkflow,
};
use chrono::{DateTime, Local, NaiveDateTime, NaiveTime, TimeZone};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    fs::File,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    sync::{Mutex, Notify},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;

pub(crate) const SCHEDULE_FILE: &str = "project-schedules.json";
const POLL_INTERVAL: Duration = Duration::from_secs(15);

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectScheduleSpec {
    project_id: String,
    project_name: String,
    daily_at: String,
    request: WorkflowRequest,
    locale: Locale,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct ScheduledTrigger {
    run_id: String,
    project_id: String,
    scheduled_date: String,
    scheduled_at: u64,
}

impl ScheduledTrigger {
    fn elixir_run_id(&self) -> String {
        format!("run-elixir-{}", self.run_id.trim_start_matches("run-"))
    }

    fn identity(&self, id: String, plan: &ProjectScheduleSpec) -> RunIdentity {
        RunIdentity {
            id,
            workflow_id: format!("project:{}", self.project_id),
            workflow_name: plan.project_name.clone(),
        }
    }

    fn source(&self) -> RunTrigger {
        RunTrigger::Schedule {
            scheduled_at: self.scheduled_at,
        }
    }
}

#[derive(Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct PersistedScheduleState {
    last_queued_date: HashMap<String, String>,
    pending: VecDeque<ScheduledTrigger>,
}

#[derive(Default)]
struct SchedulerState {
    plans: BTreeMap<String, ProjectScheduleSpec>,
    sync_session: Option<String>,
    sync_revision: u64,
}

#[derive(Default)]
pub(crate) struct ProjectSchedules {
    inner: Mutex<SchedulerState>,
    changed: Notify,
    storage: OnceLock<Result<File, String>>,
    shutdown: CancellationToken,
}

impl ProjectSchedules {
    pub(crate) fn shutdown(&self) {
        self.shutdown.cancel();
    }

    fn check_storage(&self) -> Result<(), String> {
        match self.storage.get() {
            Some(Ok(_)) => Ok(()),
            Some(Err(error)) => Err(error.clone()),
            None => Err("Project schedule storage is not ready.".into()),
        }
    }
}

#[tauri::command]
pub(crate) async fn sync_project_schedules(
    state: State<'_, ProjectSchedules>,
    schedules: Vec<ProjectScheduleSpec>,
    session_id: String,
    revision: u64,
) -> Result<(), String> {
    state.check_storage()?;
    let mut plans = BTreeMap::new();
    for mut plan in schedules {
        parse_daily_time(&plan.daily_at).map_err(|_| {
            plan.locale
                .text("The daily run time is invalid.", "每日运行时间无效。")
                .to_owned()
        })?;
        if plan.project_id.trim().is_empty() || plan.request.nodes.is_empty() {
            continue;
        }
        plan.request.project_id = Some(plan.project_id.clone());
        plans.insert(plan.project_id.clone(), plan);
    }

    let mut scheduler = state.inner.lock().await;
    if scheduler.sync_session.as_deref() == Some(session_id.as_str())
        && revision <= scheduler.sync_revision
    {
        return Ok(());
    }
    scheduler.plans = plans;
    scheduler.sync_session = Some(session_id);
    scheduler.sync_revision = revision;
    state.changed.notify_one();
    Ok(())
}

pub(crate) fn initialize(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<ProjectSchedules>();
    state.storage.get_or_init(|| {
        let directory = app
            .path()
            .app_data_dir()
            .map_err(|error| error.to_string())?;
        std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(directory.join("project-schedules.lock"))
            .map_err(|error| error.to_string())?;
        // One desktop process coordinates scheduled runs in this workspace.
        lock.try_lock().map_err(|error| error.to_string())?;
        load_persisted(&directory).map_err(|error| error.to_string())?;
        Ok(lock)
    });
    state.check_storage()
}

pub(crate) async fn run_scheduler(app: AppHandle) {
    let directory = match app.path().app_data_dir() {
        Ok(directory) => directory,
        Err(error) => {
            eprintln!("Could not locate project schedule storage: {error}");
            return;
        }
    };
    let state = app.state::<ProjectSchedules>();
    if state.check_storage().is_err() {
        return;
    }

    let mut interval = tokio::time::interval(POLL_INTERVAL);
    let mut execution: Option<JoinHandle<()>> = None;
    loop {
        tokio::select! {
            biased;
            _ = state.shutdown.cancelled() => return,
            _ = interval.tick() => {}
            _ = state.changed.notified() => {}
        }
        let queue = match app.state::<Service>().schedule_backend().await {
            Ok(Some(backend)) => ScheduleQueue::Elixir(backend),
            Ok(None) => ScheduleQueue::Desktop,
            Err(_) => continue,
        };

        let scheduler = state.inner.lock().await;
        // Wait for the workflow library to load before removing unconfigured plans.
        if scheduler.sync_session.is_none() {
            continue;
        }
        let trigger = match queue.advance(&directory, &scheduler.plans).await {
            Ok(Some(trigger)) => trigger,
            Ok(None) => continue,
            Err(error) => {
                eprintln!("Could not update project schedules: {error}");
                continue;
            }
        };

        if state.shutdown.is_cancelled()
            || execution.as_ref().is_some_and(|run| !run.is_finished())
            || app.state::<ActiveWorkflow>().id().is_some()
        {
            continue;
        }
        let Some(plan) = scheduler.plans.get(&trigger.project_id).cloned() else {
            continue;
        };
        execution = Some(tokio::spawn(dispatch(
            app.clone(),
            directory.clone(),
            queue,
            trigger,
            plan,
        )));
    }
}

async fn dispatch(
    app: AppHandle,
    directory: PathBuf,
    queue: ScheduleQueue,
    trigger: ScheduledTrigger,
    plan: ProjectScheduleSpec,
) {
    let schedules = app.state::<ProjectSchedules>();
    if schedules.shutdown.is_cancelled() {
        return;
    }
    let service = app.state::<Service>();
    let elixir_id = trigger.elixir_run_id();
    if history::exists(&directory.join("runs"), &trigger.run_id)
        || history::exists(&service.history_directory(), &elixir_id)
    {
        acknowledge(&queue, &directory, &trigger.run_id).await;
        return;
    }

    let active = app.state::<ActiveWorkflow>();
    if let ScheduleQueue::Elixir(backend) = &queue {
        if plan.request.supports_elixir() {
            let Some(guard) = active.try_start(&elixir_id) else {
                return;
            };
            let identity = trigger.identity(elixir_id, &plan);
            match backend
                .start_run(
                    &directory,
                    &identity,
                    &plan.request,
                    plan.locale,
                    trigger.source(),
                )
                .await
            {
                Ok(run) => {
                    acknowledge(&queue, &directory, &trigger.run_id).await;
                    let _ = app.emit("project-schedule-activity", ());
                    if run.summary.status == RunStatus::Running {
                        crate::watch_elixir_run(backend, &guard).await;
                    }
                    drop(guard);
                    let _ = app.emit("project-schedule-activity", ());
                    return;
                }
                Err(error) if error.workflow_rejected() => {}
                Err(error) => {
                    let response_lost = matches!(&error, Error::RequestFailed);
                    eprintln!(
                        "Could not start a scheduled run: {}",
                        error.message(Locale::En)
                    );
                    // The service may have accepted the run before the response was lost.
                    if response_lost {
                        crate::watch_elixir_run(backend, &guard).await;
                        if history::exists(&service.history_directory(), &identity.id) {
                            acknowledge(&queue, &directory, &trigger.run_id).await;
                            let _ = app.emit("project-schedule-activity", ());
                        }
                    }
                    return;
                }
            }
        }
    }

    let Some(guard) = active.try_start(&trigger.run_id) else {
        return;
    };
    if schedules.shutdown.is_cancelled() {
        return;
    }
    let identity = trigger.identity(trigger.run_id.clone(), &plan);
    let mut run = workflow::WorkflowRun::new(identity, Some(&plan.request));
    run.summary.trigger = trigger.source();
    let result = crate::execute_run(
        &directory,
        &guard,
        run,
        Ok(&plan.request),
        plan.locale,
        |_, node| {
            if node.is_none() {
                let _ = app.emit("project-schedule-activity", ());
            }
        },
    )
    .await;
    match result {
        Ok(result) => {
            if let Some(error) = result.history_error {
                eprintln!("Could not save scheduled run history: {error}");
            }
            acknowledge(&queue, &directory, &trigger.run_id).await;
        }
        Err(error) => eprintln!("Could not start the scheduled run: {error}"),
    }
    drop(guard);
    let _ = app.emit("project-schedule-activity", ());
}

async fn acknowledge(queue: &ScheduleQueue, directory: &Path, id: &str) {
    if let Err(error) = queue.acknowledge(directory, id).await {
        eprintln!("Could not save the scheduled run checkpoint: {error}");
    }
}

enum ScheduleQueue {
    Elixir(Backend),
    Desktop,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DailySchedule<'a> {
    project_id: &'a str,
    daily_at: &'a str,
}

impl ScheduleQueue {
    async fn advance(
        &self,
        directory: &Path,
        plans: &BTreeMap<String, ProjectScheduleSpec>,
    ) -> Result<Option<ScheduledTrigger>, String> {
        match self {
            Self::Elixir(backend) => {
                let schedules = plans
                    .values()
                    .map(|plan| DailySchedule {
                        project_id: &plan.project_id,
                        daily_at: &plan.daily_at,
                    })
                    .collect::<Vec<_>>();
                let trigger: Option<ScheduledTrigger> = backend
                    .request(
                        Method::POST,
                        "/v1/schedules/advance",
                        Some(json!({ "schedules": schedules })),
                    )
                    .await
                    .map_err(|error| error.message(Locale::En))?;
                Ok(trigger)
            }
            Self::Desktop => {
                let now = Local::now();
                let daily_times = plans
                    .iter()
                    .map(|(id, plan)| {
                        (
                            id.clone(),
                            parse_daily_time(&plan.daily_at).expect("validated schedule"),
                        )
                    })
                    .collect::<BTreeMap<_, _>>();
                update_persisted(directory, move |persisted| {
                    persisted
                        .pending
                        .retain(|trigger| daily_times.contains_key(&trigger.project_id));
                    for (id, time) in daily_times {
                        if let Some((date, scheduled_at)) = due_occurrence(now, time) {
                            enqueue_if_new(persisted, &id, &date, scheduled_at);
                        }
                    }
                    persisted.pending.front().cloned()
                })
                .await
            }
        }
    }

    async fn acknowledge(&self, directory: &Path, id: &str) -> Result<(), String> {
        match self {
            Self::Elixir(backend) => backend
                .request::<Value>(Method::POST, &format!("/v1/schedules/{id}/ack"), None)
                .await
                .map(|_| ())
                .map_err(|error| error.message(Locale::En)),
            Self::Desktop => {
                let id = id.to_owned();
                update_persisted(directory, move |persisted| {
                    persisted.pending.retain(|trigger| trigger.run_id != id);
                })
                .await
            }
        }
    }
}

async fn update_persisted<T: Send + 'static>(
    directory: &Path,
    update: impl FnOnce(&mut PersistedScheduleState) -> T + Send + 'static,
) -> Result<T, String> {
    let directory = directory.to_owned();
    tokio::task::spawn_blocking(move || {
        let _lock = workflow_library::lock(&directory)?;
        let previous = load_persisted(&directory)?;
        let mut persisted = previous.clone();
        let result = update(&mut persisted);
        if persisted != previous {
            workflow_library::write_json(&directory, SCHEDULE_FILE, &persisted)?;
        }
        Ok::<_, io::Error>(result)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

pub(crate) fn has_pending_run(directory: &Path, run_id: &str) -> bool {
    load_persisted(directory).is_ok_and(|state| {
        state
            .pending
            .iter()
            .any(|trigger| trigger.run_id == run_id || trigger.elixir_run_id() == run_id)
    })
}

fn parse_daily_time(value: &str) -> Result<NaiveTime, chrono::ParseError> {
    NaiveTime::parse_from_str(value, "%H:%M")
}

fn due_occurrence(now: DateTime<Local>, time: NaiveTime) -> Option<(String, u64)> {
    let date = now.date_naive();
    let desired = date.and_time(time);
    let scheduled = resolve_local_time(desired)?;
    if scheduled > now {
        return None;
    }
    Some((
        date.format("%Y-%m-%d").to_string(),
        scheduled.timestamp_millis() as u64,
    ))
}

fn resolve_local_time(desired: NaiveDateTime) -> Option<DateTime<Local>> {
    match Local.from_local_datetime(&desired) {
        chrono::LocalResult::Single(value) => Some(value),
        chrono::LocalResult::Ambiguous(first, second) => Some(first.min(second)),
        chrono::LocalResult::None => {
            for minute in 1..=180 {
                let next = desired + chrono::Duration::minutes(minute);
                match Local.from_local_datetime(&next) {
                    chrono::LocalResult::Single(value) => return Some(value),
                    chrono::LocalResult::Ambiguous(first, second) => {
                        return Some(first.min(second))
                    }
                    chrono::LocalResult::None => {}
                }
            }
            None
        }
    }
}

fn enqueue_if_new(
    state: &mut PersistedScheduleState,
    project_id: &str,
    date: &str,
    scheduled_at: u64,
) -> bool {
    if state
        .last_queued_date
        .get(project_id)
        .is_some_and(|last| last == date)
    {
        return false;
    }
    state
        .last_queued_date
        .insert(project_id.to_owned(), date.to_owned());
    state.pending.push_back(ScheduledTrigger {
        run_id: scheduled_run_id(project_id, date),
        project_id: project_id.to_owned(),
        scheduled_date: date.to_owned(),
        scheduled_at,
    });
    true
}

fn scheduled_run_id(project_id: &str, date: &str) -> String {
    let digest = Sha256::digest(format!("{project_id}:{date}").as_bytes());
    let suffix: String = digest[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("run-{suffix}")
}

fn load_persisted(directory: &Path) -> io::Result<PersistedScheduleState> {
    match File::open(directory.join(SCHEDULE_FILE)) {
        Ok(file) => serde_json::from_reader(file)
            .map_err(|error| io::Error::new(ErrorKind::InvalidData, error)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(PersistedScheduleState::default()),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn due_occurrence_waits_until_the_local_daily_time() {
        let date = Local::now().date_naive();
        let time = NaiveTime::from_hms_opt(23, 59, 0).unwrap();
        let before = Local
            .from_local_datetime(&date.and_hms_opt(0, 0, 0).unwrap())
            .unwrap();
        assert!(due_occurrence(before, time).is_none());

        let after_time = NaiveTime::from_hms_opt(0, 1, 0).unwrap();
        let after = Local
            .from_local_datetime(&date.and_time(after_time))
            .unwrap();
        let (scheduled_date, scheduled_at) =
            due_occurrence(after, NaiveTime::from_hms_opt(0, 0, 0).unwrap()).unwrap();
        assert_eq!(scheduled_date, date.format("%Y-%m-%d").to_string());
        assert!(scheduled_at < after.timestamp_millis() as u64);
    }

    #[test]
    fn queued_daily_triggers_are_deduplicated_per_project_and_date() {
        let mut persisted = PersistedScheduleState::default();
        enqueue_if_new(&mut persisted, "project-a", "2026-11-30", 100);
        enqueue_if_new(&mut persisted, "project-a", "2026-11-30", 100);
        enqueue_if_new(&mut persisted, "project-b", "2026-11-30", 100);
        assert_eq!(persisted.pending.len(), 2);
        assert_ne!(persisted.pending[0].run_id, persisted.pending[1].run_id);
    }

    #[test]
    fn persisted_pending_triggers_round_trip() {
        let mut persisted = PersistedScheduleState::default();
        enqueue_if_new(&mut persisted, "project-a", "2026-11-30", 100);
        let json = serde_json::to_string(&persisted).unwrap();
        let restored: PersistedScheduleState = serde_json::from_str(&json).unwrap();
        assert_eq!(restored.pending, persisted.pending);
        assert_eq!(restored.last_queued_date, persisted.last_queued_date);
    }

    #[test]
    fn run_trigger_defaults_to_manual_for_existing_history() {
        let summary: workflow::RunSummary = serde_json::from_value(serde_json::json!({
            "id": "run-0123456789abcdef0123456789abcdef",
            "workflowId": "workflow-1",
            "workflowName": "Existing run",
            "status": "completed",
            "startedAt": 1,
            "finishedAt": 2
        }))
        .unwrap();
        assert_eq!(summary.trigger, RunTrigger::Manual);
    }
}
