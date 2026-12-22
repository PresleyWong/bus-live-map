// Procedural 3D city feeder bus rendered with three.js inside a MapLibre custom layer.
// Local frame: x = east (m), y = north (m), z = up (m). The bus faces +y before rotation.

const L = 12, W = 2.55, H = 3.15;          // real-world size in metres
const AXLE_F = 3.4, AXLE_R = -2.8, WHEEL_R = 0.52, FLOOR = 0.38;

function permute(geo) {
  // shape (X = forward, Y = up) extruded along Z (= width) -> local (y = forward, z = up, x = width)
  geo.applyMatrix4(new THREE.Matrix4().set(0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1));
  return geo;
}

function sideProfile(len, h, rTopF, rTopR, rBot, arches) {
  // Body side silhouette with wheel arches, centred on length.
  const s = new THREE.Shape(), x0 = -len / 2, x1 = len / 2;
  s.moveTo(x0 + rBot, FLOOR);
  for (const ax of arches) { // wheel arch cut-outs along the bottom edge
    s.lineTo(ax - WHEEL_R - 0.12, FLOOR);
    s.absarc(ax, FLOOR - 0.05, WHEEL_R + 0.12, Math.PI, 0, true);
  }
  s.lineTo(x1 - rBot, FLOOR);
  s.quadraticCurveTo(x1, FLOOR, x1, FLOOR + rBot);
  s.lineTo(x1, h - rTopF);
  s.quadraticCurveTo(x1, h, x1 - rTopF, h);
  s.lineTo(x0 + rTopR, h);
  s.quadraticCurveTo(x0, h, x0, h - rTopR);
  s.lineTo(x0, FLOOR + rBot);
  s.quadraticCurveTo(x0, FLOOR, x0 + rBot, FLOOR);
  return s;
}

function extrudeSide(shape, width, bevel = 0.06) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: width - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 10 });
  g.translate(0, 0, -(width - bevel * 2) / 2);
  return permute(g);
}

function box(w, l, h, mat, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, l, h), mat);
  m.position.set(x, y, z);
  return m;
}

function face(mesh, nx, ny, nz = 0) {
  mesh.up.set(0, 0, 1);
  mesh.lookAt(mesh.position.x + nx, mesh.position.y + ny, mesh.position.z + nz);
}

