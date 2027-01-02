// The land under one settlement (core/land.ts): what is drawn down, what comes back, and the granary. Imported by selftest.ts.
import assert from 'node:assert/strict';
import { Land, type LandRating, type LandUse } from '../src/core/land';
import { landSeries, SiteLife, type SiteLifeSeed } from '../src/core/life';
import { bodySites, genRecord, settledBodyIndexes, siteLifeSeed } from '../src/core/generate';
import { DeltaStore } from '../src/core/deltas';
import { buildResources, ownShare, surroundings } from '../src/core/resources';

const rating: LandRating = { soil: 2, timber: 2, stone: 2, ore: 2, fish: 2, water: 2 };
const idle: LandUse = { people: 40, start: 40, farms: 0, mills: 0, quarries: 0, mines: 0, docks: 0 };
const run = (land: Land, years: number, use: Partial<LandUse> = {}) => {
  for (let y = 0; y < years; y++) land.year({ ...idle, ...use }, 1);
  return land;
};

{
  const quiet = run(new Land(rating), 500);
  assert.deepEqual(quiet.stock, { soil: 1, timber: 1, stone: 1, ore: 1, fish: 1 }, 'land used within its means holds');
  assert.equal(quiet.livelihood(), 1);
  assert.equal(quiet.foodFraction(), 1);
}
{
  const cut = run(new Land(rating), 600, { quarries: 2, mines: 2 });
  assert.ok(cut.stock.stone < 0.5 && cut.stock.ore < 0.35, `stone and ore are used up: ${cut.stock.stone} ${cut.stock.ore}`);
  const { stone, ore } = cut.stock;
  run(cut, 500);
  assert.ok(cut.stock.stone === stone && cut.stock.ore === ore, 'stone and ore never come back');
  assert.ok(cut.livelihood() < 0.9, 'the loss is felt');
}
for (const [kind, key] of [['mills', 'timber'], ['docks', 'fish']] as const) {
  const one = run(new Land(rating), 500, { [kind]: 1 });
  assert.ok(one.stock[key] > 0.5, `one ${kind} is within what grows back: ${one.stock[key]}`);
  const many = run(new Land({ ...rating, [key]: 1 }), 400, { [kind]: 6 });
  assert.ok(many.stock[key] < 0.2, `too many ${kind} strip the ${key}: ${many.stock[key]}`);
  run(many, 500);
  assert.ok(many.stock[key] > 0.8, `${key} grows back once left alone: ${many.stock[key]}`);
}
{
  const thin = run(new Land({ ...rating, soil: 1 }), 300, { people: 60, farms: 3 });
  const rich = run(new Land({ ...rating, soil: 3 }), 300, { people: 40, farms: 1 });
  assert.ok(thin.stock.soil < 0.5, `thin soil wears out under heavy use: ${thin.stock.soil}`);
  assert.equal(rich.stock.soil, 1, 'rich soil lightly used holds');
  assert.ok(thin.foodFraction() < 0.9);
  const worn = thin.stock.soil;
  run(thin, 300, { people: 0 });
  assert.ok(thin.stock.soil > worn + 0.2, 'resting soil recovers');
}
{
  const alone = run(new Land(rating, 1), 100, { quarries: 2 });
  const shared = run(new Land(rating, 0.6), 100, { quarries: 2 });
  assert.ok(shared.stock.stone < alone.stock.stone, 'ground shared with a neighbor runs out sooner');
}
{
  const land = new Land(rating);
  run(land, 10);
  assert.ok(land.store > 0.5 && !land.famine, `a surplus fills the granary: ${land.store}`);
  for (let y = 0; y < 8; y++) land.year(idle, 0.5);
  assert.ok(land.store === 0 && land.famine, 'bad harvests empty it, then famine');
  land.year(idle, 1.2);
  assert.ok(!land.famine, 'a good harvest ends it');
}
{
  const bare = run(new Land({ soil: 0, timber: 0, stone: 0, ore: 0, fish: 0, water: 0 }), 100, { farms: 2, mills: 2 });
  assert.equal(bare.livelihood(), 1, 'land that never offered anything loses nothing');
  assert.equal(bare.foodFraction(), 1);
}
console.log('land ok');

