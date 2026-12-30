use std::{cell::RefCell, collections::BTreeMap, rc::Rc, time::Duration};

use spacerace_rooms::{OUTBOUND_CAPACITY, Peer, Rooms, error_message};
use wasm_bindgen::prelude::*;

#[derive(Clone, Default)]
struct Mailbox(Rc<RefCell<Outbox>>);

#[derive(Default)]
struct Outbox {
    messages: Vec<Rc<str>>,
    overflowed: bool,
}

impl Peer for Mailbox {
    type Message = Rc<str>;

    fn send(&self, message: Self::Message) {
        let mut outbox = self.0.borrow_mut();
        if outbox.messages.len() == OUTBOUND_CAPACITY {
            outbox.overflowed = true;
        } else {
            outbox.messages.push(message);
        }
    }

    fn snapshot(&self, message: Self::Message) {
        let mut outbox = self.0.borrow_mut();
        if outbox.messages.is_empty() {
            outbox.messages.push(message);
        }
    }
}

/// Run the authoritative room protocol over a caller-provided transport.
#[wasm_bindgen]
#[derive(Default)]
pub struct Relay {
    rooms: Rooms<Mailbox>,
    mailboxes: BTreeMap<u32, Mailbox>,
}

#[wasm_bindgen]
impl Relay {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns zero when a new connection cannot be admitted.
    pub fn connect(&mut self) -> u32 {
        let mailbox = Mailbox::default();
        let id = self.rooms.connect(mailbox.clone());
        if id != 0 {
            self.mailboxes.insert(id, mailbox);
        }
        id
    }

    pub fn message(&mut self, id: u32, text: &str, now_ms: f64, entropy: u32) {
        if let Some(now) = elapsed(now_ms) {
            self.rooms.message(id, text, now, || entropy);
        }
    }

    pub fn disconnect(&mut self, id: u32) {
        self.mailboxes.remove(&id);
        self.rooms.disconnect(id);
    }

    pub fn advance(&mut self, now_ms: f64) {
        if let Some(now) = elapsed(now_ms) {
            self.rooms.advance(now);
        }
    }

    pub fn rooms(&self) -> String {
        serde_json::to_string(&self.rooms.rooms()).expect("room listings are serializable")
    }

    /// Return [connection ID, protocol message] pairs. Drain after each transport batch.
    pub fn drain(&mut self) -> String {
        let mut packets = Vec::new();
        // A disconnect can fill a different peer's queue with a lobby update.
        while let Some(id) = self
            .mailboxes
            .iter()
            .find_map(|(&id, mailbox)| mailbox.0.borrow().overflowed.then_some(id))
        {
            self.disconnect(id);
            packets.push((id, error_message("Connection exceeded outbound capacity")));
        }
        for (&id, mailbox) in &self.mailboxes {
            packets.extend(
                mailbox
                    .0
                    .borrow_mut()
                    .messages
                    .drain(..)
                    .map(|message| (id, message)),
            );
        }
        serde_json::to_string(&packets).expect("room packets are serializable")
    }

    #[wasm_bindgen(getter)]
    pub fn active(&self) -> bool {
        self.rooms.active()
    }
}

fn elapsed(now_ms: f64) -> Option<Duration> {
    Duration::try_from_secs_f64(now_ms / 1000.0).ok()
}

#[cfg(test)]
mod tests {
    use serde::Serialize;
    use serde_json::{Value, json};
    use spacerace_core::{Arena, ArenaControl, Input, Race};
    use spacerace_rooms::{MAX_CONNECTIONS, MESSAGE_LIMIT};

    use super::*;

    fn player(name: &str) -> Value {
        json!({"name":name,"skin":{"hull":0,"color":"#221133","accent":"#aaccee","pattern":0}})
    }

    fn track() -> Value {
        json!({
            "name":"Relay Circuit", "theme":1, "width":160, "laps":1,
            "points":[[1000,400],[1540,520],[1620,1070],[1100,1350],[510,1140],[470,650]],
            "boosts":[]
        })
    }

    fn send(relay: &mut Relay, id: u32, message: Value, now: f64) {
        relay.message(id, &message.to_string(), now, 0);
    }

    fn packets(relay: &mut Relay) -> Vec<(u32, Value)> {
        serde_json::from_str::<Vec<(u32, String)>>(&relay.drain())
            .unwrap()
            .into_iter()
            .map(|(id, text)| (id, serde_json::from_str(&text).unwrap()))
            .collect()
    }

    fn wire_value(value: &impl Serialize) -> Value {
        serde_json::from_str(&serde_json::to_string(value).unwrap()).unwrap()
    }

