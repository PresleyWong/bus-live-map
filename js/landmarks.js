// Detailed 3D landmarks (three.js custom layer): Mahogany Residences and MRT Kwasa Sentral,
// plus the elevated MRT viaduct with an animated train.
// Local frame: x = east (m), y = north (m), z = up (m).

const std = o => new THREE.MeshStandardMaterial(o);
const RAIL_Z = 13;          // top of the track deck (m)
const FLOOR_H = 3.2;

// ---------- helpers ----------
function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
  return t;
}

function rand(seed) { let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647; }

/** Oriented box from a footprint polygon: centre, axis angle (radians, from east, CCW), length, width. */
function frameOf(pts) {
  let best = 0, ang = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1], L = Math.hypot(dx, dy);
    if (L > best) { best = L; ang = Math.atan2(dy, dx); }
  }
  const ux = Math.cos(ang), uy = Math.sin(ang);
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (const [x, y] of pts) { const a = x * ux + y * uy, b = -x * uy + y * ux; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
  const ca = (a0 + a1) / 2, cb = (b0 + b1) / 2;
  return { x: ca * ux - cb * uy, y: ca * uy + cb * ux, ang, len: a1 - a0, wid: b1 - b0 };
}

function box(w, d, h, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, d, h), mat); m.position.set(x, y, z + h / 2); return m;
}

function textSign(text, { w = 1024, h = 128, bg = '#0b6b3a', fg = '#ffffff', font = 'bold 80px "Space Grotesk", Arial, sans-serif' } = {}) {
  const t = canvasTex(w, h, (g) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.fillStyle = fg; g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, h / 2 + 4);
  });
  return std({ map: t, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 0.9, roughness: 0.6, side: THREE.DoubleSide });
}

/** A vertical plane facing outward along (nx, ny). */
function plane(w, h, mat, x, y, z, nx, ny) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  m.position.set(x, y, z); m.up.set(0, 0, 1); m.lookAt(x + nx, y + ny, z); return m;
}

function tree(rnd) {
  const g = new THREE.Group();
  const h = 3 + rnd() * 3;
  g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.22, h * 0.45, 6).rotateX(Math.PI / 2).translate(0, 0, h * 0.22), MAT.trunk));
  const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(1.2 + rnd() * 1.1, 0), rnd() > 0.5 ? MAT.leaf : MAT.leaf2);
  crown.position.z = h * 0.6; crown.scale.z = 0.85; g.add(crown);
  return g;
}

let MAT;
function materials() {
  MAT = {
    concrete: std({ color: 0xc9ccd2, roughness: 0.85 }),
    concreteDark: std({ color: 0x6d737d, roughness: 0.9 }),
    white: std({ color: 0xf2f4f7, roughness: 0.45, metalness: 0.1 }),
    roof: std({ color: 0xdfe5ec, roughness: 0.35, metalness: 0.55, side: THREE.DoubleSide }),
    roofUnder: std({ color: 0xffe3b0, emissive: 0xffc070, emissiveIntensity: 0.35, roughness: 0.7, side: THREE.DoubleSide }),
    glassCool: std({ color: 0x7fb6d9, roughness: 0.05, metalness: 0.6, transparent: true, opacity: 0.55, emissive: 0x2c6a8f, emissiveIntensity: 0.5 }),
    glassRail: std({ color: 0xbfe6ff, roughness: 0.05, metalness: 0.3, transparent: true, opacity: 0.35, depthWrite: false }),
    green: std({ color: 0x0b8f45, roughness: 0.5, emissive: 0x063d1f, emissiveIntensity: 0.6 }),
    rail: std({ color: 0x9aa3ad, roughness: 0.3, metalness: 0.9 }),
    sleeper: std({ color: 0x4a4f57, roughness: 0.9 }),
    timber: std({ color: 0x7a3e22, roughness: 0.55, metalness: 0.05 }),      // mahogany tone
    timberLit: std({ color: 0x8a4a2a, emissive: 0x3a1608, emissiveIntensity: 0.6, roughness: 0.5 }),
    podium: std({ color: 0x3b414b, roughness: 0.8 }),
    lawn: std({ color: 0x2f7d3b, roughness: 0.95 }),
    pool: std({ color: 0x29b6f6, emissive: 0x0d8fd8, emissiveIntensity: 0.9, roughness: 0.1, metalness: 0.2 }),
    deck: std({ color: 0xb08a61, roughness: 0.8 }),
    trunk: std({ color: 0x5b3a26, roughness: 0.9 }),
    leaf: std({ color: 0x2e8b46, roughness: 0.8 }),
    leaf2: std({ color: 0x3fa55a, roughness: 0.8 }),
    warm: std({ color: 0xffe0a0, emissive: 0xffc46b, emissiveIntensity: 1.4 }),
    redLight: std({ color: 0xff2a2a, emissive: 0xff0000, emissiveIntensity: 2 }),
    trainBody: std({ color: 0xe9edf2, roughness: 0.35, metalness: 0.35 }),
    trainGlass: std({ color: 0x10202e, roughness: 0.1, metalness: 0.6, emissive: 0xa9d4ff, emissiveIntensity: 0.35 }),
    trainHead: std({ color: 0xffffff, emissive: 0xfff6d8, emissiveIntensity: 2.5 }),
  };
}

