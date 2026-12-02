// Град 2100 page on top of the 3D city: a rail of section buttons with one section sheet (left), the
// settings panel (right), the live sky behind the city, rain and snow in front of it, and the climate
// weather on the 3D scene itself. Kaloyan's existing controls (#layers, #scenario, #card) are moved
// into this layout, never recreated, so initDomUI keeps working.
import './climate.css';
import * as THREE from 'three';
import climateScenarios from '../../content/climate-scenarios.json';
import diseasesData from '../../content/diseases.json';
import mealsData from '../../content/meals.json';
import foodsData from '../../content/foods.json';
import methodsData from '../../content/methods.json';
import speciesData from '../../content/species.json';
import type { FoodsData } from '../climate/foods.ts';
import type { MethodDef } from '../climate/methods.ts';
import type { SpeciesDef } from '../climate/species.ts';
import type { DiseaseDef } from '../climate/health.ts';
import type { MealsData } from '../climate/menu.ts';
import { createStore, DEFAULT_STATE, type Store } from '../climate/state.ts';
import type { Scenario } from '../climate/scenarios.ts';
import { visualsFor } from '../climate/visuals.ts';
import { createTween, pumpTweens } from '../climate/tween.ts';
import { weatherLook } from '../climate/weatherLook.ts';
import { applyWeather } from '../scene/weather.ts';
import { createWeather3D } from '../scene/weather3d.ts';
import { createWaterSystem, type WaterSystem } from '../scene/water.ts';
import { mountPanel } from './climate-panel.ts';
import { mountBiologySection } from './sections/biology.ts';
import { mountCitySection } from './sections/city.ts';
import { mountFoodsSection } from './sections/foods.ts';
import { mountNumbersSection } from './sections/numbers.ts';
import { mountProductionSection } from './sections/production.ts';
import { mountLifestyleSection } from './sections/lifestyle.ts';
import { mountMenuSection } from './sections/menu.ts';
import { setupPresentation } from './presentation.ts';
import { createSky, lookOf, type ClimateLook } from './sky.ts';

// icon: inner markup of a 24×24 stroke icon (stroke/fill come from the wrapping <svg>).
const SECTIONS: { id: string; title: string; icon: string }[] = [
  // Buildings.
  { id: 'city', title: 'Градът', icon: '<path d="M3 21h18M5 21V9l5-3v15M10 21V3l9 4v14M13.5 10h2M13.5 14h2M13.5 18h2M7 13h.5M7 17h.5"/>' },
  // Mountains and sun: terrain, where things are grown.
  { id: 'production', title: 'География и производство', icon: '<path d="M2 20 9 8l4 6 3-4 6 10z"/><circle cx="17" cy="5" r="2"/>' },
  // Leaf.
  { id: 'biology', title: 'Биология', icon: '<path d="M20 4C11 4 5 9 5 16c0 1.4.3 2.7 1 4 8 0 14-6 14-16z"/><path d="M6 20c3-5 6-8 10-11"/>' },
  // Apple.
  { id: 'foods', title: 'Храни', icon: '<path d="M12 7.5C10 6 5 6 5 12s3 9 5 9c1 0 1.3-.5 2-.5s1 .5 2 .5c2 0 5-3 5-9s-5-6-7-4.5z"/><path d="M12 7.5c0-2 1-3.5 3-4.5"/>' },
  // Fork and knife.
  { id: 'menu', title: 'Дневно меню', icon: '<path d="M7 3v18M4.5 3v5a2.5 2.5 0 0 0 5 0V3M17 21V3c-2 1.5-3 4.5-3 9h3"/>' },
  // Bar chart.
  { id: 'numbers', title: 'Храната в числа', icon: '<path d="M4 20h16M7 16v-4M12 16V6M17 16v-7"/>' },
  // Heart with a pulse line: health and daily life.
  { id: 'lifestyle', title: 'Начин на живот', icon: '<path d="M20.8 8.6A5 5 0 0 0 12 6a5 5 0 0 0-8.8 2.6C2.6 13 7 17 12 20.5c5-3.5 9.4-7.5 8.8-11.9z"/><path d="M3.5 12.5H8l2-3 3 6 2-3h5"/>' },
];

// three.js writes these into its VR/AR buttons; the site is in Bulgarian.
const XR_TEXT: Record<string, string> = {
  'ENTER VR': 'ВЛЕЗ ВЪВ VR',
  'EXIT VR': 'ИЗЛЕЗ ОТ VR',
  'VR NOT SUPPORTED': 'VR НЕ СЕ ПОДДЪРЖА',
  'VR NOT ALLOWED': 'VR НЕ Е РАЗРЕШЕН',
  'START AR': 'СТАРТИРАЙ AR',
  'STOP AR': 'СПРИ AR',
  'AR NOT SUPPORTED': 'AR НЕ СЕ ПОДДЪРЖА',
  'AR NOT ALLOWED': 'AR НЕ Е РАЗРЕШЕН',
};

