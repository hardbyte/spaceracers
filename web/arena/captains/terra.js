export const name = 'Vector Salvage';
export const strategy = 'Assign ships to valuable reachable signals, account for recharge and competition, and return cargo before time expires.';

export function command({ team, map, state }) {
  const base = map.bases[team];
  const ships = [state.ships[team], state.ships[team + 2], state.ships[team + 4]];
  const enemies = [state.ships[1 - team], state.ships[3 - team], state.ships[5 - team]];
  const remaining = Math.max(0, map.seconds - state.tick / 60);
  const nodes = map.nodes;
  const distance = (x, y, a, b) => Math.hypot(x - a, y - b);

  function routeLength(x, y, tx, ty) {
    const dx = tx - x, dy = ty - y;
    const length = Math.hypot(dx, dy);
    if (length < 1) return 0;
    let extra = 0;
    for (let i = 0; i < map.walls.length; i++) {
      const wall = map.walls[i];
      const current = state.walls[i];
      const ax = current.a[0], ay = current.a[1];
      const bx = current.b[0], by = current.b[1];
      const wx = bx - ax, wy = by - ay;
      const cross = dx * wy - dy * wx;
      let separation;
      if (Math.abs(cross) > 1e-6) {
        const t = ((ax - x) * wy - (ay - y) * wx) / cross;
        const u = ((ax - x) * dy - (ay - y) * dx) / cross;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
          separation = 0;
        }
      }
      if (separation === undefined) {
        const pointSegment = (px, py, sx, sy, ex, ey) => {
          const vx = ex - sx, vy = ey - sy;
          const denom = vx * vx + vy * vy;
          const t = denom ? Math.max(0, Math.min(1, ((px - sx) * vx + (py - sy) * vy) / denom)) : 0;
          return Math.hypot(px - sx - t * vx, py - sy - t * vy);
        };
        separation = Math.min(
          pointSegment(ax, ay, x, y, tx, ty),
          pointSegment(bx, by, x, y, tx, ty),
          pointSegment(x, y, ax, ay, bx, by),
          pointSegment(tx, ty, ax, ay, bx, by)
        );
      }
      const clearance = wall.radius + 220;
      if (separation < clearance) {
        extra += Math.min(1200, (clearance - separation) * 1.4 + Math.min(500, Math.hypot(wx, wy) * 0.15));
      }
    }
    return length + extra;
  }

  const returns = nodes.map(n => routeLength(n.x, n.y, base[0], base[1]));
  const enemyTimes = nodes.map(n => {
    let best = Infinity;
    for (const enemy of enemies) {
      if (enemy.cargo) continue;
      const d = distance(enemy.x, enemy.y, n.x, n.y);
      best = Math.min(best, Math.max(0, d - 150) / 780 + 0.7);
    }
    return best;
  });

  const choices = ships.map(ship => {
    if (ship.cargo) return [{ target: -1, score: 0 }];
    const options = [{ target: -1, score: 0 }];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const dx = n.x - ship.x, dy = n.y - ship.y;
      const direct = Math.hypot(dx, dy);
      const route = routeLength(ship.x, ship.y, n.x, n.y);
      const toward = direct > 1 ? (ship.vx * dx + ship.vy * dy) / direct : 0;
      const approach = Math.max(0, route - 150) / 760 + Math.max(0, 400 - toward) / 900;
      const ready = state.cooldowns[i] / 60;
      const pickup = Math.max(approach, ready);
      const home = Math.max(0, returns[i] - 360) / 760 + 0.8;
      const total = pickup + home;
      if (total > remaining + 0.5) continue;

      let availability = 1;
      if (enemyTimes[i] + 0.5 < pickup && enemyTimes[i] >= ready - 0.5) {
        availability = 0.35;
      } else if (enemyTimes[i] < pickup + 1 && enemyTimes[i] >= ready - 0.5) {
        availability = 0.7;
      }
      const deadline = Math.min(1, Math.max(0.05, (remaining - total + 1) / 3));
      const score = n.value * availability * deadline / (total + 2);
      options.push({ target: i, score, pickup });
    }
    return options;
  });

  let bestScore = -Infinity;
  let best = [-1, -1, -1];
  for (const a of choices[0]) {
    for (const b of choices[1]) {
      for (const c of choices[2]) {
        const selected = [a, b, c];
        let score = a.score + b.score + c.score;
        for (let i = 0; i < 3; i++) {
          for (let j = i + 1; j < 3; j++) {
            if (selected[i].target >= 0 && selected[i].target === selected[j].target) {
              score -= Math.min(selected[i].score, selected[j].score) * 0.95;
            }
          }
        }
        if (score > bestScore) {
          bestScore = score;
          best = selected.map(option => option.target);
        }
      }
    }
  }

  return ships.map((ship, i) => {
    const target = best[i];
    const destination = target < 0 ? base : [nodes[target].x, nodes[target].y];
    const d = distance(ship.x, ship.y, destination[0], destination[1]);
    return { target, boost: ship.energy > 0.22 && d > 900 };
  });
}