import { groundAt } from './terrain.js';
import { MAT } from './facades.js';
import { capSurface, cleanRing, doorLeaves, pipe, wallFrame } from './buildings.js';
import { Skin, copperMaterial, cutFacet, graniteMaterial, meet } from './lm_kit.js';

// McNamara Alumni Center (Antoine Predock): a granite "geode" broken by seams of glass, and two long
// office bars in dark copper. The facet planes were fitted to the LiDAR returns (±0.15 m), so the
// corners are simply where the planes meet; the glass is placed from photographs.

// Planes as [nx, nz, ny, d].
const TOP = [0, 0, 1, 24.56], ROOF = [0.09, 0.464, 0.881, 45.73], EAST = [0.9, -0.342, 0.272, 356.504], SW = [-0.405, 0.728, 0.553, -136.056],
  SE = [0.702, 0.482, 0.524, 269.374], SOUTH = [0.19, 0.982, 0, 73.72], WEST = [0.874, 0.486, 0, 292.214], WEDGE = [0, 0, 1, 3.3],
  BAR = [0.875, 0.485, 0, 310.718], APRON = [0.183, -0.003, 0.983, 75.341], RAMP = [0.615, 0.493, 0.616, 226.284], LEDGE = [0, 0, 1, 1], KERB = [0.855, 0.076, 0.513, 333.232],
  BARSOUTH = [0.484, -0.875, 0, 195.0 + 0], FLOOR = [0, 0, 1, -4.6], NORTH = [0.476, -0.88, 0, 229];

