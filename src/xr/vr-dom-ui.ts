// The desktop menus inside VR/AR. The real #content (left) and #panel (right) stay in the page; while
// a session runs they are laid out at a fixed size (body.xr, see climate.css), rasterized onto planes
// ("wings") hinged to the side of the plinth, and controller rays are turned back into clicks, slider
// drags and scrolling on the DOM underneath. Round buttons on the plinth's sides open the wings.
import * as THREE from 'three';
import { getFontEmbedCSS, toCanvas } from 'html-to-image';
import { makeText } from '../ui/cards-vr';

const PX = 0.0012; // metres per CSS pixel on the wings
const VIS_H = 640; // CSS px of a wing shown at once; taller sheets scroll
const WING_ANGLE = 0.5; // rad each wing opens toward the user
const HINGE_X = 0.7; // metres from the plinth centre
const BTN_X = 0.62;
const BTN_Y0 = 0.5; // local y (plinth centre) of the lowest button
const BTN_STEP = 0.088;
const BTN_SIZE = 0.075;
const MAX_TEX = 4096;
const MIN_REDRAW_MS = 250; // a redraw blocks the main thread for a while, so never back to back
const TEX_SCALE = 1.5; // texture pixels per CSS pixel
const SCROLL_SPEED = 900; // CSS px per second at full stick
const INTERACTIVE = 'button,input,select,summary,a[href],label,[role="button"]';
const SVG_PROPS = [
  'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linejoin',
  'stroke-linecap', 'opacity', 'font-size', 'font-weight', 'font-family', 'text-anchor', 'dominant-baseline',
];
// The rasterizer copies computed styles onto every cloned element; copying all ~350 properties was
// the main cost, so only the ones that change how these menus look are listed.
const STYLE_PROPS = [
  'display', 'position', 'top', 'right', 'bottom', 'left', 'z-index', 'box-sizing', 'float',
  'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'flex', 'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis', 'align-items', 'align-self',
  'justify-content', 'justify-items', 'gap', 'row-gap', 'column-gap', 'order',
  'grid-template-columns', 'grid-template-rows', 'grid-column', 'grid-row', 'grid-auto-flow',
  'overflow', 'overflow-x', 'overflow-y', 'visibility', 'opacity', 'transform', 'vertical-align',
  'color', 'background', 'background-color', 'background-image', 'background-size', 'background-position', 'background-repeat',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius', 'outline', 'box-shadow',
  'font', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'font-variant', 'font-variant-numeric',
  'font-variation-settings', 'font-feature-settings', 'font-optical-sizing', 'font-kerning', 'font-synthesis', 'font-language-override',
  'text-rendering', '-webkit-locale', 'line-height', 'letter-spacing', 'word-spacing',
  'text-align', 'text-decoration', 'text-transform', 'text-overflow', 'white-space', 'word-break', 'overflow-wrap',
  'list-style', 'list-style-type', 'table-layout', 'border-collapse', 'border-spacing', 'caption-side',
  'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linejoin', 'stroke-linecap',
  'text-anchor', 'dominant-baseline', 'accent-color', 'appearance', 'object-fit', 'cursor',
];
const GREEN = '#1f4d3a';
const PAPER = '#f6f3ec';

export interface VrDomOptions {
  scene: THREE.Scene;
  plinth: THREE.Object3D;
  content: HTMLElement;
  panel: HTMLElement;
  sections: { id: string; title: string; icon: string }[];
  strokeAttrs: string;
  cogIcon: string;
  showSection(id: string): void;
}

let fontCss: Promise<string> | undefined;

