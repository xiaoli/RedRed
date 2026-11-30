use crate::{
    history,
    locale::Locale,
    workflow::{self, RunIdentity, RunTrigger, WorkflowRequest},
    workflow_library, ActiveWorkflow,
};
use chrono::{DateTime, Local, NaiveDateTime, NaiveTime, TimeZone};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    fs::File,
    io::{self, ErrorKind},
    path::Path,
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};

const SCHEDULE_FILE: &str = "project-schedules.json";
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

#[derive(Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct PersistedScheduleState {
    last_queued_date: HashMap<String, String>,
    pending: VecDeque<ScheduledTrigger>,
}

#[derive(Default)]
struct SchedulerState {
    plans: HashMap<String, ProjectScheduleSpec>,
    persisted: PersistedScheduleState,
    sync_session: Option<String>,
    sync_revision: u64,
    persistence_ready: bool,
    persistence_error: Option<String>,
    persistence_dirty: bool,
}

#[derive(Default)]
pub(crate) struct ProjectSchedules {
    inner: Mutex<SchedulerState>,
    persistence_lock: tokio::sync::Mutex<()>,
}

#[tauri::command]
pub(crate) async fn sync_project_schedules(
    app: AppHandle,
    state: State<'_, ProjectSchedules>,
    schedules: Vec<ProjectScheduleSpec>,
    session_id: String,
    revision: u64,
) -> Result<(), String> {
    {
        let scheduler = state.inner.lock().map_err(|error| error.to_string())?;
        if !scheduler.persistence_ready {
            return Err(scheduler
                .persistence_error
                .clone()
                .unwrap_or_else(|| "Project schedule storage is not ready.".to_owned()));
        }
    }
    let mut plans = HashMap::new();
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

    let path = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    {
        let mut scheduler = state.inner.lock().map_err(|error| error.to_string())?;
        if scheduler.sync_session.as_deref() == Some(session_id.as_str())
            && revision <= scheduler.sync_revision
        {
            return Ok(());
        }
        scheduler.plans = plans;
        scheduler.sync_session = Some(session_id);
        scheduler.sync_revision = revision;
        let configured: std::collections::HashSet<_> = scheduler.plans.keys().cloned().collect();
        let previous_pending = scheduler.persisted.pending.clone();
        scheduler
            .persisted
            .pending
            .retain(|trigger| configured.contains(&trigger.project_id));
        scheduler.persistence_dirty |= scheduler.persisted.pending != previous_pending;
    };
    let persisted = persist_current(&state, &path).await?;
    clear_dirty_if_unchanged(&state, &persisted);
    Ok(())
}

pub(crate) async fn run_scheduler(app: AppHandle) {
    let directory = match app.path().app_data_dir() {
        Ok(directory) => directory,
        Err(error) => {
            eprintln!(
                "Could not locate the application data directory for project schedules: {error}"
            );
            return;
        }
    };
    if let Some(state) = app.try_state::<ProjectSchedules>() {
        let scheduler = state.inner.lock().unwrap();
        if !scheduler.persistence_ready {
            if let Some(error) = &scheduler.persistence_error {
                eprintln!("Project schedules are disabled because saved schedule state could not be loaded: {error}");
            }
            return;
        }
    } else {
        return;
    }

    let mut interval = tokio::time::interval(POLL_INTERVAL);
    loop {
        interval.tick().await;
        let state = app.state::<ProjectSchedules>();
        let active = app.state::<ActiveWorkflow>();
        let now = Local::now();
        let should_persist = {
            let mut scheduler = state.inner.lock().unwrap();
            let mut changed = false;
            let mut plan_times: Vec<_> = scheduler
                .plans
                .iter()
                .map(|(project_id, plan)| (project_id.clone(), plan.daily_at.clone()))
                .collect();
            plan_times.sort_by(|left, right| left.0.cmp(&right.0));
            for (project_id, daily_at) in plan_times {
                let Ok(daily_time) = parse_daily_time(&daily_at) else {
                    continue;
                };
                if let Some((date, scheduled_at)) = due_occurrence(now, daily_time) {
                    changed |=
                        enqueue_if_new(&mut scheduler.persisted, &project_id, &date, scheduled_at);
                }
            }
            scheduler.persistence_dirty |= changed;
            scheduler.persistence_dirty
        };

        if should_persist {
            match persist_current(&state, &directory).await {
                Ok(persisted) => clear_dirty_if_unchanged(&state, &persisted),
                Err(error) => {
                    eprintln!("Could not save project schedule state: {error}");
                    continue;
                }
            }
        }

        let candidate = state
            .inner
            .lock()
            .unwrap()
            .persisted
            .pending
            .front()
            .cloned();
        let Some(candidate) = candidate else {
            continue;
        };
        if history::exists(&directory.join("runs"), &candidate.run_id) {
            remove_pending(&state, &directory, &candidate.run_id).await;
            continue;
        }
        let (trigger, plan, guard) = {
            let scheduler = state.inner.lock().unwrap();
            let Some(trigger) = scheduler
                .persisted
                .pending
                .front()
                .filter(|trigger| trigger.run_id == candidate.run_id)
                .cloned()
            else {
                continue;
            };
            let Some(plan) = scheduler.plans.get(&trigger.project_id).cloned() else {
                continue;
            };
            let Some(guard) = active.try_start(&trigger.run_id) else {
                continue;
            };
            (trigger, plan, guard)
        };
        let app = app.clone();
        let directory = directory.clone();
        tokio::spawn(async move {
            let identity = RunIdentity {
                id: trigger.run_id.clone(),
                workflow_id: format!("project:{}", plan.project_id),
                workflow_name: plan.project_name,
            };
            let mut run = workflow::WorkflowRun::new(identity, Some(&plan.request));
            run.summary.trigger = RunTrigger::Schedule {
                scheduled_at: trigger.scheduled_at,
            };
            let _ = app.emit("project-schedule-activity", ());
            let _ = crate::execute_run(
                &directory,
                &guard,
                run,
                Ok(&plan.request),
                plan.locale,
                |_, _| {},
            )
            .await;
            remove_pending(
                &app.state::<ProjectSchedules>(),
                &directory,
                &trigger.run_id,
            )
            .await;
            let _ = app.emit("project-schedule-activity", ());
        });
    }
}

