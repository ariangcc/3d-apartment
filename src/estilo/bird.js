import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { toon, part } from './toon.js';
import { Spring, squash, ease, clamp01, bezier, lerp } from './anim.js';
import { LEDGE } from './room.js';

// An original little round bird ("Chispa") that shelters from the rain on the outside ledge.
// States: away -> flyIn -> idle (breathe, blink, look, hop, shake off rain) -> startled -> flyOut -> away.
// Every transition has anticipation and a squash/stretch spring underneath.

const COL = { body: 0x22b6e0, belly: 0xfff1d6, beak: 0xff9a1f, cheek: 0xff7aa8, eye: 0x1a1430, wing: 0x168fc4 };

export function createBird() {
  const group = new THREE.Group(); // container (also holds droplets)
  const root = new THREE.Group(); // position + facing
  const body = new THREE.Group(); // squash pivot at the feet
  root.add(body);
  body.userData.base = 1.35;
  group.add(root);

  const S = (r, w = 28, h = 20) => new THREE.SphereGeometry(r, w, h);
  const bodyMat = toon(COL.body, { spec: 0.5 });
  const torso = part(S(1), bodyMat, { outline: 0.0035 });
  torso.scale.set(0.072, 0.07, 0.066); torso.position.y = 0.078;
  const belly = part(S(1), toon(COL.belly, { rim: 0.4 }), { outline: 0 });
  belly.scale.set(0.054, 0.05, 0.032); belly.position.set(0, 0.062, 0.042);
  body.add(torso, belly);

  // head tuft
  const tuftMat = toon(COL.body);
  for (const [x, rz, len] of [[-0.008, 0.35, 0.03], [0.008, -0.3, 0.024]]) {
    const tf = part(new THREE.CapsuleGeometry(0.008, len, 4, 8), tuftMat, { outline: 0.003 });
    tf.position.set(x, 0.15, 0.005); tf.rotation.z = rz; tf.rotation.x = -0.3;
    body.add(tf);
  }
  const beak = part(new THREE.ConeGeometry(0.017, 0.032, 16), toon(COL.beak, { spec: 0.9 }), { outline: 0.003 });
  beak.rotation.x = Math.PI / 2; beak.position.set(0, 0.086, 0.074); beak.scale.set(1.2, 1, 0.8);
  body.add(beak);

  const eyeMat = toon(COL.eye, { spec: 1.2, rim: 0 });
  const shineMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const eyes = [];
  for (const s of [-1, 1]) {
    const e = new THREE.Group();
    e.position.set(s * 0.03, 0.1, 0.058);
    e.rotation.y = s * 0.35;
    const ball = new THREE.Mesh(S(0.011, 16, 12), eyeMat);
    ball.scale.set(1, 1.4, 0.6);
    const shine = new THREE.Mesh(S(0.0042, 8, 6), shineMat);
    shine.position.set(s * -0.003, 0.006, 0.006);
    e.add(ball, shine);
    body.add(e);
    eyes.push(e);
    const cheek = new THREE.Mesh(S(0.013, 14, 10), toon(COL.cheek, { rim: 0 }));
    cheek.scale.set(1, 0.6, 0.35); cheek.position.set(s * 0.047, 0.078, 0.046); cheek.rotation.y = s * 0.7;
    body.add(cheek);
  }
  const wings = [];
  for (const s of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(s * 0.064, 0.095, -0.005);
    const w = part(S(1, 18, 12), toon(COL.wing, { spec: 0.3 }), { outline: 0.003 });
    w.scale.set(0.014, 0.042, 0.048); w.position.set(s * 0.004, -0.03, 0); w.rotation.x = 0.25;
    pivot.add(w);
    body.add(pivot);
    wings.push({ pivot, s });
  }
  const tail = part(new RoundedBoxGeometry(0.045, 0.012, 0.055, 2, 0.005), toon(COL.wing), { outline: 0.003 });
  tail.position.set(0, 0.06, -0.075); tail.rotation.x = -0.6;
  body.add(tail);
  const legMat = toon(COL.beak);
  for (const s of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.026, 6), legMat);
    leg.position.set(s * 0.02, 0.013, 0.005);
    const foot = new THREE.Mesh(new THREE.SphereGeometry(0.008, 8, 6), legMat);
    foot.scale.set(1, 0.4, 1.6); foot.position.set(s * 0.02, 0.002, 0.012);
    body.add(leg, foot);
  }

  // droplets flung off when it shakes
  const dropMat = new THREE.MeshBasicMaterial({ color: 0xbfeaff });
  const drops = Array.from({ length: 10 }, () => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.006, 8, 6), dropMat);
    m.visible = false; group.add(m);
    return { m, v: new THREE.Vector3(), life: 0 };
  });

  // ---- behaviour ----
  const sq = new Spring(260, 8);
  const home = new THREE.Vector3(0.36, LEDGE.y, -0.48);
  const from = new THREE.Vector3(), ctrl = new THREE.Vector3(), to = new THREE.Vector3(), tmp = new THREE.Vector3(), prev = new THREE.Vector3();
  let state = 'away', st = 0, wait = 1.2, nextAct = 2.5, act = null, actT = 0, blinkIn = 1.5, blinkT = -1, yaw = 0, pitch = 0;
  let hopFrom = 0, hopTo = 0, look = 0, fired = false;
  root.visible = false;

  const go = (s) => { state = s; st = 0; };
  const flight = (a, b, c) => { from.copy(a); ctrl.copy(b); to.copy(c); prev.copy(a); };

  function startFlyIn() {
    root.visible = true;
    const side = Math.random() < 0.5 ? -1 : 1;
    flight(new THREE.Vector3(side * 2.8, 2.6, -3.2), new THREE.Vector3(side * 0.9, 2.1, -1.2), home);
    go('flyIn');
  }

  function flingDrops() {
    for (const d of drops) {
      d.m.visible = true; d.life = 0.55 + Math.random() * 0.25;
      d.m.position.copy(root.position).add(tmp.set((Math.random() - 0.5) * 0.06, 0.08 + Math.random() * 0.04, (Math.random() - 0.5) * 0.06));
      const a = Math.random() * Math.PI * 2;
      d.v.set(Math.cos(a) * 0.7, 0.5 + Math.random() * 0.5, Math.sin(a) * 0.7);
    }
  }

  return {
    group,
    hit: body,
    poke() {
      if (state === 'idle') { go('startle'); }
    },
    setLook(x) { look = x; },
    update(dt, t) {
      st += dt;
      let flap = 0, wingSpread = 0;
      if (state === 'away') {
        root.visible = false;
        if (st > wait) startFlyIn();
      } else if (state === 'flyIn' || state === 'flyOut') {
        const D = state === 'flyIn' ? 1.7 : 1.3;
        const k = clamp01(st / D);
        const e = state === 'flyIn' ? ease.outCubic(k) : ease.inQuad(k);
        bezier(root.position, from, ctrl, to, e);
        tmp.subVectors(root.position, prev);
        if (tmp.lengthSq() > 1e-8) yaw = Math.atan2(tmp.x, tmp.z);
        prev.copy(root.position);
        flap = 1; pitch = 0.35;
        sq.target = 0.12; // streamlined in the air
        if (state === 'flyIn' && k > 0.82) { pitch = -0.35; wingSpread = 1; sq.target = 0.22; } // flare before landing
        if (k >= 1) {
          if (state === 'flyIn') { sq.target = 0; sq.kick(-7); go('idle'); nextAct = 1.6; pitch = 0; }
          else { go('away'); wait = 6 + Math.random() * 5; }
        }
      } else if (state === 'idle') {
        // turn to face the room, a little towards the pointer
        yaw = lerp(yaw, look * 0.5, 1 - Math.exp(-dt * 6));
        pitch = lerp(pitch, 0, 1 - Math.exp(-dt * 8));
        sq.target = Math.sin(t * 3.1) * 0.025; // breathing
        nextAct -= dt;
        if (!act && nextAct <= 0) {
          act = ['hop', 'shake', 'hop', 'tilt'][Math.floor(Math.random() * 4)];
          actT = 0; fired = false;
          hopFrom = root.position.x;
          hopTo = THREE.MathUtils.clamp(hopFrom + (Math.random() < 0.5 ? -1 : 1) * (0.08 + Math.random() * 0.1), -0.6, 0.65);
        }
        if (act) {
          actT += dt;
          if (act === 'hop') {
            if (actT < 0.1) sq.target = -0.2;
            else if (actT < 0.32) {
              const k = (actT - 0.1) / 0.22;
              sq.target = 0.15; if (!fired) { fired = true; sq.kick(4); }
              root.position.x = lerp(hopFrom, hopTo, k);
              root.position.y = LEDGE.y + Math.sin(k * Math.PI) * 0.05;
              yaw = (hopTo > hopFrom ? 1 : -1) * 0.9; wingSpread = 0.4;
            } else { root.position.y = LEDGE.y; sq.target = 0; sq.kick(-5); act = null; }
          } else if (act === 'shake') {
            if (actT < 0.12) sq.target = -0.12;
            else if (actT < 0.7) {
              if (!fired) { fired = true; flingDrops(); }
              body.rotation.y = Math.sin(actT * 55) * 0.5 * (1 - (actT - 0.12) / 0.58);
              wingSpread = 0.6;
            } else { body.rotation.y = 0; act = null; }
          } else if (act === 'tilt') {
            body.rotation.z = Math.sin(clamp01(actT / 1.2) * Math.PI) * 0.35;
            if (actT > 1.2) { body.rotation.z = 0; act = null; }
          }
          if (!act) nextAct = 1.8 + Math.random() * 2.5;
        }
      } else if (state === 'startle') {
        // anticipation: crouch hard, then launch
        sq.target = -0.3; wingSpread = 0.6;
        if (st > 0.14) {
          sq.kick(9); sq.target = 0.15;
          const side = root.position.x > 0 ? -1 : 1;
          flight(root.position.clone(), new THREE.Vector3(root.position.x + side * 0.4, 2.0, -1.0), new THREE.Vector3(side * 3, 3.1, -3.4));
          act = null; body.rotation.set(0, 0, 0);
          go('flyOut');
        }
      }

      // blink (eyes squash to a line for 90 ms)
      blinkIn -= dt;
      if (blinkIn <= 0) { blinkT = 0; blinkIn = 1.8 + Math.random() * 3; }
      let lid = 1;
      if (blinkT >= 0) { blinkT += dt; lid = blinkT < 0.09 ? 0.12 : 1; if (blinkT > 0.09) blinkT = -1; }
      eyes.forEach((e) => (e.scale.y = state === 'startle' ? 1.35 : lid));

      for (const { pivot, s } of wings) {
        const a = flap ? Math.sin(t * 38) * 1.1 + 0.4 : wingSpread * 1.1 + Math.sin(t * 3) * 0.03;
        pivot.rotation.z = s * a;
      }
      root.rotation.set(0, 0, 0);
      root.rotation.y = yaw;
      root.rotateX(pitch);
      squash(body, sq.step(dt), 1.35);

      for (const d of drops) {
        if (d.life <= 0) continue;
        d.life -= dt;
        d.v.y -= 3.5 * dt;
        d.m.position.addScaledVector(d.v, dt);
        d.m.scale.setScalar(Math.max(0.01, d.life * 2));
        if (d.life <= 0) d.m.visible = false;
      }
    },
  };
}