/** One rasterized DOM element shown on a plane. */
class Surface {
  readonly mesh: THREE.Mesh;
  w = 1;
  h = 1;
  visH = 1;
  scroll = 0;
  dirty = true;
  force = false; // redraw even if the menu's HTML looks unchanged (property-only changes: slider values, checkboxes)
  private lastHtml = '';
  busy = false;
  last = 0;
  private tex: THREE.CanvasTexture | null = null;
  private readonly material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false, transparent: true, opacity: 0 });

  private readonly getNode: () => HTMLElement | null;
  private readonly maxVisH: number;
  private readonly anchor: -1 | 0 | 1;

  constructor(getNode: () => HTMLElement | null, maxVisH: number, anchor: -1 | 0 | 1) {
    this.getNode = getNode;
    this.maxVisH = maxVisH;
    this.anchor = anchor;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.material);
    this.mesh.visible = false;
  }

  node(): HTMLElement | null {
    return this.getNode();
  }

  async redraw(inlineSvg: (node: HTMLElement) => void): Promise<void> {
    const node = this.getNode();
    if (!node) return;
    const html = node.outerHTML;
    if (!this.force && html === this.lastHtml && this.tex) return; // nothing visible changed: skip the expensive part
    this.force = false;
    this.lastHtml = html;
    inlineSvg(node);
    const r = node.getBoundingClientRect();
    const w = Math.ceil(r.width);
    const h = Math.ceil(r.height);
    if (w < 2 || h < 2) return;
    const pixelRatio = Math.min(TEX_SCALE, MAX_TEX / h);
    fontCss ??= getFontEmbedCSS(node).catch(() => '');
    const canvas = await toCanvas(node, {
      width: w,
      height: h,
      pixelRatio,
      backgroundColor: PAPER,
      fontEmbedCSS: await fontCss,
      includeStyleProperties: STYLE_PROPS,
      // Skip dialogs (own plane) and hidden sections: cloning the six closed sheets was most of the cost.
      filter: (n) => !(n instanceof HTMLElement) || n === node || !(n instanceof HTMLDialogElement || n.hidden),
      style: { position: 'static', margin: '0', inset: 'auto', transform: 'none', maxHeight: 'none' },
    });
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    this.tex?.dispose();
    this.tex = tex;
    this.material.map = tex;
    this.material.opacity = 1;
    this.material.needsUpdate = true;
    this.w = w;
    this.h = h;
    this.layout();
  }

  /** Sizes the plane and picks the visible window of the texture. */
  layout(): void {
    this.visH = Math.min(this.h, this.maxVisH);
    this.scroll = THREE.MathUtils.clamp(this.scroll, 0, Math.max(0, this.h - this.visH));
    this.mesh.scale.set(this.w * PX, this.visH * PX, 1);
    this.mesh.position.x = (this.anchor * this.w * PX) / 2;
    if (this.tex) {
      this.tex.repeat.set(1, this.visH / this.h);
      this.tex.offset.set(0, 1 - this.visH / this.h - this.scroll / this.h);
    }
  }

  /** Hit uv → CSS pixels inside the node. */
  toCss(uv: THREE.Vector2): { x: number; y: number } {
    const v = this.tex ? this.tex.offset.y + uv.y * this.tex.repeat.y : uv.y;
    return { x: uv.x * this.w, y: (1 - v) * this.h };
  }

  dispose(): void {
    this.tex?.dispose();
    this.tex = null;
    this.material.map = null;
    this.material.opacity = 0;
  }
}

interface Wing {
  group: THREE.Group;
  surface: Surface;
  side: -1 | 1;
  open: number; // 0..1, eased
  target: number;
}

interface Btn {
  mesh: THREE.Mesh;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  icon: string; // inner SVG markup
  label: string;
  fill: boolean; // icon drawn filled (cog) rather than stroked
  active: boolean;
  hover: boolean;
  action: () => void;
}

type Target = { kind: 'btn'; btn: Btn } | { kind: 'surface'; surf: Surface; el: HTMLElement | null };

interface RayState {
  target: Target | null;
  point: THREE.Vector3 | null;
  dist: number;
}

