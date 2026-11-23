// three.js view of a World: terrain, water, forests, gates, springs, clouds
// and rain. Reads the world each frame; never changes it.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { stormIntensity } from '../core/climate.ts';
import { PLANT } from '../core/params.ts';
import type { World } from '../core/world.ts';
import { type Overlay, terrainColors, waterColor } from './colors.ts';

/** Scene units per metre of height. A cell (10 m) is one unit, so this is 2× vertical exaggeration. */
export const VS = 0.2;
const MAX_TREES = 40000;
const MAX_GATES = 4000;
const MAX_SPRINGS = 200;
const MAX_CLOUDS = 240;
const RAIN_DROPS = 5000;

export class View {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private world!: World;
  private n = 0;
  private terrain!: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
  private water!: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private trees: THREE.InstancedMesh;
  private gates: THREE.InstancedMesh;
  private springs: THREE.InstancedMesh;
  private clouds: THREE.InstancedMesh;
  private rain: THREE.LineSegments;
  private rainPos = new Float32Array(RAIN_DROPS * 6);
  private rainCol = new Float32Array(RAIN_DROPS * 6);
  private drops = new Float32Array(RAIN_DROPS * 4); // x, z, y, kind(0 rain, 1 snow)
  private cursor: THREE.LineLoop;
  private cursorPos = new Float32Array(65 * 3);
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private lastTerrainVersion = -1;
  private lastPlantVersion = -1;
  private frame = 0;
  private wetSurf = new Float32Array(0);
  private skyColor = new THREE.Color();
  showClouds = true;
  overlay: Overlay = 'none';

  private container: HTMLElement;

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(45, 1, 1, 3000);
    this.camera.position.set(0, 150, 250);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 12, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = 1.48;
    this.controls.minDistance = 12;
    this.controls.maxDistance = 700;
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.controls.keys = { LEFT: 'ArrowLeft', UP: 'ArrowUp', RIGHT: 'ArrowRight', BOTTOM: 'ArrowDown' };
    this.controls.listenToKeyEvents(window);
    this.controls.keyPanSpeed = 14;

