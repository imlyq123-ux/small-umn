// Quality levels shared by every module. "high" must look like the reference scene; "medium" is for
// integrated graphics and "low" for old or very small machines. ?quality=high|medium|low pins a
// level, ?quality=full pins high and also turns the automatic resolution off (used for screenshots).
// Otherwise the visitor's choice in the Sky panel counts, or the graphics card's name and then the
// measured frame times.

const LEVELS = {
  high: { pixelRatio: 2, scale: 1, detail: 1, grass: 1, people: 1, shadows: 1, reach: 1, effects: 1 },
  medium: { pixelRatio: 1, scale: 0.8, detail: 0.6, grass: 0.6, people: 0.6, shadows: 0.5, reach: 0.7, effects: 0.5 },
  low: { pixelRatio: 1, scale: 0.65, detail: 0.35, grass: 0.25, people: 0.35, shadows: 0.25, reach: 0.5, effects: 0 }
};
// pixelRatio  highest device pixel ratio drawn      scale    starting render scale
// detail      multiplies near-LOD distances         grass    blade count and radius
// people      crowd and traffic density and range   shadows  shadow resolution, reach and update rate
// reach       draw distance of small objects        effects  AO, bloom, reflections, window rooms (0 = off)

const ORDER = ['low', 'medium', 'high'], KEY = 'umn-quality';
const asked = new URLSearchParams(location.search).get('quality');
let kept = null;
try { kept = localStorage.getItem(KEY); } catch { /* storage may be blocked */ }
const choice = asked === 'full' ? 'high' : asked in LEVELS ? asked : asked !== 'auto' && kept in LEVELS ? kept : null;
const listeners = [];

/** Read fields directly each time they are needed (quality.detail …); never copy them at load. */
export const quality = { level: '', pinned: !!choice, fixedResolution: asked === 'full' };

export function setQuality(level) {
  if (!LEVELS[level] || quality.level === level) return;
  Object.assign(quality, LEVELS[level], { level });
  for (const f of listeners) f(quality);
}
/** f runs whenever the level changes, not at registration. */
export const onQualityChange = (f) => { listeners.push(f); };

/** The pinned level, or a first guess from the graphics card's name; the governor corrects it from measured frame times. */
export function guessQuality(renderer) {
  if (choice) return choice;
  const gl = renderer.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
  if (/swiftshader|llvmpipe|software|basic render/i.test(name)) return 'low';
  if (/mali|adreno|powervr|apple gpu/i.test(name) && matchMedia('(pointer: coarse)').matches) return 'low';
  if (/nvidia|geforce|rtx|gtx|quadro|radeon (rx|pro)|\bRX \d|arc\(?tm\)? a\d|apple m\d/i.test(name)) return 'high';
  return 'medium';
}

/** From the Sky panel: a level, or 'auto' to go back to measuring. */
export function chooseQuality(name, renderer) {
  try { if (name === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, name); } catch { /* not remembered, then */ }
  quality.pinned = name !== 'auto';
  quality.fixedResolution = false;
  setQuality(name === 'auto' ? guessQuality(renderer) : name);
}

/**
 * Trades sharpness, and then detail, for smoothness. Inside a level the render scale gives way first; a
 * level that cannot hold about 30 frames a second at its smallest scale is left for the one below. A
 * higher level gets one trial after a long smooth spell, and one that failed is not tried again, so the
 * picture never swings back and forth.
 */
export function createGovernor() {
  const g = { scale: quality.scale, total: 0, frames: 0, since: 0, quiet: 0, good: 0, smooth: 0, patience: 3, raised: -Infinity, first: 0 };
  const failed = new Set();
  const settle = (now, ms) => { g.quiet = now + ms; g.total = g.frames = 0; g.since = g.quiet; };
  onQualityChange(() => { Object.assign(g, { scale: quality.scale, good: 0, smooth: 0, first: 0, fresh: true }); });
  return {
    get scale() { return quality.fixedResolution ? 1 : g.scale; },
    /** Loading, arriving or a new level always stutter: do not judge the next few seconds. */
    settle,
    /** ms: time since the last frame. */
    frame(ms, now) {
      if (g.fresh) { g.fresh = false; settle(now, 3500); }
      if (quality.fixedResolution || document.hidden || ms > 1500 || now < g.quiet) return;
      g.total += Math.min(ms, 250);
      g.frames++;
      if (now - g.since < 1200 || g.frames < 4) return;
      const mean = g.total / g.frames, least = Math.max(0.55, quality.scale * 0.7);
      Object.assign(g, { total: 0, frames: 0, since: now });
      g.first ||= mean;
      if (mean > 27) {
        g.good = g.smooth = 0;
        if (g.scale > least + 0.01) {
          g.scale = Math.max(least, g.scale - 0.1);
          // A size that failed soon after it was tried again has to wait longer for its next chance.
          if (now - g.raised < 8000) g.patience = Math.min(48, g.patience * 2);
        } else if (mean > 35 && !quality.pinned && quality.level !== 'low') {
          failed.add(quality.level);
          setQuality(ORDER[ORDER.indexOf(quality.level) - 1]);
        } else if (mean > g.first * 0.96) {
          g.scale = quality.scale; // fewer pixels changed nothing: the display or the processor sets the pace
          g.first = 0; g.quiet = now + 60000;
        }
      } else if (mean < 19) { // 60 Hz screens never report less than 16.7
        if (g.scale < Math.min(1, quality.scale + 0.2) - 0.01) {
          if (++g.good >= g.patience) { g.scale = Math.min(1, quality.scale + 0.2, g.scale + 0.1); g.good = 0; g.raised = now; }
        } else if (++g.smooth > 20 && !quality.pinned) {
          g.smooth = 0;
          const up = ORDER[ORDER.indexOf(quality.level) + 1];
          if (up && !failed.has(up)) setQuality(up);
        }
      } else g.good = g.smooth = 0;
    }
  };
}

setQuality('high');