// ---------- Mahogany Residences ----------
function towerFacade(cols, floors, seed, balconyFace) {
  const rnd = rand(seed);
  const pxW = 32, pxH = 32;
  const tex = canvasTex(cols * pxW, floors * pxH, (g, w, h) => {
    g.fillStyle = '#dfe3e8'; g.fillRect(0, 0, w, h);                         // light render
    for (let f = 0; f < floors; f++) for (let c = 0; c < cols; c++) {
      const x = c * pxW, y = f * pxH, lit = rnd();
      g.fillStyle = lit > 0.55 ? (lit > 0.85 ? '#ffd98a' : '#f6c46a') : (lit > 0.3 ? '#28415a' : '#18293b');
      g.fillRect(x + 3, y + 6, pxW - 6, pxH - 9);                               // window
      if (lit > 0.55 && rnd() > 0.6) { g.fillStyle = 'rgba(255,255,255,.35)'; g.fillRect(x + 3, y + 6, (pxW - 6) * 0.4, pxH - 9); }
      g.fillStyle = '#c4c9cf'; g.fillRect(x, y + pxH - 3, pxW, 3);              // slab line
    }
    if (balconyFace) { g.fillStyle = 'rgba(0,0,0,.18)'; for (let c = 0; c < cols; c += 3) g.fillRect(c * pxW, 0, 2, h); }
  });
  const emis = canvasTex(cols * pxW, floors * pxH, (g, w, h) => {
    // emissive map: only the lit windows glow (re-run the same random sequence)
    const r2 = rand(seed); g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
    for (let f = 0; f < floors; f++) for (let c = 0; c < cols; c++) {
      const lit = r2(); if (lit > 0.55 && r2() > 0.6) { /* matches highlight draw */ }
      if (lit > 0.55) { g.fillStyle = lit > 0.85 ? '#ffd98a' : '#e0a850'; g.fillRect(c * pxW + 3, f * pxH + 6, pxW - 6, pxH - 9); }
    }
  });
  return std({ map: tex, emissive: 0xffffff, emissiveMap: emis, emissiveIntensity: 0.85, roughness: 0.55, metalness: 0.1 });
}

