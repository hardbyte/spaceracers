use std::{sync::Arc, time::Duration};

use axum::{
    extract::{
        State, WebSocketUpgrade,
        ws::{Message, Utf8Bytes, WebSocket},
    },
    http::StatusCode,
    response::{IntoResponse, Response},
};
use futures_util::SinkExt;
use spacerace_rooms::{MESSAGE_LIMIT, OUTBOUND_CAPACITY, Peer as RoomPeer, error_message};
use tokio::{
    sync::{mpsc, watch},
    time::{self, Instant},
};

use crate::Hub;

const MESSAGES_PER_SECOND: usize = 120;
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
const IDLE_TIMEOUT: Duration = Duration::from_secs(45);
const WRITE_TIMEOUT: Duration = Duration::from_secs(4);

#[derive(Clone)]
pub(crate) struct Peer {
    outbound: mpsc::Sender<Utf8Bytes>,
    shutdown: watch::Sender<bool>,
}

impl Peer {
    pub fn channel() -> (Self, mpsc::Receiver<Utf8Bytes>, watch::Receiver<bool>) {
        let (outbound, messages) = mpsc::channel(OUTBOUND_CAPACITY);
        let (shutdown, cancelled) = watch::channel(false);
        (Self { outbound, shutdown }, messages, cancelled)
    }
}

impl RoomPeer for Peer {
    type Message = Utf8Bytes;

    fn send(&self, message: Utf8Bytes) {
        if self.outbound.try_send(message).is_err() {
            self.shutdown.send_replace(true);
        }
    }

    fn snapshot(&self, message: Utf8Bytes) {
        // Slow connections can miss snapshots while retaining room and results events.
        if self.outbound.capacity() >= OUTBOUND_CAPACITY - 1 {
            let _ = self.outbound.try_send(message);
        }
    }
}

pub(crate) async fn upgrade(State(hub): State<Arc<Hub>>, upgrade: WebSocketUpgrade) -> Response {
    let Ok(slot) = hub.slots.clone().try_acquire_owned() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "Server has reached its connection limit",
        )
            .into_response();
    };
    upgrade
        .max_frame_size(MESSAGE_LIMIT)
        .max_message_size(MESSAGE_LIMIT)
        .write_buffer_size(0)
        .max_write_buffer_size(MESSAGE_LIMIT * 2)
        .on_upgrade(move |socket| async move {
            let _slot = slot;
            run(hub, socket).await;
        })
}

async fn run(hub: Arc<Hub>, mut socket: WebSocket) {
    let (peer, mut messages, mut cancelled) = Peer::channel();
    let id = hub.rooms.lock().unwrap().connect(peer);
    if id == 0 {
        return;
    }
    let mut heartbeat = time::interval_at(Instant::now() + HEARTBEAT_INTERVAL, HEARTBEAT_INTERVAL);
    let mut last_received = Instant::now();
    let mut rate_window = last_received;
    let mut received_in_window = 0;

    loop {
        tokio::select! {
            _ = cancelled.changed() => break,
            _ = heartbeat.tick() => {
                if last_received.elapsed() >= IDLE_TIMEOUT
                    || !send(&mut socket, Message::Ping(Default::default())).await
                {
                    break;
                }
            }
            message = messages.recv() => {
                let Some(message) = message else { break };
                if !send(&mut socket, Message::Text(message)).await {
                    break;
                }
            }
            incoming = socket.recv() => {
                let Some(Ok(message)) = incoming else { break };
                last_received = Instant::now();
                if last_received.duration_since(rate_window) >= Duration::from_secs(1) {
                    rate_window = last_received;
                    received_in_window = 0;
                }
                received_in_window += 1;
                if received_in_window > MESSAGES_PER_SECOND {
                    send(&mut socket, Message::Text(error_message("Too many WebSocket messages"))).await;
                    break;
                }
                match message {
                    Message::Text(data) => hub.rooms.lock().unwrap()
                        .message(id, &data, hub.origin.elapsed(), rand::random),
                    Message::Binary(_) => hub.rooms.lock().unwrap()
                        .error(id, "Send commands as JSON text"),
                    Message::Close(_) => {
                        // Tungstenite queued the peer's close reply while reading.
                        // Deliver it before dropping TCP so browsers see a clean exit.
                        let _ = time::timeout(WRITE_TIMEOUT, socket.flush()).await;
                        break;
                    }
                    Message::Ping(_) | Message::Pong(_) => (),
                }
            }
        }
    }
    hub.rooms.lock().unwrap().disconnect(id);
}

async fn send(socket: &mut WebSocket, message: Message) -> bool {
    matches!(
        time::timeout(WRITE_TIMEOUT, socket.send(message)).await,
        Ok(Ok(()))
    )
}