    this.scene.background = new THREE.Color(0x9fc3da);
    this.scene.fog = new THREE.Fog(0x9fc3da, 400, 1100);
    this.hemi = new THREE.HemisphereLight(0xdfeeff, 0x5a4a35, 1.1);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff3dd, 2.0);
    this.sun.position.set(-160, 220, 90);
    this.scene.add(this.sun);

    // Forest: one low-poly cone per forested cell.
    const cone = new THREE.ConeGeometry(0.55, 1, 6);
    cone.translate(0, 0.5, 0);
    this.trees = new THREE.InstancedMesh(cone, new THREE.MeshLambertMaterial({ color: 0xffffff }), MAX_TREES);
    this.trees.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.trees.count = 0;
    this.trees.frustumCulled = false;
    this.scene.add(this.trees);

    const box = new THREE.BoxGeometry(1, 1, 1);
    box.translate(0, 0.5, 0);
    this.gates = new THREE.InstancedMesh(box, new THREE.MeshLambertMaterial({ color: 0xffffff }), MAX_GATES);
    this.gates.count = 0;
    this.gates.frustumCulled = false;
    this.scene.add(this.gates);

    const cyl = new THREE.CylinderGeometry(0.7, 1.1, 1, 10);
    cyl.translate(0, 0.5, 0);
    this.springs = new THREE.InstancedMesh(cyl, new THREE.MeshStandardMaterial({ color: 0x7fe0ff, emissive: 0x1f6f9f, roughness: 0.3 }), MAX_SPRINGS);
    this.springs.count = 0;
    this.springs.frustumCulled = false;
    this.scene.add(this.springs);

    const puff = new THREE.IcosahedronGeometry(1, 1);
    this.clouds = new THREE.InstancedMesh(
      puff,
      new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.62, depthWrite: false }),
      MAX_CLOUDS,
    );
    this.clouds.count = 0;
    this.clouds.frustumCulled = false;
    this.clouds.renderOrder = 3;
    this.scene.add(this.clouds);

    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3).setUsage(THREE.DynamicDrawUsage));
    rg.setAttribute('color', new THREE.BufferAttribute(this.rainCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false }));
    this.rain.frustumCulled = false;
    this.rain.renderOrder = 4;
    this.scene.add(this.rain);
    for (let k = 0; k < RAIN_DROPS; k++) this.drops[k * 4 + 2] = -1e9; // all need spawning

    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.BufferAttribute(this.cursorPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.cursor = new THREE.LineLoop(cg, new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9 }));
    this.cursor.renderOrder = 10;
    this.cursor.frustumCulled = false;
    this.cursor.visible = false;
    this.scene.add(this.cursor);

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(container);
    this.resize();
  }

  resize(): void {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setWorld(w: World): void {
    this.world = w;
    if (w.n !== this.n) {
      this.n = w.n;
      if (this.terrain) {
        this.scene.remove(this.terrain, this.water);
        this.terrain.geometry.dispose();
        this.water.geometry.dispose();
      }
      const n = w.n;
      const idx = new Uint32Array((n - 1) * (n - 1) * 6);
      let k = 0;
      for (let y = 0; y < n - 1; y++) {
        for (let x = 0; x < n - 1; x++) {
          const a = y * n + x;
          const b = a + 1;
          const c = a + n;
          const d = c + 1;
          idx[k++] = a; idx[k++] = c; idx[k++] = b;
          idx[k++] = b; idx[k++] = c; idx[k++] = d;
        }
      }
      const mk = (colorSize: number) => {
        const g = new THREE.BufferGeometry();
        const pos = new Float32Array(n * n * 3);
        for (let y = 0; y < n; y++) {
          for (let x = 0; x < n; x++) {
            const i = y * n + x;
            pos[i * 3] = x - (n - 1) / 2;
            pos[i * 3 + 2] = y - (n - 1) / 2;
          }
        }
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * n * 3), 3).setUsage(THREE.DynamicDrawUsage));
        g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * n * colorSize), colorSize).setUsage(THREE.DynamicDrawUsage));
        g.setIndex(new THREE.BufferAttribute(idx, 1));
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), n);
        return g;
      };
      this.terrain = new THREE.Mesh(mk(3), new THREE.MeshLambertMaterial({ vertexColors: true }));
      this.water = new THREE.Mesh(
        mk(4),
        new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, roughness: 0.18, metalness: 0.05, depthWrite: false }),
      );
      this.water.renderOrder = 2;
      this.scene.add(this.terrain, this.water);
      this.wetSurf = new Float32Array(n * n);
      const s = n / 256;
      this.camera.position.set(0, 150 * s, 250 * s);
      this.controls.target.set(0, 12, 0);
      this.controls.maxDistance = 700 * s;
    }
    this.lastTerrainVersion = -1;
    this.lastPlantVersion = -1;
  }

  /** Update every mesh from the world. Call once per animation frame. */
  update(dtReal: number): void {
    const w = this.world;
    this.frame++;
    this.updateTerrain(w);
    this.updateWater(w);
    if (w.plantVersion !== this.lastPlantVersion || w.terrainVersion !== this.lastTerrainVersion || this.frame % 30 === 0) {
      this.updateTrees(w);
      this.lastPlantVersion = w.plantVersion;
    }
    this.updateMarkers(w);
    this.updateSky(w);
    this.updateClouds(w);
    this.updateRain(w, dtReal);
    this.lastTerrainVersion = w.terrainVersion;
  }

  render(): void {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  private updateTerrain(w: World): void {
    const n = w.n;
    const geo = this.terrain.geometry;
    const pos = geo.attributes.position.array as Float32Array;
    const nor = geo.attributes.normal.array as Float32Array;
    const col = geo.attributes.color.array as Float32Array;
    const { rock, soil } = w;
    // Heights change slowly (erosion), so refresh shape every few frames unless edited.
    const edited = w.terrainVersion !== this.lastTerrainVersion;
    if (edited || this.frame % 6 === 0) {
      for (let i = 0; i < w.size; i++) pos[i * 3 + 1] = (rock[i] + soil[i]) * VS;
      normals(pos, nor, n);
      geo.attributes.position.needsUpdate = true;
      geo.attributes.normal.needsUpdate = true;
    }
    if (edited || this.frame % 3 === 0) {
      terrainColors(w, this.overlay, col);
      geo.attributes.color.needsUpdate = true;
    }
  }

  private updateWater(w: World): void {
    const n = w.n;
    const geo = this.water.geometry;
    const pos = geo.attributes.position.array as Float32Array;
    const nor = geo.attributes.normal.array as Float32Array;
    const col = geo.attributes.color.array as Float32Array;
    const { rock, soil, water } = w;
    const ws = this.wetSurf;
    const MIN = 0.03;
    for (let i = 0; i < w.size; i++) {
      const d = water[i];
      const g = rock[i] + soil[i];
      if (d > MIN) {
        ws[i] = (g + d) * VS + 0.03;
        waterColor(w, i, this.overlay, col, i * 4);
      } else {
        ws[i] = -1e9;
      }
    }
    // Dry vertices next to water take the highest neighbouring water level, so
    // the surface meets the bank cleanly instead of sagging to the ground.
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const i = y * n + x;
        const o = i * 3;
        if (ws[i] > -1e8) {
          pos[o + 1] = ws[i];
          continue;
        }
        let best = -1e9;
        let bj = -1;
        if (x > 0 && ws[i - 1] > best) { best = ws[i - 1]; bj = i - 1; }
        if (x < n - 1 && ws[i + 1] > best) { best = ws[i + 1]; bj = i + 1; }
        if (y > 0 && ws[i - n] > best) { best = ws[i - n]; bj = i - n; }
        if (y < n - 1 && ws[i + n] > best) { best = ws[i + n]; bj = i + n; }
        const gy = (rock[i] + soil[i]) * VS;
        if (bj >= 0) {
          pos[o + 1] = Math.min(best, gy + 0.02);
          col[i * 4] = col[bj * 4];
          col[i * 4 + 1] = col[bj * 4 + 1];
          col[i * 4 + 2] = col[bj * 4 + 2];
          col[i * 4 + 3] = col[bj * 4 + 3];
        } else {
          pos[o + 1] = gy - 0.4;
          col[i * 4 + 3] = 0;
        }
      }
    }
    normals(pos, nor, n);
    geo.attributes.position.needsUpdate = true;
    geo.attributes.normal.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
  }

  private updateTrees(w: World): void {
    const n = w.n;
    const arr = this.trees.instanceMatrix.array as Float32Array;
    const colors = new THREE.Color();
    let k = 0;
    const half = (n - 1) / 2;
    for (let i = 0; i < w.size && k < MAX_TREES; i++) {
      if (w.plant[i] !== PLANT.TREE) continue;
      const x = i % n;
      const y = (i - x) / n;
      const h = ((i * 2654435761) >>> 0) / 4294967296;
      const b = Math.min(1, w.bio[i]);
      const sx = 0.45 + 0.75 * b;
      const sy = (1.1 + 2.4 * b) * (0.8 + 0.4 * h);
      const o = k * 16;
      arr[o] = sx; arr[o + 1] = 0; arr[o + 2] = 0; arr[o + 3] = 0;
      arr[o + 4] = 0; arr[o + 5] = sy; arr[o + 6] = 0; arr[o + 7] = 0;
      arr[o + 8] = 0; arr[o + 9] = 0; arr[o + 10] = sx; arr[o + 11] = 0;
      arr[o + 12] = x - half + (h - 0.5) * 0.6;
      arr[o + 13] = (w.rock[i] + w.soil[i]) * VS - 0.1;
      arr[o + 14] = y - half + (((h * 7.3) % 1) - 0.5) * 0.6;
      arr[o + 15] = 1;
      const st = Math.min(1, w.stress[i] / 30);
      const sn = Math.min(1, w.snow[i] / 0.03);
      colors.setRGB(0.13 + 0.1 * h + 0.35 * st, 0.3 + 0.12 * h + 0.1 * st, 0.12 + 0.05 * h);
      if (sn > 0) colors.lerp(new THREE.Color(0.92, 0.95, 1), sn * 0.75);
      this.trees.setColorAt(k, colors);
      k++;
    }
    this.trees.count = k;
    this.trees.instanceMatrix.needsUpdate = true;
    if (this.trees.instanceColor) this.trees.instanceColor.needsUpdate = true;
  }

  private updateMarkers(w: World): void {
    const n = w.n;
    const half = (n - 1) / 2;
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    let k = 0;
    for (let i = 0; i < w.size && k < MAX_GATES; i++) {
      const id = w.gateId[i];
      if (!id) continue;
      const x = i % n;
      const y = (i - x) / n;
      const g = (w.rock[i] + w.soil[i]) * VS;
      const top = w.gateTop[i] * VS;
      const open = w.gates[id - 1].open;
      if (open) {
        // Raised plate above the water.
        m.makeScale(0.96, 0.5, 0.96).setPosition(x - half, top, y - half);
        c.setHex(0xc9a227);
      } else {
        m.makeScale(0.96, Math.max(0.2, top - g + 0.1), 0.96).setPosition(x - half, g - 0.1, y - half);
        c.setHex(0x8a5a2b);
      }
      this.gates.setMatrixAt(k, m);
      this.gates.setColorAt(k, c);
      k++;
    }
    this.gates.count = k;
    this.gates.instanceMatrix.needsUpdate = true;
    if (this.gates.instanceColor) this.gates.instanceColor.needsUpdate = true;

    k = 0;
    const pulse = 1 + 0.15 * Math.sin(this.frame * 0.15);
    for (const s of w.springs) {
      if (k >= MAX_SPRINGS) break;
      const i = s.y * n + s.x;
      const g = (w.rock[i] + w.soil[i] + w.water[i]) * VS;
      const r = Math.min(2.2, 0.6 + Math.sqrt(s.rate) * 0.15);
      m.makeScale(r * pulse, 1.4, r * pulse).setPosition(s.x - half, g, s.y - half);
      this.springs.setMatrixAt(k++, m);
    }
    this.springs.count = k;
    this.springs.instanceMatrix.needsUpdate = true;
  }

  private updateSky(w: World): void {
    let cover = 0;
    for (const s of w.weather.storms) cover += Math.min(1, stormIntensity(s) / 120) * 0.35;
    cover = Math.min(1, cover + w.weather.drizzle / 12);
    const T = w.airTemp;
    const clear = T < 0 ? [0.72, 0.8, 0.88] : [0.62, 0.77, 0.88];
    const grey = [0.47, 0.51, 0.55];
    this.skyColor.setRGB(
      clear[0] + (grey[0] - clear[0]) * cover,
      clear[1] + (grey[1] - clear[1]) * cover,
      clear[2] + (grey[2] - clear[2]) * cover,
      THREE.SRGBColorSpace,
    );
    (this.scene.background as THREE.Color).copy(this.skyColor);
    (this.scene.fog as THREE.Fog).color.copy(this.skyColor);
    this.sun.intensity = 2.1 - 1.1 * cover;
  }

  private updateClouds(w: World): void {
    const n = w.n;
    const half = (n - 1) / 2;
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    let k = 0;
    if (this.showClouds) {
      w.weather.storms.forEach((s, si) => {
        const inten = stormIntensity(s);
        const a = Math.min(1, inten / 60);
        if (a < 0.03) return;
        const R = s.radius;
        for (let p = 0; p < 9 && k < MAX_CLOUDS; p++) {
          const h1 = Math.sin(si * 12.9898 + p * 78.233) * 43758.5453;
          const r1 = h1 - Math.floor(h1);
          const h2 = Math.sin(si * 39.346 + p * 11.135) * 24634.6345;
          const r2 = h2 - Math.floor(h2);
          const ang = r1 * Math.PI * 2;
          const dist = p === 0 ? 0 : R * (0.25 + 0.55 * r2);
          const size = R * (0.55 - 0.25 * (dist / R)) * (0.4 + 0.6 * a);
          m.makeScale(size, size * 0.32, size).setPosition(
            s.x + Math.cos(ang) * dist - half,
            95 + r2 * 10,
            s.y + Math.sin(ang) * dist - half,
          );
          const shade = 1 - 0.5 * Math.min(1, inten / 250);
          c.setRGB(shade, shade, shade * 1.03);
          this.clouds.setMatrixAt(k, m);
          this.clouds.setColorAt(k, c);
          k++;
        }
      });
    }
    this.clouds.count = k;
    this.clouds.instanceMatrix.needsUpdate = true;
    if (this.clouds.instanceColor) this.clouds.instanceColor.needsUpdate = true;
  }

  private updateRain(w: World, dt: number): void {
    const n = w.n;
    const half = (n - 1) / 2;
    const storms = w.weather.storms;
    // Weights for where a drop starts: each storm, plus the whole-map drizzle.
    const weights: number[] = [];
    let total = 0;
    for (const s of storms) {
      const v = Math.max(0, stormIntensity(s)) * s.radius * s.radius * Math.PI;
      weights.push(v);
      total += v;
    }
    const drizzleW = w.weather.drizzle * n * n * 0.5;
    total += drizzleW;
    // Total precipitation sets how many drops are visible.
    const active = Math.min(RAIN_DROPS, Math.floor(Math.sqrt(total) * 3));
    const d = this.drops;
    const pos = this.rainPos;
    const col = this.rainCol;
    const lapse = w.climate.lapse / 100;
    for (let k = 0; k < active; k++) {
      const o = k * 4;
      let x = d[o];
      let z = d[o + 1];
      let y = d[o + 2];
      const snow = d[o + 3] > 0.5;
      const fall = snow ? 14 : 90;
      y -= fall * dt;
      const gx = Math.max(0, Math.min(n - 1, Math.round(x)));
      const gz = Math.max(0, Math.min(n - 1, Math.round(z)));
      const gi = gz * n + gx;
      const ground = (w.rock[gi] + w.soil[gi] + w.water[gi]) * VS;
      if (y < ground || y < -1e8) {
        // Respawn
        let r = Math.random() * total;
        let placed = false;
        for (let si = 0; si < storms.length; si++) {
          r -= weights[si];
          if (r <= 0) {
            const s = storms[si];
            const a = Math.random() * Math.PI * 2;
            const rr = s.radius * Math.sqrt(-Math.log(Math.max(1e-6, Math.random()))) * 0.8;
            x = s.x + Math.cos(a) * rr;
            z = s.y + Math.sin(a) * rr;
            placed = true;
            break;
          }
        }
        if (!placed) {
          x = Math.random() * n;
          z = Math.random() * n;
        }
        y = 70 + Math.random() * 30;
        const xi = Math.max(0, Math.min(n - 1, Math.round(x)));
        const zi = Math.max(0, Math.min(n - 1, Math.round(z)));
        const ii = zi * n + xi;
        const g = w.rock[ii] + w.soil[ii];
        const T = w.airTemp - lapse * Math.max(0, g);
        d[o + 3] = T < w.params.snowTemp ? 1 : 0;
      }
      d[o] = x;
      d[o + 1] = z;
      d[o + 2] = y;
      const p = k * 6;
      const len = d[o + 3] > 0.5 ? 0.35 : 2.2;
      pos[p] = x - half; pos[p + 1] = y; pos[p + 2] = z - half;
      pos[p + 3] = x - half + 0.15; pos[p + 4] = y + len; pos[p + 5] = z - half;
      const cc = d[o + 3] > 0.5 ? 1 : 0.75;
      col[p] = cc; col[p + 1] = cc; col[p + 2] = 1;
      col[p + 3] = cc; col[p + 4] = cc; col[p + 5] = 1;
    }
    const g = this.rain.geometry;
    g.setDrawRange(0, active * 2);
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
  }

  /** Brush ring that follows the ground. */
  setCursor(cx: number, cy: number, radius: number, visible: boolean, color = 0xffffff): void {
    this.cursor.visible = visible;
    if (!visible) return;
    const w = this.world;
    const n = w.n;
    const half = (n - 1) / 2;
    const R = Math.max(0.6, radius);
    for (let k = 0; k < 64; k++) {
      const a = (k / 64) * Math.PI * 2;
      const x = cx + Math.cos(a) * R;
      const y = cy + Math.sin(a) * R;
      const h = this.surfaceAt(x, y);
      this.cursorPos[k * 3] = x - half;
      this.cursorPos[k * 3 + 1] = h * VS + 0.3;
      this.cursorPos[k * 3 + 2] = y - half;
    }
    this.cursor.geometry.setDrawRange(0, 64);
    this.cursor.geometry.attributes.position.needsUpdate = true;
    (this.cursor.material as THREE.LineBasicMaterial).color.setHex(color);
  }

  /** Ground + water height (m) at fractional cell coordinates. */
  surfaceAt(x: number, y: number): number {
    const w = this.world;
    const n = w.n;
    const cx = Math.max(0, Math.min(n - 1.001, x));
    const cy = Math.max(0, Math.min(n - 1.001, y));
    const x0 = Math.floor(cx);
    const y0 = Math.floor(cy);
    const tx = cx - x0;
    const ty = cy - y0;
    const h = (i: number) => w.rock[i] + w.soil[i] + w.water[i];
    const i = y0 * n + x0;
    const a = h(i);
    const b = h(i + 1);
    const c = h(i + n);
    const d = h(i + n + 1);
    return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
  }

  /** Cell coordinates under a screen point, by marching the ray over the heightfield. */
  pick(clientX: number, clientY: number): { x: number; y: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const o = ray.ray.origin;
    const dir = ray.ray.direction;
    const n = this.world.n;
    const half = (n - 1) / 2;
    const step = 0.4;
    let prevT = 0;
    let prevAbove = true;
    for (let t = 0; t < 2500; t += step) {
      const px = o.x + dir.x * t + half;
      const pz = o.z + dir.z * t + half;
      const py = o.y + dir.y * t;
      const inside = px >= 0 && pz >= 0 && px <= n - 1 && pz <= n - 1;
      if (!inside) {
        prevT = t;
        prevAbove = true;
        continue;
      }
      const above = py > this.surfaceAt(px, pz) * VS;
      if (!above && prevAbove) {
        // Bisect between prevT and t.
        let lo = prevT;
        let hi = t;
        for (let k = 0; k < 16; k++) {
          const mid = (lo + hi) / 2;
          const mx = o.x + dir.x * mid + half;
          const mz = o.z + dir.z * mid + half;
          const my = o.y + dir.y * mid;
          if (my > this.surfaceAt(mx, mz) * VS) lo = mid;
          else hi = mid;
        }
        return { x: o.x + dir.x * hi + half, y: o.z + dir.z * hi + half };
      }
      prevAbove = above;
      prevT = t;
      if (py < -50) break;
    }
    return null;
  }
}

function normals(pos: Float32Array, nor: Float32Array, n: number): void {
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const hl = pos[(x > 0 ? i - 1 : i) * 3 + 1];
      const hr = pos[(x < n - 1 ? i + 1 : i) * 3 + 1];
      const hu = pos[(y > 0 ? i - n : i) * 3 + 1];
      const hd = pos[(y < n - 1 ? i + n : i) * 3 + 1];
      let nx = hl - hr;
      let ny = 2;
      let nz = hu - hd;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= inv; ny *= inv; nz *= inv;
      nor[i * 3] = nx;
      nor[i * 3 + 1] = ny;
      nor[i * 3 + 2] = nz;
    }
  }
}
