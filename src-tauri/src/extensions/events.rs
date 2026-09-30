//! Best-effort events. The producer never awaits extension execution or persistence.
use super::{
    adapters::Adapter,
    api::Request,
    manifest::{Capability, Permission},
    service::ExtensionService,
};
use crate::persistence::achievements::AchievementStore;
use std::sync::Arc;
use tokio::sync::{mpsc, watch, Mutex};

pub enum Event {
    ApplicationStarted,
    SessionCompleted(String),
}
#[derive(Clone)]
pub struct ExtensionEvents {
    sender: mpsc::Sender<Event>,
    stop: watch::Sender<bool>,
    task: Arc<Mutex<Option<tokio::task::JoinHandle<()>>>>,
}
impl ExtensionEvents {
    pub fn start(
        service: ExtensionService,
        store: AchievementStore,
        adapters: Vec<Adapter>,
    ) -> Self {
        let (sender, mut receiver) = mpsc::channel(32);
        let (stop, mut stopped) = watch::channel(false);
        let task = tokio::spawn(async move {
            loop {
                let event = tokio::select! {
                    _ = stopped.changed() => break,
                    event = receiver.recv() => match event { Some(event) => event, None => break },
                };
                let (name, identity) = match event {
                    Event::ApplicationStarted => ("application_started", None),
                    Event::SessionCompleted(game_id) => match store.game_identity(&game_id).await {
                        Ok(game) => ("session_completed", Some(game)),
                        Err(_) => continue,
                    },
                };
                for adapter in &adapters {
                    if *stopped.borrow() {
                        return;
                    }
                    if !adapter.manifest.capabilities.contains(&Capability::Events) {
                        continue;
                    }
                    let selected = match &identity {
                        Some(game) => {
                            if !adapter
                                .manifest
                                .permissions
                                .contains(&Permission::SelectedGame)
                            {
                                continue;
                            }
                            match adapter.selected(game) {
                                Some(selected) => Some(selected),
                                None => continue,
                            }
                        }
                        None => None,
                    };
                    if service.availability(&adapter.manifest.id).await.is_err() {
                        continue;
                    }
                    // Execution has its own three-second deadline; stop also cancels it.
                    let call = service.execute(
                        &adapter.manifest.id,
                        &adapter.hash,
                        Request::Event {
                            name: name.into(),
                            game: selected,
                        },
                    );
                    tokio::pin!(call);
                    tokio::select! {
                        _ = &mut call => {},
                        _ = stopped.changed() => { service.cancel(&adapter.manifest.id).await; return; }
                    }
                }
            }
        });
        Self {
            sender,
            stop,
            task: Arc::new(Mutex::new(Some(task))),
        }
    }
    /// False means full/closed. No guest-controlled values are logged.
    pub fn publish(&self, event: Event) -> bool {
        self.sender.try_send(event).is_ok()
    }
    pub async fn shutdown(&self) {
        let _ = self.stop.send(true);
        if let Some(task) = self.task.lock().await.take() {
            let _ = task.await;
        }
    }
}