export class VrDomUI {
  readonly group = new THREE.Group();
  private readonly o: VrDomOptions;
  private readonly left: Wing;
  private readonly right: Wing;
  private readonly dialog: Surface;
  private readonly buttons: Btn[] = [];
  private readonly rail = new Map<string, Btn>();
  private readonly cog: Btn;
  private readonly label = makeText('', 0.026, 0xffffff, { anchorX: 'center', anchorY: 'middle' });
  private readonly dots: THREE.Mesh[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly tmp = new THREE.Matrix4();
  private readonly states: RayState[] = [];
  private leftId: string | null = null;
  private drag: { ray: number; el: HTMLInputElement; surf: Surface } | null = null;
  private readonly highlight = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ color: 0xe07a2e, transparent: true, opacity: 0.28, depthTest: false, toneMapped: false }),
  );
  private dialogNode: HTMLElement | null = null;
  private readonly observer: MutationObserver;
  private active = false;

  constructor(o: VrDomOptions) {
    this.o = o;
    // Manrope picks Bulgarian Cyrillic letter forms from the language, which the capture doesn't inherit.
    o.content.lang = o.panel.lang = 'bg';
    this.group.name = 'vr-dom-ui';
    this.group.visible = true;
    o.plinth.add(this.group);

    const wingY = 0.425 + 0.2 + (VIS_H * PX) / 2;
    const mk = (side: -1 | 1, node: HTMLElement): Wing => {
      const group = new THREE.Group();
      group.position.set(side * HINGE_X, wingY, 0.5);
      group.rotation.y = -side * WING_ANGLE;
      const surface = new Surface(() => node, VIS_H, side);
      group.add(surface.mesh);
      group.visible = false;
      this.group.add(group);
      return { group, surface, side, open: 0, target: 0 };
    };
    this.left = mk(-1, o.content);
    this.right = mk(1, o.panel);

    // The dialog plane floats in front of the plate, centred, facing the user.
    this.dialog = new Surface(() => this.dialogNode, 1200, 0);
    this.dialog.mesh.position.set(0, 0.425 + 0.5, 0.75);
    this.group.add(this.dialog.mesh);

    o.sections.forEach((s, i) => {
      const b = this.makeBtn(s.title, s.icon, false, -BTN_X, BTN_Y0 + i * BTN_STEP, () => this.toggleSection(s.id));
      this.rail.set(s.id, b);
    });
    this.cog = this.makeBtn('Настройки', o.cogIcon, true, BTN_X, BTN_Y0, () => this.toggleSettings());

    this.highlight.renderOrder = 9;
    this.highlight.visible = false;
    this.label.outlineWidth = 0.003;
    this.label.outlineColor = 0x141a22;
    this.label.visible = false;
    this.group.add(this.label);

    for (let i = 0; i < 2; i++) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.008, 12, 8), new THREE.MeshBasicMaterial({ color: 0xe07a2e, depthTest: false }));
      dot.renderOrder = 10;
      dot.visible = false;
      o.scene.add(dot);
      this.dots.push(dot);
      this.states.push({ target: null, point: null, dist: 0 });
    }

    this.observer = new MutationObserver((records) => {
      for (const r of records) {
        if (this.left.surface.node()?.contains(r.target)) this.left.surface.dirty = true;
        if (this.right.surface.node()?.contains(r.target)) this.right.surface.dirty = true;
        if (this.dialogNode?.contains(r.target)) this.dialog.dirty = true;
      }
    });
    for (const n of [o.content, o.panel]) this.observer.observe(n, { subtree: true, childList: true, attributes: true, characterData: true });
  }

  /** Session start: lay the menus out at their fixed size and start redrawing. */
  enter(): void {
    this.active = true;
    document.body.classList.add('xr');
    this.closeAll();
    this.group.visible = true;
  }

  exit(): void {
    this.active = false;
    document.body.classList.remove('xr');
    this.closeAll();
    this.highlight.visible = false;
    for (const d of this.dots) d.visible = false;
    for (const s of [this.left.surface, this.right.surface, this.dialog]) s.dispose();
  }

  /** True while any controller points at a menu or button: sticks then scroll instead of moving the model. */
  hovering(): boolean {
    return this.states.some((s) => s.target !== null);
  }

  /** Mouse wheel (emulator / desktop testing): scrolls the menu under the laser, else the open one. */
  wheel(deltaY: number): void {
    const hovered = this.states.find((st) => st.target?.kind === 'surface');
    const s = hovered?.target?.kind === 'surface' ? hovered.target.surf : this.left.target === 1 ? this.left.surface : this.right.surface;
    s.scroll += deltaY;
    s.layout();
  }

  /** Scrolls the menu under the laser; `amount` is the stick deflection × seconds. */
  scroll(amount: number): void {
    for (const st of this.states) {
      if (st.target?.kind !== 'surface') continue;
      const s = st.target.surf;
      s.scroll += amount * SCROLL_SPEED;
      s.layout();
      return;
    }
  }

  /** Trigger pressed on ray `i`. Returns true if the UI took the press (nothing else should react to it). */
  press(i: number): boolean {
    const t = this.states[i]?.target;
    if (!t) return false;
    if (t.kind === 'btn') {
      t.btn.action();
      return true;
    }
    const el = t.el;
    if (el instanceof HTMLInputElement && el.type === 'range') {
      this.drag = { ray: i, el, surf: t.surf };
      this.dragTo(i);
    } else if (el) {
      el.click();
      t.surf.dirty = t.surf.force = true;
    }
    return true;
  }

  release(i: number): void {
    if (this.drag?.ray === i) this.drag = null;
  }

  update(dt: number, rays: THREE.Object3D[]): void {
    if (!this.active) return;

    // An open <dialog> (scenario list, dish details) gets its own plane.
    const dlg = document.querySelector<HTMLElement>('dialog[open]');
    if (dlg !== this.dialogNode) {
      this.dialogNode = dlg;
      if (dlg) dlg.lang = 'bg';
      this.dialog.dirty = this.dialog.force = true;
      if (dlg) this.observer.observe(dlg, { subtree: true, childList: true, attributes: true, characterData: true });
      else {
        this.dialog.mesh.visible = false;
        this.dialog.dispose();
      }
    }

    // Slide the wings.
    for (const w of [this.left, this.right]) {
      w.open += (w.target - w.open) * Math.min(1, dt * 10);
      if (Math.abs(w.target - w.open) < 0.003) w.open = w.target;
      w.group.scale.x = Math.max(w.open, 0.001);
      w.group.visible = w.open > 0.01 && w.surface.w > 1;
      w.surface.mesh.visible = w.group.visible;
      if (w.target === 1) this.maybeRedraw(w.surface);
    }
    if (dlg) {
      this.maybeRedraw(this.dialog);
      this.dialog.mesh.visible = this.dialog.w > 1;
    }

    // Rays.
    const targets: THREE.Object3D[] = [];
    if (this.dialog.mesh.visible) targets.push(this.dialog.mesh);
    for (const w of [this.left, this.right]) if (w.open > 0.9) targets.push(w.surface.mesh);
    for (const b of this.buttons) targets.push(b.mesh);
    this.group.updateWorldMatrix(true, true);

    const found: { el: HTMLElement | null; btn: Btn | null; surf: Surface | null } = { el: null, btn: null, surf: null };
    rays.forEach((ray, i) => {
      const st = this.states[i];
      if (!st) return;
      this.tmp.identity().extractRotation(ray.matrixWorld);
      this.raycaster.ray.origin.setFromMatrixPosition(ray.matrixWorld);
      this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(this.tmp);
      const hit = this.raycaster.intersectObjects(targets, false)[0];
      st.target = null;
      st.point = null;
      const line = ray.userData.line as THREE.Object3D | undefined;
      if (!hit) {
        line?.scale.setScalar(1);
        this.dots[i].visible = false;
        return;
      }
      st.point = hit.point;
      st.dist = hit.distance;
      line?.scale.set(1, 1, Math.min(1, hit.distance / 3));
      this.dots[i].position.copy(hit.point);
      this.dots[i].visible = true;
      const btn = this.buttons.find((b) => b.mesh === hit.object);
      if (btn) {
        st.target = { kind: 'btn', btn };
        found.btn = btn;
        return;
      }
      const surf = [this.left.surface, this.right.surface, this.dialog].find((s) => s.mesh === hit.object)!;
      const node = surf.node();
      const el = node && hit.uv ? this.elementAt(node, surf.toCss(hit.uv)) : null;
      st.target = { kind: 'surface', surf, el };
      if (el && i === (this.drag?.ray ?? i)) {
        found.el = el;
        found.surf = surf;
      }
    });
    if (this.drag) this.dragTo(this.drag.ray);

    // Hover feedback: a highlight on the element (it is in the next redraw) and on the round buttons.
    // Hover feedback is a translucent plane over the element, not a DOM change: a DOM change would
    // re-rasterize the whole menu every time the laser crosses an element.
    this.placeHighlight(found.el, found.surf);
    for (const b of this.buttons) {
      const h = b === found.btn;
      if (b.hover !== h) {
        b.hover = h;
        this.paint(b);
      }
    }
    if (found.btn) {
      const b = found.btn;
      this.label.text = b.label;
      this.label.sync();
      this.label.position.set(b.mesh.position.x + Math.sign(b.mesh.position.x) * 0.02, b.mesh.position.y + BTN_SIZE, b.mesh.position.z + 0.02);
      this.label.quaternion.identity();
      this.label.visible = true;
    } else this.label.visible = false;
  }

  private maybeRedraw(s: Surface): void {
    const now = performance.now();
    if (!s.dirty || s.busy || now - s.last < MIN_REDRAW_MS) return;
    s.dirty = false;
    s.busy = true;
    s.redraw((n) => this.inlineSvgStyles(n))
      .catch((e) => console.warn('[xr] menu redraw failed', e))
      .finally(() => {
        s.busy = false;
        s.last = performance.now();
      });
  }

  /** The rasterizer loses class-based SVG styles (chart fills, text sizes): copy the computed ones inline first. */
  private inlineSvgStyles(node: HTMLElement): void {
    const els = [...node.querySelectorAll<SVGElement>('svg *')];
    for (const el of els) el.removeAttribute('style');
    const styles = els.map((el) => {
      const cs = getComputedStyle(el);
      return SVG_PROPS.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(';');
    });
    els.forEach((el, i) => el.setAttribute('style', styles[i]));
    this.observer.takeRecords(); // our own edits are not a reason to redraw again
  }

  private placeHighlight(el: HTMLElement | null, surf: Surface | null): void {
    const node = surf?.node();
    if (!el || !surf || !node || !surf.mesh.visible) {
      this.highlight.visible = false;
      return;
    }
    const nr = node.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const cy = r.top - nr.top + r.height / 2 - surf.scroll;
    if (this.highlight.parent !== surf.mesh) surf.mesh.add(this.highlight);
    // The plane is 1×1 in its own space, so the overlay is placed in fractions of the visible window.
    this.highlight.position.set((r.left - nr.left + r.width / 2) / surf.w - 0.5, 0.5 - cy / surf.visH, 0.001);
    this.highlight.scale.set(r.width / surf.w, r.height / surf.visH, 1);
    this.highlight.visible = cy > 0 && cy < surf.visH;
  }

  private elementAt(node: HTMLElement, p: { x: number; y: number }): HTMLElement | null {
    const nr = node.getBoundingClientRect();
    let best: HTMLElement | null = null;
    for (const el of node.querySelectorAll<HTMLElement>(INTERACTIVE)) {
      if ((el as HTMLButtonElement).disabled) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (p.x >= r.left - nr.left && p.x <= r.right - nr.left && p.y >= r.top - nr.top && p.y <= r.bottom - nr.top) best = el;
    }
    return best;
  }

  private dragTo(i: number): void {
    const d = this.drag;
    const st = this.states[i];
    if (!d || st?.target?.kind !== 'surface' || st.target.surf !== d.surf) return;
    const node = d.surf.node();
    if (!node || !st.point) return;
    const local = d.surf.mesh.worldToLocal(st.point.clone()); // plane is 1×1 in local space
    const css = { x: (local.x + 0.5) * d.surf.w };
    const nr = node.getBoundingClientRect();
    const r = d.el.getBoundingClientRect();
    const t = THREE.MathUtils.clamp((css.x - (r.left - nr.left)) / r.width, 0, 1);
    const min = Number(d.el.min || 0);
    const max = Number(d.el.max || 100);
    const step = Number(d.el.step || 1) || 1;
    const v = Math.round((min + t * (max - min)) / step) * step;
    const next = String(Math.min(max, Math.max(min, Number(v.toFixed(6)))));
    if (d.el.value !== next) {
      d.el.value = next;
      d.el.dispatchEvent(new Event('input', { bubbles: true }));
      d.surf.dirty = d.surf.force = true;
    }
  }

  // --- Round buttons -------------------------------------------------------------------------

  private makeBtn(label: string, icon: string, fill: boolean, x: number, y: number, action: () => void): Btn {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(BTN_SIZE, BTN_SIZE),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, toneMapped: false, side: THREE.DoubleSide }),
    );
    mesh.position.set(x, y, 0.56);
    this.group.add(mesh);
    const b: Btn = { mesh, canvas, tex, icon, label, fill, active: false, hover: false, action };
    this.buttons.push(b);
    this.paint(b);
    return b;
  }

  private paint(b: Btn): void {
    const ctx = b.canvas.getContext('2d')!;
    const on = b.active;
    ctx.clearRect(0, 0, 128, 128);
    ctx.beginPath();
    ctx.arc(64, 64, 60, 0, Math.PI * 2);
    ctx.fillStyle = on ? (b.hover ? '#173b2c' : GREEN) : b.hover ? '#e8e3d6' : PAPER;
    ctx.fill();
    if (!on) {
      ctx.lineWidth = 5;
      ctx.strokeStyle = GREEN;
      ctx.stroke();
    }
    const color = on ? '#ffffff' : GREEN;
    const attrs = b.fill ? '' : this.o.strokeAttrs.replace(/currentColor/g, color);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="72" height="72" ${attrs}>${b.icon.replace(/currentColor/g, color)}</svg>`;
    const img = new Image();
    img.onload = () => {
      ctx.drawImage(img, 28, 28, 72, 72);
      b.tex.needsUpdate = true;
    };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    b.tex.needsUpdate = true;
  }

  private setActive(b: Btn, on: boolean): void {
    if (b.active === on) return;
    b.active = on;
    this.paint(b);
  }

  // --- Open / close --------------------------------------------------------------------------

  private toggleSection(id: string): void {
    if (this.leftId === id && this.left.target === 1) {
      this.left.target = 0;
    } else {
      this.o.showSection(id); // same switch as on desktop (shows only that sheet)
      this.leftId = id;
      this.left.target = 1;
      this.left.surface.scroll = 0;
      this.left.surface.dirty = this.left.surface.force = true;
    }
    for (const [sid, b] of this.rail) this.setActive(b, sid === this.leftId && this.left.target === 1);
  }

  private toggleSettings(): void {
    this.right.target = this.right.target === 1 ? 0 : 1;
    this.right.surface.dirty = this.right.surface.force = true;
    this.setActive(this.cog, this.right.target === 1);
  }

  private closeAll(): void {
    this.left.target = this.right.target = 0;
    this.left.open = this.right.open = 0;
    this.left.group.visible = this.right.group.visible = false;
    this.leftId = null;
    for (const b of this.buttons) this.setActive(b, false);
  }
}
