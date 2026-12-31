/* chipme's 3D table. app.js describes a scene ("Ann has these chips at seat 2"); this file moves
   the real chips there. Chips are kept from one scene to the next, so the stack you chose while
   setting up is the one that gets dealt. If WebGL is missing, the app works without it. */
import * as T from "./vendor/three.min.js";

const host = document.getElementById("stage"), canvas = document.getElementById("gl"), hud = document.getElementById("hud");
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const H = 0.17;                    // chip thickness, radius is 1
const MAX_LAYERS = 34;
let sharp = 2;                     // most pixels drawn per screen pixel

let renderer;
try { renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" }); } catch (_) {}
if (renderer) start(); else document.documentElement.classList.add("no-gl");

function start() {
  document.documentElement.classList.add("gl");
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;

  const scene = new T.Scene();
  const cam = new T.PerspectiveCamera(28, 1, 0.5, 200);

  /* ---- light: one warm pendant over the table, in a dark room ---- */
  const room = new T.Scene();
  const panel = (x, y, z, w, h, d, r, g, b) => { const m = new T.Mesh(new T.BoxGeometry(w, h, d), new T.MeshBasicMaterial({ color: new T.Color(r, g, b) })); m.position.set(x, y, z); room.add(m); };
  { const m = new T.Mesh(new T.BoxGeometry(20, 20, 20), new T.MeshBasicMaterial({ color: new T.Color(0.085, 0.075, 0.07), side: T.BackSide })); room.add(m); }
  panel(0, 9.6, -2, 8, 0.2, 2.2, 9, 7.4, 5.6); panel(-9.6, 4, -3, 0.2, 5, 5, 1.1, 1.3, 1.7); panel(9.6, 5, 2, 0.2, 4, 6, 1.5, 1.15, 0.8); panel(0, 3, -9.6, 14, 1.2, 0.2, 2.2, 1.8, 1.4);
  const pm = new T.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(room, 0.025).texture;
  const key = new T.SpotLight(0xffe9d2, 4.1, 0, 0.86, 1, 0);
  key.position.set(-3.5, 17, 3.5); key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048); key.shadow.radius = 5; key.shadow.bias = -0.0006; key.shadow.normalBias = 0.02;
  key.shadow.camera.near = 6; key.shadow.camera.far = 34;
  const back = new T.DirectionalLight(0x9fb4ff, 0.5); back.position.set(4, 5, -12);
  scene.add(key, back);

  /* ---- the table: velvet, a brass line, a walnut racetrack and a stitched leather rail ----
     Leather, velvet and walnut are Poly Haven scans (CC0). */
  const loader = new T.TextureLoader();
  const tex = (name, color) => { const t = loader.load("textures/" + name + ".jpg", () => wake()); t.wrapS = t.wrapT = T.RepeatWrapping; t.anisotropy = 8; if (color) t.colorSpace = T.SRGBColorSpace; return t; };
  const SEG = 240;
  // a racetrack outline, walked at even speed from the near middle: [x, z, outward x, outward z, distance]
  function track(rx, rz, k) {
    const r = Math.min(rx, rz), sx = rx - r, sz = rz - r, q = (Math.PI / 2) * r, total = 4 * (q + sx + sz);
    let d = (((k % 1) + 1) % 1) * total; const at = d;
    const arc = (cx, cz, a) => [cx + Math.cos(a) * r, cz + Math.sin(a) * r, Math.cos(a), Math.sin(a), at];
    if (d < sx) return [-d, rz, 0, 1, at]; d -= sx;
    if (d < q) return arc(-sx, sz, Math.PI / 2 + d / r); d -= q;
    if (d < 2 * sz) return [-rx, sz - d, -1, 0, at]; d -= 2 * sz;
    if (d < q) return arc(-sx, -sz, Math.PI + d / r); d -= q;
    if (d < 2 * sx) return [-sx + d, -rz, 0, -1, at]; d -= 2 * sx;
    if (d < q) return arc(sx, -sz, Math.PI * 1.5 + d / r); d -= q;
    if (d < 2 * sz) return [rx, -sz + d, 1, 0, at]; d -= 2 * sz;
    if (d < q) return arc(sx, sz, d / r); d -= q;
    return [sx - d, rz, 0, 1, at];
  }
  // sweeps [outward, height] points around the outline; u runs along it, v across it
  function ring(profile, size) {
    const n = profile.length, g = new T.BufferGeometry(), idx = [], v = [0];
    for (let j = 1; j < n; j++) v.push(v[j - 1] + Math.hypot(profile[j][0] - profile[j - 1][0], profile[j][1] - profile[j - 1][1]));
    g.setAttribute("position", new T.BufferAttribute(new Float32Array((SEG + 1) * n * 3), 3)); g.setAttribute("uv", new T.BufferAttribute(new Float32Array((SEG + 1) * n * 2), 2));
    for (let i = 0; i < SEG; i++) for (let j = 0; j < n - 1; j++) { const a = i * n + j, b = a + n; idx.push(a, b, a + 1, b, b + 1, a + 1); }
    g.setIndex(idx); g.userData = { profile, v, size }; return g;
  }
  function shape(g, rx, rz) {
    const P = g.attributes.position, U = g.attributes.uv, { profile, v, size } = g.userData, around = Math.max(1, Math.round((track(rx, rz, 0.99999)[4]) / size));
    for (let i = 0, k = 0; i <= SEG; i++) {
      const [x, z, nx, nz] = track(rx, rz, i / SEG);
      profile.forEach(([o, y], j) => { P.setXYZ(k, o === null ? 0 : x + nx * o, y, o === null ? 0 : z + nz * o); if (size) U.setXY(k, (i / SEG) * around, v[j] / size); else U.setXY(k, P.getX(k) / 7, P.getZ(k) / 7); k++; });
    }
    P.needsUpdate = U.needsUpdate = true; g.computeVertexNormals();
    // the seam: both ends share a normal
    const N = g.attributes.normal, n = profile.length; for (let j = 0; j < n; j++) { const e = SEG * n + j, a = [N.getX(j) + N.getX(e), N.getY(j) + N.getY(e), N.getZ(j) + N.getZ(e)], l = Math.hypot(...a) || 1; N.setXYZ(j, a[0] / l, a[1] / l, a[2] / l); N.setXYZ(e, a[0] / l, a[1] / l, a[2] / l); }
    g.computeBoundingSphere();
  }
  const brass = new T.MeshStandardMaterial({ color: 0xd8a75c, metalness: 1, roughness: 0.26, envMapIntensity: 1.6 });
  const wood = new T.MeshPhysicalMaterial({ map: tex("walnut", 1), roughness: 0.42, clearcoat: 0.7, clearcoatRoughness: 0.22 });
  const hide = new T.MeshPhysicalMaterial({ map: tex("leather", 1), normalMap: tex("leather-normal"), color: 0xd9a27a, roughness: 0.5, clearcoat: 0.18, clearcoatRoughness: 0.45 });
  const velvet = new T.MeshPhysicalMaterial({ map: tex("velvet", 1), normalMap: tex("velvet-normal"), color: 0x16285c, roughness: 0.95, sheen: 1, sheenColor: new T.Color(0x3d5fb8), sheenRoughness: 0.42, envMapIntensity: 0.5 });
  const gold = new T.MeshStandardMaterial({ color: 0xc9a467, roughness: 0.8, envMapIntensity: 0.4 });
  const RAIL = 1.72;   // cloth edge to the outside of the rail
  const parts = [
    [ring([[null, 0], [0, 0]], 0), velvet],
    [ring([[-2.72, 0.006], [-2.65, 0.006]], 0), gold],
    [ring([[0, -0.02], [0.01, 0.035], [0.07, 0.035], [0.08, 0]], 1), brass],
    [ring([[0.07, 0.02], [0.1, 0.03], [0.62, 0.03], [0.66, 0.02]], 5), wood],
    [ring([[0.65, 0], [0.66, 0.05], [0.71, 0.05], [0.72, 0]], 1), brass],
    [ring([[0.72, -0.05], [0.7, 0.12], [0.74, 0.3], [0.84, 0.44], [1.0, 0.53], [1.2, 0.56], [1.4, 0.52], [1.56, 0.41], [1.67, 0.24], [1.72, 0.03], [1.69, -0.18], [1.6, -0.3]], 4.4), hide],
    [ring([[1.6, -0.28], [1.62, -0.36], [1.62, -0.95], [1.5, -1.05], [0.6, -1.1]], 5), wood],
  ].map(([g, m]) => { const mesh = new T.Mesh(g, m); mesh.receiveShadow = true; mesh.castShadow = m === hide || m === wood; scene.add(mesh); return g; });
  // cream thread along the inside of the rail
  const STITCH = 260, thread = new T.InstancedMesh(new T.BoxGeometry(0.12, 0.022, 0.03), new T.MeshStandardMaterial({ color: 0xf0dfc0, roughness: 0.8 }), STITCH);
  thread.frustumCulled = false; scene.add(thread);
  function sew(rx, rz) {
    const M = new T.Matrix4(), q = new T.Quaternion(), one = new T.Vector3(1, 1, 1);
    for (let i = 0; i < STITCH; i++) { const [x, z, nx, nz] = track(rx, rz, i / STITCH); q.setFromEuler(new T.Euler(0, Math.atan2(nx, nz), 0)); thread.setMatrixAt(i, M.compose(new T.Vector3(x + nx * 0.93, 0.505, z + nz * 0.93), q, one)); }
    thread.instanceMatrix.needsUpdate = true;
  }
  // a dark floor that catches the edge of the lamp and fades out
  const glow = document.createElement("canvas"); glow.width = glow.height = 256;
  { const c = glow.getContext("2d"), g = c.createRadialGradient(128, 128, 20, 128, 128, 126); g.addColorStop(0, "#fff"); g.addColorStop(0.45, "#777"); g.addColorStop(1, "#000"); c.fillStyle = g; c.fillRect(0, 0, 256, 256); }
  const floorTex = tex("walnut", 1); floorTex.repeat.set(5, 9);
  const floor = new T.Mesh(new T.PlaneGeometry(64, 64), new T.MeshStandardMaterial({ map: floorTex, alphaMap: new T.CanvasTexture(glow), transparent: true, color: 0x4a3c36, roughness: 0.7, envMapIntensity: 0.25 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -5; floor.receiveShadow = true; scene.add(floor);

  /* ---- chips: one shape, one painted texture per value, drawn in bulk ---- */
  const chipG = (() => {
    const N = 56, pos = [], nor = [], uv = [], idx = [], h = H / 2, bev = 0.035;
    const face = (r, a) => [0.5 + Math.cos(a) * r * 0.47, 0.5625 + Math.sin(a) * r * 0.47 * 0.875];
    const push = (x, y, z, n, t) => { pos.push(x, y, z); const l = Math.hypot(...n); nor.push(n[0] / l, n[1] / l, n[2] / l); uv.push(...t); return pos.length / 3 - 1; };
    for (const s of [1, -1]) {
      const c = push(0, h * s, 0, [0, s, 0], face(0, 0)), first = pos.length / 3;
      for (let i = 0; i <= N; i++) {
        const a = (i / N) * Math.PI * 2, x = Math.cos(a), z = Math.sin(a), u = -a * s;
        push(x * (1 - bev), h * s, z * (1 - bev), [0, s, 0], face(1 - bev, u)); push(x, (h - bev) * s, z, [x, s * 0.5, z], face(1, u));
      }
      for (let i = 0; i < N; i++) { const a = first + i * 2; if (s > 0) idx.push(c, a + 2, a, a, a + 2, a + 1, a + 1, a + 2, a + 3); else idx.push(c, a, a + 2, a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const first = pos.length / 3;
    for (let i = 0; i <= N; i++) { const a = (i / N) * Math.PI * 2, x = Math.cos(a), z = Math.sin(a); push(x, h - bev, z, [x, 0.25, z], [i / N, 0.1]); push(x, bev - h, z, [x, -0.25, z], [i / N, 0.02]); }
    for (let i = 0; i < N; i++) { const a = first + i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.BufferAttribute(new Float32Array(pos), 3)); g.setAttribute("normal", new T.BufferAttribute(new Float32Array(nor), 3)); g.setAttribute("uv", new T.BufferAttribute(new Float32Array(uv), 2));
    g.setIndex(idx); return g;
  })();
  const isPale = (hex) => { const n = parseInt(hex.slice(1), 16); return (n >> 16) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11 > 190; };
  function paint(cv, color, label) {
    const c = cv.getContext("2d"), S = cv.width, F = S * 0.875, cx = S / 2, cy = F / 2, R = S * 0.47, pale = isPale(color);
    const spot = pale ? "#22305f" : "#f6eedd", cream = "#f7f0e0";
    c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = color; c.fillRect(0, 0, S, S);
    c.setTransform(1, 0, 0, 0.875, 0, 0); const y = cy / 0.875;
    // six edge spots, each a pair of bars, in line with the ones on the side
    for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; c.fillStyle = spot; for (const [f, t] of [[-0.17, 0.17]]) { c.beginPath(); c.arc(cx, y, R * 1.1, a + f, a + t); c.arc(cx, y, R * 0.8, a + t, a + f, true); c.fill(); } c.fillStyle = color; c.beginPath(); c.arc(cx, y, R * 1.1, a - 0.035, a + 0.035); c.arc(cx, y, R * 0.79, a + 0.035, a - 0.035, true); c.fill(); }
    // moulded ring
    c.strokeStyle = "rgba(0,0,0,.28)"; c.lineWidth = S * 0.007; c.beginPath(); c.arc(cx, y, R * 0.765, 0, 7); c.stroke();
    c.strokeStyle = "rgba(255,255,255,.22)"; c.lineWidth = S * 0.005; c.beginPath(); c.arc(cx, y, R * 0.75, 0, 7); c.stroke();
    c.fillStyle = cream; c.beginPath(); c.arc(cx, y, R * 0.6, 0, 7); c.fill();
    c.strokeStyle = "#b98d4d"; c.lineWidth = S * 0.012; c.beginPath(); c.arc(cx, y, R * 0.595, 0, 7); c.stroke();
    c.strokeStyle = pale ? "#22305f" : color; c.lineWidth = S * 0.02; c.beginPath(); c.arc(cx, y, R * 0.51, 0, 7); c.stroke();
    if (label) {
      c.fillStyle = "#1c1714"; c.textAlign = "center"; c.textBaseline = "middle";
      let px = S * 0.22; do { c.font = `800 ${px}px "Red Hat Display", system-ui, sans-serif`; px -= S * 0.008; } while (c.measureText(label).width > R * 0.8);
      c.fillText(label, cx, y + px * 0.06);
    }
    c.setTransform(1, 0, 0, 1, 0, 0);
    // the side strip, matching the spots above
    c.fillStyle = color; c.fillRect(0, S * 0.875, S, S * 0.125); c.fillStyle = spot;
    for (let i = 0; i <= 6; i++) c.fillRect((i / 6 - 0.027) * S, S * 0.875, S * 0.054, S * 0.125);
    c.fillStyle = color; for (let i = 0; i <= 6; i++) c.fillRect((i / 6 - 0.0056) * S, S * 0.875, S * 0.0112, S * 0.125);
    // clay speckle
    for (let i = 0; i < 2600; i++) { c.fillStyle = i % 2 ? "rgba(0,0,0,.07)" : "rgba(255,255,255,.07)"; c.fillRect(Math.random() * S, Math.random() * S, 1.6, 1.6); }
  }
  const kinds = new Map();
  function kind(color, label) {
    const id = color + "|" + label;
    let k = kinds.get(id);
    if (!k) {
      const cv = document.createElement("canvas"); cv.width = cv.height = 512; paint(cv, color, label);
      const map = new T.CanvasTexture(cv); map.colorSpace = T.SRGBColorSpace; map.anisotropy = 8;
      k = { id, color, label, cv, map, mat: new T.MeshStandardMaterial({ map, color: 0xccc6c1, roughness: 0.42, envMapIntensity: 0.9 }), mesh: null, cap: 0 };
      kinds.set(id, k);
    }
    return k;
  }
  // the face lettering waits for the font
  if (document.fonts) document.fonts.load('800 40px "Red Hat Display"', "$25¢").then(() => { kinds.forEach((k) => { paint(k.cv, k.color, k.label); k.map.needsUpdate = true; }); wake(); }).catch(() => {});

  /* ---- layout: where every chip belongs in each scene ---- */
  let chips = [];                // { kind, id, owner, p, q, s, from.., to.., t0, dur, arc, dying }
  let spec = null, anchors = {}, W = 1, Hh = 1;
  const oval = { rx: 5.6, rz: 5.6 }, ovalTo = { rx: 5.6, rz: 5.6 };
  const jit = (i, k) => { const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return v - Math.floor(v) - 0.5; };
  const V = (x, y, z) => new T.Vector3(x, y, z);

  function tower(out, owner, x, z, stack, turn = 0) {
    const total = stack.reduce((a, r) => a + r.n, 0);
    let y = H / 2, i = 0;
    stack.forEach((r) => { for (let k = 0; k < r.n; k++, i++, y += H + 0.004) out.push({ kind: kind(r.color, r.label), id: owner + ":" + r.label + ":" + k, owner, p: V(x + jit(i, turn) * 0.09, y, z + jit(i, turn + 9) * 0.09), e: [0, i === total - 1 ? jit(i, turn) * 0.4 : jit(i, turn + 3) * 5, 0], layer: i }); });
    return total * (H + 0.004);
  }
  // tall games share one scale, so towers always compare fairly
  function scaled(seats) {
    const most = Math.max(1, ...seats.map((s) => (s.stack || []).reduce((a, r) => a + r.n, 0)));
    const f = Math.min(1, MAX_LAYERS / most);
    return f === 1 ? seats : seats.map((s) => ({ ...s, stack: (s.stack || []).map((r) => ({ ...r, n: Math.max(1, Math.round(r.n * f)) })) }));
  }
  const n0 = () => (spec.items || []).length;
  function plan() {
    const out = [], fit = []; anchors = {};
    const wide = W / Hh; let elev = 0.8, pad = (spec.pad || [0, 0, 0, 0]).slice();
    if (W < innerWidth - 40) { pad[1] += 84; pad[3] += 24; }   // beside the controls, stay out of the fade
    const v = spec.view;
    if (v === "table") {
      const n = Math.max(spec.seats.length, 1), base = Math.max(4.7, 2.7 + n * 0.3);
      const freeH = Math.max(120, Hh - pad[0] - pad[2]), ar = freeH / W;
      elev = ar > 0.9 ? 0.9 : 0.72;
      const t = ar / Math.sin(elev);       // long side along the screen's long side, like a real table
      ovalTo.rx = base * (t < 1 ? Math.min(1.7, 1 / t) : 1); ovalTo.rz = base * (t < 1 ? 1 : Math.min(1.6, t * 0.94));
      scaled(spec.seats).forEach((s, i) => {
        const [ex, ez, nx, nz] = track(ovalTo.rx, ovalTo.rz, i / n), x = ex - nx * 1.3, z = ez - nz * 1.3;
        let top;
        if (s.stack && s.stack.length) top = tower(out, s.id, x, z, s.stack, i);
        else { out.push({ kind: kind(s.color, s.mark), id: s.id + ":mark", owner: s.id, p: V(x, H / 2, z), e: [0, jit(i, 5) * 0.5, 0], layer: 0 }); top = H; }
        anchors[s.id] = V(x, top + 0.25, z); fit.push(V(x, top + 1.5, z));
      });
      for (let i = 0; i < 32; i++) { const [x, z, nx, nz] = track(ovalTo.rx, ovalTo.rz, i / 32); fit.push(V(x + nx * RAIL, 0.4, z + nz * RAIL)); }
    } else {
      ovalTo.rx = 12; ovalTo.rz = v === "faces" ? 4.6 : 5.4;
      const items = spec.items || [], n = items.length;
      if (v === "faces") {            // chips turned to face you, to pick one
        elev = 0.62; const cols = wide > 1.5 || n < 3 ? n : 2, gap = 2.6;
        items.forEach((it, i) => {
          const r = Math.floor(i / cols), rows = Math.ceil(n / cols), x = ((i % cols) - (cols - 1) / 2) * gap, z = (r - (rows - 1) / 2) * 1.5, y = 1.05 + (rows - 1 - r) * 1.75 + (it.on ? 0.28 : 0);
          out.push({ kind: kind(it.color, it.label), id: "face:" + it.key, owner: it.key, p: V(x, y, z), e: [0.92, 0, 0], layer: i * 2 });
          anchors[it.key] = V(x, y, z); fit.push(V(x - 1.25, y - 1, z), V(x + 1.25, y + 1.1, z));
        });
      } else if (v === "rack") {      // one stack per value, side by side
        elev = 0.5; const gap = 2.5; let hi = 1;
        const cols = wide > 0.85 || n < 5 ? n : Math.ceil(n / 2);
        items.forEach((it, i) => {
          const row = Math.floor(i / cols), inRow = Math.min(cols, n - row * cols), x = ((i % cols) - (inRow - 1) / 2) * gap, z = (row - (Math.ceil(n / cols) - 1) / 2) * 3.4;
          const top = tower(out, it.key, x, z, [{ ...it, n: Math.min(it.n, 26) }], i); hi = Math.max(hi, top);
          anchors[it.key] = V(x, top + 0.2, z); fit.push(V(x - 1.2, 0, z + 1), V(x + 1.2, 0, z + 1), V(x, top + 1.3, z));
        });
      } else if (v === "rank") {      // finished stacks in order, tallest first
        elev = 0.5; const it = scaled(spec.seats), m = it.length, cols = wide > 0.9 ? Math.min(m, 7) : Math.min(m, 4);
        it.forEach((s, i) => {
          const row = Math.floor(i / cols), inRow = Math.min(cols, m - row * cols), x = ((i % cols) - (inRow - 1) / 2) * 2.7, z = row * 3.6;
          let top = H;
          if (s.stack && s.stack.length) top = tower(out, s.id, x, z, s.stack, i); else out.push({ kind: kind(s.color, s.mark), id: s.id + ":mark", owner: s.id, p: V(x, H / 2, z), e: [0, 0, 0], layer: 0 });
          anchors[s.id] = V(x, top + 0.2, z); fit.push(V(x - 1.3, 0, z + 1), V(x + 1.3, 0, z + 1), V(x, top + 1.4, z));
        });
      }
    }
    if (v === "faces" && n0() < 2) fit.push(V(-2.9, 1, 0), V(2.9, 1, 0), V(0, 3.2, 0));
    if (!fit.length) fit.push(V(-3, 0, 0), V(3, 1, 0));
    aim(fit, elev, pad);
    return out;
  }

  /* ---- camera: finds the distance that fits the scene in the free part of the screen ---- */
  const view = { elev: 0.8, dist: 24, tx: 0, ty: 0, tz: 0, sx: 0, sy: 0 }, goal = { ...view };
  let first = true, running = false;
  function place(v) {
    cam.position.set(v.tx, v.ty + Math.sin(v.elev) * v.dist, v.tz + Math.cos(v.elev) * v.dist);
    cam.lookAt(v.tx, v.ty, v.tz); cam.aspect = W / Hh;
    cam.setViewOffset(W, Hh, v.sx * W, v.sy * Hh, W, Hh); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  }
  function aim(pts, elev, pad) {
    const [pt, pr, pb, pl] = pad, fw = Math.max(80, W - pl - pr - 28), fh = Math.max(80, Hh - pt - pb - 20);
    const c = pts.reduce((a, p) => a.add(p), V(0, 0, 0)).multiplyScalar(1 / pts.length);
    Object.assign(goal, { elev, tx: 0, ty: c.y, tz: c.z, sx: 0, sy: 0 });
    let lo = 5, hi = 90, box;
    const measure = (d) => { goal.dist = d; place(goal); const b = [1e9, -1e9, 1e9, -1e9]; pts.forEach((p) => { const q = p.clone().project(cam), x = ((q.x + 1) / 2) * W, y = ((1 - q.y) / 2) * Hh; b[0] = Math.min(b[0], x); b[1] = Math.max(b[1], x); b[2] = Math.min(b[2], y); b[3] = Math.max(b[3], y); }); return b; };
    for (let i = 0; i < 22; i++) { const d = (lo + hi) / 2; box = measure(d); if (box[1] - box[0] > fw || box[3] - box[2] > fh) lo = d; else hi = d; }
    box = measure(hi);
    goal.sx = ((box[0] + box[1]) / 2 - (pl + (W - pl - pr) / 2)) / W; goal.sy = ((box[2] + box[3]) / 2 - (pt + (Hh - pt - pb) / 2)) / Hh;
    if (first || calm) { Object.assign(view, goal); Object.assign(oval, ovalTo); first = false; }
    place(view);
  }

  /* ---- moving chips from where they are to where they belong ---- */
  const now = () => performance.now();
  const quat = (e) => new T.Quaternion().setFromEuler(new T.Euler(...e));
  function apply(fx = {}) {
    const want = plan(), t = now(), pool = new Map(), byId = new Map();
    chips.forEach((c) => { if (c.dying) return; byId.set(c.kind.id + c.id, c); });
    const used = new Set(), pairs = want.map((w) => { const c = byId.get(w.kind.id + w.id); if (c) used.add(c); return [w, c]; });
    chips.forEach((c) => { if (!c.dying && !used.has(c)) { const l = pool.get(c.kind.id) || []; l.push(c); pool.set(c.kind.id, l); } });
    const next = chips.filter((c) => c.dying);
    const spread = Math.min(26, 700 / Math.max(1, want.length));
    pairs.forEach(([w, c], n) => {
      const spare = fx.owner && fx.owner !== w.owner ? null : pool.get(w.kind.id);
      if (!c && spare && spare.length && !fx.drop) c = spare.shift();
      const q = quat(w.e);
      if (!c) {       // a new chip drops in from above
        c = { kind: w.kind, p: w.p.clone().add(V(jit(n, 1) * 0.8, 7 + w.layer * 0.12, jit(n, 2) * 0.8)), q: quat([jit(n, 3) * 0.7, jit(n, 4) * 3, jit(n, 5) * 0.7]), s: 1, drop: true };
      } else { c.drop = false; }
      const moved = c.p.distanceTo(w.p);
      Object.assign(c, { id: w.id, owner: w.owner, p0: c.p.clone(), q0: c.q.clone(), p1: w.p, q1: q, s0: c.s, s1: 1, dying: false });
      c.t0 = t + (c.drop ? w.layer * 34 : moved > 0.3 ? Math.min(w.layer * 16 + n * spread * 0.35, 650) : 0);
      c.dur = c.drop ? 520 : moved > 0.3 ? 760 : 320; c.arc = c.drop ? 0 : Math.min(3.2, moved * 0.32);
      next.push(c);
    });
    pool.forEach((l) => l.forEach((c, i) => {         // chips nobody needs any more leave
      Object.assign(c, { dying: true, p0: c.p.clone(), q0: c.q.clone(), s0: c.s, s1: 0, t0: t });
      if (fx.type === "bust" && c.owner === fx.owner) {
        const a = Math.random() * 6.28, f = 1.2 + Math.random() * 2.4;
        Object.assign(c, { fall: { vx: Math.cos(a) * f, vz: Math.sin(a) * f, vy: 1 + Math.random() * 2.5, w: [Math.random() * 9 - 4, Math.random() * 6 - 3, Math.random() * 9 - 4] }, dur: 1500, t0: t + i * 6 });
      } else Object.assign(c, { p1: c.p.clone().add(V(0, fx.type === "cashout" && c.owner === fx.owner ? 8 : 5, fx.type === "cashout" ? 3 : 0)), q1: c.q.clone(), arc: 0, dur: 620, t0: t + (fx.type === "cashout" ? (l.length - i) * 22 : i * 3) });
      next.push(c);
    }));
    chips = next;
    if (calm) chips = chips.filter((c) => !c.dying).map((c) => { c.p = c.p1.clone(); c.q = c.q1.clone(); c.s = 1; c.t0 = -1e9; return c; });
    wake(); labels();
  }

  const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
  const eu = new T.Euler(), dq = new T.Quaternion();
  function step(t) {
    let busy = false;
    chips = chips.filter((c) => {
      const k = Math.min(1, Math.max(0, (t - c.t0) / c.dur));
      if (k < 1) busy = true; else if (c.dying) return false;
      if (c.fall) {
        const s = (k * c.dur) / 1000, f = c.fall, y = c.p0.y + f.vy * s - 9 * s * s;
        const land = Math.max(H / 2, y), rest = y < H / 2;
        c.p.set(c.p0.x + f.vx * s, land, c.p0.z + f.vz * s);
        if (!rest) c.q.copy(c.q0).multiply(dq.setFromEuler(eu.set(f.w[0] * s, f.w[1] * s, f.w[2] * s))); else c.q.slerp(quat([0, f.w[1], 0]), 0.3);
        c.s = k > 0.72 ? 1 - (k - 0.72) / 0.28 : 1; return true;
      }
      if (c.drop) {      // falls, lands, gives one small bounce
        const e = k < 0.72 ? (k / 0.72) ** 2 : 1 - Math.sin(((k - 0.72) / 0.28) * Math.PI) * 0.012;
        c.p.lerpVectors(c.p0, c.p1, e); c.q.slerpQuaternions(c.q0, c.q1, Math.min(1, k / 0.72)); c.s = 1; return true;
      }
      const e = ease(k);
      c.p.lerpVectors(c.p0, c.p1, e); c.p.y += Math.sin(e * Math.PI) * c.arc; c.q.slerpQuaternions(c.q0, c.q1, e); c.s = c.s0 + (c.s1 - c.s0) * e;
      return true;
    });
    return busy;
  }
  const m4 = new T.Matrix4(), sc = new T.Vector3();
  function pour() {
    const n = new Map(); chips.forEach((c) => n.set(c.kind, (n.get(c.kind) || 0) + 1));
    kinds.forEach((k) => {
      const need = n.get(k) || 0;
      if (need > k.cap) { if (k.mesh) { scene.remove(k.mesh); k.mesh.dispose(); } k.cap = Math.ceil(need * 1.5) + 8; k.mesh = new T.InstancedMesh(chipG, k.mat, k.cap); k.mesh.castShadow = k.mesh.receiveShadow = true; k.mesh.frustumCulled = false; scene.add(k.mesh); }
      if (k.mesh) { k.mesh.count = 0; k.mesh.visible = need > 0; k.mesh.instanceMatrix.needsUpdate = true; }
    });
    chips.forEach((c) => { const m = c.kind.mesh; m.setMatrixAt(m.count++, m4.compose(c.p, c.q, sc.setScalar(Math.max(0.0001, c.s)))); });
  }

  /* ---- names sit over their towers ---- */
  const tmp = new T.Vector3();
  function labels() {
    const L = [];
    hud.querySelectorAll("[data-anchor]").forEach((el) => {
      const a = anchors[el.dataset.anchor]; if (!a) return;
      tmp.copy(a).project(cam);
      const l = { el, x: ((tmp.x + 1) / 2) * W, y: ((1 - tmp.y) / 2) * Hh, w: el.offsetWidth, h: el.offsetHeight, face: !!el.dataset.size };
      if (l.face) { const r = a.clone().add(V(1, 0, 0)).project(cam); l.px = Math.abs(r.x - tmp.x) * W; }
      L.push(l);
    });
    const hold = (l) => { if (!l.face) l.x = Math.min(W - l.w / 2 - 4, Math.max(l.w / 2 + 4, l.x)); };
    L.forEach(hold);
    // names that would cover each other slide apart, so every one can be read and tapped
    for (let n = 0; n < 14; n++) for (let i = 0; i < L.length; i++) for (let k = i + 1; k < L.length; k++) {
      const a = L[i], b = L[k]; if (a.face || b.face) continue;
      const ox = (a.w + b.w) / 2 + 3 - Math.abs(a.x - b.x), top = Math.max(a.y - a.h, b.y - b.h), oy = Math.min(a.y, b.y) - top;
      if (ox <= 0 || oy <= 0) continue;
      if (ox < oy) { const d = (a.x < b.x ? -1 : 1) * ox / 2; a.x += d; b.x -= d; } else { const d = (a.y < b.y ? -1 : 1) * oy / 2; a.y += d; b.y -= d; }
      hold(a); hold(b);
    }
    L.forEach((l) => { l.el.style.transform = `translate(${l.x.toFixed(1)}px, ${l.y.toFixed(1)}px)`; if (l.face) l.el.style.setProperty("--px", `${l.px.toFixed(1)}px`); });
  }
  // tapping a player's chips is the same as tapping their name
  canvas.addEventListener("click", (e) => {
    const r = canvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top, at = (v) => { const q = v.clone().project(cam); return [((q.x + 1) / 2) * W, ((1 - q.y) / 2) * Hh]; };
    let hit = null, near = Infinity;
    hud.querySelectorAll("[data-open]").forEach((el) => {
      const a = anchors[el.dataset.anchor]; if (!a) return;
      const [x, top] = at(a), [bx, base] = at(V(a.x, 0, a.z)), [ex] = at(V(a.x + 1, 0, a.z)), d = Math.abs(mx - (x + bx) / 2), rad = Math.max(22, Math.abs(ex - bx));
      if (d < rad && my > top - 6 && my < base + rad * 0.8 && -a.z < near) { near = -a.z; hit = el; }
    });
    if (hit) hit.click();
  });

  let raf = 0, last = 0;
  // a device that can't keep up gets a softer picture rather than a stutter
  let slow = 0, seen = 0;
  function pace(ms) {
    if (ms > 200) return;
    seen++; if (ms > 30) slow++;
    if (seen < 24) return;
    if (slow > 14 && sharp > 1) { sharp = sharp > 1.5 ? 1.4 : 1; renderer.setPixelRatio(Math.min(sharp, devicePixelRatio || 1)); renderer.setSize(W, Hh, false); }
    seen = slow = 0;
  }
  function frame(t) {
    raf = 0; if (running) pace(t - last); const dt = running ? Math.min(0.3, (t - last) / 1000) : 0.016; last = t;
    let busy = step(now());
    const k = calm ? 1 : 1 - Math.exp(-dt * 4.6);
    for (const [o, g] of [[view, goal], [oval, ovalTo]]) for (const key2 in g) { const d = g[key2] - o[key2]; if (Math.abs(d) > 0.0008) { o[key2] += d * k; busy = true; } else o[key2] = g[key2]; }
    if (oval.rx !== frame.rx || oval.rz !== frame.rz) { parts.forEach((g) => shape(g, oval.rx, oval.rz)); sew(oval.rx, oval.rz); frame.rx = oval.rx; frame.rz = oval.rz; }
    place(view); pour(); renderer.render(scene, cam); labels();
    running = busy; if (busy) wake();
  }
  function wake() { if (!raf) { raf = requestAnimationFrame(frame); } }

  function size() {
    const r = host.getBoundingClientRect(); if (!r.width || !r.height) return;
    W = r.width; Hh = r.height; renderer.setPixelRatio(Math.min(sharp, devicePixelRatio || 1)); renderer.setSize(W, Hh, false);
    if (spec) apply(); 
  }
  new ResizeObserver(size).observe(host);
  canvas.addEventListener("webglcontextrestored", wake);

  // app.js may have asked for a scene before this file arrived
  const show = (s, fx) => { spec = s; const r = host.getBoundingClientRect(); if (Math.abs(r.height - Hh) > 1 || Math.abs(r.width - W) > 1) { W = r.width; Hh = r.height; renderer.setPixelRatio(Math.min(sharp, devicePixelRatio || 1)); renderer.setSize(W, Hh, false); } apply(fx); };
  size();
  window.ChipStage = { show, settled: () => !raf };
  if (window.chipScene) show(window.chipScene);
}