function buildMahogany(fr, floors) {
  const g = new THREE.Group();
  const rnd = rand(42);
  const PODIUM_LV = 6, PH = PODIUM_LV * 3;                       // car-park podium
  const L = fr.len, W = fr.wid;

  // podium with perforated screen + timber fins
  const screenTex = canvasTex(256, 256, (c, w, h) => {
    c.fillStyle = '#3b414b'; c.fillRect(0, 0, w, h);
    c.fillStyle = '#56606d'; for (let y = 4; y < h; y += 10) for (let x = (y / 10 % 2) * 5; x < w; x += 10) c.fillRect(x, y, 4, 4);
    c.fillStyle = '#20252c'; c.fillRect(0, h - 22, w, 22);
  }, [L / 12, PODIUM_LV]);
  const pod = new THREE.Mesh(new THREE.BoxGeometry(L, W, PH), std({ map: screenTex, roughness: 0.85 }));
  pod.position.z = PH / 2; g.add(pod);
  for (let a = -L / 2 + 3; a <= L / 2 - 3; a += 4.5) for (const s of [-1, 1]) g.add(box(0.35, 0.6, PH - 2, MAT.timber, a, s * (W / 2 + 0.3), 1));
  // ground-floor lobby glazing + drop-off canopy (south side, facing the main road)
  g.add(box(18, 0.3, 4, MAT.glassCool, 0, -W / 2 - 0.2, 0.2));
  g.add(box(22, 8, 0.5, MAT.white, 0, -W / 2 - 4, 4.6));
  g.add(box(18, 7, 0.08, MAT.warm, 0, -W / 2 - 4, 4.55));
  for (const x of [-10, 10]) g.add(box(0.5, 0.5, 4.6, MAT.white, x, -W / 2 - 7.5, 0));
  const nameplate = textSign('MAHOGANY RESIDENCES', { bg: '#2a1a12', fg: '#f3d7a7', font: 'bold 70px Georgia, serif' });
  g.add(plane(16, 2, nameplate, 0, -W / 2 - 8.05, 5.6, 0, -1));

  // facilities deck on the podium roof: lawn, infinity pool, sun deck, trees, pergola
  g.add(box(L - 1, W - 1, 0.4, MAT.lawn, 0, 0, PH));
  g.add(box(26, 7, 0.45, MAT.pool, -L / 2 + 18, -W / 2 + 7, PH + 0.02));
  g.add(box(30, 10, 0.3, MAT.deck, -L / 2 + 18, -W / 2 + 7, PH + 0.01));
  for (let i = 0; i < 26; i++) {
    const t = tree(rnd); t.position.set((rnd() - 0.5) * (L - 6), (rnd() - 0.5) * (W - 6), PH + 0.4);
    if (Math.abs(t.position.y) < 12 && Math.abs(t.position.x) < 29) continue; // keep the tower base clear
    g.add(t);
  }
  for (let i = 0; i < 6; i++) g.add(box(0.15, 4, 0.15, MAT.timber, L / 2 - 14 + i * 2, W / 2 - 8, PH + 3));
  g.add(box(12, 4.4, 0.2, MAT.timber, L / 2 - 9, W / 2 - 8, PH + 3));

  // the 31-storey slab tower: long faces north and south
  const TL = Math.min(L - 10, 56), TW = 19, TB = PH + 0.4, TH = floors * FLOOR_H;
  const colsL = Math.round(TL / 3), colsW = Math.round(TW / 3);
  const longMat = towerFacade(colsL, floors, 7, true), longMat2 = towerFacade(colsL, floors, 19, true), endMat = towerFacade(colsW, floors, 31, false);
  const plain = MAT.white;
  const tower = new THREE.Mesh(new THREE.BoxGeometry(TL, TW, TH), [endMat, endMat, longMat, longMat2, plain, plain]);
  tower.position.z = TB + TH / 2; g.add(tower);

  // balconies on every floor of both long faces: slab + glass balustrade
  const balGeo = new THREE.BoxGeometry(TL - 2, 1.8, 0.22), railGeo = new THREE.BoxGeometry(TL - 2, 0.05, 1.05);
  const slabs = new THREE.InstancedMesh(balGeo, MAT.white, floors * 2), rails = new THREE.InstancedMesh(railGeo, MAT.glassRail, floors * 2);
  const m4 = new THREE.Matrix4();
  let k = 0;
  for (let f = 1; f < floors; f++) for (const s of [-1, 1]) {
    const z = TB + f * FLOOR_H;
    m4.makeTranslation(0, s * (TW / 2 + 0.9), z); slabs.setMatrixAt(k, m4);
    m4.makeTranslation(0, s * (TW / 2 + 1.78), z + 0.6); rails.setMatrixAt(k, m4); k++;
  }
  slabs.count = rails.count = k; g.add(slabs, rails);

  // full-height mahogany fins framing the facade bays
  for (let a = -TL / 2; a <= TL / 2 + 0.01; a += TL / 6) for (const s of [-1, 1]) g.add(box(0.6, 2.2, TH + 2, MAT.timberLit, a, s * (TW / 2 + 1.1), TB));
  // side-core shear walls
  for (const s of [-1, 1]) g.add(box(0.8, TW + 1, TH + 3, MAT.white, s * (TL / 2 + 0.4), 0, TB));

  // crown: setback sky lounge, lit name band, roof plant, aviation light
  const top = TB + TH;
  g.add(box(TL - 8, TW - 4, 4, MAT.glassCool, 0, 0, top));
  g.add(box(TL - 6, TW - 2, 0.5, MAT.white, 0, 0, top + 4));
  const crownSign = textSign('MAHOGANY RESIDENCES', { bg: '#1c120c', fg: '#ffe2b0', font: 'bold 76px Georgia, serif' });
  for (const s of [-1, 1]) g.add(plane(30, 3.2, crownSign, 0, s * (TW / 2 + 0.05), top - 2, 0, s));
  g.add(box(10, 6, 3, MAT.concreteDark, TL / 4, 0, top + 4.5));
  const beacon = box(0.8, 0.8, 0.8, MAT.redLight, TL / 4, 0, top + 7.5); g.add(beacon);
  g.userData.beacon = beacon;
  g.userData.height = top + 8;
  return g;
}

