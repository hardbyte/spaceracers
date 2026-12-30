mod lobby;
mod protocol;
mod socket;

use std::{io, path::PathBuf, sync::Arc, time::Duration};

use axum::{Json, Router, extract::State, routing::get};
use spacerace_core::TICK_RATE;
use tokio::{
    net::TcpListener,
    time::{self, Instant, MissedTickBehavior},
};
use tower_http::services::ServeDir;

use lobby::Hub;
use protocol::RoomListing;

/// Serve the browser client and authoritative race rooms on a single listener.
pub async fn serve(listener: TcpListener, web_root: impl Into<PathBuf>) -> io::Result<()> {
    let hub = Arc::new(Hub::default());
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
                hub.advance(Instant::now());
            }
        } => Ok(()),
    }
}

async fn list_rooms(State(hub): State<Arc<Hub>>) -> Json<Vec<RoomListing>> {
    Json(hub.rooms())
}