pub(crate) fn initialize(app: &AppHandle) -> Result<(), String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    let state = app.state::<ProjectSchedules>();
    match load_persisted(&directory) {
        Ok(persisted) => {
            let mut scheduler = state.inner.lock().map_err(|error| error.to_string())?;
            scheduler.persisted = persisted;
            scheduler.persistence_ready = true;
            scheduler.persistence_error = None;
            scheduler.persistence_dirty = false;
            Ok(())
        }
        Err(error) => {
            let message = error.to_string();
            let mut scheduler = state.inner.lock().map_err(|error| error.to_string())?;
            scheduler.persistence_ready = false;
            scheduler.persistence_error = Some(message.clone());
            Err(message)
        }
    }
}

async fn remove_pending(state: &ProjectSchedules, directory: &Path, run_id: &str) {
    let removed = {
        let mut scheduler = state.inner.lock().unwrap();
        let length = scheduler.persisted.pending.len();
        scheduler
            .persisted
            .pending
            .retain(|trigger| trigger.run_id != run_id);
        let removed = scheduler.persisted.pending.len() != length;
        scheduler.persistence_dirty |= removed;
        removed
    };
    if !removed {
        return;
    }
    match persist_current(state, directory).await {
        Ok(persisted) => clear_dirty_if_unchanged(state, &persisted),
        Err(error) => eprintln!("Could not save project schedule state: {error}"),
    }
}

async fn persist_current(
    state: &ProjectSchedules,
    directory: &Path,
) -> Result<PersistedScheduleState, String> {
    let _write_lock = state.persistence_lock.lock().await;
    let persisted = state
        .inner
        .lock()
        .map_err(|error| error.to_string())?
        .persisted
        .clone();
    let directory = directory.to_owned();
    let saved = persisted.clone();
    tokio::task::spawn_blocking(move || save_persisted(&directory, &saved))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    Ok(persisted)
}

fn clear_dirty_if_unchanged(state: &ProjectSchedules, saved: &PersistedScheduleState) {
    let mut scheduler = state.inner.lock().unwrap();
    if scheduler.persisted == *saved {
        scheduler.persistence_dirty = false;
    }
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
    let _lock = workflow_library::lock(directory)?;
    match File::open(directory.join(SCHEDULE_FILE)) {
        Ok(file) => serde_json::from_reader(file)
            .map_err(|error| io::Error::new(ErrorKind::InvalidData, error)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(PersistedScheduleState::default()),
        Err(error) => Err(error),
    }
}

fn save_persisted(directory: &Path, persisted: &PersistedScheduleState) -> io::Result<()> {
    let _lock = workflow_library::lock(directory)?;
    workflow_library::write_json(directory, SCHEDULE_FILE, persisted)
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