// ---------- Kwasa Sentral ----------
function polyLocal(pts, toLocal) { return pts.map(p => toLocal(p[0], p[1])); }

function buildStation(fr) {
  const g = new THREE.Group();
  const L = Math.max(fr.len, 130), W = 26;
  const CON_Z = 6, CON_H = 4.8;          // concourse level
  // piers (pairs of round columns with crossheads)
  const colGeo = new THREE.CylinderGeometry(0.9, 1.1, CON_Z, 16).rotateX(Math.PI / 2).translate(0, 0, CON_Z / 2);
  for (let a = -L / 2 + 6; a <= L / 2 - 6; a += 18) for (const s of [-1, 1]) {
    const c = new THREE.Mesh(colGeo, MAT.concrete); c.position.set(a, s * 7, 0); g.add(c);
  }
  // concourse box: white cladding with continuous glazing
  g.add(box(L - 16, W - 4, 0.8, MAT.concrete, 0, 0, CON_Z - 0.8));
  g.add(box(L - 16, W - 4, CON_H, MAT.glassCool, 0, 0, CON_Z));
  for (const s of [-1, 1]) {
    g.add(box(L - 16, 0.4, 1.1, MAT.white, 0, s * (W / 2 - 2), CON_Z + CON_H - 1.1));
    g.add(box(L - 16, 0.4, 0.6, MAT.white, 0, s * (W / 2 - 2), CON_Z));
    for (let a = -L / 2 + 10; a <= L / 2 - 10; a += 6) g.add(box(0.25, 0.5, CON_H, MAT.white, a, s * (W / 2 - 2), CON_Z));
  }
  // platform level: track bed + two side platforms
  const PZ = RAIL_Z - 1.2;
  g.add(box(L, W - 2, 1.2, MAT.concrete, 0, 0, PZ - 1.2));
  for (const s of [-1, 1]) {
    g.add(box(L - 4, 4.5, 1.1, MAT.white, 0, s * 8.6, PZ));
    g.add(box(L - 4, 0.25, 0.05, std({ color: 0xffd400, emissive: 0x806a00 }), 0, s * 6.45, PZ + 1.1)); // yellow edge line
    // platform screen / glass balustrade along the outer edge
    g.add(box(L - 4, 0.15, 1.6, MAT.glassRail, 0, s * 11, PZ + 1.1));
    // benches and lit columns holding the roof
    for (let a = -L / 2 + 8; a <= L / 2 - 8; a += 12) {
      g.add(box(0.5, 0.5, 9, MAT.white, a, s * 10.6, PZ + 1.1));
      g.add(box(2, 0.5, 0.45, MAT.timber, a + 4, s * 9.6, PZ + 1.1));
    }
  }
  // rails through the station
  for (const off of [-4.2, -2.7, 2.7, 4.2]) g.add(box(L, 0.08, 0.16, MAT.rail, 0, off, RAIL_Z - 0.05));

  // sweeping curved roof (thin shell along the station), skylight spine and warm underside
  const span = W + 8, rise = 4.5, roofZ = PZ + 10.5;
  const shape = new THREE.Shape();
  const N = 24;
  for (let i = 0; i <= N; i++) { const t = i / N, y = -span / 2 + span * t, z = rise * Math.sin(Math.PI * t); i ? shape.lineTo(y, z) : shape.moveTo(y, z); }
  for (let i = N; i >= 0; i--) { const t = i / N, y = -span / 2 + span * t, z = rise * Math.sin(Math.PI * t) - 0.35; shape.lineTo(y, z); }
  const roofGeo = new THREE.ExtrudeGeometry(shape, { depth: L + 10, bevelEnabled: false, curveSegments: 4 });
  // shape (Y across, Z up) in XY, extruded along Z -> rotate so extrusion runs along local x
  roofGeo.applyMatrix4(new THREE.Matrix4().set(0, 0, 1, -(L + 10) / 2, 1, 0, 0, 0, 0, 1, 0, roofZ, 0, 0, 0, 1));
  g.add(new THREE.Mesh(roofGeo, MAT.roof));
  const under = new THREE.Mesh(roofGeo.clone().translate(0, 0, -0.06), MAT.roofUnder); under.scale.set(0.995, 0.98, 1); g.add(under);
  g.add(box(L + 6, 2.2, 0.25, std({ color: 0xcff6ff, emissive: 0x9fe8ff, emissiveIntensity: 0.8, transparent: true, opacity: 0.8 }), 0, 0, roofZ + rise - 0.1));
  // roof ribs
  for (let a = -L / 2 - 4; a <= L / 2 + 4; a += 9) {
    const rib = new THREE.Mesh(new THREE.TorusGeometry(span / 2, 0.12, 4, 24, Math.PI), MAT.white);
    rib.rotation.set(Math.PI / 2, Math.PI / 2, 0); rib.scale.set(1, rise / (span / 2), 1); rib.position.set(a, 0, roofZ); g.add(rib);
  }
  // station name boards (Kajang line green)
  const sign = textSign('KG05  KWASA SENTRAL');
  for (const s of [-1, 1]) {
    g.add(plane(34, 4.2, sign, 0, s * (span / 2 + 0.3), roofZ - 1.4, 0, s));
    g.add(box(L - 16, 0.3, 0.6, MAT.green, 0, s * (W / 2 - 1.8), CON_Z + CON_H + 0.1));
  }
  return g;
}