// In a town: what is used up stops being worked, looking late equals watching, and an emptied place is settled again.
{
  const town = (over: Partial<SiteLifeSeed> = {}, residents = 4): SiteLifeSeed => ({
    path: 's0/b0/t0',
    dwellings: Array.from({ length: 9 }, (_, i) => ({
      path: `d${i}`,
      kind: i < 6 ? 'home' : 'quarry',
      residents: i < 6 ? residents : 0,
      x: 1 + 4 * (i % 3),
      y: 1 + 4 * Math.floor(i / 3),
      w: 2,
      h: 2,
    })),
    grid: { n: 14, cells: new Uint8Array(14 * 14) },
    around: { soil: 2, timber: 0, stone: 1, water: 2 },
    share: 0.5,
    ...over,
  });
  const quarries = (l: SiteLife) => [6, 7, 8].filter((d) => l.isBuilt(d)).length;
  let worked = 0;
  let spent = 0;
  for (let k = 0; k < 6; k++) {
    const l = new SiteLife(`quarry${k}`, town());
    l.advanceTo(52 * 100);
    const had = quarries(l);
    worked += had;
    l.advanceTo(52 * 900);
    spent += quarries(l);
    assert.ok(had === 0 || l.land!.stock.stone < 0.05, `the stone runs out: ${l.land!.stock.stone}`);
    const watched = new SiteLife(`quarry${k}`, town());
    for (let w = 1; w <= 52 * 900; w += 7) watched.advanceTo(w);
    watched.advanceTo(52 * 900);
    assert.deepEqual([watched.living, watched.land!.stock, watched.landYears.length], [l.living, l.land!.stock, l.landYears.length], 'looking late equals watching');
  }
  assert.ok(worked > 0 && spent === 0, `quarries close once the stone is gone: ${worked} then ${spent}`);

  let back = 0;
  for (let k = 0; k < 6; k++) {
    const l = new SiteLife(`ghost${k}`, town({}, 0));
    const raw = l as unknown as { ruinedWeek: number[] };
    const stood = l.standingAt(0); // a quarry whose age has not come is not there to ruin
    for (let d = 0; d < 9; d++) if (l.isBuilt(d, 0)) raw.ruinedWeek[d] = 1;
    l.advanceTo(52);
    assert.equal(l.standingAt(52), 0);
    l.advanceTo(52 * 600);
    if (l.living > 0) back++;
    assert.equal(l.standingAt(0), stood, 'history keeps what stood when');
  }
  assert.ok(back >= 4, `an emptied place on good land is settled again: ${back}/6`);
}
console.log('town land ok');

// Ore lies in veins on solid ground, and ground within reach of two towns is split between them.
{
  const W = 40;
  const cells = new Uint8Array(W * W).fill(5);
  const flat = () => 0.5;
  const vein = (x: number) => (x < 4 ? 0.95 : 0.2);
  const res = buildResources(cells, W, W, 'barren', flat, flat, undefined, vein);
  assert.ok(res.ore[0]! > 0 && res.ore[39]! === 0, 'ore only in the vein');
  assert.ok(surroundings(res, W, W, 10, 20).ore > 0 && surroundings(res, W, W, 30, 20).ore === 0, 'a town sees the ore within reach');
  assert.ok(buildResources(cells, W, W, 'gaseous', flat, flat, undefined, () => 1).ore.every((v) => v === 0), 'a gas giant has none');
  const alone = [{ x: 10, y: 20 }, { x: 30, y: 20 }];
  assert.equal(ownShare(alone, W, W, 10, 20), 1, 'towns far apart keep all their ground');
  const near = [{ x: 10, y: 20 }, { x: 19, y: 20 }];
  const s = ownShare(near, W, W, 10, 20);
  assert.ok(s > 0.85 && s < 1, `neighbors split the ground both reach: ${s}`);
}
console.log('ore and shares ok');

