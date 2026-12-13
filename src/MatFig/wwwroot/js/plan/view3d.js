// The plan of a floor in 3D (docs/EDITOR.md, view3d.js): walls with their openings, floors with a texture per covering, the furniture of furniture3d.js,
// soft light with shadows and an environment for reflections; three cameras (orbit = the dollhouse, top, walk) with animated changes; pictures (snapshot).
//
//   const view = await createView3d(host, store, { readonly, onSelect: id => {}, onStatus: text => {} });
//
// Units: the plan is in centimetres, the scene in metres. The plan's (x, y) is (x, height, y) here: y of the plan is z of three.js. North (−y of the plan) is −z.
import * as THREE from '/lib/three/three.module.js';
import { OrbitControls } from '/lib/three/addons/OrbitControls.js';
import { RoomEnvironment } from '/lib/three/addons/RoomEnvironment.js';
import { createFurnitureKit } from './furniture3d.js';
import {
  planBounds, wallLength, wallDir, wallNormal, wallHeight, openingSpan, wallsAt, roomAt, labelPoint, isDoor, flooring, polygonArea, bounds,
} from './model.js';
import { t } from './texts.js';
import { paintFloor, paintWall } from './textures.js';

const CM = 0.01;
const EYE = 1.6;                 // eye height in walk mode, m
const WALK_RADIUS = 0.22;        // how close one may come to a wall, m
const CUTAWAY = 100;             // the height of the walls with the cut-away on, cm
const SLAB = 0.03;               // the thickness of a floor, m
const PLATE_MARGIN = 0.5;        // the base plate around the plan, m
const ORBIT_FOV = 38, TOP_FOV = 28, WALK_FOV = 62, WALK_FOV_PORTRAIT = 78;
const AO_WIDTH = 0.34;           // the soft shade on the floor along a wall, m
const EXPOSURE = 0.92, EXPOSURE_WALK = 1.32;