function buildEntrance(fr) {
  const g = new THREE.Group();
  const L = fr.len, W = Math.max(fr.wid, 7);
  // covered escalator / stair link rising from street to concourse
  g.add(box(L, W, 0.4, MAT.concrete, 0, 0, 5.6));
  g.add(box(L, W - 1, 5.2, MAT.glassCool, 0, 0, 0.3));
  for (let a = -L / 2; a <= L / 2; a += 6) for (const s of [-1, 1]) g.add(box(0.25, 0.25, 5.6, MAT.white, a, s * (W / 2 - 0.4), 0));
  // light sloping canopy over the link
  g.add(box(L + 2, W + 2, 0.35, MAT.roof, 0, 0, 6.2));
  g.add(box(L, W, 0.06, MAT.roofUnder, 0, 0, 6.1));
  // "A" totem
  const tot = textSign('A', { w: 256, h: 256, bg: '#0b6b3a', font: 'bold 200px Arial' });
  g.add(box(1.2, 1.2, 7, MAT.white, -L / 2 - 2, 0, 0));
  for (const [nx, ny] of [[-1, 0], [0, 1], [0, -1]]) g.add(plane(1.1, 1.1, tot, -L / 2 - 2 + nx * 0.61, ny * 0.61, 6.2, nx, ny));
  return g;
}

function buildBusTerminal(fr) {
  const g = new THREE.Group();
  const L = fr.len + 6, W = Math.max(fr.wid, 9) + 2;
  // flowing canopy on tree-like columns, with warm downlights and bay markings
  const can = new THREE.Mesh(new THREE.BoxGeometry(L, W, 0.4), MAT.white); can.position.z = 5; g.add(can);
  g.add(box(L - 1, W - 1, 0.05, MAT.warm, 0, 0, 4.75));
  for (let a = -L / 2 + 4; a <= L / 2 - 4; a += 10) {
    g.add(box(0.5, 0.5, 4.8, MAT.white, a, 0, 0));
    for (const s of [-1, 1]) { const arm = box(0.25, W / 2 - 0.5, 0.25, MAT.white, a, s * W / 4, 4.5); arm.rotation.x = s * 0.18; g.add(arm); }
  }
  for (let a = -L / 2 + 6; a <= L / 2 - 6; a += 14) g.add(box(2.4, 1, 0.45, MAT.timber, a, W / 2 - 1.5, 0));
  const sign = textSign('FEEDER BUS  ·  T801  T802  T803', { bg: '#14203a', fg: '#ffb21a', font: 'bold 64px Arial' });
  for (const s of [-1, 1]) g.add(plane(20, 1.6, sign, 0, s * (W / 2 + 0.05), 5.2, 0, s));
  return g;
}