    #[test]
    fn circuit_relay_matches_engine_and_preserves_slots_until_rematch() {
        let mut relay = Relay::new();
        let host = relay.connect();
        let guest = relay.connect();
        let course = track();
        send(
            &mut relay,
            host,
            json!({"type":"create","player":player("Host"),"track":course,"public":true,"bots":0}),
            1000.5,
        );
        let code = packets(&mut relay)[0].1["code"].clone();
        assert_eq!(
            serde_json::from_str::<Value>(&relay.rooms()).unwrap(),
            json!([{"code":code,"trackName":"Relay Circuit","players":1,"capacity":8,"bots":0}]),
        );
        send(
            &mut relay,
            guest,
            json!({"type":"join","player":player("Guest"),"code":code}),
            1000.5,
        );
        packets(&mut relay);
        send(&mut relay, guest, json!({"type":"start"}), 1000.5);
        assert_eq!(
            packets(&mut relay)[0].1["message"],
            "Only the host can start the race"
        );
        send(&mut relay, host, json!({"type":"start"}), 1000.5);
        assert!(relay.active());
        assert_eq!(relay.rooms(), "[]");
        let grid = packets(&mut relay);
        assert_eq!(grid[1], (host, json!({"type":"countdown","ms":3000})));
        assert_eq!(grid[2].1, grid[5].1);
        let mut race = Race::new(serde_json::from_value(course).unwrap(), 2, 0).unwrap();
        assert_eq!(grid[2].1["ships"], wire_value(&race.ships));

        relay.advance(f64::NAN);
        relay.advance(3999.9);
        let countdown = packets(&mut relay);
        assert_eq!(countdown[0].1["ms"], 1000);
        relay.advance(4000.5);
        let start = packets(&mut relay);
        assert_eq!(start[0].1["phase"], "racing");
        assert_eq!(start[1].1["ms"], 0);
        let input = Input {
            turn: 0.5,
            throttle: 1.0,
            boost: true,
            reset: false,
        };
        send(
            &mut relay,
            host,
            json!({"type":"input","turn":input.turn,"throttle":input.throttle,"boost":input.boost,"reset":input.reset}),
            4000.5,
        );
        for now in [4017.0, 4034.0, 4051.0] {
            relay.advance(now);
            race.step(&[input, Input::default()]);
        }
        let state = packets(&mut relay);
        assert_eq!(state[0].1, state[1].1);
        assert_eq!(state[0].1["ships"], wire_value(&race.ships));

        for now in [4751.0, 4768.0, 4785.0] {
            relay.advance(now);
            race.step(&[Input::default(); 2]);
        }
        assert_eq!(packets(&mut relay)[0].1["ships"], wire_value(&race.ships));
        relay.disconnect(host);
        let transferred = &packets(&mut relay)[0].1;
        assert_eq!(transferred["host"], guest);
        assert_eq!(transferred["players"][0]["connected"], false);
        race.retire(0);
        for now in [4802.0, 4819.0, 4836.0] {
            relay.advance(now);
            race.step(&[Input::default(); 2]);
        }
        assert_eq!(packets(&mut relay)[0].1["ships"], wire_value(&race.ships));

        relay.advance(304001.0);
        let results = packets(&mut relay);
        assert_eq!(results[0].1["done"], true);
        assert_eq!(results[1].1["phase"], "results");
        assert!(!relay.active());
        send(&mut relay, guest, json!({"type":"rematch"}), 304001.0);
        let lobby = &packets(&mut relay)[0].1;
        assert_eq!(lobby["phase"], "lobby");
        assert_eq!(lobby["players"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn arena_relay_matches_engine_when_a_human_slot_becomes_a_bot() {
        let mut relay = Relay::new();
        let host = relay.connect();
        let guest = relay.connect();
        let map = json!({
            "name":"Relay Arena", "theme":0, "width":10000, "height":6000, "seconds":60,
            "bases":[[800,3000],[9200,3000]],
            "nodes":[{"x":3000,"y":2000,"value":2},{"x":7000,"y":4000,"value":2},{"x":5000,"y":3000,"value":5}],
            "walls":[]
        });
        send(
            &mut relay,
            host,
            json!({"type":"createArena","public":true,"player":player("Host"),"arena":map}),
            0.0,
        );
        let code = packets(&mut relay)[0].1["code"].clone();
        send(
            &mut relay,
            guest,
            json!({"type":"join","player":player("Guest"),"code":code}),
            0.0,
        );
        send(&mut relay, host, json!({"type":"start"}), 0.0);
        relay.advance(3000.0);
        packets(&mut relay);
        relay.disconnect(host);
        let transferred = packets(&mut relay);
        assert_eq!(transferred[0].1["host"], guest);
        assert_eq!(transferred[0].1["players"][0]["connected"], false);
        send(
            &mut relay,
            guest,
            json!({"type":"input","turn":0,"throttle":0,"boost":true,"reset":false,"target":2}),
            3000.0,
        );
        let mut arena = Arena::new(serde_json::from_value(map).unwrap()).unwrap();
        let mut controls = [ArenaControl::Bot; 6];
        controls[1] = ArenaControl::Target {
            target: 2,
            boost: true,
        };
        for now in [3017.0, 3034.0, 3051.0] {
            relay.advance(now);
            arena.step(&controls);
        }
        let state = packets(&mut relay);
        assert_eq!(state[0].1["state"], wire_value(&arena.state));
    }

    #[test]
    fn relay_bounds_connections_commands_and_outbound_queue() {
        let mut relay = Relay::new();
        let ids: Vec<_> = (0..MAX_CONNECTIONS).map(|_| relay.connect()).collect();
        assert!(ids.iter().all(|id| *id != 0));
        assert_eq!(relay.connect(), 0);
        let first = ids[0];
        relay.message(first, &"x".repeat(MESSAGE_LIMIT + 1), 0.0, 0);
        assert_eq!(packets(&mut relay)[0].1["type"], "error");
        for _ in 0..=OUTBOUND_CAPACITY {
            send(&mut relay, first, json!({"type":"ping","time":0}), 0.0);
        }
        let overflow = packets(&mut relay);
        assert_eq!(overflow.len(), 1);
        assert_eq!(overflow[0].0, first);
        assert_eq!(overflow[0].1["type"], "error");
        let replacement = relay.connect();
        assert!(replacement > *ids.last().unwrap());
        send(&mut relay, first, json!({"type":"ping","time":0}), 0.0);
        relay.disconnect(first);
        send(
            &mut relay,
            replacement,
            json!({"type":"ping","time":12.5}),
            0.0,
        );
        assert_eq!(
            packets(&mut relay),
            vec![(replacement, json!({"type":"pong","time":12.5}))]
        );
    }
}