/** A black gradient on a transparent canvas: 'linear' (dark at the top edge, for the floor along a wall) or 'radial' (a soft blob under furniture). */
function gradientTexture(kind) {
  const c = document.createElement('canvas');
  c.width = kind === 'linear' ? 4 : 128;
  c.height = 128;
  const g = c.getContext('2d');
  if (kind === 'linear') {
    const grad = g.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0, 'rgba(0,0,0,0.26)');
    grad.addColorStop(0.35, 'rgba(0,0,0,0.1)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, c.width, 128);
  } else {
    const grad = g.createRadialGradient(64, 64, 20, 64, 64, 64);
    grad.addColorStop(0, 'rgba(0,0,0,0.3)');
    grad.addColorStop(0.6, 'rgba(0,0,0,0.14)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const easeInOut = x => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const isTouch = () => window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window;
const safeColor = (value, fallback) => (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback);

/** A view that does nothing (no WebGL): the editor keeps working in 2D. */
function inertView(host, message) {
  const note = document.createElement('div');
  note.className = 'mr3d__message';
  note.textContent = message;
  host.append(note);
  const noop = () => {};
  return {
    mode: 'orbit', available: false, setMode: noop, setSun: noop, setCutaway: noop, resetCamera: noop, focusSelection: noop, activate: noop, resize: noop,
    snapshot: () => Promise.reject(new Error(message)), destroy: () => note.remove(),
  };
}

export async function createView3d(host, store, options = {}) {
  const opts = { readonly: false, onSelect: null, onStatus: () => {}, ...options };
  host.classList.add('mr3d');

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch {
    return inertView(host, t('Js.Plan3d.NoWebgl'));
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = EXPOSURE;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.className = 'mr3d__canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', t('Js.Plan3d.Canvas'));
  canvas.tabIndex = 0;
  host.append(canvas);

  const empty = document.createElement('div');
  empty.className = 'mr3d__empty';
  empty.hidden = true;
  empty.textContent = t('Js.Plan3d.Empty');
  host.append(empty);

  // ---- scene, light, environment --------------------------------------------------------------------------------------------------------

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  scene.environment = environment;
  scene.environmentIntensity = 0.38;

  const hemi = new THREE.HemisphereLight('#dfeaf7', '#b9a78f', 0.55);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fff4e5', 2.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.025;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.ShadowMaterial({ opacity: 0.16 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.1;
  ground.receiveShadow = true;
  scene.add(ground);

  const camera = new THREE.PerspectiveCamera(ORBIT_FOV, 1, 0.05, 600);
  camera.position.set(8, 9, 12);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.screenSpacePanning = true;
  controls.maxPolarAngle = 1.48;
  controls.minDistance = 0.8;
  controls.maxDistance = 120;
  controls.addEventListener('change', () => { needsRender = true; });

  const kit = createFurnitureKit();
  const wallMaterials = new Map();
  const floorMaterials = new Map();
  const openingMaterials = new Map();
  let planGroup = new THREE.Group();
  const selectionGroup = new THREE.Group();
  scene.add(planGroup, selectionGroup);

  let objectsById = new Map();     // id → { kind, object, box (local Box3) | pts }
  let pickables = [];
  let solidSegments = [];          // walk mode: the walls one cannot pass, in metres: [{ a: [x, z], b: [x, z], r }]
  let roomsMeters = [];            // walk mode: [{ id, pts (m), area }]
  let ceilings = [];               // shown only in walk mode
  let center = new THREE.Vector3();
  let radius = 5;
  let planBox = null;

  let mode = 'orbit';
  let cutaway = false;
  let sunHour = 15;
  let active = true;
  let needsRender = true;
  let raf = 0;
  let tween = null;
  let framed = false;
  let lastBuild = 0;
  let buildTimer = 0;
  let destroyed = false;

  // ---- materials ---------------------------------------------------------------------------------------------------------------------

  /** A plain material for the cut ends of a wall. */
  function wallMaterial(color) {
    let m = wallMaterials.get(color);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color, roughness: 0.93, metalness: 0 });
      wallMaterials.set(color, m);
    }
    return m;
  }

  /** The material of a wall finish in a colour (textures.js paints it; the pattern has its real size through the UVs of the wall faces, in metres). */
  function finishMaterial(finish, color) {
    const key = finish + '|' + color;
    let m = wallMaterials.get(key);
    if (!m) {
      const tex = paintWall(finish, color);
      const map = new THREE.CanvasTexture(tex.canvas);
      map.colorSpace = THREE.SRGBColorSpace;
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 1);
      map.repeat.set(1 / tex.tileX, 1 / tex.tileY);
      m = new THREE.MeshStandardMaterial({ map, roughness: tex.roughness, metalness: 0 });
      wallMaterials.set(key, m);
    }
    return m;
  }

  const capMaterial = new THREE.MeshStandardMaterial({ color: '#66615a', roughness: 0.85 });
  // soft darkening on the floor along the walls and under the furniture: cheap stand-ins for ambient occlusion
  const aoMaterial = new THREE.MeshBasicMaterial({ map: gradientTexture('linear'), transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const blobMaterial = new THREE.MeshBasicMaterial({ map: gradientTexture('radial'), transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -3 });
  const ceilingMaterial = new THREE.MeshStandardMaterial({ color: '#fbfaf8', roughness: 0.95 });
  const plateMaterial = new THREE.MeshStandardMaterial({ color: '#e8e5df', roughness: 0.96 });
  const slabSideMaterial = new THREE.MeshStandardMaterial({ color: '#d9d5ce', roughness: 0.9 });

  function openingMaterial(kind) {
    let m = openingMaterials.get(kind);
    if (m) { return m; }
    switch (kind) {
      case 'frame': m = new THREE.MeshStandardMaterial({ color: '#f6f5f2', roughness: 0.38 }); break;
      case 'leaf': m = new THREE.MeshStandardMaterial({ color: '#f1efea', roughness: 0.42 }); break;
      case 'handle': m = new THREE.MeshStandardMaterial({ color: '#b9bdc3', roughness: 0.25, metalness: 0.95 }); break;
      case 'glass': m = new THREE.MeshPhysicalMaterial({ color: '#d4e6ee', roughness: 0.03, metalness: 0, transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide, envMapIntensity: 1.4 }); break;
      case 'sill': m = new THREE.MeshStandardMaterial({ color: '#e7e3dc', roughness: 0.4 }); break;
      case 'outerSill': m = new THREE.MeshStandardMaterial({ color: '#6c6f74', roughness: 0.4, metalness: 0.6 }); break;
      case 'track': m = new THREE.MeshStandardMaterial({ color: '#8d9197', roughness: 0.3, metalness: 0.9 }); break;
      default: m = new THREE.MeshStandardMaterial({ color: '#ffffff' });
    }
    openingMaterials.set(kind, m);
    return m;
  }

  function floorMaterial(id) {
    let m = floorMaterials.get(id);
    if (m) { return m; }
    const tex = paintFloor(id, flooring(id).color);
    const map = new THREE.CanvasTexture(tex.canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 1);
    map.repeat.set(1 / tex.tileX, 1 / tex.tileY);
    m = new THREE.MeshStandardMaterial({ map, roughness: tex.roughness, metalness: 0 });
    floorMaterials.set(id, m);
    return m;
  }

  // ---- building the scene -------------------------------------------------------------------------------------------------------------

  function disposeGroup(group) {
    group.traverse(o => {
      if (o.geometry && !o.geometry.userData?.shared) { o.geometry.dispose(); }
      const list = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of list) { if (m.userData?.perBuild) { m.dispose(); } }
    });
  }

  /** How far an end of a wall reaches beyond its centre point so that corners close: half the thickness of the thickest other wall ending there. */
  function jointExtension(plan, wall, end) {
    let ext = 0;
    for (const { wall: other } of wallsAt(plan, wall[end], 2)) {
      if (other.id !== wall.id) { ext = Math.max(ext, (other.t || 12) / 2); }
    }
    return ext;
  }

  /**
   * The finish of the wall face towards a side (+1 = the normal side, "n"; −1 = "o") at a distance along the wall: the wall's own finish of that side, else the
   * finish and colour of the room there, else the outside plaster.
   */
  function faceFinish(plan, wall, along, side) {
    const d = wallDir(wall), n = wallNormal(wall);
    const off = (wall.t || 12) / 2 + 8;
    const p = [wall.a[0] + d[0] * along + n[0] * off * side, wall.a[1] + d[1] * along + n[1] * off * side];
    const room = roomAt(plan, p);
    const own = wall.sides?.[side > 0 ? 'n' : 'o'];
    if (own && own.finish) { return { finish: own.finish, color: safeColor(own.color, '#f3f0ea'), room }; }
    return room ? { finish: room.finish || 'paint', color: safeColor(room.wall, '#f3f0ea'), room } : { finish: 'plaster', color: '#f4f2ee', room: null };
  }

  /** UVs of the two long faces in metres of the wall (x along the wall from a, y up): patterns run on across the pieces around the openings. */
  function wallFaceUvs(g, offsetX, offsetY) {
    const pos = g.attributes.position, uv = g.attributes.uv;
    for (let i = 16; i < 24; i++) {
      const x = pos.getX(i) + offsetX, y = pos.getY(i) + offsetY;
      uv.setXY(i, i < 20 ? x : -x, y);
    }
    uv.needsUpdate = true;
  }

  function build() {
    if (destroyed) { return; }
    lastBuild = performance.now();
    const plan = store.plan;
    const ceiling = store.floor?.ceiling || 250;
    disposeGroup(planGroup);
    scene.remove(planGroup);
    planGroup = new THREE.Group();
    objectsById = new Map();
    pickables = [];
    solidSegments = [];
    roomsMeters = [];
    ceilings = [];

    const b = planBounds(plan);
    planBox = b;
    empty.hidden = !!b;
    if (b) {
      center.set((b.minX + b.maxX) / 2 * CM, 0, (b.minY + b.maxY) / 2 * CM);
      // the sphere around everything: the plan with its plate, and the walls standing up from it
      radius = Math.max(2, Math.hypot(b.width / 2 * CM + PLATE_MARGIN, b.height / 2 * CM + PLATE_MARGIN, (store.floor?.ceiling || 250) * CM * 0.6));
      buildPlate(b);
    }
    for (const room of plan.rooms) { buildFloor(room); }
    for (const wall of plan.walls) { buildWall(plan, wall, ceiling); }
    for (const item of plan.items) { buildItem(item, ceiling); }

    scene.add(planGroup);
    planGroup.updateMatrixWorld(true);
    fitSun();
    updateSelection();
    if (b && !framed) { framed = true; applyPose(defaultPose(mode)); }
    needsRender = true;
  }

  function buildPlate(b) {
    const x0 = b.minX * CM - PLATE_MARGIN, x1 = b.maxX * CM + PLATE_MARGIN, z0 = b.minY * CM - PLATE_MARGIN, z1 = b.maxY * CM + PLATE_MARGIN;
    const r = Math.min(0.35, (x1 - x0) / 4, (z1 - z0) / 4);
    const s = new THREE.Shape();
    // shape coordinates are (x, −z): see buildFloor
    s.moveTo(x0 + r, -z0);
    s.lineTo(x1 - r, -z0); s.quadraticCurveTo(x1, -z0, x1, -z0 - r);
    s.lineTo(x1, -z1 + r); s.quadraticCurveTo(x1, -z1, x1 - r, -z1);
    s.lineTo(x0 + r, -z1); s.quadraticCurveTo(x0, -z1, x0, -z1 + r);
    s.lineTo(x0, -z0 - r); s.quadraticCurveTo(x0, -z0, x0 + r, -z0);
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 2, curveSegments: 6 });
    g.rotateX(-Math.PI / 2);
    const plate = new THREE.Mesh(g, plateMaterial);
    plate.position.y = -SLAB - 0.05 - 0.009;
    plate.receiveShadow = true;
    plate.castShadow = true;
    planGroup.add(plate);
  }

  function buildFloor(room) {
    if (!Array.isArray(room.pts) || room.pts.length < 3) { return; }
    const shape = new THREE.Shape(room.pts.map(p => new THREE.Vector2(p[0] * CM, -p[1] * CM)));
    const g = new THREE.ExtrudeGeometry(shape, { depth: SLAB, bevelEnabled: false, curveSegments: 4 });
    g.rotateX(-Math.PI / 2);
    const mat = floorMaterial(room.floor || 'oak');
    const floor = new THREE.Mesh(g, [mat, slabSideMaterial]);
    floor.position.y = -SLAB;
    floor.receiveShadow = true;
    floor.userData.pickId = room.id;
    planGroup.add(floor);
    pickables.push(floor);
    // the ceiling: only while walking (from outside it would hide the rooms)
    const cg = new THREE.ShapeGeometry(new THREE.Shape(room.pts.map(p => new THREE.Vector2(p[0] * CM, p[1] * CM))));
    cg.rotateX(Math.PI / 2);
    const ceiling = new THREE.Mesh(cg, ceilingMaterial);
    ceiling.position.y = (store.floor?.ceiling || 250) * CM;
    ceiling.castShadow = true;
    ceiling.receiveShadow = true;
    ceiling.visible = mode === 'walk' && !cutaway && !tween;
    ceilings.push(ceiling);
    planGroup.add(ceiling);
    const pts = room.pts.map(p => [p[0] * CM, p[1] * CM]);
    objectsById.set(room.id, { kind: 'room', object: floor, pts });
    roomsMeters.push({ id: room.id, pts, area: polygonArea(room.pts), label: labelPoint(room.pts) });
  }

  function buildWall(plan, wall, ceiling) {
    const len = wallLength(wall);
    if (len < 1) { return; }
    const T = Math.max(1, wall.t || 12) * CM;
    const fullH = wallHeight(wall, ceiling);
    const H = Math.min(fullH, cutaway ? CUTAWAY : fullH) * CM;
    const extA = jointExtension(plan, wall, 'a');
    const extB = jointExtension(plan, wall, 'b');
    const angle = Math.atan2(wall.b[1] - wall.a[1], wall.b[0] - wall.a[0]);

    const group = new THREE.Group();
    group.position.set(wall.a[0] * CM, 0, wall.a[1] * CM);
    group.rotation.y = -angle;
    group.userData.pickId = wall.id;
    planGroup.add(group);

    const piece = (u0, u1, y0, y1) => {
      if (u1 - u0 < 0.1 || y1 - y0 < 0.001) { return; }
      const mid = (u0 + u1) / 2;
      const plus = faceFinish(plan, wall, mid, 1);
      const minus = faceFinish(plan, wall, mid, -1);
      const w = (u1 - u0) * CM;
      const bottom = y0 <= 0 ? -SLAB : y0 * CM;
      const top = y1 * CM;
      const g = new THREE.BoxGeometry(w, top - bottom, T);
      wallFaceUvs(g, mid * CM, (bottom + top) / 2);
      const end = wallMaterial('#f4f2ee');
      const mesh = new THREE.Mesh(g, [end, end, capMaterial, end, finishMaterial(plus.finish, plus.color), finishMaterial(minus.finish, minus.color)]);
      mesh.userData.wallFaces = true;
      mesh.position.set(mid * CM, (bottom + top) / 2, 0);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.pickId = wall.id;
      group.add(mesh);
      pickables.push(mesh);
      if (y0 <= 0) {
        for (const [side, face] of [[1, plus], [-1, minus]]) {
          if (!face.room) { continue; }
          const strip = new THREE.Mesh(new THREE.PlaneGeometry(w, AO_WIDTH).rotateX(-Math.PI / 2), aoMaterial);
          strip.position.set(mid * CM, 0.002, side * (T / 2 + AO_WIDTH / 2));
          if (side < 0) { strip.rotation.y = Math.PI; }
          strip.renderOrder = 1;
          group.add(strip);
        }
      }
    };

    const ops = plan.openings.filter(o => o.wall === wall.id).map(o => ({ o, ...openingSpan(wall, o) })).sort((p, q) => p.start - q.start);
    const Hcm = H / CM;
    // solid parts between the openings, from the extended start to the extended end
    let cursor = -extA;
    for (const op of ops) {
      if (op.start > cursor) { piece(cursor, op.start, 0, Hcm); }
      cursor = Math.max(cursor, op.end);
    }
    if (len + extB > cursor) { piece(cursor, len + extB, 0, Hcm); }
    // above and below every opening
    for (const op of ops) {
      const sill = Math.max(0, op.o.sill || 0);
      const top = sill + (op.o.h || 210);
      if (sill > 0) { piece(op.start, op.end, 0, Math.min(sill, Hcm)); }
      if (top < Hcm) { piece(op.start, op.end, top, Hcm); }
      buildOpening(plan, wall, group, op, T, Hcm);
    }

    // walk mode: the solid parts (doors and plain openings are passable)
    let solidFrom = -extA;
    const passable = ops.filter(op => isDoor(op.o.type) && (op.o.sill || 0) < 5).sort((p, q) => p.start - q.start);
    const d = wallDir(wall);
    const at = u => [(wall.a[0] + d[0] * u) * CM, (wall.a[1] + d[1] * u) * CM];
    for (const op of passable) {
      if (op.start > solidFrom) { solidSegments.push({ a: at(solidFrom), b: at(op.start), r: T / 2 }); }
      solidFrom = Math.max(solidFrom, op.end);
    }
    if (len + extB > solidFrom) { solidSegments.push({ a: at(solidFrom), b: at(len + extB), r: T / 2 }); }

    objectsById.set(wall.id, { kind: 'wall', object: group, box: new THREE.Box3(new THREE.Vector3(-extA * CM, -SLAB, -T / 2), new THREE.Vector3((len + extB) * CM, H, T / 2)) });
  }

  /** The frame, the leaf or the glass of one opening, in the frame of its wall (x along the wall from a, z towards the normal). */
  function buildOpening(plan, wall, wallGroup, op, T, Hcm) {
    const o = op.o;
    const group = new THREE.Group();
    group.userData.pickId = o.id;
    wallGroup.add(group);
    const s = op.start * CM, e = op.end * CM, w = e - s;
    const sill = Math.max(0, o.sill || 0) * CM;
    const fullTop = sill + (o.h || 210) * CM;
    const cut = Hcm * CM;
    const top = Math.min(fullTop, cut);
    const add = (geometry, material, x, y, z, { cast = true } = {}) => {
      const m = new THREE.Mesh(geometry, material);
      m.position.set(x, y, z);
      m.castShadow = cast;
      m.receiveShadow = true;
      m.userData.pickId = o.id;
      group.add(m);
      pickables.push(m);
      return m;
    };
    const boxAt = (bw, bh, bd, x, y0, z, material, cast = true) => (bw > 0.001 && bh > 0.001 ? add(new THREE.BoxGeometry(bw, bh, bd), material, x, y0 + bh / 2, z, { cast }) : null);
    const frame = openingMaterial('frame');
    objectsById.set(o.id, { kind: 'opening', object: wallGroup, box: new THREE.Box3(new THREE.Vector3(s, sill, -T / 2 - 0.02), new THREE.Vector3(e, top, T / 2 + 0.02)) });

    if (o.type === 'opening') { return; }
    const swing = o.flip ? -1 : 1;             // the side the leaf opens to: +1 = the normal side
    const hingeAtA = !o.side;

    if (isDoor(o.type)) {
      const ft = 0.05, depth = T + 0.02;
      boxAt(ft, top - Math.max(0, sill), depth, s + ft / 2, sill, 0, frame);
      boxAt(ft, top - Math.max(0, sill), depth, e - ft / 2, sill, 0, frame);
      if (fullTop <= cut) { boxAt(w, ft, depth, (s + e) / 2, fullTop - ft, 0, frame); }
      const leafH = Math.min(fullTop - ft - 0.01, cut) - sill;
      if (fullTop > cut || leafH <= 0.05) { return; }
      const clear = w - 2 * ft - 0.006;
      const handle = openingMaterial('handle');
      const leafMat = openingMaterial('leaf');
      const makeLeaf = (width, hingeX, dir, angle) => {
        const pivot = new THREE.Group();
        pivot.position.set(hingeX, sill + 0.005, swing * (T / 2 - 0.025));
        pivot.rotation.y = -angle * dir * swing;
        group.add(pivot);
        const leaf = new THREE.Mesh(new THREE.BoxGeometry(width, leafH, 0.04), leafMat);
        leaf.position.set(dir * width / 2, leafH / 2, 0);
        leaf.castShadow = true; leaf.receiveShadow = true; leaf.userData.pickId = o.id;
        pivot.add(leaf);
        pickables.push(leaf);
        for (const side of [-1, 1]) {
          const lever = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.018, 0.018), handle);
          lever.position.set(dir * (width - 0.08), 1.02 - 0.005, side * 0.04);
          lever.userData.pickId = o.id;
          pivot.add(lever);
        }
      };
      if (o.type === 'door') {
        makeLeaf(clear, hingeAtA ? s + ft + 0.003 : e - ft - 0.003, hingeAtA ? 1 : -1, THREE.MathUtils.degToRad(28));
      } else if (o.type === 'doubleDoor') {
        makeLeaf(clear / 2, s + ft + 0.003, 1, THREE.MathUtils.degToRad(24));
        makeLeaf(clear / 2, e - ft - 0.003, -1, THREE.MathUtils.degToRad(24));
      } else if (o.type === 'slidingDoor') {
        // the panel runs on the face of the wall on the swing side and stands a little more than half open
        const pw = clear * 0.55 + 0.04;
        const z = swing * (T / 2 + 0.03);
        const openTowards = hingeAtA ? 1 : -1;
        const cx = (s + e) / 2 + openTowards * (clear * 0.5);
        const panel = boxAt(pw, leafH, 0.035, cx, sill, z, leafMat);
        if (panel) { panel.position.y += 0.005; }
        const glassMat = openingMaterial('glass');
        boxAt(pw * 0.55, leafH * 0.7, 0.037, cx, sill + leafH * 0.18, z, glassMat, false);
        boxAt(clear * 1.6, 0.03, 0.04, (s + e) / 2 + openTowards * clear * 0.3, sill + leafH + 0.01, z, openingMaterial('track'));
        boxAt(0.02, 0.14, 0.02, cx - openTowards * (pw / 2 - 0.05), sill + 0.95, z + swing * 0.025, handle);
      }
      return;
    }

    // windows: a frame in the middle of the wall, glass, a mullion when wide, a sill inside and outside
    const ft = 0.06, depth = Math.min(T, 0.08);
    const y0 = sill, y1 = top;
    if (y1 - y0 < 0.02) { return; }
    boxAt(ft, y1 - y0, depth, s + ft / 2, y0, 0, frame);
    boxAt(ft, y1 - y0, depth, e - ft / 2, y0, 0, frame);
    boxAt(w, ft, depth, (s + e) / 2, y0, 0, frame);
    if (fullTop <= cut) { boxAt(w, ft, depth, (s + e) / 2, y1 - ft, 0, frame); }
    const parts = w > 1.3 ? 3 : w > 0.75 ? 2 : 1;
    for (let i = 1; i < parts; i++) { boxAt(ft * 0.8, y1 - y0, depth, s + (w / parts) * i, y0, 0, frame); }
    if (o.type === 'windowFloor' && fullTop <= cut && y1 - y0 > 1.6) { boxAt(w, ft * 0.7, depth, (s + e) / 2, y0 + 0.9, 0, frame); }
    const glass = openingMaterial('glass');
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(Math.max(0.01, w - ft * 2), Math.max(0.01, y1 - y0 - ft * (fullTop <= cut ? 2 : 1))), glass);
    pane.position.set((s + e) / 2, y0 + ft + (y1 - y0 - ft * (fullTop <= cut ? 2 : 1)) / 2, 0);
    pane.userData.pickId = o.id;
    pane.renderOrder = 2;
    group.add(pane);
    pickables.push(pane);
    if (sill > 0.05) {
      const mid = (op.start + op.end) / 2;
      const plus = faceFinish(plan, wall, mid, 1).room;
      const minus = faceFinish(plan, wall, mid, -1).room;
      if (plus && !minus) { sills(1); } else if (minus && !plus) { sills(-1); } else if (plus && minus) { boxAt(w + 0.04, 0.02, T / 2 + 0.03, (s + e) / 2, sill - 0.02, T / 4 + 0.015, openingMaterial('sill')); }
    }
    function sills(inside) {
      boxAt(w + 0.06, 0.025, T / 2 + 0.04, (s + e) / 2, sill - 0.025, inside * (T / 4 + 0.02), openingMaterial('sill'));
      boxAt(w + 0.04, 0.012, T / 2 + 0.05, (s + e) / 2, sill - 0.03, -inside * (T / 4 + 0.025), openingMaterial('outerSill'));
    }
  }

  function buildItem(item, ceiling) {
    const elev = Math.max(0, item.elev || 0);
    if (cutaway && elev >= CUTAWAY) { return; }
    const group = kit.build(item, { ceiling: ceiling * CM });
    const box = new THREE.Box3().setFromObject(group);
    if (elev < 5 && (item.h || 0) > 4) {
      const blob = new THREE.Mesh(new THREE.PlaneGeometry(item.w * CM + 0.16, item.d * CM + 0.16).rotateX(-Math.PI / 2), blobMaterial);
      blob.position.y = 0.003;
      blob.renderOrder = 1;
      blob.userData.noPick = true;
      group.add(blob);
    }
    group.position.set(item.x * CM, elev * CM, item.y * CM);
    group.rotation.y = -(item.r || 0) * Math.PI / 180;
    group.userData.pickId = item.id;
    planGroup.add(group);
    group.traverse(o => { if (o.isMesh && !o.userData.noPick) { pickables.push(o); } });
    objectsById.set(item.id, { kind: 'item', object: group, box });
  }

  // ---- the sun -------------------------------------------------------------------------------------------------------------------------

  function sunDirection() {
    const day = (clamp(sunHour, 6, 20) - 6) / 14;
    const azimuth = -Math.PI / 2 + day * Math.PI;                         // east → south → west
    const elevation = THREE.MathUtils.degToRad(7 + Math.sin(day * Math.PI) * 52);
    return { dir: new THREE.Vector3(-Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.cos(azimuth) * Math.cos(elevation)), elevation };
  }

  function fitSun() {
    const { dir, elevation } = sunDirection();
    // a low sun throws long shadows: the shadow camera moves with them (away from the sun) and grows by half of their length
    const shadowLength = Math.min(radius * 2.5, 2.8 / Math.tan(elevation));
    const away = new THREE.Vector3(-dir.x, 0, -dir.z).normalize();
    const focus = center.clone().addScaledVector(away, shadowLength / 2);
    const r = radius + 1.2 + shadowLength / 2;
    sun.target.position.copy(focus);
    sun.position.copy(focus).addScaledVector(dir, r * 3 + 10);
    const cam = sun.shadow.camera;
    cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r;
    cam.near = 0.5; cam.far = r * 6 + 30;
    cam.updateProjectionMatrix();
    const high = clamp(Math.sin(elevation) / Math.sin(THREE.MathUtils.degToRad(59)), 0, 1);
    sun.color.set('#ff9c5a').lerp(new THREE.Color('#fff6ea'), Math.pow(high, 0.55));
    sun.intensity = 1.9 + 1.5 * high;
    hemi.color.set('#ffd2b0').lerp(new THREE.Color('#dfeaf7'), high);
    hemi.groundColor.set('#a8927a').lerp(new THREE.Color('#b9a78f'), high);
    hemi.intensity = 0.42 + 0.16 * high;
    needsRender = true;
  }

  // ---- selection ------------------------------------------------------------------------------------------------------------------------

  function accentColor() {
    const style = getComputedStyle(host);
    const value = (style.getPropertyValue('--mat-accent').trim() || style.getPropertyValue('--mat-app-accent')).trim();
    return /^#[0-9a-fA-F]{3,8}$/.test(value) ? value : '#8b5e3c';
  }

  function clearSelection() {
    selectionGroup.traverse(o => { o.geometry?.dispose(); if (o.material) { o.material.dispose(); } });
    selectionGroup.clear();
  }

  function updateSelection() {
    clearSelection();
    const color = accentColor();
    for (const id of store.selection) {
      const entry = objectsById.get(id);
      if (!entry) { continue; }
      if (entry.kind === 'room') {
        const shape = new THREE.Shape(entry.pts.map(p => new THREE.Vector2(p[0], -p[1])));
        const fill = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.26, depthWrite: false, toneMapped: false }));
        fill.geometry.rotateX(-Math.PI / 2);
        fill.position.y = 0.004;
        fill.renderOrder = 5;
        const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(entry.pts.map(p => new THREE.Vector3(p[0], 0.006, p[1]))),
          new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, toneMapped: false }));
        line.renderOrder = 999;
        selectionGroup.add(fill, line);
        continue;
      }
      entry.object.updateMatrixWorld(true);
      const holder = new THREE.Object3D();
      holder.matrixAutoUpdate = false;
      holder.matrix.copy(entry.object.matrixWorld);
      const size = entry.box.getSize(new THREE.Vector3()).addScalar(0.02);
      const mid = entry.box.getCenter(new THREE.Vector3());
      const geometry = new THREE.BoxGeometry(size.x, size.y, size.z);
      const lines = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, toneMapped: false }));
      lines.position.copy(mid);
      lines.renderOrder = 999;
      const fill = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.12, depthWrite: false, toneMapped: false }));
      fill.position.copy(mid);
      fill.renderOrder = 6;
      holder.add(fill, lines);
      selectionGroup.add(holder);
      selectionGroup.updateMatrixWorld(true);
    }
    needsRender = true;
  }

  // ---- cameras -------------------------------------------------------------------------------------------------------------------------

  const aspect = () => camera.aspect || 1;
  const walkFov = () => (aspect() < 0.9 ? WALK_FOV_PORTRAIT : WALK_FOV);

  function defaultPose(which) {
    if (which === 'top') {
      const b = planBox || { width: 800, height: 600 };
      const halfH = Math.max(b.height * CM / 2, b.width * CM / 2 / aspect()) * 1.18 + 0.4;
      const height = halfH / Math.tan(THREE.MathUtils.degToRad(TOP_FOV / 2));
      return { position: new THREE.Vector3(center.x, height, center.z + 0.001), target: center.clone(), fov: TOP_FOV };
    }
    if (which === 'walk') {
      const start = walkStart();
      return { position: new THREE.Vector3(start.x, EYE, start.z), target: new THREE.Vector3(start.x - Math.sin(start.yaw), EYE - 0.12, start.z - Math.cos(start.yaw)), fov: walkFov(), yaw: start.yaw };
    }
    const fov = ORBIT_FOV;
    // fit the plan into the narrower of the two angles (a phone upright is narrow, not low)
    const half = THREE.MathUtils.degToRad(fov / 2);
    const halfMin = Math.min(half, Math.atan(Math.tan(half) * aspect()));
    const distance = radius / Math.sin(halfMin) * (aspect() < 1 ? 0.9 : 0.86);
    const polar = THREE.MathUtils.degToRad(41), az = THREE.MathUtils.degToRad(28);
    const target = center.clone().setY(0.4);
    const position = new THREE.Vector3(Math.sin(az) * Math.sin(polar), Math.cos(polar), Math.cos(az) * Math.sin(polar)).multiplyScalar(distance).add(target);
    return { position, target, fov };
  }

  /** Where walking starts: the middle of the selected room, else of the largest one, looking along its longer side. */
  function walkStart() {
    const selectedRoom = store.selection.map(id => objectsById.get(id)).find(e => e?.kind === 'room');
    const room = selectedRoom ? roomsMeters.find(r => r.pts === selectedRoom.pts) : [...roomsMeters].sort((p, q) => q.area - p.area)[0];
    if (!room) { return { x: center.x, z: center.z + radius * 0.3, yaw: 0 }; }
    const p = room.label;
    const bb = bounds(room.pts);
    const x = p[0] * CM, z = p[1] * CM;
    // look towards the farther side of the longer extent
    let yaw;
    if (bb.width >= bb.height) { yaw = (bb.maxX - x) > (x - bb.minX) ? -Math.PI / 2 : Math.PI / 2; } else { yaw = (bb.maxY - z) > (z - bb.minY) ? Math.PI : 0; }
    return { x, z, yaw };
  }

  function applyPose(pose) {
    camera.fov = pose.fov;
    camera.updateProjectionMatrix();
    camera.position.copy(pose.position);
    if (mode === 'walk') {
      walk.yaw = pose.yaw ?? walk.yaw;
      walk.pitch = -0.08;
      camera.rotation.set(walk.pitch, walk.yaw, 0, 'YXZ');
    } else {
      controls.target.copy(pose.target);
      camera.lookAt(pose.target);
      controls.update();
    }
    needsRender = true;
  }

  function currentPose() {
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    const target = mode === 'walk' ? camera.position.clone().addScaledVector(dir, 2) : controls.target.clone();
    return { position: camera.position.clone(), target, fov: camera.fov };
  }

  function animateTo(pose, done) {
    const from = currentPose();
    tween = { from, to: pose, start: performance.now(), duration: 750, done };
    controls.enabled = false;
    needsRender = true;
  }

  function stepTween(now) {
    const k = easeInOut(clamp((now - tween.start) / tween.duration, 0, 1));
    const { from, to } = tween;
    camera.position.lerpVectors(from.position, to.position, k);
    const target = new THREE.Vector3().lerpVectors(from.target, to.target, k);
    camera.fov = from.fov + (to.fov - from.fov) * k;
    camera.updateProjectionMatrix();
    camera.lookAt(target);
    if (k >= 1) {
      const finished = tween;
      tween = null;
      applyPose(finished.to);
      controls.enabled = mode !== 'walk';
      finished.done?.();
    }
  }

  function configureControls() {
    if (mode === 'top') {
      controls.enableRotate = false;
      controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
      controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
      controls.minPolarAngle = 0; controls.maxPolarAngle = 0.0001;
    } else {
      controls.enableRotate = true;
      controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
      controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
      controls.minPolarAngle = 0; controls.maxPolarAngle = 1.48;
    }
    controls.maxDistance = Math.max(40, radius * 8);
  }

  function setMode(next, { animate = true } = {}) {
    if (!['orbit', 'walk', 'top'].includes(next)) { return; }
    const previous = mode;
    mode = next;
    host.dataset.mode = next;
    joystick.hidden = !(next === 'walk' && isTouch());
    walk.keys.clear();
    configureControls();
    controls.enabled = false;
    const pose = defaultPose(next);
    // the ceilings appear once the camera is inside (never while it flies through them)
    // inside, the eye adapts: a brighter exposure under the ceilings
    const showCeilings = on => {
      for (const c of ceilings) { c.visible = on && !cutaway; }
      renderer.toneMappingExposure = on ? EXPOSURE_WALK : EXPOSURE;
      scene.environmentIntensity = on ? 0.55 : 0.38;
      needsRender = true;
    };
    if (next !== 'walk') { showCeilings(false); }
    const finish = () => { controls.enabled = mode !== 'walk'; if (mode === 'walk') { showCeilings(true); } };
    if (animate && previous !== next && framed) { animateTo(pose, finish); } else { applyPose(pose); finish(); }
    opts.onStatus(t(next === 'walk' ? (isTouch() ? 'Js.Plan3d.Hint.WalkTouch' : 'Js.Plan3d.Hint.Walk') : next === 'top' ? 'Js.Plan3d.Hint.Top' : 'Js.Plan3d.Hint.Orbit'));
  }

  // ---- walking -------------------------------------------------------------------------------------------------------------------------

  const walk = { yaw: 0, pitch: -0.08, keys: new Set(), stick: { x: 0, y: 0 }, look: null };

  function collides(x, z) {
    for (const s of solidSegments) {
      const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1];
      const len2 = dx * dx + dz * dz;
      const k = len2 === 0 ? 0 : clamp(((x - s.a[0]) * dx + (z - s.a[1]) * dz) / len2, 0, 1);
      const px = s.a[0] + dx * k, pz = s.a[1] + dz * k;
      if (Math.hypot(x - px, z - pz) < s.r + WALK_RADIUS) { return true; }
    }
    return false;
  }

  function moveBy(dx, dz) {
    const p = camera.position;
    if (!collides(p.x + dx, p.z + dz)) { p.x += dx; p.z += dz; return; }
    if (!collides(p.x + dx, p.z)) { p.x += dx; return; }
    if (!collides(p.x, p.z + dz)) { p.z += dz; }
  }

  function stepWalk(dt) {
    const k = walk.keys;
    let forward = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0) - walk.stick.y;
    let strafe = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0) + walk.stick.x;
    const turn = (k.has('arrowleft') ? 1 : 0) - (k.has('arrowright') ? 1 : 0);
    if (turn) { walk.yaw += turn * dt * 1.6; }
    forward = clamp(forward, -1, 1); strafe = clamp(strafe, -1, 1);
    let moved = false;
    if (forward || strafe) {
      const speed = (k.has('shift') ? 2.6 : 1.3) * dt;
      const sin = Math.sin(walk.yaw), cos = Math.cos(walk.yaw);
      moveBy((-sin * forward + cos * strafe) * speed, (-cos * forward - sin * strafe) * speed);
      moved = true;
    }
    if (moved || turn || walk.dirty) {
      walk.dirty = false;
      camera.rotation.set(walk.pitch, walk.yaw, 0, 'YXZ');
      return true;
    }
    return false;
  }

  const joystick = document.createElement('div');
  joystick.className = 'mr3d__joystick';
  joystick.hidden = true;
  joystick.setAttribute('aria-label', t('Js.Plan3d.Joystick'));
  const knob = document.createElement('div');
  knob.className = 'mr3d__knob';
  joystick.append(knob);
  host.append(joystick);

  joystick.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation();
    joystick.setPointerCapture(e.pointerId);
    joystick.dataset.active = 'true';
    const rect = joystick.getBoundingClientRect();
    const move = ev => {
      const r = rect.width / 2;
      let x = (ev.clientX - rect.left - r) / r, y = (ev.clientY - rect.top - r) / r;
      const len = Math.hypot(x, y);
      if (len > 1) { x /= len; y /= len; }
      walk.stick.x = x; walk.stick.y = y;
      knob.style.setProperty('transform', `translate(${x * r * 0.55}px, ${y * r * 0.55}px)`);
    };
    const up = () => {
      walk.stick.x = 0; walk.stick.y = 0;
      knob.style.removeProperty('transform');
      delete joystick.dataset.active;
      joystick.removeEventListener('pointermove', move);
      joystick.removeEventListener('pointerup', up);
      joystick.removeEventListener('pointercancel', up);
    };
    move(e);
    joystick.addEventListener('pointermove', move);
    joystick.addEventListener('pointerup', up);
    joystick.addEventListener('pointercancel', up);
  });

  function isTyping(target) {
    return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
  }

  function onKeyDown(e) {
    if (mode !== 'walk' || !active || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) { return; }
    const key = e.key.toLowerCase();
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(key)) {
      walk.keys.add(key);
      if (key.startsWith('arrow')) { e.preventDefault(); }
    }
  }

  function onKeyUp(e) { walk.keys.delete(e.key.toLowerCase()); if (e.key === 'Shift') { walk.keys.delete('shift'); } }
  const onBlur = () => walk.keys.clear();
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  // ---- pointer: look around (walk), pick (all) -----------------------------------------------------------------------------------------

  const raycaster = new THREE.Raycaster();
  let press = null;

  function pick(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(pickables, false);
    for (const hit of hits) {
      let o = hit.object;
      while (o && !o.userData.pickId) { o = o.parent; }
      if (o) {
        // a long face of a wall: material 4 is the normal side ("n"), 5 the other one ("o")
        const side = hit.object.userData.wallFaces && hit.face ? (hit.face.materialIndex === 4 ? 'n' : hit.face.materialIndex === 5 ? 'o' : null) : null;
        return { id: o.userData.pickId, point: hit.point, side };
      }
    }
    return null;
  }

  canvas.addEventListener('pointerdown', e => {
    press = { x: e.clientX, y: e.clientY, time: performance.now(), id: e.pointerId };
    if (mode === 'walk') {
      canvas.setPointerCapture(e.pointerId);
      walk.look = { x: e.clientX, y: e.clientY };
    }
  });

  canvas.addEventListener('pointermove', e => {
    if (mode !== 'walk' || !walk.look || (press && press.id !== e.pointerId)) { return; }
    const dx = e.clientX - walk.look.x, dy = e.clientY - walk.look.y;
    walk.look = { x: e.clientX, y: e.clientY };
    const speed = e.pointerType === 'touch' ? 0.006 : 0.0045;
    walk.yaw += dx * speed;
    walk.pitch = clamp(walk.pitch + dy * speed, -1.2, 1.2);
    walk.dirty = true;
  });

  const endPress = e => {
    walk.look = null;
    if (!press || press.id !== e.pointerId) { return; }
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    const quick = performance.now() - press.time < 600;
    press = null;
    if (e.type !== 'pointerup' || moved > 6 || !quick) { return; }
    const hit = pick(e.clientX, e.clientY);
    const id = hit ? hit.id : null;
    if (opts.onSelect) { opts.onSelect(id, { side: hit?.side || null }); } else { store.select(id ? [id] : []); }
  };
  canvas.addEventListener('pointerup', endPress);
  canvas.addEventListener('pointercancel', endPress);

  canvas.addEventListener('dblclick', e => {
    const hit = pick(e.clientX, e.clientY);
    if (!hit) { return; }
    if (mode === 'walk') {
      // walk to the point of the floor that was double-clicked
      if (objectsById.get(hit.id)?.kind !== 'room') { return; }
      const to = new THREE.Vector3(hit.point.x, EYE, hit.point.z);
      if (collides(to.x, to.z)) { return; }
      animateTo({ position: to, target: to.clone().add(new THREE.Vector3(-Math.sin(walk.yaw), -0.12, -Math.cos(walk.yaw))), fov: walkFov(), yaw: walk.yaw });
      return;
    }
    const pose = currentPose();
    const offset = pose.position.clone().sub(pose.target);
    animateTo({ position: hit.point.clone().add(offset), target: hit.point.clone(), fov: pose.fov });
  });

  // ---- size and the render loop -------------------------------------------------------------------------------------------------------

  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (w < 2 || h < 2) { return; }
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    if (mode === 'walk' && !tween) { camera.fov = walkFov(); }
    camera.updateProjectionMatrix();
    needsRender = true;
  }
  const observer = new ResizeObserver(resize);
  observer.observe(host);

  let lastFrame = performance.now();
  function frame(now) {
    if (!active || destroyed) { raf = 0; return; }
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    let changed = false;
    if (tween) { stepTween(now); changed = true; } else if (mode === 'walk') { changed = stepWalk(dt); } else { changed = controls.update(); }
    if (changed || needsRender) {
      needsRender = false;
      renderer.render(scene, camera);
    }
  }

  function activate(on) {
    active = !!on;
    if (active && !raf && !destroyed) {
      resize();
      needsRender = true;
      lastFrame = performance.now();
      raf = requestAnimationFrame(frame);
    }
    if (!active) { walk.keys.clear(); }
  }

  // ---- following the store -------------------------------------------------------------------------------------------------------------

  function scheduleBuild(delay) {
    clearTimeout(buildTimer);
    buildTimer = setTimeout(build, delay);
  }

  const unsubscribe = store.subscribe(e => {
    if (e.type === 'plan') {
      if (e.replaced) { framed = false; }
      scheduleBuild(40);
    } else if (e.type === 'preview') {
      const since = performance.now() - lastBuild;
      if (since > 120) { clearTimeout(buildTimer); build(); } else { scheduleBuild(120 - since); }
    } else if (e.type === 'selection') {
      updateSelection();
    } else if (e.type === 'floor') {
      scheduleBuild(40);
    }
  });

  // ---- pictures ------------------------------------------------------------------------------------------------------------------------

  function backgroundTexture() {
    const style = getComputedStyle(host);
    const top = style.getPropertyValue('--mr3d-sky-top').trim() || '#f4f5f7';
    const bottom = style.getPropertyValue('--mr3d-sky-bottom').trim() || '#e4e2de';
    const c = document.createElement('canvas');
    c.width = 4; c.height = 512;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, top);
    grad.addColorStop(1, bottom);
    g.fillStyle = grad;
    g.fillRect(0, 0, 4, 512);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  async function snapshot({ width = 1920, height = 1080 } = {}) {
    if (tween) { stepTween(tween.start + tween.duration); }
    const max = Math.min(renderer.capabilities.maxTextureSize, 8192);
    const k = Math.min(1, max / Math.max(width, height));
    const w = Math.max(16, Math.round(width * k)), h = Math.max(16, Math.round(height * k));
    const previous = { ratio: renderer.getPixelRatio(), aspect: camera.aspect, map: sun.shadow.mapSize.x };
    const size = renderer.getSize(new THREE.Vector2());
    const bg = backgroundTexture();
    selectionGroup.visible = false;
    scene.background = bg;
    const setShadowMap = s => { sun.shadow.map?.dispose(); sun.shadow.map = null; sun.shadow.mapSize.set(s, s); };
    setShadowMap(Math.min(4096, renderer.capabilities.maxTextureSize));
    let url;
    try {
      renderer.setPixelRatio(1);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
      url = canvas.toDataURL('image/png');
    } finally {
      scene.background = null;
      bg.dispose();
      selectionGroup.visible = true;
      setShadowMap(previous.map);
      renderer.setPixelRatio(previous.ratio);
      renderer.setSize(size.x, size.y, false);
      camera.aspect = previous.aspect;
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
    }
    // decoded here: fetch() of a data: address is blocked by the CSP (connect-src 'self')
    const binary = atob(url.slice(url.indexOf(',') + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) { bytes[i] = binary.charCodeAt(i); }
    return new Blob([bytes], { type: 'image/png' });
  }

  // ---- the view ------------------------------------------------------------------------------------------------------------------------

  function focusSelection() {
    const box = new THREE.Box3();
    for (const id of store.selection) {
      const entry = objectsById.get(id);
      if (!entry) { continue; }
      if (entry.kind === 'room') { for (const p of entry.pts) { box.expandByPoint(new THREE.Vector3(p[0], 0, p[1])); box.expandByPoint(new THREE.Vector3(p[0], 1, p[1])); } } else {
        entry.object.updateMatrixWorld(true);
        box.union(entry.box.clone().applyMatrix4(entry.object.matrixWorld));
      }
    }
    if (box.isEmpty()) { return; }
    if (mode === 'walk') { setMode('orbit', { animate: false }); }
    const target = box.getCenter(new THREE.Vector3());
    const r = Math.max(0.8, box.getSize(new THREE.Vector3()).length() / 2);
    const pose = currentPose();
    const dir = pose.position.clone().sub(pose.target).normalize();
    const distance = r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.2;
    animateTo({ position: target.clone().addScaledVector(dir, distance), target, fov: camera.fov });
  }

  function destroy() {
    destroyed = true;
    active = false;
    cancelAnimationFrame(raf);
    clearTimeout(buildTimer);
    unsubscribe();
    observer.disconnect();
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    controls.dispose();
    clearSelection();
    disposeGroup(planGroup);
    kit.dispose();
    for (const m of [...wallMaterials.values(), ...openingMaterials.values()]) { m.map?.dispose(); m.dispose(); }
    for (const m of floorMaterials.values()) { m.map?.dispose(); m.dispose(); }
    capMaterial.dispose(); ceilingMaterial.dispose(); plateMaterial.dispose(); slabSideMaterial.dispose();
    for (const m of [aoMaterial, blobMaterial]) { m.map.dispose(); m.dispose(); }
    ground.geometry.dispose(); ground.material.dispose();
    environment.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove(); empty.remove(); joystick.remove();
    host.classList.remove('mr3d');
  }

  host.dataset.mode = mode;
  configureControls();
  resize();
  build();
  setSunInternal(sunHour);
  activate(true);

  function setSunInternal(hour) {
    sunHour = clamp(Number(hour) || 15, 6, 20);
    fitSun();
  }

  return {
    available: true,
    get mode() { return mode; },
    get sun() { return sunHour; },
    get cutaway() { return cutaway; },
    /** For diagnostics and tests: what the GPU holds and how many frames were drawn. */
    get stats() { return { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, frames: renderer.info.render.frame, calls: renderer.info.render.calls }; },
    setMode: next => setMode(next),
    setSun: hour => setSunInternal(hour),
    setCutaway(on) { cutaway = !!on; build(); },
    resetCamera() { animateTo(defaultPose(mode)); },
    focusSelection,
    activate,
    resize,
    snapshot,
    destroy,
  };
}