// ---------- viaduct + train ----------
function resample(line, step) {
  const out = [line[0]];
  let carry = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, ay] = line[i], [bx, by] = line[i + 1], L = Math.hypot(bx - ax, by - ay);
    let t = step - carry;
    while (t <= L) { out.push([ax + (bx - ax) * t / L, ay + (by - ay) * t / L]); t += step; }
    carry = (carry + L) % step;
  }
  out.push(line[line.length - 1]);
  return out;
}

class Path {
  constructor(pts) {
    this.p = pts; this.d = [0];
    for (let i = 1; i < pts.length; i++) this.d.push(this.d[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    this.length = this.d[this.d.length - 1];
  }
  at(s) {
    s = Math.max(0, Math.min(this.length, s));
    let i = 1; while (i < this.d.length - 1 && this.d[i] < s) i++;
    const a = this.p[i - 1], b = this.p[i], f = (s - this.d[i - 1]) / ((this.d[i] - this.d[i - 1]) || 1);
    return { x: a[0] + (b[0] - a[0]) * f, y: a[1] + (b[1] - a[1]) * f, ang: Math.atan2(b[1] - a[1], b[0] - a[0]) };
  }
  nearest(x, y) {
    let best = 0, bd = Infinity;
    for (let s = 0; s <= this.length; s += 2) { const p = this.at(s), d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = s; } }
    return best;
  }
}

function buildViaduct(path, skip) {
  const g = new THREE.Group();
  const pts = resample(path.p, 6);
  const deckGeo = new THREE.BoxGeometry(1, 10.5, 1.6);
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1], L = Math.hypot(bx - ax, by - ay);
    const mx = (ax + bx) / 2, my = (ay + by) / 2;
    if (skip(mx, my)) continue;
    const d = new THREE.Mesh(deckGeo, MAT.concrete);
    d.scale.x = L + 0.15; d.position.set(mx, my, RAIL_Z - 1.6); d.rotation.z = Math.atan2(by - ay, bx - ax); g.add(d);
    for (const off of [-5.1, 5.1]) { const w = box(L + 0.15, 0.3, 1, MAT.white, 0, off, 0); w.position.z = RAIL_Z; const h = new THREE.Group(); h.add(w); h.position.set(mx, my, 0); h.rotation.z = d.rotation.z; g.add(h); }
  }
  // piers with hammerheads every ~30 m
  const pierGeo = new THREE.CylinderGeometry(1.1, 1.3, RAIL_Z - 2.6, 14).rotateX(Math.PI / 2).translate(0, 0, (RAIL_Z - 2.6) / 2);
  for (let s = 15; s < path.length; s += 30) {
    const p = path.at(s); if (skip(p.x, p.y)) continue;
    const pier = new THREE.Mesh(pierGeo, MAT.concrete); pier.position.set(p.x, p.y, 0); g.add(pier);
    const cap = box(2.6, 8, 1.2, MAT.concrete, 0, 0, RAIL_Z - 2.9); const h = new THREE.Group(); h.add(cap); h.position.set(p.x, p.y, 0); h.rotation.z = p.ang; g.add(h);
  }
  return g;
}