function signTexture(text, sub) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#0a0a0a'; g.fillRect(0, 0, 512, 64);
  g.fillStyle = '#ffb21a'; g.shadowColor = '#ff9900'; g.shadowBlur = 10;
  g.font = 'bold 44px "Space Grotesk", Arial, sans-serif'; g.textBaseline = 'middle';
  g.fillText(text, 14, 34);
  if (sub) { g.font = 'bold 28px Arial, sans-serif'; g.fillText(sub, 150, 34); }
  // LED dot matrix look
  g.shadowBlur = 0; g.fillStyle = 'rgba(0,0,0,.35)';
  for (let y = 0; y < 64; y += 4) g.fillRect(0, y, 512, 1);
  for (let x = 0; x < 512; x += 4) g.fillRect(x, 0, 1, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

function makeMaterials(route) {
  const std = (o) => new THREE.MeshStandardMaterial(o);
  return {
    paint: std({ color: 0xf4f6f8, roughness: 0.35, metalness: 0.15 }),
    paintNext: std({ color: 0xff9500, roughness: 0.35, metalness: 0.05 }),
    paintLost: std({ color: 0x8a93a6, roughness: 0.6, metalness: 0.05 }),
    glass: std({ color: 0x0b1726, roughness: 0.08, metalness: 0.7, emissive: 0x2a4a6a, emissiveIntensity: 0.55 }),
    glassLost: std({ color: 0x1a2130, roughness: 0.2, metalness: 0.4 }),
    red: std({ color: 0xe4002b, roughness: 0.4, metalness: 0.1, emissive: 0x3a0008 }),
    blue: std({ color: 0x0057b8, roughness: 0.4, metalness: 0.1, emissive: 0x00102a }),
    amber: std({ color: 0xffb020, roughness: 0.3, emissive: 0xff8a00, emissiveIntensity: 0.6 }),
    dark: std({ color: 0x1c1f26, roughness: 0.8 }),
    tyre: std({ color: 0x121212, roughness: 0.9 }),
    hub: std({ color: 0xd0d6e0, roughness: 0.25, metalness: 0.6, emissive: 0x222831 }),
    head: std({ color: 0xffffff, emissive: 0xfff4d6, emissiveIntensity: 2.2 }),
    tail: std({ color: 0xff2030, emissive: 0xff1020, emissiveIntensity: 1.6 }),
    off: std({ color: 0x444a55, roughness: 0.5 }),
    sign: std({ map: signTexture(route, 'KWASA SENTRAL'), emissive: 0xffffff, emissiveMap: signTexture(route, 'KWASA SENTRAL'), emissiveIntensity: 1.1 }),
    signRear: std({ map: signTexture(route), emissive: 0xffffff, emissiveMap: signTexture(route), emissiveIntensity: 1.1 }),
    beam: new THREE.MeshBasicMaterial({ color: 0xfff1c4, transparent: true, opacity: 0.07, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
  };
}

function buildBus(M) {
  const bus = new THREE.Group();
  const parts = { paint: [], glass: [], lights: [], accent: [] };

  // main body shell
  const body = new THREE.Mesh(extrudeSide(sideProfile(L, H - 0.12, 0.42, 0.3, 0.18, [AXLE_F, AXLE_R]), W), M.paint);
  bus.add(body); parts.paint.push(body);

  // continuous tinted window band along both sides, slightly proud of the body
  const winShape = new THREE.Shape();
  const wx0 = -L / 2 + 0.55, wx1 = L / 2 - 0.25, wz0 = 1.38, wz1 = H - 0.38;
  winShape.moveTo(wx0, wz0); winShape.lineTo(wx1 - 0.25, wz0); winShape.lineTo(wx1, wz0 + 0.35); winShape.lineTo(wx1, wz1);
  winShape.lineTo(wx0, wz1); winShape.lineTo(wx0, wz0);
  const band = new THREE.Mesh(extrudeSide(winShape, W + 0.03, 0.01), M.glass);
  bus.add(band); parts.glass.push(band);

  // window pillars (black vertical mullions)
  for (let y = -L / 2 + 1.6; y < L / 2 - 1.2; y += 1.45) {
    for (const sx of [-1, 1]) bus.add(box(0.04, 0.09, wz1 - wz0, M.dark, sx * (W / 2 + 0.025), y, (wz0 + wz1) / 2));
  }

  // big wrap-around windscreen
  const ws = box(W - 0.16, 0.06, 1.6, M.glass, 0, L / 2 + 0.07, 1.95); ws.rotation.x = -0.05; bus.add(ws); parts.glass.push(ws);
  const rw = box(W - 0.5, 0.06, 0.9, M.glass, 0, -L / 2 - 0.07, 2.2); bus.add(rw); parts.glass.push(rw);

  // doors on the kerb (left) side: front and middle, glazed full height
  for (const [y, w] of [[L / 2 - 1.25, 1.1], [0.45, 1.25]]) {
    const d = box(0.05, w, 2.25, M.glass, -W / 2 - 0.02, y, 0.38 + 1.13); bus.add(d); parts.glass.push(d);
    bus.add(box(0.06, 0.04, 2.25, M.dark, -W / 2 - 0.03, y, 1.51));
  }

  // livery: red sweep + blue underline along the skirt
  for (const sx of [-1, 1]) {
    const r = box(0.03, L - 1.2, 0.16, M.red, sx * (W / 2 + 0.03), -0.3, 1.18); bus.add(r); parts.accent.push(r);
    const b = box(0.03, L - 2.2, 0.08, M.blue, sx * (W / 2 + 0.03), -0.6, 0.98); bus.add(b); parts.accent.push(b);
  }
  // front bumper + nose stripe
  bus.add(box(W - 0.1, 0.18, 0.38, M.dark, 0, L / 2 + 0.08, 0.55));
  const ns = box(W - 0.3, 0.04, 0.1, M.red, 0, L / 2 + 0.09, 1.08); bus.add(ns); parts.accent.push(ns);
  bus.add(box(W - 0.1, 0.16, 0.34, M.dark, 0, -L / 2 - 0.08, 0.55));

  // destination signs (LED)
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.4, 0.3), M.sign);
  sign.position.set(0, L / 2 + 0.1, H - 0.3); face(sign, 0, 1); bus.add(sign); parts.lights.push(sign);
  const signR = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.22), M.signRear);
  signR.position.set(0, -L / 2 - 0.1, H - 0.5); face(signR, 0, -1); bus.add(signR); parts.lights.push(signR);
  const sideSign = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.22), M.sign);
  sideSign.position.set(-W / 2 - 0.05, L / 2 - 2.4, H - 0.55); face(sideSign, -1, 0); bus.add(sideSign); parts.lights.push(sideSign);

  // head / tail lights
  for (const sx of [-1, 1]) {
    const hl = box(0.42, 0.06, 0.16, M.head, sx * (W / 2 - 0.38), L / 2 + 0.1, 0.85); bus.add(hl); parts.lights.push(hl);
    const tl = box(0.16, 0.06, 0.5, M.tail, sx * (W / 2 - 0.16), -L / 2 - 0.1, 1.05); bus.add(tl); parts.lights.push(tl);
    // wing mirrors on arms
    bus.add(box(0.5, 0.04, 0.04, M.dark, sx * (W / 2 + 0.22), L / 2 - 0.05, 2.45));
    bus.add(box(0.1, 0.16, 0.42, M.dark, sx * (W / 2 + 0.47), L / 2 - 0.05, 2.25));
  }
  // headlight beams on the road (subtle)
  const beamShape = new THREE.Shape(); beamShape.moveTo(-1.1, 0); beamShape.lineTo(1.1, 0); beamShape.lineTo(2.2, 6); beamShape.lineTo(-2.2, 6);
  const beam = new THREE.Mesh(new THREE.ShapeGeometry(beamShape), M.beam); beam.position.set(0, L / 2 + 0.15, 0.06); bus.add(beam); parts.lights.push(beam);

  // roof: air-con pod and roof hatch
  const ac = new THREE.Mesh(extrudeSide(sideProfile(3.2, 0.32, 0.14, 0.14, 0.01, []), 1.9, 0.08), M.paint);
  ac.position.set(0, 0.6, H - 0.12 - FLOOR); bus.add(ac); parts.paint.push(ac);
  bus.add(box(0.9, 0.8, 0.06, M.dark, 0, -3.3, H - 0.1));
  for (let i = -1.2; i <= 1.2; i += 0.4) bus.add(box(1.7, 0.05, 0.02, M.dark, 0, 0.6 + i, H + 0.22 - 0.12 + 0.01));

  // wheels
  for (const y of [AXLE_F, AXLE_R]) for (const sx of [-1, 1]) {
    const t = new THREE.Mesh(new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.32, 20), M.tyre);
    t.rotation.z = Math.PI / 2; t.position.set(sx * (W / 2 - 0.14), y, WHEEL_R); bus.add(t);
    const h = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.36, 16), M.hub);
    h.rotation.z = Math.PI / 2; h.position.copy(t.position); bus.add(h);
  }
  // dark underside fill
  bus.add(box(W - 0.3, L - 0.6, 0.3, M.dark, 0, 0, 0.32));
  return bus;
}