export interface FreeArea {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface ClimatePage {
  store: Store;
  /** Weather on the 3D city; add it to the model's world group so it scales in VR. */
  weather: THREE.Group;
  /** Lakes and reservoirs in the placed models, driven by "Налична вода". */
  water: WaterSystem;
  /** Call every frame from the render loop (also runs in VR). */
  update(dt: number): void;
  /** Presentation mode asks for the city to turn slowly (true) or stop (false). */
  onRotate(fn: (on: boolean) => void): void;
  /** Pieces the VR plinth UI mirrors: the section list with icons, the two menus, the cog icon. */
  sections: typeof SECTIONS;
  strokeAttrs: string;
  cogIcon: string;
  content: HTMLElement;
  panel: HTMLElement;
  /** Switches the left menu to a section (same as its rail button). */
  showSection(id: string): void;
  /** The part of the window not covered by the two side bars, in CSS pixels. */
  freeArea(): FreeArea;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

export function mountClimatePage(opts: {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
}): ClimatePage {
  const scenarios = climateScenarios as Scenario[];
  const store = createStore(DEFAULT_STATE);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const body = document.body;

  // Sky colour behind the transparent 3D canvas.
  const bg = el('div', { id: 'bg', 'aria-hidden': 'true' });
  body.prepend(bg);

  // No top bar: sections are picked from the rail, Представяне sits with the VR/AR buttons, and
  // Kaloyan's #title stays in the (hidden) #hud so initDomUI can still fill it.
  // Round handles riding on the inner edge of each side bar and parking at the screen edge when it
  // is hidden. Left: one per section (shows only that sheet). Right: settings cog.
  const roundButton = (cls: string, controls: string, label: string, icon: string, svgAttrs = '') => {
    const b = el('button', {
      type: 'button',
      class: `bar-toggle ${cls}`,
      'aria-pressed': 'false',
      'aria-controls': controls,
      'aria-label': label,
      'data-label': label,
    });
    b.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" ${svgAttrs}>${icon}</svg>`;
    return b;
  };
  const STROKE = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  const rail = el('nav', { class: 'section-rail', 'aria-label': 'Раздели' });
  const railButtons = new Map<string, HTMLButtonElement>();
  for (const s of SECTIONS) {
    const b = roundButton('rail-button', s.id, s.title, s.icon, STROKE);
    b.dataset.section = s.id;
    railButtons.set(s.id, b);
    rail.append(b);
  }
  const COG =
    '<path fill="currentColor" fill-rule="evenodd" d="M10.3 2h3.4l.5 2.6a7.8 7.8 0 0 1 1.9 1.1l2.5-.9 1.7 2.9-2 1.7a7.9 7.9 0 0 1 0 2.2l2 1.7-1.7 2.9-2.5-.9a7.8 7.8 0 0 1-1.9 1.1l-.5 2.6h-3.4l-.5-2.6a7.8 7.8 0 0 1-1.9-1.1l-2.5.9-1.7-2.9 2-1.7a7.9 7.9 0 0 1 0-2.2l-2-1.7 1.7-2.9 2.5.9a7.8 7.8 0 0 1 1.9-1.1zM12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z"/>';
  const settingsToggle = roundButton('bar-toggle-right', 'panel', 'Настройки', COG);
  settingsToggle.setAttribute('aria-pressed', 'true');
  const presentButton = el('button', { type: 'button', class: 'button present-button', 'aria-pressed': 'false' }, 'Представяне');

  // Left: the section sheets, one shown at a time (picked from the rail or the top-bar links).
  const content = el('main', { id: 'content' });
  for (const s of SECTIONS) {
    content.append(el('section', { id: s.id, class: 'sheet', 'aria-labelledby': `${s.id}-title` }));
  }

  // Right: the settings panel, with Kaloyan's layer buttons and sea-level slider as a "Карта" group.
  const panel = el('aside', { id: 'panel', 'aria-label': 'Настройки' });
  const dialog = el('dialog', { id: 'scenario-dialog', 'aria-labelledby': 'scenario-dialog-title' });
  body.append(content, panel, rail, settingsToggle, dialog);
  mountPanel(panel, store, scenarios);

  const mapGroup = el('fieldset', { class: 'panel-group' });
  mapGroup.append(el('legend', {}, 'Карта'));
  const seaLevel = document.querySelector<HTMLElement>('#scenario');
  const layers = document.querySelector<HTMLElement>('#layers');
  if (seaLevel) {
    const row = el('div', { class: 'control' });
    row.append(seaLevel);
    mapGroup.append(row);
  }
  if (layers) {
    const row = el('div', { class: 'control' });
    row.append(el('span', { class: 'control-label' }, 'Показвай точки'), layers);
    mapGroup.append(row);
  }
  panel.append(mapGroup);

  // Kaloyan's sea-level slider gets the same green fill as the others, also when VR changes it.
  const seaRange = document.querySelector<HTMLInputElement>('#scenario-range');
  const seaLabel = document.querySelector<HTMLElement>('#scenario-label');
  const syncSeaFill = () => {
    if (!seaRange) return;
    const max = Number(seaRange.max) || 1;
    seaRange.style.setProperty('--fill', `${(Number(seaRange.value) / max) * 100}%`);
  };
  seaRange?.addEventListener('input', syncSeaFill);
  if (seaLabel) new MutationObserver(syncSeaFill).observe(seaLabel, { childList: true, characterData: true, subtree: true });
  syncSeaFill();

  const citySection = content.querySelector<HTMLElement>('#city')!;
  const TRANSITION_MS = 800;
  mountCitySection(citySection, store, scenarios);
  const section = (id: string) => content.querySelector<HTMLElement>(`#${id}`)!;
  mountProductionSection(section('production'), store, methodsData as MethodDef[]);
  mountBiologySection(section('biology'), store, speciesData as SpeciesDef[]);
  mountFoodsSection(section('foods'), store, foodsData as FoodsData, mealsData as MealsData);
  mountMenuSection(section('menu'), store, mealsData as MealsData);
  mountNumbersSection(section('numbers'), store);
  mountLifestyleSection(content.querySelector<HTMLElement>('#lifestyle')!, store, diseasesData as DiseaseDef[], reducedMotion);
  // One shared transition for everything the climate changes on screen: the sky colour, the 3D
  // sunlight and haze, and rain, snow and clouds. It is driven by the 3D render loop (update(dt)),
  // so it stays in step on the desktop and keeps running inside VR.
  const sky = createSky(bg);
  const weather3d = createWeather3D();
  const effects = new THREE.Group();
  effects.name = 'climate-effects';
  effects.add(weather3d.group);
  const water = createWaterSystem(effects);
  const applyLook = (v: ClimateLook) => {
    sky.apply(v);
    const vis = visualsFor(v);
    applyWeather(weatherLook(vis, v), { scene: opts.scene, sun: opts.sun, hemi: opts.hemi, inVR: opts.renderer.xr.isPresenting });
    weather3d.set({
      rain: reducedMotion ? 0 : vis.rain,
      snow: reducedMotion ? 0 : vis.snowfall,
      windX: v.windX,
      windZ: v.windZ,
      windSpeed: v.windSpeed,
      cloudiness: Math.min(1, Math.max(0, (v.humidity - 35) / 50)),
      cloudColor: vis.cloudColor,
      smog: vis.smog,
      energy: v.energy,
    });
    water.setAvailability(v.water);
  };
  let clock = 0;
  let queued: ((t: number) => void)[] = [];
  const transition = createTween(
    lookOf(store.get()),
    TRANSITION_MS,
    applyLook,
    (cb) => queued.push(cb),
    () => clock,
  );
  transition.snap(lookOf(store.get()));
  store.subscribe((s) => (reducedMotion ? transition.snap(lookOf(s)) : transition.to(lookOf(s))));
  const reapply = () => applyLook(transition.current());
  opts.renderer.xr.addEventListener('sessionstart', () => {
    weather3d.setVR(true);
    reapply();
  });
  opts.renderer.xr.addEventListener('sessionend', () => {
    weather3d.setVR(false);
    reapply();
  });
  const update = (frameDt: number) => {
    // The render loop's very first delta can be negative (THREE.Timer counts from before the
    // first frame); time never runs backwards here.
    const dt = Math.max(0, frameDt);
    clock += dt * 1000;
    const run = queued;
    queued = [];
    for (const cb of run) cb(clock);
    pumpTweens(performance.now());
    weather3d.update(dt);
    water.update(dt);
  };

  // Bar toggles: the bars slide away (CSS) and the city glides into the freed space, because the
  // 3D view is re-fitted on every frame of the slide from the bars' live positions.
  const SLIDE_MS = 420;
  let slideUntil = 0;
  const followSlide = () => {
    window.dispatchEvent(new Event('resize'));
    if (performance.now() < slideUntil) requestAnimationFrame(followSlide);
  };
  // Which sheet the left column shows. The rail button for it is "pressed" while the column is open.
  const isSection = (id: string) => railButtons.has(id);
  let current = isSection(location.hash.slice(1)) ? location.hash.slice(1) : SECTIONS[0].id;
  const syncPressed = () => {
    const open = !body.classList.contains('hide-sections');
    for (const [id, b] of railButtons) b.setAttribute('aria-pressed', String(open && id === current));
  };
  /** Shows or hides one side bar; returns whether it was hidden before. */
  const setBar = (cls: 'hide-sections' | 'hide-settings', hidden: boolean): boolean => {
    const was = body.classList.contains(cls);
    if (was === hidden) return was;
    body.classList.toggle(cls, hidden);
    if (cls === 'hide-settings') settingsToggle.setAttribute('aria-pressed', String(!hidden));
    else syncPressed();
    const running = performance.now() < slideUntil;
    slideUntil = performance.now() + (reducedMotion ? 0 : SLIDE_MS);
    if (!running) followSlide();
    return was;
  };
  const showSection = (id: string) => {
    current = id;
    for (const sheet of content.querySelectorAll<HTMLElement>('.sheet')) sheet.hidden = sheet.id !== id;
    if (location.hash !== `#${id}`) history.replaceState(null, '', `#${id}`);
    content.scrollTop = 0;
    setBar('hide-sections', false);
    syncPressed();
  };
  // Rail: another section switches to it; the current one closes (or reopens) the column.
  rail.addEventListener('click', (e) => {
    const id = (e.target as Element).closest<HTMLButtonElement>('.rail-button')?.dataset.section;
    if (!id) return;
    if (id === current) setBar('hide-sections', !body.classList.contains('hide-sections'));
    else showSection(id);
  });
  // In-page links to a section ("go to menu" in Храни) switches instead of scrolling.
  document.addEventListener('click', (e) => {
    const a = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
    const id = a?.hash.slice(1);
    if (!a || !id || !isSection(id)) return;
    e.preventDefault();
    showSection(id);
  });
  window.addEventListener('hashchange', () => {
    const id = location.hash.slice(1);
    if (isSection(id) && id !== current) showSection(id);
  });
  showSection(current);
  settingsToggle.addEventListener('click', () => setBar('hide-settings', !body.classList.contains('hide-settings')));

  // Presentation mode: hide both bars, play the scenarios, turn the city.
  let rotateListener: (on: boolean) => void = () => {};
  setupPresentation({ store, scenarios, button: presentButton, setBar, rotate: (on) => rotateListener(on), reducedMotion });
  // One last re-fit when a slide really ends, so the city settles exactly in place.
  for (const bar of [content, panel, rail, settingsToggle]) {
    bar.addEventListener('transitionend', (e) => {
      if (e.target === bar && (e.propertyName === 'transform' || e.propertyName === 'left' || e.propertyName === 'right'))
        window.dispatchEvent(new Event('resize'));
    });
  }

  // The page itself no longer scrolls (each bar scrolls on its own), so the wheel over the city
  // always zooms it.

  // Представяне joins the VR/AR buttons; main.ts creates #xr-bar after this page is mounted.
  const placePresentButton = () => {
    const xrBar = document.getElementById('xr-bar');
    if (xrBar && presentButton.parentElement !== xrBar) xrBar.append(presentButton);
  };
  placePresentButton();
  new MutationObserver(placePresentButton).observe(body, { childList: true });

  // Bulgarian text on the three.js VR/AR buttons, which rewrite their own labels.
  const translateXr = () => {
    for (const b of document.querySelectorAll<HTMLElement>('#xr-bar button, #xr-bar a')) {
      const t = b.textContent?.trim() ?? '';
      if (XR_TEXT[t]) b.textContent = XR_TEXT[t];
    }
  };
  new MutationObserver(translateXr).observe(body, { childList: true, subtree: true, characterData: true });

  // Live positions, so the result follows the bars (and their round toggles) while they slide.
  const freeArea = (): FreeArea => {
    const top = 0;
    const c = content.getBoundingClientRect();
    const p = panel.getBoundingClientRect();
    const lt = rail.getBoundingClientRect();
    const rt = settingsToggle.getBoundingClientRect();
    const left = Math.max(c.right > 0 ? c.right : 0, lt.right) + 16;
    const right = Math.min(p.left < window.innerWidth ? p.left : window.innerWidth, rt.left) - 16;
    return { left, right: Math.max(right, left + 200), top, bottom: window.innerHeight };
  };

  // Keep the VR/AR buttons centred under the city.
  const placeXrBar = () => {
    const f = freeArea();
    body.style.setProperty('--free-center', `${(f.left + f.right) / 2}px`);
  };
  window.addEventListener('resize', placeXrBar);
  placeXrBar();

  return {
    store,
    freeArea,
    sections: SECTIONS,
    strokeAttrs: STROKE,
    cogIcon: COG,
    content,
    panel,
    showSection,
    weather: effects,
    water,
    update,
    onRotate: (fn) => {
      rotateListener = fn;
    },
  };
}