function buildTrain() {
  // 4-car driverless train, Kajang-line style: white body, dark glazing band, green stripe
  const g = new THREE.Group(), CAR = 22.5, GAP = 0.8;
  for (let c = 0; c < 4; c++) {
    const car = new THREE.Group(), cx = -(c - 1.5) * (CAR + GAP);
    car.add(box(CAR, 3, 3.6, MAT.trainBody, 0, 0, 0.6));
    for (const s of [-1, 1]) {
      car.add(box(CAR - 2, 0.06, 1.1, MAT.trainGlass, 0, s * 1.52, 2.2));
      car.add(box(CAR - 1, 0.06, 0.3, MAT.green, 0, s * 1.52, 1.5));
      for (const dx of [-6.5, 0, 6.5]) car.add(box(1.4, 0.07, 2.4, MAT.trainGlass, dx, s * 1.53, 1.1));
    }
    car.add(box(CAR - 3, 2.2, 0.35, MAT.concreteDark, 0, 0, 4.2));
    if (c === 0 || c === 3) {
      const dir = c === 0 ? 1 : -1;
      car.add(box(0.6, 2.8, 1.4, MAT.trainGlass, dir * (CAR / 2 + 0.1), 0, 2.2));
      for (const s of [-1, 1]) car.add(box(0.1, 0.5, 0.25, MAT.trainHead, dir * (CAR / 2 + 0.42), s * 1.0, 1.2));
    }
    car.position.x = cx; g.add(car);
  }
  g.userData.length = 4 * CAR + 3 * GAP;
  return g;
}

export class LandmarkLayer {
  constructor(data, origin) {
    this.id = 'landmarks-3d'; this.type = 'custom'; this.renderingMode = '3d';
    this.data = data; this.origin = origin;
  }

