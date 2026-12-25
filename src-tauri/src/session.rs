//! One telemetry session: the SDK's game task and the task that forwards its output to the UI.

use sc_telemetry_client::{
    stream::{self, ContractReceiver, Dial},
    trigger_game_action, ConnectionStatus, FrameReceiver, GameTask, LifeReceiver, Receivers, StatusReceiver,
};
use sc_telemetry_proto::v1::TriggerGameActionStatus;
use serde::Serialize;
use tokio::task::JoinHandle;

use crate::dashboard::DashboardFrame;

/// The longest hold that the game accepts.
const MAX_HOLD_MS: u32 = 10_000;

pub enum Update {
    Status(String),
    Frame(Box<DashboardFrame>),
}

pub struct Session {
    task: GameTask,
    forwarder: JoinHandle<()>,
    receivers: Receivers,
    /// Dropping the server stops it, so the session keeps it.
    #[cfg(debug_assertions)]
    pub mock: Option<sc_telemetry_mock::MockServer>,
    pub recorder: Option<crate::recording::Recorder>,
}

impl Session {
    /// Must be called inside a tokio runtime.
    pub fn start(
        dial: Dial,
        source: &'static str,
        emit: impl Fn(Update) + Send + 'static,
    ) -> Self {
        let (senders, receivers) = stream::channels();
        let forwarder = tokio::spawn(forward(
            receivers.status.clone(),
            receivers.frames.clone(),
            receivers.contract.clone(),
            receivers.life.clone(),
            source,
            emit,
        ));
        Self {
            task: stream::spawn(dial, senders),
            forwarder,
            receivers,
            #[cfg(debug_assertions)]
            mock: None,
            recorder: None,
        }
    }

    /// Returns once no more updates from this session can reach the UI.
    pub async fn stop(self) {
        if let Some(recorder) = self.recorder {
            recorder.stop().await;
        }
        self.task.abort();
        self.forwarder.abort();
        let _ = self.forwarder.await;
    }

    pub fn was_rejected(&self) -> bool {
        *self.receivers.status.borrow() == ConnectionStatus::Unauthenticated
    }

    pub fn receivers(&self) -> Receivers {
        self.receivers.clone()
    }

    /// The actions that the game offers; empty while there is no connection.
    pub fn actions(&self) -> Vec<Action> {
        self.receivers
            .actions
            .borrow()
            .iter()
            .flat_map(|actions| actions.iter())
            .map(|a| Action {
                action_name: a.action_name.clone(),
                category: a.category.clone(),
                holdable: a.holdable,
            })
            .collect()
    }
}

async fn forward(
    mut status: StatusReceiver,
    mut frames: FrameReceiver,
    contract: ContractReceiver,
    life: LifeReceiver,
    source: &'static str,
    emit: impl Fn(Update),
) {
    loop {
        let update = tokio::select! {
            changed = status.changed() => {
                if changed.is_err() {
                    return;
                }
                Some(Update::Status(describe(&status.borrow_and_update())))
            }
            changed = frames.changed() => {
                if changed.is_err() {
                    return;
                }
                frames
                    .borrow_and_update()
                    .as_ref()
                    .map(|frame| {
                        let shown = DashboardFrame::new(frame, source)
                            .with_contract(frame, contract.borrow().current())
                            .with_life(&life.borrow());
                        Update::Frame(Box::new(shown))
                    })
            }
        };
        if let Some(update) = update {
            emit(update);
        }
    }
}

fn describe(status: &ConnectionStatus) -> String {
    match status {
        ConnectionStatus::Disconnected { last_error: None } => "Disconnected".into(),
        ConnectionStatus::Disconnected {
            last_error: Some(error),
        } => format!("Disconnected: {error}"),
        ConnectionStatus::Connecting => "Connecting".into(),
        ConnectionStatus::Connected => "Connected".into(),
        ConnectionStatus::Stale => "No recent data".into(),
        ConnectionStatus::Unauthenticated => "Passphrase rejected".into(),
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Action {
    pub action_name: String,
    pub category: String,
    pub holdable: bool,
}

/// Call this only for an action that the player starts; the SDK licence forbids automation.
pub async fn trigger(
    receivers: Receivers,
    action_name: &str,
    hold_ms: Option<u32>,
) -> Result<(), String> {
    let link = receivers.channel.borrow().clone().ok_or("Not connected")?;
    let listed = receivers
        .actions
        .borrow()
        .as_ref()
        .is_some_and(|actions| actions.iter().any(|a| a.action_name == action_name));
    if !listed {
        return Err(format!("The game does not offer the action {action_name}"));
    }

    let status = trigger_game_action(&link, action_name, hold_ms.map(|ms| ms.min(MAX_HOLD_MS)))
        .await
        .map_err(|e| e.to_string())?;
    let problem = match status {
        TriggerGameActionStatus::Ok => return Ok(()),
        TriggerGameActionStatus::UnknownAction => "The game does not know this action",
        TriggerGameActionStatus::MapInactive => "This action is not available right now",
        TriggerGameActionStatus::RateLimited => "Triggered too soon after the last time",
        TriggerGameActionStatus::HoldNotAllowed => "This action cannot be held",
        TriggerGameActionStatus::Filtered => "The game is blocking this action right now",
        TriggerGameActionStatus::Failed | TriggerGameActionStatus::Unspecified => {
            "The game could not run this action"
        }
    };
    Err(problem.into())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use sc_telemetry_client::Passphrase;
    use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};

    use super::*;
    use crate::mock;

    async fn start(passphrase: &str) -> (Session, UnboundedReceiver<Update>) {
        let server = mock::start().await;
        let (tx, rx) = unbounded_channel();
        let dial = Dial {
            addr: server.addr().to_string(),
            passphrase: Passphrase::parse(passphrase).unwrap(),
            after_rejection: false,
            fast_until: None,
        };
        let mut session = Session::start(dial, "MOCK", move |update| {
            let _ = tx.send(update);
        });
        session.mock = Some(server);
        (session, rx)
    }

    async fn wait_for(rx: &mut UnboundedReceiver<Update>, wanted: impl Fn(&Update) -> bool) {
        tokio::time::timeout(Duration::from_secs(10), async {
            while !wanted(&rx.recv().await.expect("the session ended")) {}
        })
        .await
        .expect("the update never arrived");
    }

    #[tokio::test]
    async fn streams_frames_and_triggers_only_listed_actions() {
        let (session, mut rx) = start(mock::PASSPHRASE).await;
        wait_for(&mut rx, |u| matches!(u, Update::Status(s) if s == "Connected")).await;
        wait_for(&mut rx, |u| matches!(u, Update::Frame(f) if f.source == "MOCK")).await;

        assert!(session.actions().iter().any(|a| a.action_name == "v_invoke_ping" && a.holdable));

        let receivers = session.receivers();
        assert_eq!(
            trigger(receivers.clone(), "v_toggle_landing_system", None).await,
            Ok(())
        );
        assert!(trigger(receivers, "v_self_destruct", None).await.is_err());
        let calls = session.mock.as_ref().unwrap().counters().trigger_calls;
        assert_eq!(calls, ["v_toggle_landing_system"]);

        session.stop().await;
        while rx.try_recv().is_ok() {}
        assert!(rx.is_closed(), "a stopped session must not emit");
    }

    #[tokio::test]
    async fn a_wrong_passphrase_is_reported() {
        let (session, mut rx) = start("wrong").await;
        wait_for(&mut rx, |u| {
            matches!(u, Update::Status(s) if s == "Passphrase rejected")
        })
        .await;
        assert!(session.was_rejected());
        session.stop().await;
    }
}
