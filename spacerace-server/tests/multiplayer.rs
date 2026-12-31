use std::{net::SocketAddr, path::PathBuf, time::Duration};

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
    time::timeout,
};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message};

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct Server {
    address: SocketAddr,
    task: JoinHandle<()>,
}

impl Server {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let docs = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../docs");
        let task = tokio::spawn(async move {
            spacerace_server::serve(listener, docs).await.unwrap();
        });
        Self { address, task }
    }

    async fn connect(&self) -> Socket {
        connect_async(format!("ws://{}/ws", self.address))
            .await
            .unwrap()
            .0
    }

    async fn get(&self, path: &str) -> String {
        let mut stream = TcpStream::connect(self.address).await.unwrap();
        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
            self.address
        );
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut response = String::new();
        timeout(Duration::from_secs(5), stream.read_to_string(&mut response))
            .await
            .unwrap()
            .unwrap();
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
        response.split_once("\r\n\r\n").unwrap().1.to_owned()
    }

    async fn rooms(&self) -> Value {
        serde_json::from_str(&self.get("/rooms").await).unwrap()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn profile(name: &str) -> Value {
    json!({"name":name,"skin":{"hull":1,"pattern":2,"color":"#A21CAB","accent":"#EEFF80"}})
}

fn create(public: bool, bots: u8) -> Value {
    json!({
        "type":"create", "public":public, "bots":bots,
        "player":profile("Host"),
        "track": {
            "name":"Test Orbit", "theme":2, "width":180, "laps":1,
            "points":[[1000,400],[1540,520],[1620,1070],[1100,1350],[510,1140],[470,650]],
            "boosts":[]
        }
    })
}

async fn send(socket: &mut Socket, command: Value) {
    socket
        .send(Message::text(command.to_string()))
        .await
        .unwrap();
}

async fn wait_for(socket: &mut Socket, predicate: impl Fn(&Value) -> bool) -> Value {
    timeout(Duration::from_secs(5), async {
        loop {
            let message = socket
                .next()
                .await
                .expect("server closed its socket")
                .unwrap();
            if let Message::Text(data) = message {
                let event: Value = serde_json::from_str(&data).unwrap();
                if predicate(&event) {
                    return event;
                }
            }
        }
    })
    .await
    .expect("timed out waiting for server event")
}

async fn recv(socket: &mut Socket, kind: &str) -> Value {
    wait_for(socket, |event| event["type"] == kind).await
}

#[tokio::test]
async fn leaving_receives_a_clean_websocket_close() {
    use tokio_tungstenite::tungstenite::protocol::{CloseFrame, frame::coding::CloseCode};

    let server = Server::start().await;
    let mut pilot = server.connect().await;
    send(&mut pilot, create(true, 0)).await;
    recv(&mut pilot, "lobby").await;
    let frame = CloseFrame {
        code: CloseCode::Normal,
        reason: "Leaving the lobby".into(),
    };
    pilot.close(Some(frame.clone())).await.unwrap();
    let reply = timeout(Duration::from_secs(5), pilot.next())
        .await
        .expect("no close response")
        .expect("server dropped the socket")
        .expect("server disconnected without a close handshake");
    assert_eq!(reply, Message::Close(Some(frame)));
    assert_eq!(server.rooms().await, json!([]));
}

#[tokio::test]
async fn private_lobby_transfers_host_and_releases_room() {
    let server = Server::start().await;
    assert!(
        server
            .get("/protocol.md")
            .await
            .starts_with("# SpaceRacers multiplayer protocol")
    );
    let (mut host, mut guest) = (server.connect().await, server.connect().await);
    send(&mut host, create(false, 0)).await;
    let lobby = recv(&mut host, "lobby").await;
    let code = lobby["code"].as_str().unwrap();
    assert_eq!(server.rooms().await, json!([]));
    assert_eq!(lobby["you"], lobby["host"]);
    assert_eq!(lobby["players"][0]["skin"], profile("Host")["skin"]);

    send(
        &mut guest,
        json!({"type":"join","code":code.to_ascii_lowercase(),"player":profile("Guest")}),
    )
    .await;
    let guest_lobby = recv(&mut guest, "lobby").await;
    assert_eq!(guest_lobby["players"].as_array().unwrap().len(), 2);
    assert_eq!(guest_lobby["host"], lobby["you"]);
    send(&mut guest, json!({"type":"start"})).await;
    assert_eq!(
        recv(&mut guest, "error").await["message"],
        "Only the host can start the race"
    );

    host.close(None).await.unwrap();
    let transferred = wait_for(&mut guest, |event| {
        event["type"] == "lobby" && event["host"] == event["you"]
    })
    .await;
    assert_eq!(transferred["players"].as_array().unwrap().len(), 1);
    send(&mut guest, json!({"type":"leave"})).await;
    recv(&mut guest, "left").await;
    send(
        &mut guest,
        json!({"type":"join","code":code,"player":profile("Guest")}),
    )
    .await;
    assert_eq!(recv(&mut guest, "error").await["message"], "Room not found");
    send(&mut guest, json!({"type":"ping","time":12.5})).await;
    assert_eq!(recv(&mut guest, "pong").await["time"], 12.5);
}

#[tokio::test]
async fn public_capacity_and_input_are_authoritative() {
    let server = Server::start().await;
    let (mut host, mut guest, mut outsider) = (
        server.connect().await,
        server.connect().await,
        server.connect().await,
    );
    send(&mut host, create(true, 6)).await;
    let lobby = recv(&mut host, "lobby").await;
    let code = lobby["code"].as_str().unwrap();
    assert_eq!(
        server.rooms().await,
        json!([{"code":code,"trackName":"Test Orbit","players":1,"capacity":2,"bots":6}])
    );

    let join = json!({"type":"join","code":code,"player":profile("Guest")});
    send(&mut guest, join.clone()).await;
    recv(&mut guest, "lobby").await;
    send(&mut outsider, join.clone()).await;
    assert_eq!(
        recv(&mut outsider, "error").await["message"],
        "This room is full"
    );
    assert_eq!(server.rooms().await, json!([]));

    send(&mut host, json!({"type":"start"})).await;
    assert_eq!(recv(&mut guest, "countdown").await["ms"], 3000);
    assert_eq!(recv(&mut host, "countdown").await["ms"], 3000);
    let grid = recv(&mut guest, "state").await;
    assert_eq!(grid["tick"], 0);
    assert_eq!(grid["ships"].as_array().unwrap().len(), 8);
    assert_eq!(grid, recv(&mut host, "state").await);
    send(&mut outsider, join).await;
    assert_eq!(
        recv(&mut outsider, "error").await["message"],
        "This room already has a race in progress"
    );
    wait_for(&mut host, |event| {
        event["type"] == "countdown" && event["ms"] == 0
    })
    .await;
    send(
        &mut host,
        json!({"type":"input","turn":0,"throttle":1,"boost":true,"reset":false}),
    )
    .await;
    let accelerating = wait_for(&mut guest, |event| {
        event["type"] == "state" && event["ships"][0]["boosting"] == true
    })
    .await;
    assert_eq!(accelerating["ships"][1]["boosting"], false);
    assert!(accelerating["remainingMs"].as_u64().unwrap() < 300_000);
    let tick = accelerating["tick"].as_u64().unwrap();
    let coasting = wait_for(&mut guest, |event| {
        event["type"] == "state"
            && event["tick"].as_u64().unwrap() > tick
            && event["ships"][0]["boosting"] == false
    })
    .await;
    assert!(coasting["tick"].as_u64().unwrap() - tick >= 20);

    host.close(None).await.unwrap();
    let transferred = wait_for(&mut guest, |event| {
        event["type"] == "lobby" && event["host"] == event["you"]
    })
    .await;
    assert_eq!(transferred["phase"], "racing");
    assert_eq!(transferred["players"].as_array().unwrap().len(), 2);
    assert_eq!(transferred["players"][0]["connected"], false);
    assert_eq!(transferred["players"][1]["connected"], true);
    let after_disconnect = recv(&mut guest, "state").await;
    assert_eq!(after_disconnect["ships"].as_array().unwrap().len(), 8);
    assert_eq!(after_disconnect["ships"][0]["retired"], true);
    assert_eq!(after_disconnect["ships"][1]["retired"], false);
}

#[tokio::test]
async fn rejects_bad_room_data_invalid_input_and_oversized_messages() {
    let server = Server::start().await;
    let mut socket = server.connect().await;
    let mut request = create(true, 0);
    request["track"]["width"] = json!(1);
    send(&mut socket, request).await;
    assert!(
        recv(&mut socket, "error").await["message"]
            .as_str()
            .unwrap()
            .contains("width")
    );
    let mut request = create(true, 0);
    request["player"]["skin"]["color"] = json!("url(example.com)");
    send(&mut socket, request).await;
    assert!(
        recv(&mut socket, "error").await["message"]
            .as_str()
            .unwrap()
            .contains("colors")
    );
    send(&mut socket, create(true, 8)).await;
    recv(&mut socket, "error").await;
    assert_eq!(server.rooms().await, json!([]));
    send(&mut socket, create(true, 0)).await;
    recv(&mut socket, "lobby").await;
    send(
        &mut socket,
        json!({"type":"input","turn":0,"throttle":0,"boost":false,"reset":false,"target":-1}),
    )
    .await;
    assert_eq!(
        recv(&mut socket, "error").await["message"],
        "Target controls are only available in salvage arenas"
    );
    send(
        &mut socket,
        json!({"type":"input","turn":10,"throttle":1,"boost":false,"reset":false}),
    )
    .await;
    assert!(
        recv(&mut socket, "error").await["message"]
            .as_str()
            .unwrap()
            .contains("between -1 and 1")
    );
    socket
        .send(Message::text("a".repeat(33 * 1024)))
        .await
        .unwrap();
    let next = timeout(Duration::from_secs(5), socket.next())
        .await
        .unwrap();
    assert!(matches!(
        next,
        None | Some(Err(_)) | Some(Ok(Message::Close(_)))
    ));
    assert_eq!(server.rooms().await, json!([]));
}

#[tokio::test]
async fn arena_uses_six_stable_slots_and_hands_departed_pilot_to_ai() {
    let server = Server::start().await;
    let (mut host, mut guest) = (server.connect().await, server.connect().await);
    let arena = json!({
        "name":"Test Salvage", "theme":0, "width":10000, "height":6000, "seconds":60,
        "bases":[[800,3000],[9200,3000]],
        "nodes":[{"x":3500,"y":1800,"value":2},{"x":6500,"y":4200,"value":2},{"x":5000,"y":3000,"value":5}],
        "walls":[{"a":[2400,1800],"b":[2400,3200],"radius":100,"travel":[0,1000],"period":12,"phase":0}]
    });
    let mut bad_arena = arena.clone();
    bad_arena["seconds"] = json!(59);
    send(
        &mut host,
        json!({"type":"createArena","player":profile("Host"),"public":true,"arena":bad_arena}),
    )
    .await;
    recv(&mut host, "error").await;
    assert_eq!(server.rooms().await, json!([]));
    send(
        &mut host,
        json!({"type":"createArena","player":profile("Host"),"public":true,"arena":arena}),
    )
    .await;
    let lobby = recv(&mut host, "lobby").await;
    let code = lobby["code"].as_str().unwrap();
    assert!(lobby.get("track").is_none());
    assert_eq!(lobby["arena"]["name"], "Test Salvage");
    assert_eq!(lobby["bots"], 5);
    assert_eq!(
        server.rooms().await,
        json!([{"code":code,"trackName":"Test Salvage","players":1,"capacity":6,"bots":5,"arena":true}])
    );

    send(
        &mut guest,
        json!({"type":"join","code":code,"player":profile("Guest")}),
    )
    .await;
    let joined = recv(&mut guest, "lobby").await;
    assert_eq!(joined["bots"], 4);
    send(
        &mut guest,
        json!({"type":"input","turn":0,"throttle":0,"boost":false,"reset":false,"target":3}),
    )
    .await;
    assert!(
        recv(&mut guest, "error").await["message"]
            .as_str()
            .unwrap()
            .contains("existing signal")
    );
    send(&mut host, json!({"type":"start"})).await;
    assert_eq!(recv(&mut guest, "countdown").await["ms"], 3000);
    let grid = recv(&mut guest, "arenaState").await;
    assert_eq!(grid, recv(&mut host, "arenaState").await);
    assert_eq!(grid["state"]["tick"], 0);
    assert_eq!(grid["state"]["scores"], json!([0, 0]));
    assert_eq!(grid["state"]["ships"].as_array().unwrap().len(), 6);
    assert!(grid["state"]["ships"][0]["x"].as_f64().unwrap() < 5_000.0);
    assert!(grid["state"]["ships"][1]["x"].as_f64().unwrap() > 5_000.0);
    assert_eq!(server.rooms().await, json!([]));

    wait_for(&mut host, |event| {
        event["type"] == "countdown" && event["ms"] == 0
    })
    .await;
    send(
        &mut guest,
        json!({"type":"input","turn":0,"throttle":0,"boost":true,"reset":false,"target":2}),
    )
    .await;
    let guided = wait_for(&mut guest, |event| {
        event["type"] == "arenaState" && event["state"]["ships"][1]["target"] == 2
    })
    .await;
    assert_eq!(guided["state"]["ships"][0]["target"], -2);
    assert_ne!(guided["state"]["ships"][2]["target"], -2);
    assert_ne!(guided["state"]["walls"], grid["state"]["walls"]);
    let tick = guided["state"]["tick"].as_u64().unwrap();
    wait_for(&mut guest, |event| {
        event["type"] == "arenaState"
            && event["state"]["tick"].as_u64().unwrap() > tick
            && event["state"]["ships"][1]["target"] == -2
    })
    .await;

    host.close(None).await.unwrap();
    let transferred = wait_for(&mut guest, |event| {
        event["type"] == "lobby" && event["host"] == event["you"]
    })
    .await;
    assert_eq!(transferred["players"][0]["connected"], false);
    assert_eq!(transferred["players"][1]["connected"], true);
    let takeover = wait_for(&mut guest, |event| {
        event["type"] == "arenaState"
            && event["state"]["ships"][0]["target"].as_i64().unwrap() >= -1
    })
    .await;
    assert_eq!(takeover["state"]["ships"][1]["target"], -2);
}