  toLocal = (lon, lat) => {
    const m = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], 0);
    return [(m.x - this.mo.x) / this.s, -(m.y - this.mo.y) / this.s];
  };

  onAdd(map, gl) {
    this.map = map;
    materials();
    this.mo = maplibregl.MercatorCoordinate.fromLngLat(this.origin, 0);
    this.s = this.mo.meterInMercatorCoordinateUnits();
    this.base = new THREE.Matrix4().makeTranslation(this.mo.x, this.mo.y, this.mo.z).scale(new THREE.Vector3(this.s, -this.s, this.s));
    this.camera = new THREE.Camera();
    const scene = this.scene = new THREE.Scene();
    this.hemi = new THREE.HemisphereLight(0xcfe3ff, 0x1a2233, 1.5); scene.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(-60, -90, 160); scene.add(sun); scene.add(sun.target);
    this.fill = new THREE.DirectionalLight(0x8fb0ff, 0.5); this.fill.position.set(80, 60, 50); scene.add(this.fill);

    const place = (obj, fr) => { obj.position.set(fr.x, fr.y, 0); obj.rotation.z = fr.ang; scene.add(obj); return obj; };
    const { mahogany, kwasa } = this.data;
    if (mahogany) {
      const fr = frameOf(polyLocal(mahogany.footprint, this.toLocal));
      this.mahogany = place(buildMahogany(fr, mahogany.floors || 31), fr);
    }
    if (kwasa) {
      const st = frameOf(polyLocal(kwasa.station, this.toLocal));
      place(buildStation(st), st);
      const en = frameOf(polyLocal(kwasa.entrance, this.toLocal)); place(buildEntrance(en), en);
      const bt = frameOf(polyLocal(kwasa.busTerminal, this.toLocal)); place(buildBusTerminal(bt), bt);
      // viaduct follows the real track alignment, hidden inside the station box
      const c = Math.cos(-st.ang), sn = Math.sin(-st.ang);
      const inStation = (x, y) => { const dx = x - st.x, dy = y - st.y, a = dx * c - dy * sn, b = dx * sn + dy * c; return Math.abs(a) < Math.max(st.len, 130) / 2 && Math.abs(b) < 14; };
      const path = new Path(polyLocal(kwasa.rails[0], this.toLocal));
      scene.add(buildViaduct(path, inStation));
      this.path = path; this.stationS = path.nearest(st.x, st.y);
      this.train = buildTrain(); scene.add(this.train);
      this.train.position.z = RAIL_Z;
    }
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.setupShadows();
    this.t0 = performance.now();
    window.__landmarks = this;
    if (this.pendingSun) this.setSun(...this.pendingSun);
  }

  // Real-time sun shadows: the landmarks (and the moving train) cast shadows on the ground and on each other.
  setupShadows() {
    const box = new THREE.Box3();
    this.scene.children.forEach(o => { if (o.isGroup || o.isMesh) box.expandByObject(o); });
    const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    this.shadowCenter = new THREE.Vector3(c.x, c.y, 0);
    const half = Math.max(size.x, size.y) / 2 + 120;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const sh = this.sun.shadow;
    sh.mapSize.set(4096, 4096);
    Object.assign(sh.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 6000 });
    sh.camera.updateProjectionMatrix();
    sh.bias = -0.0005; sh.normalBias = 0.6;
    this.scene.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = !o.material?.transparent; } });
    const ground = this.ground = new THREE.Mesh(new THREE.PlaneGeometry(half * 2, half * 2),
      new THREE.ShadowMaterial({ color: 0x0b1530, opacity: 0.38, depthWrite: false }));
    ground.position.set(c.x, c.y, 0.05); ground.receiveShadow = true; ground.renderOrder = -1;
    this.scene.add(ground);
    // remember each material's glow so daylight can dim lit windows
    this.glow = [];
    this.scene.traverse(o => { if (o.isMesh) [].concat(o.material).forEach(m => { if (m && m.emissiveIntensity != null && !this.glow.some(g => g.m === m)) this.glow.push({ m, i: m.emissiveIntensity }); }); });
  }

  /** dir: unit vector toward the sun in local metres (x east, y north, z up); day: 0 night … 1 day */
  setSun(dir, day) {
    if (!this.renderer) { this.pendingSun = [dir, day]; return; }
    const up = dir[2] > 0.03;
    if (up) {
      this.sun.position.set(this.shadowCenter.x + dir[0] * 2500, this.shadowCenter.y + dir[1] * 2500, dir[2] * 2500);
      this.sun.color.setHSL(0.1, 0.6 * (1 - Math.min(1, dir[2] * 3)), 0.95);   // warm when low
      this.sun.intensity = 1.2 + 1.6 * Math.min(1, dir[2] * 2);
    } else {
      this.sun.position.set(this.shadowCenter.x - 60, this.shadowCenter.y - 90, 160);   // soft "moonlight" key
      this.sun.color.set(0xbcd0ff); this.sun.intensity = 1.1;
    }
    this.sun.target.position.copy(this.shadowCenter); this.sun.target.updateMatrixWorld();
    this.sun.castShadow = up;
    this.ground.visible = up;
    this.ground.material.opacity = 0.22 + 0.2 * day;
    this.hemi.intensity = 1.5 + 0.6 * day; this.hemi.groundColor.set(day > 0.5 ? 0x8a8f99 : 0x1a2233);
    this.fill.intensity = 0.5 * (1 - 0.5 * day);
    for (const g of this.glow) {
      const keep = g.m === MAT.redLight || g.m === MAT.trainHead;
      g.m.emissiveIntensity = keep ? g.i : g.i * (1 - 0.8 * day);
    }
    this.map?.triggerRepaint();
  }

  tick(now) {
    // aviation beacon blink
    if (this.mahogany) this.mahogany.userData.beacon.visible = Math.floor(now / 700) % 2 === 0;
    if (!this.train) return;
    // Train timetable on a 4-minute loop: run in, dwell 30 s at Kwasa Sentral, run out; alternate direction.
    const CYCLE = 240, t = ((now - this.t0) / 1000) % (CYCLE * 2), dirForward = t < CYCLE, tt = t % CYCLE;
    const V = 16, DWELL = 30, approach = Math.min(this.stationS, this.path.length - this.stationS) - 10;
    const runT = 2 * approach / V, acc = V / runT;           // brake from V to 0 over the approach
    let s;
    if (tt < runT) s = this.stationS - approach + V * tt - 0.5 * acc * tt * tt;
    else if (tt < runT + DWELL) s = this.stationS;
    else if (tt < 2 * runT + DWELL) { const u = tt - runT - DWELL; s = this.stationS + 0.5 * acc * u * u; }
    else { this.train.visible = false; return; }
    s = Math.max(0, Math.min(this.path.length, s));
    if (!dirForward) s = this.stationS * 2 - s;
    this.train.visible = s > 0 && s < this.path.length;
    const p = this.path.at(s);
    this.train.position.set(p.x, p.y, RAIL_Z);
    this.train.rotation.z = p.ang + (dirForward ? 0 : Math.PI);
  }

  render(gl, matrix) {
    this.tick(performance.now());
    this.camera.projectionMatrix = new THREE.Matrix4().fromArray(matrix).multiply(this.base);
    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
    this.map.triggerRepaint();
  }
}