// Review findings, each pinned by a test.
{
  // A rebuilt building that holds no plot keeps a free ring around it, like any new one.
  const tiny: SiteLifeSeed = {
    path: 's0/b0/t0',
    dwellings: [
      { path: 'd0', kind: 'home', residents: 0, x: 2, y: 2, w: 2, h: 2 },
      { path: 'd1', kind: 'home', residents: 0, x: 4, y: 2, w: 2, h: 2 }, // flush against d0, as a later neighbor can end up
    ],
    grid: { n: 14, cells: new Uint8Array(14 * 14) },
  };
  const l = new SiteLife('ring', tiny);
  const raw = l as unknown as { ruinedWeek: number[]; clearedWeek: number[]; occ: Uint8Array; reclaim(d: number): boolean };
  raw.ruinedWeek[0] = 1;
  raw.clearedWeek[0] = 2;
  for (let y = 2; y < 4; y++) for (let x = 2; x < 4; x++) raw.occ[y * 14 + x] = 0;
  assert.equal(raw.reclaim(0), false, 'no rebuilding against a neighbor');

  // History survives a rebuild.
  const h = new SiteLife('ring2', { ...tiny, dwellings: [tiny.dwellings[0]!] });
  const hr = h as unknown as { ruinedWeek: number[]; reclaim(d: number): boolean };
  h.advanceTo(52);
  hr.ruinedWeek[0] = 30;
  assert.ok(hr.reclaim(0));
  assert.equal(h.standingAt(10), 1, 'it stood before it fell');
  assert.equal(h.standingAt(40), 0);

  // No share at all: nothing turns into NaN.
  const none = run(new Land(rating, 0), 5, { quarries: 1, mines: 1, mills: 1, docks: 1 });
  assert.ok(Object.values(none.stock).every((v) => v >= 0 && v <= 1), `stocks stay numbers: ${JSON.stringify(none.stock)}`);

  // The land graph is sampled like the others, not one point a year.
  const old = new SiteLife('ring3', { ...tiny, around: { soil: 1, timber: 0, stone: 0 } });
  old.advanceTo(52 * 2000);
  const points = landSeries(old);
  assert.ok(points.length > 1 && points.length <= 97, `${points.length} points`);
  assert.equal(points[points.length - 1]!.v, Math.round(old.land!.livelihood() * 100));
}
{
  // Real towns: famine is an episode, not a way of life; and looking late equals watching through decline and resettlement.
  let inhabited = 0;
  let hungry = 0;
  let towns = 0;
  for (const s of ['alpha', 'beta', 'gamma']) {
    for (const b of settledBodyIndexes(s, 0)) {
      for (const st of bodySites(s, 0, b).slice(0, 3)) {
        if (towns >= 12) break;
        towns++;
        const l = new SiteLife(s, siteLifeSeed(s, 0, b, st.index));
        let store: { store: number }[] = [];
        for (let y = 1; y <= 600; y++) {
          l.advanceTo(52 * y);
          if (l.living === 0) continue;
          inhabited++;
          if (l.land!.famine) hungry++;
        }
        store = l.landYears;
        assert.equal(store.length, 600);
      }
    }
  }
  assert.ok(hungry > inhabited * 0.01 && hungry < inhabited * 0.12, `famine in ${hungry} of ${inhabited} inhabited years`);
  // A dwelling's output follows what is left, as the town record does.
  const s = 'alpha';
  for (const b of settledBodyIndexes(s, 0)) {
    const st = bodySites(s, 0, b).find((t) => siteLifeSeed(s, 0, b, t.index).dwellings.some((d) => d.kind === 'mine'));
    if (!st) continue;
    const sd = siteLifeSeed(s, 0, b, st.index);
    const l = new SiteLife(s, sd);
    const mine = sd.dwellings.findIndex((d) => d.kind === 'mine');
    const output = () => genRecord(s, `${st.path}/d${mine}`, new DeltaStore(), { tick: 0, life: l }).fields.find((f) => f.label === 'output')!.value as number;
    l.land!.stock.ore = 1;
    const full = output();
    l.land!.stock.ore = 0;
    assert.ok(output() < full || full === 0, `a spent mine yields less: ${output()} against ${full}`);
    break;
  }
}
console.log('review ok');

// Ruined farms, mills and docks reopen once what they draw on is back; quarries and mines never do.
{
  const kinds = ['farm', 'mill', 'dock', 'quarry', 'mine'];
  const l = new SiteLife('reopen', {
    path: 's0/b0/t0',
    dwellings: [
      { path: 'd0', kind: 'home', residents: 4, x: 1, y: 1, w: 2, h: 2 },
      ...kinds.map((kind, i) => ({ path: `d${i + 1}`, kind, residents: 0, x: 1 + 3 * i, y: 5, w: 2, h: 2 })),
    ],
    grid: { n: 18, cells: new Uint8Array(18 * 18) },
    around: { soil: 3, timber: 3, stone: 3, ore: 3, fish: 3, water: 3 },
  });
  const raw = l as unknown as { ruinedWeek: number[]; builtWeek: number[] };
  for (let d = 1; d <= 5; d++) raw.ruinedWeek[d] = 1;
  l.advanceTo(52);
  assert.deepEqual([1, 2, 3, 4, 5].map((d) => l.isRuin(d)), [false, false, false, true, true]);

  // The land graph follows the recorded years, not just the last one.
  const old = new SiteLife('history', {
    path: 's0/b0/t0',
    dwellings: [{ path: 'd0', kind: 'home', residents: 8, x: 1, y: 1, w: 4, h: 4 }],
    grid: { n: 8, cells: new Uint8Array(64) },
    around: { soil: 1, timber: 0, stone: 0 },
    share: 0.1,
  });
  old.advanceTo(52 * 400);
  const points = landSeries(old);
  // Inner points average the stretch they close, so each lies within what was recorded over it.
  const at = (week: number) => Math.round((old.landYears.filter((y) => y.week <= week).pop()?.left ?? 1) * 100);
  points.forEach((p, i) => {
    const from = i === 0 ? 0 : points[i - 1]!.t / 168;
    const seen = Array.from({ length: p.t / 168 - from + 1 }, (_, k) => at(from + k));
    assert.ok(p.v >= Math.min(...seen) && p.v <= Math.max(...seen), `land left at tick ${p.t}: ${p.v}`);
  });
  assert.ok(new Set(points.map((p) => p.v)).size > 2, 'and it changed on the way');
}
console.log('reopen ok');