export class BusLayer {
  setSun(dir, day) {
    if (!this.sun) return;
    if (dir[2] > 0.03) { this.sun.position.set(dir[0] * 200, dir[1] * 200, dir[2] * 200); this.sun.intensity = 1.3 + 1.2 * Math.min(1, dir[2] * 2); }
    else { this.sun.position.set(-40, -60, 120); this.sun.intensity = 1.5; }
    this.hemi.intensity = 1.6 + 0.5 * day; this.fill.intensity = 0.6 * (1 - 0.5 * day);
  }

  constructor(route, origin) {
    this.id = 'bus-3d'; this.type = 'custom'; this.renderingMode = '3d';
    this.route = route; this.origin = origin; this.buses = new Map();
  }

  onAdd(map, gl) {
    this.map = map;
    this.camera = new THREE.Camera();
    this.scene = new THREE.Scene();
    this.hemi = new THREE.HemisphereLight(0xcfe3ff, 0x1a2233, 1.6); this.scene.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(-40, -60, 120); this.scene.add(sun);
    const fill = this.fill = new THREE.DirectionalLight(0x88aaff, 0.6); fill.position.set(60, 80, 40); this.scene.add(fill);
    this.M = makeMaterials(this.route);
    this.template = buildBus(this.M);
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    const mc = maplibregl.MercatorCoordinate.fromLngLat(this.origin, 0);
    this.s = mc.meterInMercatorCoordinateUnits();
    this.base = new THREE.Matrix4().makeTranslation(mc.x, mc.y, mc.z).scale(new THREE.Vector3(this.s, -this.s, this.s));
  }

  /** list: [{id, lon, lat, bearing, scale, lost, next}] */
  update(list) {
    const seen = new Set();
    const mo = maplibregl.MercatorCoordinate.fromLngLat(this.origin, 0);
    for (const b of list) {
      seen.add(b.id);
      let g = this.buses.get(b.id);
      if (!g) { g = this.template.clone(true); this.scene.add(g); this.buses.set(b.id, g); }
      const m = maplibregl.MercatorCoordinate.fromLngLat([b.lon, b.lat], 0);
      g.position.set((m.x - mo.x) / this.s, -(m.y - mo.y) / this.s, 0);
      g.rotation.set(0, 0, -b.bearing * Math.PI / 180);
      g.scale.setScalar(b.scale);
      const look = b.lost ? 'lost' : b.next ? 'next' : 'live';
      if (g.userData.look !== look) this.setLook(g, look);
    }
    for (const [id, g] of this.buses) if (!seen.has(id)) { this.scene.remove(g); this.buses.delete(id); }
    this.map?.triggerRepaint();
  }

  /** 'live' (white), 'next' (orange: the one you are waiting for) or 'lost' (grey, lights off). */
  setLook(g, look) {
    g.userData.look = look;
    const M = this.M;
    g.traverse(o => {
      if (!o.isMesh) return;
      const base = o.userData.baseMat || (o.userData.baseMat = o.material);
      if (look !== 'lost') { o.material = look === 'next' && base === M.paint ? M.paintNext : base; o.visible = true; return; }
      if (base === M.paint) o.material = M.paintLost;
      else if (base === M.glass) o.material = M.glassLost;
      else if ([M.head, M.tail, M.sign, M.signRear, M.red, M.blue].includes(base)) o.material = M.off;
      else if (base === M.beam) o.visible = false;
    });
  }

  render(gl, matrix) {
    const m = new THREE.Matrix4().fromArray(matrix.defaultProjectionData ? matrix.defaultProjectionData.mainMatrix : matrix);
    this.camera.projectionMatrix = m.multiply(this.base);
    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
  }
}
