mod socket;

use std::{
    io,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{Json, Router, extract::State, routing::get};
use spacerace_core::TICK_RATE;
use spacerace_rooms::{MAX_CONNECTIONS, RoomListing, Rooms};
use tokio::{
    net::TcpListener,
    sync::Semaphore,
    time::{self, Instant, MissedTickBehavior},
};
use tower_http::services::ServeDir;

struct Hub {
    rooms: Mutex<Rooms<socket::Peer>>,
    origin: Instant,
    slots: Arc<Semaphore>,
}

/// Serve the browser client and authoritative race rooms on a single listener.
pub async fn serve(listener: TcpListener, web_root: impl Into<PathBuf>) -> io::Result<()> {
    let hub = Arc::new(Hub {
        rooms: Mutex::default(),
        origin: Instant::now(),
        slots: Arc::new(Semaphore::new(MAX_CONNECTIONS)),
    });
    let app = Router::new()
        .route("/rooms", get(list_rooms))
        .route("/ws", get(socket::upgrade))
        .fallback_service(ServeDir::new(web_root.into()))
        .with_state(hub.clone());

    let tick_period = Duration::from_secs(1) / TICK_RATE;
    let mut clock = time::interval(tick_period);
    clock.set_missed_tick_behavior(MissedTickBehavior::Skip);
    tokio::select! {
        result = async { axum::serve(listener, app).await } => result,
        () = async {
            loop {
                clock.tick().await;
                hub.rooms.lock().unwrap().advance(hub.origin.elapsed());
            }
        } => Ok(()),
    }
}

async fn list_rooms(State(hub): State<Arc<Hub>>) -> Json<Vec<RoomListing>> {
    Json(hub.rooms.lock().unwrap().rooms())
}