export function mcnamara(batch, b, ctx, group) {
  const by = batch.y, L = (p) => [p[0], p[1] - by, p[2]], stone = new Skin(), copper = new Skin();
  const pane = (pts, n) => {
    for (let i = 1; i < pts.length - 1; i++) batch.face(...[pts[0], pts[i], pts[i + 1]].map(L), n, '#33424a', MAT.glass);
  };
  const onPlane = (P) => (list) => list.map(([x, z]) => [x, (P[3] - P[0] * x - P[1] * z) / P[2], z]);
  const onSouth = (list) => list.map(([x, y]) => [x, y, (SOUTH[3] - SOUTH[0] * x) / SOUTH[1]]);
  /** Tapering seam from a to b with half widths w0, wm (middle), w1, in the facet's own 2D coordinates. */
  const seam = (a, c, w = 0.17, wm = w, w1 = w) => {
    const l = Math.hypot(c[0] - a[0], c[1] - a[1]), n = [-(c[1] - a[1]) / l, (c[0] - a[0]) / l], m = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2], q = (p, k) => [p[0] + n[0] * k, p[1] + n[1] * k];
    return [q(a, w), q(m, wm), q(c, w1), q(c, -w1), q(m, -wm), q(a, -w)];
  };

  // Great roof plane, with the long blade of glass and a web of fine seams.
  const r = onPlane(ROOF);
  cutFacet(stone, [meet(TOP, ROOF, WEST), meet(TOP, ROOF, EAST), meet(ROOF, SE, SOUTH), meet(ROOF, SW, SOUTH), meet(ROOF, SW, WEST)],
    [[[365.6, -9.6], [379.4, -5.8], [375.9, -0.6]], [[351, -14.4], [366.6, -9.3], [366.4, -8.4]], seam([351.4, -19], [351.6, 2], 0.14), seam([365.6, -9.2], [353.2, 6], 0.15), seam([375.6, -1.8], [383, -20], 0.15), seam([370, -5.2], [366, 6], 0.13), seam([358, -20.5], [357.6, -12.4], 0.12)].map(r), [0, 1, 0.5], pane);
  // South-west facet over the entrance wedge: its foot is a long rising triangle of glass.
  const s = onPlane(SW);
  cutFacet(stone, [meet(ROOF, SW, WEST), meet(ROOF, SW, SOUTH), meet(SW, SOUTH, WEDGE), meet(SW, WEST, WEDGE)],
    [[[337.2, -3.4], [353.6, -0.2], [354.4, 2.6], [351, 3.2]], seam([345, -13.5], [344.2, 3], 0.13), seam([352.2, -4.4], [337, -9.5], 0.13)].map(s), [-0.4, 0.5, 0.7], pane);
  // South-east facet, with the big five-sided window over the plaza.
  const e = onPlane(SE), foot = [...meet(SE, SOUTH, FLOOR)];
  cutFacet(stone, [meet(ROOF, SE, EAST), meet(EAST, SE, FLOOR), foot, meet(ROOF, SE, SOUTH)],
    [[[379.6, -13.2], [383.2, -12.2], [383.9, -6.6], [380.4, -3.9], [375.9, -4.9]], seam([374.6, 3.2], [381.4, -1.6], 0.2, 0.32), seam([384, -6], [391, -2], 0.13), seam([376, -5], [373, 4], 0.14), seam([383, -12.4], [389, -17.4], 0.13)].map(e), [0.7, 0.5, 0.5], pane);
  // East facet, unbroken but for two fine seams.
  const ea = onPlane(EAST);
  cutFacet(stone, [meet(TOP, EAST, BAR), meet(TOP, EAST, ROOF), meet(EAST, SE, FLOOR), meet(EAST, BAR, FLOOR)],
    [seam([376.6, -34], [389.5, -12], 0.13), seam([379.4, -23.4], [385.6, -34], 0.12)].map(ea), [0.9, 0.3, -0.3], pane);
  // South face: the crossed seams, the glazed corner entrance and the opening in the wedge.
  // (cut in two at the wedge's end, because the cutter wants convex outlines)
  const ws = meet(SOUTH, SW, WEDGE), cracks = [seam([348.9, -4.2], [373.4, 12.2], 0.3, 0.95, 0.18), seam([360.3, 12.2], [378.4, -4.6], 0.2), seam([372.6, 12], [366, -4.6], 0.19), seam([350.9, 3.6], [354.4, -4.6], 0.16), seam([345.8, 3.6], [351.4, -4.6], 0.16),
    [[374.6, 0.3], [390, 0.3], [390, -4.6], [376.6, -4.6]], [[328.6, 2], [341.9, -1.2], [341.9, -4.6], [328.6, -4.6]]].map(onSouth);
  cutFacet(stone, [ws, meet(SOUTH, SW, ROOF), meet(SOUTH, SE, ROOF), foot, [ws[0], -4.6, ws[2]]], cracks, [0.1, 0, 1], pane, { deep: 0.5 });
  cutFacet(stone, [meet(SOUTH, WEST, WEDGE), ws, [ws[0], -4.6, ws[2]], meet(SOUTH, WEST, FLOOR)], cracks, [0.1, 0, 1], pane, { deep: 0.5 });
  // West face above the wedge, and the wedge itself.
  const ww = meet(SW, WEST, WEDGE), wf = [ww[0], -4.6, ww[2]];
  cutFacet(stone, [ww, meet(ROOF, SW, WEST), meet(TOP, ROOF, WEST), meet(TOP, WEST, BARSOUTH), meet(FLOOR, WEST, BARSOUTH), wf], [], [-1, 0, -0.5], pane);
  cutFacet(stone, [meet(SOUTH, WEST, WEDGE), ww, wf, meet(SOUTH, WEST, FLOOR)],
    [[[330.4, 1.8], [335.2, 1.8], [335.2, -4.6], [330.4, -4.6]].map(([x, y]) => [x, y, (WEST[3] - WEST[0] * x) / WEST[1]])], [-1, 0, -0.5], pane);
  stone.poly([meet(SOUTH, WEST, WEDGE), meet(SOUTH, SW, WEDGE), meet(SW, WEST, WEDGE)], [0, 1, 0]);
  const wing = [[337, -11.6], [333, -6.8], [335.3, -2.9], [339, -9.6]]; // porch roof reaching west
  stone.poly(wing.map(([x, z]) => [x, 3.35, z]), [0, 1, 0]); stone.poly(wing.map(([x, z]) => [x, 2.75, z]), [0, -1, 0]);
  wing.forEach((a, i) => { const c = wing[(i + 1) % 4]; stone.poly([[a[0], 3.35, a[1]], [c[0], 3.35, c[1]], [c[0], 2.75, c[1]], [a[0], 2.75, a[1]]], [a[1] - c[1], 0, c[0] - a[0]].map((v, k) => (k === 1 ? 0 : -v))); });
  // Terrace and ramps wrapping the east foot.
  stone.poly([meet(EAST, BAR, APRON), meet(EAST, RAMP, APRON), meet(RAMP, NORTH, APRON), meet(BAR, NORTH, APRON)], [0, 1, 0]);
  stone.poly([meet(EAST, RAMP, APRON), meet(EAST, RAMP, LEDGE), meet(RAMP, KERB, LEDGE), meet(RAMP, KERB, FLOOR), meet(RAMP, NORTH, FLOOR), meet(RAMP, NORTH, APRON)], [0.6, 0.6, 0.5]);
  stone.poly([meet(EAST, RAMP, LEDGE), meet(EAST, KERB, LEDGE), meet(RAMP, KERB, LEDGE)], [0, 1, 0]);
  stone.poly([meet(EAST, KERB, LEDGE), meet(RAMP, KERB, LEDGE), meet(RAMP, KERB, FLOOR), meet(EAST, KERB, FLOOR)], [0.8, 0.5, 0]);
  stone.poly([meet(BAR, NORTH, APRON), meet(RAMP, NORTH, APRON), meet(RAMP, NORTH, FLOOR), meet(BAR, NORTH, FLOOR)], [0.4, 0, -0.9]);
  // Dark roof deck of the geode.
  const deck = [meet(TOP, WEST, BARSOUTH), meet(TOP, ROOF, WEST), meet(TOP, ROOF, EAST), meet(TOP, EAST, BAR), meet(TOP, BAR, BARSOUTH)];
  capSurface(batch, cleanRing(deck.map((p) => [p[0], p[2]]), true), [], 24.5 - by, '#4b494b', MAT.gravel);
  // Standing at the glazed corner: framing and doors.
  const sf = wallFrame([375.4, 2.52], [381.6, 1.32], [0.19, 0.982]), g0 = groundAt(379, 4) - by;
  batch.detail(() => {
    for (let i = 0; i <= 5; i++) { const p = sf.at(i * 1.26, 0, -0.35); pipe(batch, [p[0], g0 - 0.2, p[2]], [p[0], 0.3 - by, p[2]], 0.05, '#26282a', MAT.paint, 4); }
    doorLeaves(batch, sf, 3.1, g0 + 0.03, 1.9, 2.3, -0.4, '#26282a', { transom: 0, glazed: 0.86, mat: MAT.paint });
  });

  // ---- office bars
  const slope = ([x, z]) => 30.95 - 0.162 * ((x - 366) * 0.47 - (z + 20.2) * 0.883); // the east bar's roof falls to the north
  const bar = (ring, top, windows) => {
    const n = ring.length, R = ring.map((p) => [p[0], Math.min(top(p), 31), p[1]]);
    let cx = 0, cz = 0; ring.forEach(([x, z]) => { cx += x / n; cz += z / n; });
    ring.forEach((a, i) => {
      const c = ring[(i + 1) % n], l = Math.hypot(c[0] - a[0], c[1] - a[1]), out = [c[1] - a[1], -(c[0] - a[0])].map((v) => v / l), low = Math.min(groundAt(a[0], a[1]), groundAt(c[0], c[1])) - 0.8;
      if (out[0] * (a[0] - cx) + out[1] * (a[1] - cz) < 0) { out[0] *= -1; out[1] *= -1; }
      copper.poly([[a[0], low, a[1]], [c[0], low, c[1]], R[(i + 1) % n], R[i]], [out[0], 0, out[1]]);
      if (!windows(i)) return;
      // Loose rows of windows of different widths, never stacked.
      const f = wallFrame(a, c, out);
      for (let k = 0, y = by + 1.3; y + 2 < Math.max(R[i][1], R[(i + 1) % n][1]); k++, y += 4.05) {
        for (let t = 1 + ctx.rand() * 3; t < l - 2;) {
          const w = [1.05, 1.05, 2.1, 2.1, 3.2, 4.2][Math.floor(ctx.rand() * 6)], h = k && ctx.rand() < 0.82 ? 1.55 : 2, p = f.at(Math.min(l, t + w), 0, 0.4), q = f.at(t, 0, 0.4);
          const free = y + h + 0.7 < R[i][1] + ((R[(i + 1) % n][1] - R[i][1]) * t) / l && y > Math.max(groundAt(p[0], p[2]), groundAt(q[0], q[2])) + 0.6 && t + w < l - 0.6 && windows(i, p, y) !== false;
          if (free) {
            const v = y - by;
            batch.slab(f, t, t + w, v, v + h, -0.02, 0.03, '#2b3a43', MAT.glass);
            batch.detail(() => {
              for (const [t0, t1, y0, y1] of [[t - 0.06, t + 0.03, v - 0.06, v + h + 0.06], [t + w - 0.03, t + w + 0.06, v - 0.06, v + h + 0.06], [t, t + w, v - 0.06, v + 0.03], [t, t + w, v + h - 0.03, v + h + 0.06]]) batch.slab(f, t0, t1, y0, y1, 0, 0.13, '#211c1a', MAT.paint);
              for (let m = 1.05; m < w - 0.3; m += 1.05) batch.slab(f, t + m - 0.025, t + m + 0.025, v, v + h, 0, 0.08, '#211c1a', MAT.paint);
            });
          }
          t += w + 1 + ctx.rand() * 4.4;
        }
      }
    });
    for (let i = 1; i < n - 1; i++) batch.tri(...[R[0], R[i], R[i + 1]].map((p) => [p[0], p[1] - 0.05 - by, p[2]]), '#565252', MAT.gravel);
  };
  bar([[351, -29], [366, -20.2], [407, -93.4], [391.2, -102.6]], slope, (i, p, y) => (!p ? i === 1 || i === 2 || i === 3 : !(i === 1 && p[2] > -52 && y < 25) && !(i === 3 && y < 14.6)));
  bar([[315.6, -22.8], [325.2, -41], [328.9, -38.9], [364.9, -103.4], [385.4, -92.4], [351, -29.2], [341.4, -11.9], [337.2, -11.4]], () => 14.6, (i) => i === 0 || i === 2 || i === 3 || i === 7);
  // Louvred crown at the south end of the high bar.
  batch.detail(() => {
    const f = wallFrame([351, -29], [366, -20.2], [-0.505, 0.863]);
    for (let t = 0.5; t < f.L - 0.4; t += 0.42) batch.slab(f, t, t + 0.12, 25.6 - by, 30 - by, 0, 0.16, '#171412', MAT.paint);
  });
  // Skylight bars over the gap between geode and west bar.
  const wd = wallFrame([315.6, -22.8], [337.2, -11.4], [-0.467, 0.884]), wg = Math.max(groundAt(322, -18), groundAt(332, -12)) - by;
  batch.slab(wd, 9, 21, wg - 0.2, wg + 3, -0.05, 0.04, '#33424a', MAT.glass); // entrance under the west porch
  batch.detail(() => { for (let t = 9; t <= 21; t += 1.5) batch.slab(wd, t - 0.05, t + 0.05, wg - 0.2, wg + 3, 0, 0.14, '#211c1a', MAT.paint); doorLeaves(batch, wd, 15.75, wg + 0.03, 1.4, 2.4, 0.08, '#26282a', { transom: 0, glazed: 0.86, mat: MAT.paint }); });

  group.add(stone.mesh(graniteMaterial()), copper.mesh(copperMaterial()));
}
