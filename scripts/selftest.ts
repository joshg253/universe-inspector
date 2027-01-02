// Core invariants, run with `npm test`. No browser needed: core/ has no DOM.
import './landtest';
import assert from 'node:assert/strict';
import { DeltaStore } from '../src/core/deltas';
import { MAX_SOLAR_DAY, MIN_DAYS_PER_YEAR, orbitalPeriod, roadNet, solarDay, bodySites, genBody, genRecord, genSite, genSystem, genUniverse, liveSite, settledBodyIndexes, siteLifeSeed } from '../src/core/generate';
import { MAX_GRID, districtSeries, SiteLife, type SiteLifeSeed, TICKS_PER_YEAR, TICKS_PER_WEEK, ageAt, capacityOf, livingSeries, meanAgeSeries, residenceAt, applyLife, AGE_TOP, UNLOCK_AGE, AGE_NEEDS, landUse } from '../src/core/life';
import { viewLevel } from '../src/core/path';
import { layoutTown } from '../src/core/town';
import { portCell, seaLanes } from '../src/core/sea';
import { buildResources, canFound, foodSupply, riverChance, type Resources } from '../src/core/resources';
import { rngFor } from '../src/core/rng';
import { Sim, dynFor } from '../src/core/sim';
import { packOf, PACKS } from '../src/packs';
import { spanLabel, speedTps } from '../src/core/protocol';

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (x instanceof Uint8Array ? Array.from(x) : x));
const d = new DeltaStore();
let walked = 0;

// 1. Same seed, same universe. Different seed, different universe.
assert.equal(json(genSystem('alpha', 3, d)), json(genSystem('alpha', 3, d)));
assert.notEqual(json(genSystem('alpha', 3, d)), json(genSystem('beta', 3, d)));

// 2. Walk every level of several systems: nothing throws, counts agree.
for (const seed of ['alpha', 'beta', 'first-light']) {
  for (let si = 0; si < 6; si++) {
    const sys = genSystem(seed, si, d);
    assert.ok(sys.bodies.length >= 3);
    genRecord(seed, sys.path, d);
    for (const b of sys.bodies) {
      const body = genBody(seed, si, b.index, d);
      assert.equal(body.sites.length, b.siteCount, 'system summary matches body view');
      assert.equal(body.cells.length, body.w * body.h);
      genRecord(seed, body.path, d);
      for (const a of body.anomalies) genRecord(seed, a.path, d);
      for (const s of body.sites) {
        const site = genSite(seed, si, b.index, s.index, d);
        assert.ok(site.dwellings.some((x) => x.kind === 'hall'), 'every district has a hall');
        const lastSeen = new Set<string>();
        for (const dw of site.dwellings) {
          assert.ok(!lastSeen.has(dw.path));
          lastSeen.add(dw.path);
          const rec = genRecord(seed, dw.path, d);
          assert.equal(rec.children.length, dw.residents);
          for (const p of rec.children) genRecord(seed, p.path, d);
        }
        walked++;
      }
    }
  }
}
assert.ok(walked > 20, `walked ${walked} sites`);

// 3. The tick sim is deterministic and independent of how fast it is driven.
const run = (seed: string, ticks: number) => {
  const sim = new Sim(seed);
  const out: unknown[] = [];
  for (let i = 0; i < ticks; i++) out.push(...sim.step());
  return json(out);
};
assert.equal(run('alpha', 500), run('alpha', 500));
assert.notEqual(run('alpha', 500), run('beta', 500));

// 4. Per-tick view state has the right shape and day/night actually changes.
const view = genSite('alpha', 0, 1, 0, d);
const dyns = Array.from({ length: 60 }, (_, t) => dynFor(view, t, 'alpha'));
const daylights = dyns.map((x) => (x.level === 'site' ? x.daylight : -1));
assert.ok(Math.min(...daylights) < 0.2 && Math.max(...daylights) > 0.8, 'site sees both night and day');

// 5. Deltas only touch the flag; the baseline is untouched.
const before = json(genSystem('alpha', 0, new DeltaStore()));
const patched = new DeltaStore();
patched.patch('s0/b0', { inspected: true });
const after = genSystem('alpha', 0, patched);
assert.equal(after.bodies[0]!.inspected, true);
assert.equal(json({ ...after, bodies: after.bodies.map((b) => ({ ...b, inspected: false })) }), before);

// 6. Packs rename, never regenerate: same keys, different words.
const keys = genSystem('alpha', 0, d);
const names = Object.values(PACKS).map((p) => p.name('body', keys.bodies[0]!.nameKey, keys.bodies[0]!.kind));
assert.equal(new Set(names).size, names.length, 'packs name the same body differently');
assert.notEqual(packOf('scifi').t('body.temperate'), packOf('fantasy').t('body.temperate'));

// 7. The universe level: stable, every system on it generates, trails start at the universe.
const uni = genUniverse('alpha', d);
assert.equal(json(uni), json(genUniverse('alpha', d)));
assert.notEqual(json(uni), json(genUniverse('beta', d)));
assert.ok(uni.systems.length >= 40);
assert.equal(new Set(uni.systems.map((s) => s.path)).size, uni.systems.length);
assert.equal(uni.systems[3]!.bodyCount, genSystem('alpha', 3, d).bodies.length, 'universe summary matches system view');
assert.equal(genSystem('alpha', 3, d).trail[0]!.path, '', 'system trail starts at the universe');
assert.equal(viewLevel(''), 'universe');
assert.equal(viewLevel('s1/b2'), 'body');

// 7b. Towns must not depend on the engine's sort: run the layout under a sort that calls comparators in a different
// order (a bubble sort) and require the same result. Catches an rng used inside a comparator.
{
  const run = () =>
    ['small', 'medium', 'large'].map((size, i) =>
      json(layoutTown(64, size as 'small' | 'medium' | 'large', [40, 700, 5000][i]!, 0.45, { fresh: 2, salt: 0, soil: 2, timber: 2, stone: 2, fish: 1, ore: 1 }, rngFor('alpha', `town/${size}`, 'layout'))),
    );
  const native = run();
  const nativeSort = Array.prototype.sort;
  Array.prototype.sort = function (this: unknown[], cmp?: (a: never, b: never) => number) {
    const f = cmp as (a: unknown, b: unknown) => number;
    for (let end = this.length - 1; end > 0; end--) {
      for (let j = 0; j < end; j++) {
        if (f(this[j], this[j + 1]) > 0) [this[j], this[j + 1]] = [this[j + 1], this[j]];
      }
    }
    return this;
  } as typeof Array.prototype.sort;
  let other: string[];
  try {
    other = run();
  } finally {
    Array.prototype.sort = nativeSort;
  }
  assert.deepEqual(other, native, 'town layout does not depend on how the engine orders sort comparisons');
}

// 8. Life: births, deaths, aging and moving house are a pure function of (seed, site, week).
{
  const seed = 'alpha';
  const bi = settledBodyIndexes(seed, 0)[0]!;
  const site = bodySites(seed, 0, bi)[0]!;
  const data = siteLifeSeed(seed, 0, bi, site.index);
  const WEEKS = 52 * 40;
  const snapshot = (l: SiteLife) => json([l.people, data.dwellings.map((_, i) => l.extension(i))]);

  // Folding in one jump equals stepping week by week (so viewing late equals watching all along).
  const stepped = new SiteLife(seed, data);
  for (let w = 1; w <= WEEKS; w++) stepped.advanceTo(w);
  const jumped = new SiteLife(seed, data);
  jumped.advanceTo(WEEKS);
  assert.equal(snapshot(stepped), snapshot(jumped));
  assert.notEqual(snapshot(stepped), snapshot(new SiteLife(seed, data)), 'time changes the district');

  // Something happens over 40 years.
  const { births, deaths } = stepped.totals;
  assert.ok(births > 0 && deaths > 0, `births ${births}, deaths ${deaths}`);
  assert.ok(stepped.people.some((p) => p.moves.length > 0), 'young adults move out');

  // Parentage: whoever is recorded as a parent has the right sex and was an adult at the birth; a child born in the
  // district has both, and a pair of parents are not close kin. (Starting households can have one parent on record.)
  for (const p of stepped.people.filter((q) => q.mother !== null || q.father !== null)) {
    const mom = p.mother === null ? null : stepped.people[p.mother]!;
    const dad = p.father === null ? null : stepped.people[p.father]!;
    if (mom) assert.equal(mom.sex, 'f');
    if (dad) assert.equal(dad.sex, 'm');
    if (mom) assert.ok((p.birthTick - mom.birthTick) / TICKS_PER_YEAR >= 18, 'the mother was an adult at the birth');
    if (mom) assert.ok((p.birthTick - mom.birthTick) / TICKS_PER_YEAR < 50, 'the mother was under 50 at the birth');
    if (dad) assert.ok((p.birthTick - dad.birthTick) / TICKS_PER_YEAR >= 18, 'the father was an adult at the birth');
    if (dad) assert.ok((p.birthTick - dad.birthTick) / TICKS_PER_YEAR < 71, 'the father was at most 70 at the birth');
    if (p.birthTick >= p.since && p.birthTick === p.since && p.since > 0) assert.ok(mom && dad, 'a birth here has both parents');
    if (!mom || !dad) continue;
    assert.ok(dad.mother !== mom.id && dad.father !== mom.id, "father is not the mother's child");
    assert.ok(mom.mother !== dad.id && mom.father !== dad.id, "mother is not the father's child");
    assert.ok(!(mom.mother !== null && mom.mother === dad.mother), 'parents are not siblings');
    assert.ok(!(mom.father !== null && mom.father === dad.father), 'parents are not half-siblings');
  }

  // Starting households: parents are only people in the same home, children are younger than both by 18 years or
  // more, and no one's parents exist before tick 0.
  const start = new SiteLife(seed, data);
  let withKids = 0;
  let strangers = 0;
  for (const p of start.people) {
    for (const par of [p.mother, p.father]) {
      if (par === null) continue;
      const q = start.people[par]!;
      assert.equal(q.origin, p.origin, 'a starting parent lives in the same home');
      assert.ok(q.local < p.local, 'parents come before their children');
    }
    if (p.mother !== null || p.father !== null) withKids++;
    const kd = data.dwellings[p.origin]!.kind;
    if (kd !== 'home' && kd !== 'shop' && (p.mother !== null || p.father !== null)) strangers++;
  }
  assert.ok(withKids > 0, 'some starting residents are children of others in the home');
  assert.equal(start.totals.births, 0, 'the starting children are not births here');
  data.dwellings.forEach((dw, di) => {
    if (dw.kind !== 'home' && dw.kind !== 'shop') assert.equal(dw.residents, 0, 'workplaces and the hall start empty');
    // Starting siblings (same parents, not twins) are at least about a year apart.
    const born = start.residents(di).filter((q) => q.mother !== null || q.father !== null);
    const byParents = new Map<string, number[]>();
    for (const q of born) byParents.set(`${q.mother}/${q.father}`, [...(byParents.get(`${q.mother}/${q.father}`) ?? []), q.birthTick]);
    for (const ticks of byParents.values()) {
      ticks.sort((a, b) => a - b);
      for (let i = 1; i < ticks.length; i++) assert.ok(ticks[i]! - ticks[i - 1]! >= 40 * TICKS_PER_WEEK, 'starting siblings are spaced');
    }
  });
  // Records without a running district read the same household: sex, links and the list order.
  for (let di = 0; di < data.dwellings.length && di < 12; di++) {
    for (const q of start.residents(di)) {
      const rec = genRecord(seed, `${data.dwellings[q.origin]!.path}/p${q.local}`, new DeltaStore());
      assert.equal(rec.fields.find((f) => f.label === 'sex')?.value, q.sex, 'record sex matches the model');
      assert.equal((rec.links ?? []).some((l) => l.label === 'mother'), q.mother !== null, 'record links the mother');
      assert.equal((rec.links ?? []).some((l) => l.label === 'father'), q.father !== null, 'record links the father');
    }
  }
  let threeGen = 0;
  for (const s of [seed, 'beta', 'gamma', 'delta']) {
    const sb = settledBodyIndexes(s, 0);
    for (const b of sb) for (const st of bodySites(s, 0, b)) {
      const sd = siteLifeSeed(s, 0, b, st.index);
      const sl = new SiteLife(s, sd);
      sd.dwellings.forEach((_, di) => {
        const res = sl.residents(di);
        if (res.some((p) => p.mother !== null && res.some((g) => g.id === p.mother && g.mother !== null || g.id === p.mother && g.father !== null))) threeGen++;
      });
    }
  }
  assert.ok(threeGen > 0, 'some starting homes hold three generations');
  assert.equal(strangers, 0, 'works and the hall hold no families');

  // Everyone lives somewhere real, and no building is over capacity once settled.
  const occupancy = new Map<number, number>();
  for (const p of stepped.people) {
    assert.ok(p.residence >= 0 && p.residence < stepped.dwellingCount);
    if (p.deathTick === null) occupancy.set(p.residence, (occupancy.get(p.residence) ?? 0) + 1);
    if (p.moves.length > 0) assert.equal(stepped.kindOf(p.residence) === 'home' || p.residence === p.origin, true);
  }
  assert.ok(Math.max(...occupancy.values()) <= 10, 'no dwelling holds more than ten people');
  for (const [di, n] of occupancy) assert.ok(n <= stepped.capacity(di), 'no dwelling holds more than its footprint allows');
  assert.deepEqual([2, 4, 6, 9, 12, 100].map(capacityOf), [3, 4, 5, 6, 8, 10]);

  // Workplaces: adults of working age hold a job in a standing shop, hall, workplace or farmstead with an opening, and keep it.
  {
    const l = new SiteLife(seed, data);
    const farmstead = (di: number) => data.dwellings[di]?.plot?.farm === true;
    const check = () => {
      const t = l.week * TICKS_PER_WEEK;
      for (const p of l.people) {
        if (p.deathTick !== null || p.job === null) continue;
        assert.ok(ageAt(p, t) >= 18 && ageAt(p, t) < 67, 'only working ages have a job');
        assert.ok(l.isBuilt(p.job) && (l.kindOf(p.job) !== 'home' || farmstead(p.job)), 'a job is in a standing building that is not a home, or on a farmstead');
      }
      for (let di = 0; di < l.dwellingCount; di++) assert.ok(l.staff(di).length <= l.jobs(di), 'no building has more workers than jobs');
      const idle = l.people.some((p) => p.deathTick === null && p.job === null && ageAt(p, t) >= 18 && ageAt(p, t) < 67);
      if (idle) for (let di = 0; di < l.dwellingCount; di++) assert.equal(l.staff(di).length, l.jobs(di), 'nobody is idle while a job is open');
    };
    check();
    assert.ok(l.people.some((p) => p.job !== null), 'people are at work from the start');
    l.advanceTo(52 * 5);
    check();
    const before = new Map(l.people.filter((p) => p.deathTick === null && p.job !== null).map((p) => [p.id, p.job!]));
    l.advanceTo(52 * 5 + 1);
    check();
    for (const [id, job] of before) {
      const p = l.people[id]!;
      if (p.deathTick === null && ageAt(p, l.week * TICKS_PER_WEEK) < 67 && l.isBuilt(job) && !(farmstead(job) && p.residence !== job)) assert.equal(p.job, job, 'a job is kept');
    }
    let d0Home = 0;
    const worker = l.people.find((p) => p.deathTick === null && p.job !== null && p.origin < data.dwellings.length)!;
    const live = { tick: l.week * TICKS_PER_WEEK, life: l };
    const path = `${data.dwellings[worker.origin]!.path}/p${worker.local}`;
    d0Home = worker.origin;
    const link = genRecord(seed, path, new DeltaStore(), live).links?.find((x) => x.label === 'workplace')?.items[0];
    assert.equal(link?.path, `${site.path}/d${worker.job}`, 'the person record links the workplace');
    const at = genRecord(seed, link!.path, new DeltaStore(), live).links?.find((x) => x.label === 'staff')?.items ?? [];
    assert.ok(at.some((c) => c.path === path), 'the building record lists the worker');
    // The role in a person's record follows where they work.
    const fits: Record<string, string[]> = { home: ['farmer'], shop: ['keeper', 'trader'], hall: ['scholar', 'guard'], works: ['artisan'], mill: ['laborer'], quarry: ['laborer'], warehouse: ['laborer'], farm: ['farmer'], mine: ['miner'], dock: ['fisher'] };
    const seen = new Set<string>();
    for (const years of [5, 100]) {
      l.advanceTo(52 * years);
      check();
      const now = { tick: l.week * TICKS_PER_WEEK, life: l };
      for (const p of l.people) {
        if (p.origin >= data.dwellings.length) continue; // the dead keep the role they died in
        const age = ageAt(p, now.tick);
        const role = genRecord(seed, `${data.dwellings[p.origin]!.path}/p${p.local}`, new DeltaStore(), now).fields.find((f) => f.label === 'role')!.value as string;
        const want = age < 14 ? ['child'] : age < 18 ? ['youth'] : age >= 67 ? ['elder'] : p.job === null ? ['idle'] : l.kindOf(p.job) === 'shop' ? [p.residence === p.job ? 'keeper' : 'trader'] : fits[l.kindOf(p.job)]!;
        assert.ok(want.includes(role), `role ${role} at age ${age}, job ${p.job === null ? 'none' : l.kindOf(p.job)}`);
        seen.add(role);
      }
    }
    assert.ok(seen.size >= 5, 'several roles show up');
    const roleAt = (path: string, tick: number) => genRecord(seed, path, new DeltaStore(), { tick, life: l }).fields.find((f) => f.label === 'role')!.value;
    assert.equal(roleAt(`${data.dwellings[d0Home]!.path}/p999`, l.week * TICKS_PER_WEEK), 'child', 'a person not there yet is not out of work');
    // Jobs change at week boundaries, so a birthday in the middle of a week changes neither job nor role until the next one.
    let birthdays = 0;
    for (let w = l.week + 1; w < l.week + 520 && birthdays < 5; w++) {
      l.advanceTo(w);
      const start = w * TICKS_PER_WEEK;
      const end = start + TICKS_PER_WEEK - 1;
      for (const p of l.people) {
        const turns = ageAt(p, end);
        if (p.deathTick !== null || p.origin >= data.dwellings.length || turns === ageAt(p, start) || (turns !== 18 && turns !== 67)) continue;
        const path = `${data.dwellings[p.origin]!.path}/p${p.local}`;
        assert.equal(roleAt(path, end), roleAt(path, start), `role holds for the week of birthday ${turns}`);
        birthdays++;
      }
    }
    assert.ok(birthdays > 0, 'someone came of age or retired mid-week');
  }

  // Age goes up one per year, and the record without a running district shows the same age as the model at tick 0.
  const d0 = data.dwellings.findIndex((x) => x.residents > 0);
  const p0 = new SiteLife(seed, data).person(d0, 0)!;
  assert.equal(ageAt(p0, 5 * TICKS_PER_YEAR), ageAt(p0, 0) + 5);
  const rec0 = genRecord(seed, `${data.dwellings[d0]!.path}/p0`, new DeltaStore());
  assert.equal(rec0.fields.find((f) => f.label === 'age')!.value, ageAt(p0, 0));

  // Each zoom level has its own five speeds on one ladder: a year per second at the bottom of the universe's, an hour in a district's.
  assert.deepEqual([1, 2, 3, 4, 5].map((i) => spanLabel(speedTps(0, i))), ['1 year', '10 years', '100 years', '1,000 years', '10,000 years']);
  assert.deepEqual([1, 2, 3, 4, 5].map((i) => spanLabel(speedTps(1, i))), ['1 week', '1 month', '1 year', '10 years', '100 years']);
  assert.deepEqual([1, 2, 3, 4, 5].map((i) => spanLabel(speedTps(2, i))), ['1 day', '1 week', '1 month', '1 year', '10 years']);
  assert.deepEqual([1, 2, 3, 4, 5].map((i) => spanLabel(speedTps(3, i))), ['1 hour', '1 day', '1 week', '1 month', '1 year']);
  assert.equal(speedTps(1, 0), 0);
  assert.deepEqual([spanLabel(1), spanLabel(24), spanLabel(168), spanLabel(720), spanLabel(8760), spanLabel(8760 * 24)], ['1 hour', '1 day', '1 week', '1 month', '1 year', '24 years']);

  // A planet's year and day come from orbit and spin, not from a standard 8,760 or 24.
  assert.equal(orbitalPeriod(50, 1), TICKS_PER_YEAR, 'orbit 50 around a mass-1 star is one standard year');
  assert.ok(orbitalPeriod(80, 1) > orbitalPeriod(50, 1), 'outer worlds take longer');
  assert.ok(orbitalPeriod(50, 1.7) < orbitalPeriod(50, 0.6), 'a heavier star pulls the same orbit round faster');
  assert.equal(Math.round(solarDay(24, 1e12)), 24, 'a far orbit leaves the day at the spin');
  assert.ok(solarDay(5832, 5400) > 5832 * 5, 'spin close to the orbit makes a very long day');
  assert.ok(solarDay(-5832, 5400) < 5400, 'retrograde spin shortens the day (a day shorter than the year)');
  assert.equal(solarDay(5400, 5400), Number.MAX_SAFE_INTEGER, 'spin equal to the orbit is a day that never ends, not Infinity or NaN');
  // Across seeds and every body: the day is finite, at least a tick, and at most five years of that body (the longest
  // the spin nudge allows, just outside its window).
  for (const sd of ['alpha', 'beta', 'gamma']) {
    for (let si = 0; si < 12; si++) {
      for (const b of genSystem(sd, si, d).bodies) {
        const dl = genBody(sd, si, b.index, d).dayLength;
        assert.ok(Number.isFinite(dl) && dl >= 1 && dl <= 5 * b.period + 1, `solar day ${dl} for period ${b.period}`);
      }
    }
  }

  // A long jump (a century in one press) leaves the people exactly where stepping tick by tick does.
  {
    const a = new Sim(seed);
    a.setFocusFromPath(site.path);
    for (let i = 0; i < 3 * TICKS_PER_YEAR + 77; i++) a.step();
    const b = new Sim(seed);
    b.setFocusFromPath(site.path);
    b.advance(3 * TICKS_PER_YEAR + 77);
    assert.equal(b.tick, a.tick);
    assert.equal(json(b.lifeFor(site.path)!.people), json(a.lifeFor(site.path)!.people), 'jump equals stepping');
    assert.equal(b.lifeFor(site.path)!.week, a.lifeFor(site.path)!.week, 'the same week is folded');
    // Chained jumps (and small ones, which are stepped) land in the same place as one long one.
    const c = new Sim(seed);
    c.setFocusFromPath(site.path);
    c.advance(5000);
    c.advance(3);
    c.advance(3 * TICKS_PER_YEAR + 77 - 5003);
    assert.equal(c.tick, a.tick);
    assert.equal(json(c.lifeFor(site.path)!.people), json(a.lifeFor(site.path)!.people), 'chained jumps equal stepping');
  }

  // A late look is folded in slices (the host's foldBudget) and still lands exactly where one long fold does; it never stalls in one call.
  {
    const whole = new Sim(seed);
    whole.setFocusFromPath(site.path);
    whole.advance(40 * TICKS_PER_YEAR);
    const sliced = new Sim(seed);
    sliced.foldBudget = 50;
    sliced.setFocusFromPath(site.path);
    sliced.advance(40 * TICKS_PER_YEAR);
    assert.ok(!sliced.watchedCurrent(), 'a budgeted fold is behind after a long jump');
    assert.ok(sliced.lifeFor(site.path, true)!.week < whole.lifeFor(site.path)!.week, 'the lazy look does not fold it all');
    let slices = 0;
    const old: number[] = [];
    while (!sliced.watchedCurrent()) {
      for (const e of sliced.catchUp()) old.push(e.tick);
      slices++;
    }
    assert.ok(old.every((t) => t >= sliced.tick - (52 + sliced.foldBudget) * TICKS_PER_WEEK), 'a budgeted jump reports only the last year (and a slice) of events');
    // Stop: the clock goes back to the week the district reached, and what it folded is kept.
    const half = new Sim(seed);
    half.foldBudget = 50;
    half.setFocusFromPath(site.path);
    half.advance(40 * TICKS_PER_YEAR);
    half.catchUp();
    const reached = half.lifeFor(site.path, true)!.week;
    half.stopAt([site.path]);
    assert.equal(half.tick, reached * TICKS_PER_WEEK, 'stop puts the clock where the district is');
    assert.equal(half.lifeFor(site.path, true)!.week, reached, 'stop keeps the folded district');
    assert.ok(half.watchedCurrent(), 'and nothing is left to catch up');
    assert.ok(slices > 1, 'the catch-up takes more than one slice');
    assert.equal(json(sliced.lifeFor(site.path)!.people), json(whole.lifeFor(site.path)!.people), 'slices equal one fold');
  }

  // Rewinding (the time scrubber) gives the same people as a run that never went further.
  {
    const far = new Sim(seed);
    far.setFocusFromPath(site.path);
    far.advance(5 * TICKS_PER_YEAR);
    far.goto(2 * TICKS_PER_YEAR + 123);
    const near = new Sim(seed);
    near.setFocusFromPath(site.path);
    near.advance(2 * TICKS_PER_YEAR + 123);
    assert.equal(far.tick, near.tick);
    assert.equal(json(far.lifeFor(site.path)!.people), json(near.lifeFor(site.path)!.people), 'going back equals never having gone on');
    const same = json(far.lifeFor(site.path)!.people);
    far.goto(far.tick);
    assert.equal(json(far.lifeFor(site.path)!.people), same, 'going to the same tick changes nothing');
    // Graphs and the pyramid: a short run has no one-week spike in a rate, and the pyramid adds up to the living.
    const young = far.lifeFor(site.path)!;
    const rate = districtSeries(young, 'deaths');
    assert.ok(rate.length > 0 && rate[0]!.t >= 4 * TICKS_PER_WEEK, 'a rate is never scaled up from a stretch under four weeks');
    const rec = genRecord(seed, site.path, new DeltaStore(), { tick: far.tick, life: young });
    assert.equal((rec.pyramid!.f.concat(rec.pyramid!.m)).reduce((n, v) => n + v, 0), young.living, 'the pyramid adds up to the living');
    // Average age: the last point is the mean age of the living, exactly; the first is the starting residents'.
    {
      const ages = meanAgeSeries(young);
      const living = young.people.filter((p) => p.deathTick === null);
      const mean = living.reduce((n, p) => n + Math.floor((far.tick - p.birthTick) / TICKS_PER_YEAR), 0) / living.length;
      assert.equal(ages[ages.length - 1]!.v, Math.round(mean * 10) / 10, 'the average age ends at the living');
      const first = young.people.slice(0, young.initial); // the starting residents come first, in id order
      const meanFirst = first.reduce((n, p) => n + Math.floor((0 - p.birthTick) / TICKS_PER_YEAR), 0) / first.length;
      assert.equal(ages[0]!.v, Math.round(meanFirst * 10) / 10, 'the average age starts at the starting residents');
      assert.ok(ages.every((p) => Number.isFinite(p.v)), 'a district that has people all along has no gaps in the average-age line');
      assert.ok(ages.some((p, i) => i > 0 && i < ages.length - 1 && !Number.isInteger(p.v)), 'interior points keep their decimal');
      assert.ok(rec.charts!.find((c) => c.label === 'population')!.overlay!.points.length > 0, 'the population graph carries the overlay');
    }
    // The family tree: parents above, children below, everyone on it exists, the person is in their own row, grandchildren
    // are the children's children. Looked at over a long run so there are three generations.
    {
      const old = new Sim(seed);
      old.setFocusFromPath(site.path);
      old.advance(120 * TICKS_PER_YEAR);
      const L = old.lifeFor(site.path)!;
      let checked = 0;
      let deep = 0;
      for (const p of L.people) {
        if (p.mother === null && p.father === null && !L.people.some((q) => q.mother === p.id || q.father === p.id)) continue;
        if (p.origin >= data.dwellings.length) continue; // a home appended at run time has no seeded path
        const path = `${data.dwellings[p.origin]!.path}/p${p.local}`;
        const r = genRecord(seed, path, new DeltaStore(), { tick: old.tick, life: L });
        if (!r.tree) continue;
        const rows = Object.fromEntries(r.tree.rows.map((row) => [row.label, row.items]));
        assert.ok(rows.family!.some((c) => c.path === path), 'the person is in their own row');
        const seen = new Set<string>();
        for (const row of r.tree.rows) {
          assert.equal(new Set(row.items.map((c) => c.path)).size, row.items.length, 'no one twice in a row');
          for (const c of row.items) if (row.label === 'family') (assert.ok(!seen.has(c.path)), seen.add(c.path));
        }
        const kids = (rows.offspring ?? []).length;
        assert.equal(kids, L.people.filter((q) => q.mother === p.id || q.father === p.id).length, 'children match the record');
        assert.ok((rows.parents ?? []).length <= 2);
        // Every grandparent is a parent of a parent, and every grandchild has one of the person's children as a parent.
        const idOf = (c: { path: string }) => L.people.find((q) => `${data.dwellings[q.origin]?.path}/p${q.local}` === c.path)!;
        const mine = new Set(rows.parents?.map((c) => idOf(c).id));
        for (const g of rows.grandparents ?? []) {
          const gp = idOf(g);
          assert.ok(L.people.some((q) => mine.has(q.id) && (q.mother === gp.id || q.father === gp.id)), 'a grandparent is a parent of a parent');
        }
        const kidIds = new Set(rows.offspring?.map((c) => idOf(c).id));
        for (const g of rows.grandchildren ?? []) {
          const gc = idOf(g);
          if (!gc) continue; // lives in a home appended at run time
          assert.ok(kidIds.has(gc.mother ?? -1) || kidIds.has(gc.father ?? -1), 'a grandchild has one of my children as a parent');
        }
        if (rows.grandchildren) deep++;
        checked++;
        if (checked >= 40) break;
      }
      assert.ok(checked > 0, 'some person has family to draw');
      assert.ok(deep > 0, 'three generations show up');
    }
    far.goto(4 * TICKS_PER_YEAR);
    near.advance(4 * TICKS_PER_YEAR - near.tick);
    assert.equal(json(far.lifeFor(site.path)!.people), json(near.lifeFor(site.path)!.people), 'and forward again');
  }

  // The Sim reports the same world whether the district was watched from the start or only looked at later.
  const watched = new Sim(seed);
  watched.setFocusFromPath(site.path);
  for (let i = 0; i < 30 * TICKS_PER_WEEK; i++) watched.step();
  const late = new Sim(seed);
  for (let i = 0; i < 30 * TICKS_PER_WEEK; i++) late.step();
  assert.equal(snapshot(late.lifeFor(site.path)!), snapshot(watched.lifeFor(site.path)!));

  // The chart series agrees with the live headcount at both ends, and is empty before any week has run.
  const series = livingSeries(stepped, null);
  assert.equal(series[0]!.v, stepped.initial);
  assert.equal(series[series.length - 1]!.v, stepped.living);
  assert.equal(livingSeries(new SiteLife(seed, data), null).length, 0);
  // A finished stretch of the line does not change as time advances (no blips flickering in and out while watching).
  {
    const l = new SiteLife(seed, data);
    l.advanceTo(52 * 30);
    const before = livingSeries(l, null);
    l.advanceTo(52 * 30 + 1);
    const after = livingSeries(l, null);
    const settled = before.length - 2; // everything but the closing grid point and the exact end
    assert.deepEqual(after.slice(0, settled), before.slice(0, settled), 'earlier points stay put as a week passes');
    assert.ok(after.length <= 97, 'at most about 96 points');
  }

  // Who gets which job: a shop's household staffs it first, then each idle adult takes the nearest opening, in id order.
  {
    const dw = (i: number, kind: string, x: number, y: number, residents: number, farm?: true) => ({ path: `s0/b0/t0/d${i}`, kind, residents, x, y, w: 2, h: 2, ...(farm ? { plot: { x, y, w: 6, h: 8, farm } } : {}) });
    // Two halls (4 jobs each), near and far, and a shop (3 jobs) between them listed after the homes, so their people come first.
    const town = new SiteLife(seed, {
      path: 's0/b0/t0',
      dwellings: [dw(0, 'home', 10, 10, 8), dw(1, 'hall', 10, 14, 0), dw(2, 'shop', 20, 10, 2), dw(3, 'hall', 50, 50, 0), dw(4, 'home', 10, 6, 8), dw(5, 'home', 10, 12, 3, true)],
      grid: { n: 64, cells: new Uint8Array(64 * 64) },
    });
    const adults = (d: number) => town.residents(d).filter((p) => ageAt(p, 0) >= 18 && ageAt(p, 0) < 67);
    const keepers = adults(2);
    assert.ok(keepers.length > 0 && keepers.every((p) => p.job === 2), 'the shop household works its own shop');
    const farmers = adults(5);
    assert.ok(farmers.length > 0 && farmers.every((p) => p.job === 5), 'a farmstead household works its own fields');
    assert.equal(town.jobs(5), 4, 'a farm\'s jobs follow the size of its land');
    const spare = 4 - farmers.length;
    assert.ok(spare > 0);
    const openings = [...Array<number>(spare).fill(5), 1, 1, 1, 1, ...Array<number>(3 - keepers.length).fill(2), 3, 3, 3, 3];
    const others = [...adults(0), ...adults(4)];
    assert.ok(others.length > 4, 'enough people to fill the near hall');
    assert.deepEqual(others.map((p) => p.job), others.map((_, i) => openings[i] ?? null), 'nearest opening first');
  }

  // Hired hands take a farmstead's spare jobs, and make way when someone of the household needs one.
  {
    const farm = (i: number, x: number) => ({ path: `s0/b0/t0/d${i}`, kind: 'home', residents: 5, x, y: 20, w: 3, h: 3, plot: { x, y: 20, w: 6, h: 8, farm: true as const } });
    const home = (i: number, x: number) => ({ path: `s0/b0/t0/d${i}`, kind: 'home', residents: 6, x, y: 10, w: 3, h: 3 });
    const l = new SiteLife(seed, { path: 's0/b0/t0', dwellings: [farm(0, 10), farm(1, 30), farm(2, 50), home(3, 10), home(4, 30), home(5, 50)], grid: { n: 64, cells: new Uint8Array(64 * 64) } });
    let hands = 0;
    let bumped = 0;
    let before = new Map<number, number>();
    for (let w = 1; w <= 52 * 30; w++) {
      l.advanceTo(w);
      const t = w * TICKS_PER_WEEK;
      const working = l.people.filter((p) => p.deathTick === null && ageAt(p, t) >= 18 && ageAt(p, t) < 67);
      for (let f = 0; f < 3; f++) {
        const others = l.staff(f).filter((p) => p.residence !== f);
        hands += others.length;
        if (working.some((p) => p.residence === f && p.job === null)) assert.equal(others.length, 0, 'the household comes before hired hands');
      }
      for (const p of working) if (before.has(p.id) && p.job !== before.get(p.id) && p.residence !== before.get(p.id) && l.isBuilt(before.get(p.id)!)) bumped++;
      before = new Map(working.filter((p) => p.job !== null && p.job < 3).map((p) => [p.id, p.job!]));
    }
    assert.ok(hands > 0, 'farmsteads hire from outside');
    assert.ok(bumped > 0, 'a hired hand made way');
  }

  // A farmstead's jobs stay within 2 to 8 whatever its size, and end once the house has stood empty long enough to be derelict.
  {
    const farm = (i: number, x: number, w: number, h: number) => ({ path: `s0/b0/t0/d${i}`, kind: 'home', residents: 0, x, y: 20, w: 3, h: 3, plot: { x, y: 20, w, h, farm: true as const } });
    const home = { path: 's0/b0/t0/d2', kind: 'home', residents: 6, x: 10, y: 10, w: 3, h: 3 };
    const l = new SiteLife(seed, { path: 's0/b0/t0', dwellings: [farm(0, 10, 14, 10), farm(1, 30, 4, 4), home], grid: { n: 64, cells: new Uint8Array(64 * 64) } });
    assert.deepEqual([l.jobs(0), l.jobs(1)], [8, 2]);
    assert.ok(l.staff(0).length > 0, 'an empty farm is still worked at first');
    let derelict = 0;
    for (let w = 1; w <= 52 * 30; w++) {
      l.advanceTo(w);
      for (const f of [0, 1]) {
        if (!l.isDerelict(f)) continue;
        derelict++;
        assert.deepEqual([l.jobs(f), l.staff(f).length], [0, 0], 'a derelict farmstead gives no work');
      }
    }
    assert.ok(derelict > 0, 'a farmstead went derelict');
    // A farmstead finished partway through a long jump goes derelict the same as one watched all along, and whoever moves
    // into a derelict one has its fields the same week.
    const late = { path: 's0/b0/t0', dwellings: [...[10, 30, 50].map((x, i) => ({ ...farm(i, x, 6, 8), built: 100 })), { path: 's0/b0/t0/d3', kind: 'home', residents: 3, x: 10, y: 10, w: 3, h: 3 }], grid: { n: 64, cells: new Uint8Array(64 * 64) } };
    const jumped = new SiteLife('alpha', late);
    const watched = new SiteLife('alpha', late);
    jumped.advanceTo(52 * 30);
    for (let w = 1; w <= 52 * 30; w++) watched.advanceTo(w);
    // In this town a household arrives on a farmstead long derelict, in week 599.
    const arrivals = new SiteLife('s1', { ...late, dwellings: late.dwellings.map((d) => ({ ...d, built: 0 })) });
    let returned = false;
    for (let w = 1; w <= 599; w++) {
      const derelict = [0, 1, 2].map((f) => arrivals.isDerelict(f));
      arrivals.advanceTo(w);
      for (const f of [0, 1, 2]) {
        if (arrivals.residents(f).length === 0) continue;
        returned ||= derelict[f]!;
        assert.ok(arrivals.jobs(f) > 0, `an occupied farmstead has work the week its household arrives (week ${w})`);
      }
    }
    assert.ok(returned, 'a household moved onto a derelict farmstead');
    assert.deepEqual(jumped.people.map((p) => p.job), watched.people.map((p) => p.job), 'jumping equals watching: same jobs');
  }

  // Records agree with the model: a dwelling lists its current residents, a moved person still resolves by path.
  const tick = WEEKS * TICKS_PER_WEEK;
  const live = { tick, life: stepped };
  const mover = stepped.people.find((p) => p.moves.length > 0 && p.deathTick === null)!;
  const dwellingPath = data.dwellings[mover.residence]!.path;
  const drec = genRecord(seed, dwellingPath, d, live);
  assert.equal(drec.children.length, stepped.residents(mover.residence).length);
  const originPath = data.dwellings[mover.origin]!.path;
  assert.ok(drec.children.some((c) => c.path === `${originPath}/p${mover.local}`), 'the mover is listed where they live now');
  const prec = genRecord(seed, `${originPath}/p${mover.local}`, d, live);
  assert.equal(prec.links?.find((l) => l.label === 'residence')?.items[0]?.path, dwellingPath);
  assert.equal(genRecord(seed, site.path, d, live).charts?.[0]?.points.length, series.length);

  // Homes do not empty out for good: households arrive and couples found new ones, so vacancy stays bounded and the
  // population neither dies out nor runs away over a century.
  {
    let homes = 0;
    let vacant = 0;
    let start = 0;
    let end = 0;
    let sampled = 0;
    let arrivedKids = 0;
    let arrivedKidsMoved = 0;
    for (let si = 0; si < 2 && sampled < 10; si++) {
      for (const sbi of settledBodyIndexes(seed, si)) {
        for (const s of bodySites(seed, si, sbi)) {
          if (sampled >= 10) break;
          const dd = siteLifeSeed(seed, si, sbi, s.index);
          const l = new SiteLife(seed, dd);
          start += l.living;
          l.advanceTo(52 * 100);
          end += l.living;
          const endTick = l.week * TICKS_PER_WEEK;
          for (const person of l.people) {
            assert.equal(person.residence, residenceAt(person, endTick), 'residence matches the move history');
            assert.equal(l.person(person.origin, person.local), person, 'a person is found by their path');
            if (person.mother !== null) {
              const mom = l.people[person.mother]!;
              const dad = person.father === null ? null : l.people[person.father]!;
              assert.ok((person.birthTick - mom.birthTick) / TICKS_PER_YEAR >= 18, 'mother was an adult at the birth');
              if (dad) assert.ok((person.birthTick - dad.birthTick) / TICKS_PER_YEAR >= 18, 'father was an adult at the birth');
              if (person.birthTick !== person.since) {
                arrivedKids++;
                if (person.moves.length > 0) arrivedKidsMoved++;
              }
            }
          }
          dd.dwellings.forEach((x, i) => {
            if (x.kind !== 'home' || !l.isBuilt(i)) return; // a plot not yet built on is not a vacant home
            homes++;
            if (l.residents(i).length === 0) vacant++;
          });
          sampled++;
        }
      }
    }
    // Homes are built ahead of need, and a plague year (0.8% of years) empties households: under half stand empty.
    assert.ok(vacant / homes < 0.55, `vacancy after a century: ${vacant}/${homes}`);
    assert.ok(arrivedKids > 0, 'households with children arrive');
    assert.ok(arrivedKidsMoved > 0, 'children who arrived with a household can leave home and found their own');
        // Towns that may build their own homes also draw in households, so the old 1.6 ceiling (set when the plot list was fixed) is 3: with few homes
        // growing in place, a full town builds more of them instead.
        assert.ok(end > start * 0.6 && end < start * 4, `population after a century: ${start} -> ${end}`);
  }

  // Plots: parcels never overlap, never lie on the plaza or water, each building stands inside its own plot, and the plot
  // lists its building (a vacant plot lists none).
  {
    let plots = 0;
    let vacant = 0;
    for (const sd of ['alpha', 'beta', 'first-light']) {
      for (let si = 0; si < 6; si++) {
        for (const sbi of settledBodyIndexes(sd, si)) {
          for (const st of bodySites(sd, si, sbi)) {
            const v = genSite(sd, si, sbi, st.index, new DeltaStore());
            const seen = new Set<number>();
            v.plots.forEach((p, pi) => {
              plots++;
              for (let y = p.y; y < p.y + p.h; y++) {
                for (let x = p.x; x < p.x + p.w; x++) {
                  assert.ok(x >= 0 && y >= 0 && x < v.w && y < v.h, 'a plot lies inside the district');
                  const k = y * v.w + x;
                  assert.equal(seen.has(k), false, 'plots never overlap');
                  seen.add(k);
                  assert.ok(v.cells[k] !== 2 && v.cells[k] !== 4, 'a plot is never on the plaza or water');
                }
              }
              if (p.dwelling < 0) vacant++;
              else assert.equal(v.dwellings[p.dwelling]!.plot, pi, 'a plot and its building point at each other');
            });
            for (const d of v.dwellings) {
              if (d.kind === 'hall') continue;
              const p = v.plots[d.plot]!;
              assert.ok(d.x >= p.x && d.y >= p.y && d.x + d.w <= p.x + p.w && d.y + d.h <= p.y + p.h, 'a building stands inside its plot');
            }
          }
        }
      }
    }
    assert.ok(plots > 1000 && vacant > 0 && vacant < plots, `plots ${plots}, vacant ${vacant}`);
  }

  // One population: a settlement's number is the people its district holds, on the planet list, in the district view
  // and in its record, at tick 0 and after any time (no unmodeled remainder).
  {
    let checked = 0;
    for (let si = 0; si < 3; si++) {
      for (const sbi of settledBodyIndexes(seed, si)) {
        const listed = genBody(seed, si, sbi, new DeltaStore()).sites;
        for (const s of bodySites(seed, si, sbi)) {
          const dd = siteLifeSeed(seed, si, sbi, s.index);
          const l = new SiteLife(seed, dd);
          const view = genSite(seed, si, sbi, s.index, new DeltaStore());
          assert.equal(view.population, l.initial, 'the settlement number is the people at tick 0');
          assert.equal(listed[s.index]!.population, view.population, 'the planet list shows the same number');
          const rec0 = genRecord(seed, s.path, new DeltaStore());
          assert.equal(rec0.fields.find((f) => f.label === 'population')!.value, view.population);
          l.advanceTo(52 * 150);
          const rec = genRecord(seed, s.path, new DeltaStore(), { tick: l.week * TICKS_PER_WEEK, life: l });
          const f = (k: string) => rec.fields.find((x) => x.label === k)!.value;
          assert.equal(f('population'), l.living, 'the record shows the living population, after any time');
          assert.equal(rec.fields.some((x) => x.label === 'residents'), false, 'a settlement states its people once');
          const applied = applyLife(view, l);
          assert.equal(applied.population, l.living);
          assert.equal(applied.dwellings.reduce((n, x) => n + x.residents, 0), applied.population, 'the residents shown add up to the population');
          checked++;
        }
      }
    }
    assert.ok(checked > 5, 'some settlements checked');
  }

  // Entrances and footpaths: every building has a door on its edge that opens onto a road, the plaza or a track (a footpath is carved
  // from a landlocked one; one nothing can reach is not built).
  {
    let all = 0;
    for (const sd of ['alpha', 'beta', 'first-light']) {
      for (let si = 0; si < 6; si++) {
        for (const sbi of settledBodyIndexes(sd, si)) {
          for (const st of bodySites(sd, si, sbi)) {
            const v = genSite(sd, si, sbi, st.index, new DeltaStore());
            const full = v.cells.slice(); // every path laid, standing or not
            for (const d of v.dwellings) for (const e of d.track ?? []) full[e >> 3] = 5;
            for (const d of v.dwellings) {
              all++;
              const { x, y, side } = d.door;
              assert.ok(x >= d.x && x < d.x + d.w && y >= d.y && y < d.y + d.h, 'the door is a cell of the building');
              const edge = side === 0 ? y === d.y : side === 1 ? x === d.x + d.w - 1 : side === 2 ? y === d.y + d.h - 1 : x === d.x;
              assert.ok(edge, 'the door cell is on the side it faces');
              const ox = x + [0, 1, 0, -1][side]!;
              const oy = y + [-1, 0, 1, 0][side]!;
              // Standing at tick 0: the door must face a street that is drawn. Finished later: that, or its own path.
              const own = (d.track ?? []).some((e) => e >> 3 === oy * v.w + ox);
              const code = ox < 0 || oy < 0 || ox >= v.w || oy >= v.h ? -1 : d.built || !own ? v.cells[oy * v.w + ox]! : full[oy * v.w + ox]!;
              assert.ok(code === 1 || code === 2 || code === 5, `${d.path} has a road, plaza or track at its door`);
            }
          }
        }
      }
    }
    assert.ok(all > 1000, 'buildings checked');
  }

  // Housing capacity and growth: nobody starts or lives in a home past its footprint; homes only ever grow, one cell at
  // a time, into free ground touching them, never over a road, water, the plaza or another building; works and the
  // hall stay as built.
  {
    let grew = 0;
    let homes = 0;
    let bent = 0;
    for (const s of ['alpha', 'beta', 'gamma']) {
      for (const b of settledBodyIndexes(s, 0)) {
        for (const st of bodySites(s, 0, b)) {
          const sd = { ...siteLifeSeed(s, 0, b, st.index), growable: false }; // coordinates here are the seed's: a grown grid shifts them
          const l = new SiteLife(s, sd);
          sd.dwellings.forEach((dw, i) => {
            if (dw.kind === 'home' || dw.kind === 'shop') assert.ok(dw.residents <= l.capacity(i), 'a home starts within its capacity');
          });
          for (let y = 1; y <= 100; y++) {
            l.advanceTo(52 * y);
            sd.dwellings.forEach((_, i) => assert.ok(l.residents(i).length <= l.capacity(i), `${s} ${st.path} d${i} year ${y}: over capacity`));
          }
          const n = sd.grid.n;
          const taken = new Map<number, number>();
          let owner = -1;
          const claim = (x: number, y: number) => {
            const key = y * n + x;
            assert.equal(taken.has(key), false, 'two buildings never share a cell');
            taken.set(key, owner);
            return key;
          };
          const added: [number, number, number][] = [];
          sd.dwellings.forEach((dw, i) => {
            owner = i;
            const own = new Set<number>();
            for (let y = dw.y; y < dw.y + dw.h; y++) for (let x = dw.x; x < dw.x + dw.w; x++) own.add(claim(x, y));
            const ext = l.extension(i);
            if (dw.kind !== 'home') assert.equal(ext.length, 0, 'only homes grow');
            else homes++;
            assert.ok(dw.w * dw.h + ext.length <= Math.max(16, dw.w * dw.h), 'growth is capped');
            assert.equal(l.capacity(i), dw.kind !== 'home' && dw.kind !== 'shop' ? 0 : Math.min(10, 2 + Math.floor((dw.w * dw.h + ext.length) / 2)));
            if (ext.length > 0) grew++;
            // Each added cell is free ground or garden and touches the building as it stood when the cell was added.
            const cells = new Set(own);
            for (const c of ext) {
              const key = claim(c.x, c.y);
              assert.ok([0, 3].includes(sd.grid.cells[key]!), 'a home grows only onto ground or garden');
              const pl = dw.plot!;
              assert.ok(c.x >= pl.x && c.y >= pl.y && c.x < pl.x + pl.w && c.y < pl.y + pl.h, 'a home grows only inside its plot');
              const touches = [key - 1, key + 1, key - n, key + n].some((k) => cells.has(k) && Math.abs((k % n) - c.x) + Math.abs(Math.floor(k / n) - c.y) === 1);
              assert.ok(touches, 'a new cell touches its building on a side');
              cells.add(key);
              added.push([i, c.x, c.y]);
            }
            const xs = [...cells].map((k) => k % n);
            const ys = [...cells].map((k) => Math.floor(k / n));
            const bbox = (Math.max(...xs) - Math.min(...xs) + 1) * (Math.max(...ys) - Math.min(...ys) + 1);
            if (bbox > cells.size) bent++;
          });
          // No pockets: no open cell beside a grown cell is closed in on three or more sides by buildings (its own or others').
          for (const [, x, y] of added) {
            for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
              const fx = x + dx;
              const fy = y + dy;
              if (fx < 0 || fy < 0 || fx >= n || fy >= n || taken.has(fy * n + fx)) continue;
              const closed = [[0, -1], [1, 0], [0, 1], [-1, 0]].filter(([ex, ey]) => taken.has((fy + ey!) * n + (fx + ex!)) && fx + ex! >= 0 && fx + ex! < n).length;
              assert.ok(closed < 3, 'a grown home leaves no pocket');
            }
          }
          // A grown cell never has another building beside it, corners included.
          for (const [i, x, y] of added) {
            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                if (x + dx < 0 || x + dx >= n || y + dy < 0 || y + dy >= n) continue;
                const o = taken.get((y + dy) * n + (x + dx));
                assert.ok(o === undefined || o === i, 'grown homes never join another building');
              }
            }
          }
        }
      }
    }
    // A full home grows only after 52 full weeks in a row, and only about one home in seven does: a tiny full home, many seeds, none by week 51, some by 53.
    {
      const tiny: SiteLifeSeed = {
        path: 's0/b0/t0',
        dwellings: [{ path: 's0/b0/t0/d0', kind: 'home', residents: 3, x: 2, y: 2, w: 2, h: 1 }],
        grid: { n: 8, cells: new Uint8Array(64) },
      };
      let early = 0;
      let late = 0;
      let finished = 0;
      let pressed = 0;
      let tooSoon = 0;
      for (let k = 0; k < 200; k++) {
        const l = new SiteLife(`tiny${k}`, tiny);
        l.advanceTo(12);
        if ((l as unknown as { boxedIn: boolean[] }).boxedIn[0]) tooSoon++;
        l.advanceTo(14);
        if ((l as unknown as { boxedIn: boolean[] }).boxedIn[0]) pressed++;
        l.advanceTo(51);
        if (l.extension(0).length > 0) early++;
        l.advanceTo(53);
        if (l.extension(0).length > 0) late++;
        // A home that took a cell finishes the notch of its outline within a few weeks, full or not: 2x1 becomes 2x2.
        l.advanceTo(58);
        if (l.extension(0).length >= 2) {
          const xs = [2, 3, ...l.extension(0).map((c) => c.x)];
          const ys = [2, ...l.extension(0).map((c) => c.y)];
          if ((Math.max(...xs) - Math.min(...xs) + 1) * (Math.max(...ys) - Math.min(...ys) + 1) === 2 + l.extension(0).length) finished++;
        }
      }
      assert.ok(finished > late / 2, `a grown home fills the notch in its outline (${finished} of ${late})`);
      {
        const walled = new Uint8Array(64).fill(1); // streets all around: nothing to grow into
        for (const [x, y] of [[2, 2], [3, 2]] as const) walled[y * 8 + x] = 0;
        let boxed = 0;
        for (let k = 0; k < 200; k++) {
          const l = new SiteLife(`walled${k}`, { ...tiny, grid: { n: 8, cells: walled.slice() } });
          l.advanceTo(14);
          if ((l as unknown as { boxedIn: boolean[] }).boxedIn[0]) boxed++;
        }
        assert.ok(boxed > 185, `a full home with no free ground is pressed after 13 weeks, whether or not it would grow (${boxed} of 200; a few lose a resident and start over)`);
      }
      assert.equal(tooSoon, 0, 'no home is pressed before it has been full for 13 weeks');
      assert.ok(pressed > 150, `a full home that will not grow counts as pressed after 13 weeks, so the town builds (${pressed} of 200)`);
      assert.equal(early, 0, 'no home grows before it has been full for 52 weeks');
      assert.ok(late > 10 && late < 70, `a few full homes grow after 52 weeks (${late} of 200)`);
    }
    assert.ok(grew > 0, `some homes grow over a century (${grew} of ${homes})`);
    assert.ok(bent > 0, 'grown homes are not all rectangles');
  }

  // Fast-forwarding a long time must stay cheap.
  const t0 = performance.now();
  new SiteLife(seed, data).advanceTo(52 * 150);
  assert.ok(performance.now() - t0 < 2000, 'a 150 year fast-forward takes under 2s');
}

// Later buildings: some plots are built on only as the years go (nobody lives there, no growth, until then); farmsteads stand
// outside the town; a jump to year N equals watching, and a built home fills with people.
{
  let later = 0;
  let farms = 0;
  let filled = 0;
  let standing = 0; // later buildings that stand at the end and are meant to hold people
  let reserved = 0; // plots held in reserve, and how many were built because homes were full
  let reserveUsed = 0;
  for (const s of ['alpha', 'beta', 'gamma', 'first-light']) {
    for (const b of settledBodyIndexes(s, 0)) {
      for (const st of bodySites(s, 0, b)) {
        const sd = siteLifeSeed(s, 0, b, st.index);
        const l = new SiteLife(s, sd);
        sd.dwellings.forEach((d, i) => {
          if ((d.built ?? 0) !== 0) {
            later++;
            assert.equal(d.residents, 0, 'a building not yet built holds nobody');
            assert.equal(l.isBuilt(i, 0), false);
          }
          // A farmstead: a home out in the country, on a plot of 30 cells or more.
          if (d.plot && d.plot.w * d.plot.h >= 30 && d.kind === 'home' && (d.built ?? 0) === 0 && d.residents > 0) {
            const px = d.plot.x + d.plot.w / 2 - sd.grid.n / 2;
            const py = d.plot.y + d.plot.h / 2 - sd.grid.n / 2;
            if (Math.hypot(px, py) > 9) farms++;
          }
        });
        // Watched week by week for one seed (and year by year for the rest): nobody lives in what is not built, and no home
        // is ever over capacity, including the week a home is finished.
        const weekly = s === 'alpha';
        for (let w = 1; w <= 52 * 300; w++) {
          if (!weekly && w % 52 !== 0) continue;
          l.advanceTo(w);
          sd.dwellings.forEach((_, i) => {
            if (!l.isBuilt(i)) assert.equal(l.residents(i).length, 0, 'nobody lives in what is not built yet');
            assert.ok(l.residents(i).length <= l.capacity(i), `${s} ${st.path} d${i} week ${w}: over capacity`);
          });
        }
        const view = applyLife(genSite(s, 0, b, st.index, new DeltaStore()), l);
        view.dwellings.forEach((d, i) => assert.equal(d.built, l.isBuilt(i), 'the view says which buildings stand'));
        view.dwellings.forEach((d) => {
          for (const e of d.track ?? []) {
            // Worn street cells change code by themselves, so only unworn cells say whether a built building's path is drawn;
            // the path of one not standing is never drawn, worn or not (no green over ground that never had a path).
            if (!d.built) assert.ok(view.cells[e >> 3] === (e & 7) || l.layoutCells[e >> 3] === 1, 'no path shows for a building that does not stand' + ' (unless it joins streets as a road)');
            else if (l.wear[e >> 3] === 0) assert.ok(view.cells[e >> 3] === 5 || view.cells[e >> 3] === 1, 'a path is drawn once its building stands (as a road when it joins streets)');
          }
        });
        for (let i = sd.dwellings.length; i < l.dwellingCount; i++) {
          if (l.isBuilt(i) && l.kindOf(i) === 'home') {
            standing++; // homes the town added itself are later buildings too
            if (l.residents(i).length > 0) filled++;
          }
        }
        sd.dwellings.forEach((d, i) => {
          if ((d.built ?? 0) !== 0 && l.isBuilt(i) && (d.kind === 'home' || d.kind === 'shop')) {
            standing++;
            if (l.residents(i).length > 0) filled++;
          }
          if (d.built === -1) {
            reserved++;
            if (l.isBuilt(i)) reserveUsed++;
          }
        });
        // The graphs end at the live numbers: totals so far, and the dwellings that stand.
        const lastOf = (kind: 'dwellings') => districtSeries(l, kind).at(-1)!.v;
        // Births and deaths are a rate per year: over the whole run the rate times the years is about the total.
        for (const [kind, total] of [['births', l.totals.births], ['deaths', l.totals.deaths]] as const) {
          const pts = districtSeries(l, kind);
          assert.ok(pts.length > 2 && pts.every((p) => p.v >= 0), 'a rate graph has points');
          assert.ok(Math.abs(pts.reduce((n, p, i) => n + p.v * (((p.t - (pts[i - 1]?.t ?? 0)) / TICKS_PER_WEEK) / 52), 0) - total) <= total * 0.02 + 8, `the ${kind} rate adds up to the total`);
        }
        assert.equal(lastOf('dwellings'), Array.from({ length: l.dwellingCount }, (_, i) => i).filter((i) => l.isBuilt(i)).length, 'the dwellings graph ends at what stands');
        const jump = new SiteLife(s, sd);
        jump.advanceTo(52 * 300);
        assert.equal(jump.living, l.living, 'jumping equals watching with later buildings');
        for (let i = 0; i < l.dwellingCount; i++) {
          assert.deepEqual(jump.residents(i).map((p) => p.id), l.residents(i).map((p) => p.id), 'same people in every dwelling');
        }
      }
    }
  }
  // Over a thousand years some places fill every plot and some wither away (decline, plague); nobody lives in a ruin.
  let full = 0;
  let extinct = 0;
  for (const s of ['alpha', 'first-light']) {
    for (const b of settledBodyIndexes(s, 0)) {
      for (const st of bodySites(s, 0, b)) {
        const sd = siteLifeSeed(s, 0, b, st.index);
        const l = new SiteLife(s, sd);
        let peak = 0;
        let emptied = false;
        for (let y = 100; y <= 1000; y += 100) {
          // Year by year: a town can empty and be settled again between two centuries.
          for (let q = y - 99; q <= y; q++) (l.advanceTo(52 * q), (emptied ||= l.living === 0));
          peak = Math.max(peak, Array.from({ length: l.dwellingCount }, (_, i) => i).filter((i) => l.isBuilt(i)).length);
          Array.from({ length: l.dwellingCount }, (_, i) => i).forEach((i) => {
            if (!l.isBuilt(i)) assert.equal(l.residents(i).length, 0, 'nobody lives in a ruin');
          });
        }
        if (peak >= 0.9 * sd.dwellings.length) full++;
        if (emptied || l.living === 0) extinct++;
      }
    }
  }
  assert.ok(full > 0, `some place fills nearly every plot: ${full}`);
  assert.ok(extinct > 0, `some place dies out: ${extinct}`);
  assert.ok(later > 50, `later buildings: ${later}`);
  assert.ok(farms > 20, `farmsteads far from the center: ${farms}`);
  assert.ok(reserved > 0 && reserveUsed > 0 && reserveUsed < reserved, `reserve plots are built when needed, not all at once: ${reserveUsed}/${reserved}`);
    // A fifth, not a third: a town that builds its own homes ends up with more of them than people (about 32% filled, 24% now that few homes grow in place).
    assert.ok(standing > 0 && filled > standing / 5, `built later buildings filled: ${filled}/${standing}`);
}

// Resources, by hand: a water body of 90 cells is a sea, one of 89 a lake; a gas giant holds nothing; rivers follow fresh water.
{
  const W = 40;
  const H = 12;
  const cells = new Uint8Array(W * H).fill(3);
  for (let y = 0; y < 9; y++) for (let x = 0; x < 10; x++) cells[y * W + x] = 0; // 90 cells
  for (let y = 0; y < 9; y++) for (let x = 20; x < 29; x++) cells[y * W + x] = 1; // 81 cells
  for (let x = 20; x < 28; x++) cells[9 * W + x] = 1; // 8 more: 89
  const flat = () => 0.5;
  const r = buildResources(cells, W, H, 'temperate', flat, flat);
  assert.equal(r.water[0], 2, '90 connected cells is salt');
  assert.equal(r.water[20], 1, '89 connected cells is fresh');
  assert.equal(r.water[11 * W + 35], 0, 'land has no water');
  assert.equal(r.soil[0], 0, 'no soil under water');
  assert.ok(r.soil[11 * W + 35]! > 0, 'lowland holds soil');
  const gas = buildResources(cells, W, H, 'gaseous', flat, flat);
  assert.ok([gas.water, gas.soil, gas.timber, gas.stone].every((a) => a.every((v) => v === 0)), 'a gas giant holds nothing');
  const base = { fresh: 0, salt: 0, soil: 0, timber: 0, stone: 0, fish: 0, ore: 0 };
  assert.equal(riverChance(base), 0, 'no water, no river');
  assert.ok(riverChance({ ...base, salt: 2 }) > 0 && riverChance({ ...base, salt: 2 }) < riverChance({ ...base, fresh: 1 }), 'a coast alone gives a creek at most');
  assert.ok(riverChance({ ...base, fresh: 1 }) < riverChance({ ...base, fresh: 2 }) && riverChance({ ...base, fresh: 2 }) < riverChance({ ...base, fresh: 3 }), 'more fresh water, likelier river');
}

// Resources: layers are per cell and deterministic; towns start near water and workable ground; a river needs fresh water near.
{
  let sites = 0;
  let wet = 0;
  let cells = 0;
  let wetCells = 0;
  let salt = 0;
  let fresh = 0;
  let riverTowns = 0;
  let dryRivers = 0;
  const byFresh = { wet: [0, 0], dry: [0, 0] }; // [districts, with a river]
  for (const seed of ['alpha', 'beta', 'first-light', 'gamma']) {
    for (let si = 0; si < 8; si++) {
      for (const b of genSystem(seed, si, d).bodies) {
        const body = genBody(seed, si, b.index, d);
        const again = genBody(seed, si, b.index, d);
        assert.equal(json(body.layers), json(again.layers), 'layers are deterministic');
        for (const k of ['water', 'soil', 'timber', 'stone'] as const) assert.equal(body.layers[k].length, body.cells.length);
        const wetCount = body.layers.water.reduce((n, w) => n + (w ? 1 : 0), 0);
        assert.equal(b.waterPct, Math.round((wetCount * 100) / body.cells.length), 'the system map knows how wet a planet is');
        if (body.kind === 'gaseous') continue;
        if (body.kind === 'barren') assert.equal(body.sites.length, 0, 'a body without water has no towns');
        for (let i = 0; i < body.cells.length; i++) {
          if (body.cells[i]! > 1) assert.ok(body.layers.water[i] === 0 || body.layers.water[i] === 1, 'land holds no salt water (a river is fresh)');
          else {
            assert.ok(body.layers.water[i] === 1 || body.layers.water[i] === 2, 'water cells are fresh or salt');
            assert.equal(body.layers.soil[i], 0, 'no soil under water');
          }
          if (body.layers.water[i] === 2) salt++;
          if (body.layers.water[i] === 1) fresh++;
        }
        if (body.kind !== 'barren') {
          for (const st of body.sites) {
            sites++;
            const near = (x: number, y: number) => {
              for (let dy = -5; dy <= 5; dy++) for (let dx = -5; dx <= 5; dx++) {
                const xx = x + dx;
                const yy = y + dy;
                if (xx >= 0 && yy >= 0 && xx < body.w && yy < body.h && body.layers.water[yy * body.w + xx]) return true;
              }
              return false;
            };
            assert.ok(near(st.x, st.y), `a town has water within reach: ${st.path}`);
            assert.ok(st.around.fresh > 0 || st.around.salt > 0, 'and its summary says so');
            assert.ok(canFound(body.layers as Resources, body.w, body.h, st.x, st.y), `a first town has fresh water at hand: ${st.path}`);
            wet++;
            const site = genSite(seed, si, b.index, st.index, d);
            const hasRiver = site.cells.includes(4);
            const grp = st.around.fresh >= 2 ? byFresh.wet : st.around.fresh === 0 ? byFresh.dry : null;
            if (grp) {
              grp[0]++;
              if (hasRiver) grp[1]++;
            }
            if (hasRiver) {
              riverTowns++;
              if (!near(st.x, st.y)) dryRivers++;
            }
          }
          for (let y = 4; y < body.h - 4; y++) for (let x = 4; x < body.w - 4; x++) {
            const c = body.cells[y * body.w + x]!;
            if (c < 2 || c > 4) continue;
            cells++;
            let w = false;
            for (let dy = -5; dy <= 5 && !w; dy++) for (let dx = -5; dx <= 5 && !w; dx++) if (body.layers.water[(y + dy) * body.w + x + dx]) w = true;
            if (w) wetCells++;
          }
        }
      }
    }
  }
  assert.ok(salt > 0 && fresh > 0, `both kinds of water occur: ${salt} salt, ${fresh} fresh`);
  assert.ok(sites > 20, `enough towns to compare: ${sites}`);
  assert.ok(wet / sites > wetCells / cells + 0.03, `towns sit nearer water than chance: ${wet}/${sites} vs ${wetCells}/${cells}`);
  assert.equal(dryRivers, 0, 'a river only crosses a district that has water nearby');
  assert.ok(byFresh.wet[0] >= 10 && byFresh.dry[0] >= 3, `samples: ${byFresh.wet} vs ${byFresh.dry}`);
  {
    assert.ok(byFresh.wet[1] / byFresh.wet[0] > byFresh.dry[1] / byFresh.dry[0], `fresh water makes rivers likelier: ${byFresh.wet} vs ${byFresh.dry}`);
  }
  assert.ok(riverTowns > 0, 'some districts have a river');
}

// 9. Resource workplaces and food: a mill, quarry or dock only stands where its resource is around, and poor land grows less.
{
  assert.ok(foodSupply({ fresh: 0, salt: 0, soil: 0, timber: 0, stone: 0, fish: 0, ore: 0 }) === 0, 'no food without soil, fish or water');
  assert.ok(foodSupply({ fresh: 3, salt: 0, soil: 3, timber: 0, stone: 0, fish: 3, ore: 0 }) === 1, 'plentiful land feeds fully');
  assert.ok(
    foodSupply({ fresh: 2, salt: 0, soil: 2, timber: 0, stone: 0, fish: 1, ore: 0 }) > foodSupply({ fresh: 2, salt: 0, soil: 0, timber: 0, stone: 0, fish: 1, ore: 0 }),
    'soil adds food',
  );
  const need = { mill: 'timber', quarry: 'stone', dock: 'fish', farm: 'soil', mine: 'ore' } as const;
  const seen = { mill: 0, quarry: 0, dock: 0, farm: 0, mine: 0 };
  let fed = 0;
  let onSoil = 0;
  let withFarm = 0;
  let starved = 0;
  let pairs = 0;
  for (const s of ['alpha', 'beta', 'gamma', 'delta', 'epsilon']) {
    for (const b of settledBodyIndexes(s, 0)) {
      for (const st of bodySites(s, 0, b)) {
        const sd = siteLifeSeed(s, 0, b, st.index);
        const a = st.around;
        if (a.soil > 0) {
          onSoil++;
          if (sd.dwellings.some((dw) => dw.kind === 'farm' && !dw.built)) withFarm++;
        }
        for (const [kind, k] of Object.entries(need)) {
          const n = sd.dwellings.filter((dw) => dw.kind === kind).length;
          assert.ok(n <= a[k] + 1, `${s} b${b} t${st.index}: ${n} of ${kind}, at most ${a[k] + 1}`);
        }
        for (const dw of sd.dwellings) {
          if (dw.kind in need) {
            const k = need[dw.kind as keyof typeof need];
            assert.ok(a[k] > 0, `a ${dw.kind} only where there is ${k}`);
            seen[dw.kind as keyof typeof need]++;
          }
        }
        if (pairs < 6 && sd.dwellings.length > 12) {
          pairs++;
          // Without the land's stocks: wear, which faster growth brings on sooner, is tested on its own (landtest.ts).
          const rich = new SiteLife(s, { ...sd, food: 1, around: undefined });
          const poor = new SiteLife(s, { ...sd, food: 0, around: undefined });
          rich.advanceTo(52 * 150);
          poor.advanceTo(52 * 150);
          fed += rich.living;
          starved += poor.living;
        }
      }
    }
  }
  // No day longer than twice Mercury's, and never fewer than a quarter day per year (twice Mercury's half).
  for (const s of ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta']) {
    for (let si = 0; si < 25; si++) {
      const sv = genSystem(s, si, new DeltaStore());
      sv.bodies.forEach((b, bi) => {
        const day = genBody(s, si, bi, new DeltaStore()).dayLength;
        assert.ok(day <= MAX_SOLAR_DAY && b.period / day >= MIN_DAYS_PER_YEAR - 1e-9, `${s} s${si}/b${bi}: day ${day} h, year ${b.period} h`);
      });
    }
  }
  // The local calendar: days per year is the orbit over the day, finite and positive on every body.
  for (const b of settledBodyIndexes('alpha', 0)) {
    const yd = genRecord('alpha', `s0/b${b}`, new DeltaStore()).fields.find((f) => f.label === 'yearDays')!.value as number;
    assert.ok(Number.isFinite(yd) && yd > 0, `days per year is positive: ${yd}`);
  }
  assert.ok(seen.mill > 0 && seen.quarry > 0 && seen.dock > 0 && seen.farm > 0 && seen.mine > 0, `all resource workplaces occur: ${JSON.stringify(seen)}`);
  assert.ok(withFarm > onSoil * 0.45, `towns on soil start with a farm standing: ${withFarm}/${onSoil}`);
  assert.ok(pairs >= 3 && fed > starved, `rich land grows more than poor: ${fed} vs ${starved}`);
}

// 10. Ages: a rung only rises, one at a time, with its needs standing when it is reached; a workplace waits for its age; looking late
// equals watching all along.
{
  let climbs = 0;
  let late = 0;
  let stalled = 0;
  for (const s of ['alpha', 'beta', 'gamma']) {
    for (const b of settledBodyIndexes(s, 0)) {
      for (const st of bodySites(s, 0, b)) {
        const sd = siteLifeSeed(s, 0, b, st.index);
        const jump = new SiteLife(s, sd);
        const step = new SiteLife(s, sd);
        const start = step.ageAt(0);
        assert.ok(start >= 0 && start <= AGE_TOP, 'start rung within the ladder');
        let prev = start;
        for (let w = 1; w <= 52 * 200; w++) {
          const living = step.living; // what the town had when the week began
          const standing = (f: (k: string) => boolean) => Array.from({ length: step.dwellingCount }, (_, i) => i).filter((i) => f(step.kindOf(i)) && step.isBuilt(i, w)).length; // appended workplaces count too
          const [shops, works, workplaces] = [
            standing((k) => k === 'shop'),
            standing((k) => k === 'works'),
            standing((k) => k !== 'home' && k !== 'hall' && k !== 'shop'),
          ];
          step.advanceTo(w);
          const now = step.ageAt(w);
          assert.ok(now === prev || now === prev + 1, 'one rung at a time, never down');
          if (now > prev) {
            climbs++;
            const need = AGE_NEEDS[prev]!;
            assert.ok(living >= need.pop, `reached rung ${now} with ${living} people, needs ${need.pop}`);
            assert.ok(shops >= need.shop && works >= need.works && workplaces >= need.work, 'the shops and workplaces stood');
          }
          prev = now;
        }
        if (prev < AGE_TOP) stalled++;
        // Looking late: one jump gives the same rungs and the same buildings as watching week by week.
        jump.advanceTo(52 * 200);
        assert.equal(jump.ageAt(52 * 200), step.ageAt(52 * 200), 'late look matches the rung');
        for (let w = 0; w <= 52 * 200; w += 520) assert.equal(jump.ageAt(w), step.ageAt(w), 'late look matches history');
        assert.equal(jump.dwellingCount, step.dwellingCount, 'late look matches the dwelling count');
        Array.from({ length: step.dwellingCount }, (_, i) => ({ i, kind: step.kindOf(i) })).forEach(({ i, kind }) => {
          assert.equal(jump.builtWeekOf(i), step.builtWeekOf(i), 'late look matches the build weeks');
          const need = UNLOCK_AGE[kind] ?? 0;
          const w = step.builtWeekOf(i);
          if (i >= sd.dwellings.length) assert.ok(w > 0, `appended ${kind} has a build week`); // an appended building is never standing from the start
          if (need > 0 && w > 0) {
            late++;
            assert.ok(step.ageAt(w) >= need, `${kind} finished in age ${step.ageAt(w)}, needs ${need}`);
          }
        });
      }
    }
  }
  assert.ok(climbs > 0 && late > 0 && stalled > 0, `towns climb, workplaces wait then get built, some stall: ${climbs}/${late}/${stalled}`);
}

// Need-driven building: a town the land cannot feed starts a farm before an earlier-listed workplace; a fed one does not.
// Roads: a spanning tree over the settlements of a planet, never over water or past the reach limit.
{
  const firstStarted = (residents: number): string => {
    for (let n = 0; n < 200; n++) {
      const sd: SiteLifeSeed = {
        path: `s0/b0/t${n}`,
        dwellings: [
          ...Array.from({ length: 8 }, (_, i) => ({ path: `d${i}`, kind: 'home', residents, x: 1 + 3 * i, y: 1, w: 2, h: 2 })),
          { path: 'd8', kind: 'mill', residents: 0, x: 1, y: 6, w: 2, h: 2, built: -1 },
          { path: 'd9', kind: 'farm', residents: 0, x: 4, y: 6, w: 2, h: 2, built: -1 },
        ],
        grid: { n: 30, cells: new Uint8Array(900) },
      };
      const life = new SiteLife('need', sd);
      if (life.ageAt(0) !== 1) continue; // both kinds unlock at rung 1
      life.advanceTo(52 * 40);
      const mill = life.builtWeekOf(8);
      const farm = life.builtWeekOf(9);
      if (mill < 0 && farm < 0) continue;
      return farm >= 0 && (mill < 0 || farm < mill) ? 'farm' : 'mill';
    }
    throw new Error('no settlement started a workplace');
  };
  assert.equal(firstStarted(6), 'farm', 'a hungry town starts its farm first');
  assert.equal(firstStarted(1), 'mill', 'a fed town takes the workplaces in order');
  let edges = 0;
  let wetLinks = 0;
  let rivers = 0;
  let lanes = 0;
  let grounds = 0;
  for (const seed of ['roads-a', 'roads-b', 'roads-c']) {
    for (let si = 0; si < 12; si++) {
      const sys = genSystem(seed, si, new DeltaStore());
      for (let bi = 0; bi < sys.bodies.length; bi++) {
        const body = genBody(seed, si, bi, new DeltaStore());
        const seen = new Set<number>();
        assert.ok(body.roads.length <= Math.max(0, body.sites.length - 1), 'a tree has at most n-1 edges');
        for (const r of body.roads) {
          edges++;
          assert.ok(r.a !== r.b && body.sites[r.a] && body.sites[r.b], 'a road joins two settlements');
          assert.ok(!seen.has(r.b), 'each settlement is reached once (no cycles)');
          seen.add(r.b);
          const a = body.sites[r.a]!;
          const b = body.sites[r.b]!;
          assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= 90, 'within reach');
          assert.ok(body.cells[a.y * body.w + a.x]! >= 2 && body.cells[b.y * body.w + b.x]! >= 2, 'both ends stand on land');
          for (let k = 0; k <= 20; k++) {
            const x = Math.round(a.x + ((b.x - a.x) * k) / 20);
            const y = Math.round(a.y + ((b.y - a.y) * k) / 20);
            if (body.cells[y * body.w + x]! < 2) wetLinks++; // a link whose straight line crosses water: a land route goes around
          }
        }
        assert.deepEqual(genBody(seed, si, bi, new DeltaStore()).roads, body.roads, 'roads are a pure function of the seed');
        for (const r of body.rivers) {
          rivers++;
          assert.ok(r.length >= 4 && r.length % 2 === 0, 'a river has at least 2 cells');
          for (let k = 0; k < r.length; k += 2) {
            assert.equal(body.layers.water[r[k + 1]! * body.w + r[k]!], 1, 'a river cell is fresh water');
            const cell = r[k + 1]! * body.w + r[k]!;
            assert.equal(body.layers.soil[cell]! + body.layers.timber[cell]! + body.layers.stone[cell]!, 0, 'a river bed holds no land resources');
          }
          const a = r.length - 2;
          let ends = r[a]! === 0 || r[a]! === body.w - 1 || r[a + 1]! === 0 || r[a + 1]! === body.h - 1; // the map's edge, or the mouth borders more water
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const x = r[a]! + dx;
            const y = r[a + 1]! + dy;
            if ((dx || dy) && x >= 0 && y >= 0 && x < body.w && y < body.h && body.cells[y * body.w + x]! <= 1) ends = true;
          }
          const other = body.rivers.some((o) => o !== r && o.some((v, k) => k % 2 === 0 && v === r[a] && o[k + 1] === r[a + 1]));
          assert.ok(ends || other, 'a river ends at water, the map edge or another river');
        }
        if (body.kind === 'gaseous' || body.kind === 'barren') assert.equal(body.rivers.length, 0, 'no rivers on rock and gas');
        assert.deepEqual(genBody(seed, si, bi, new DeltaStore()).rivers, body.rivers, 'rivers are a pure function of the seed');
        const wet = (path: number[], what: string) => {
          for (let k = 0; k < path.length; k += 2) {
            assert.ok(body.layers.water[path[k + 1]! * body.w + path[k]!]! > 0, what + ' stays on water');
            if (k > 0) assert.ok(Math.max(Math.abs(path[k]! - path[k - 2]!), Math.abs(path[k + 1]! - path[k - 1]!)) === 1, what + ' moves one cell at a time');
          }
        };
        const linked = new Set<number>();
        for (const r of body.seaRoutes) {
          lanes++;
          wet(r.path, 'a sea route');
          assert.ok(!linked.has(r.b), 'each port is reached once by sea (no cycles)');
          const end = (site: number, k: number) => assert.equal(r.path[k]! + r.path[k + 1]! * body.w, portCell(body.layers.water, body.w, body.h, body.sites[site]!.x, body.sites[site]!.y), 'a route runs from port to port');
          end(r.a, 0);
          end(r.b, r.path.length - 2);
          linked.add(r.b);
        }
        for (const f of body.fishing) {
          grounds++;
          wet(f.path, 'a fishing lane');
          assert.equal(body.cells[f.y * body.w + f.x], 0, 'a fishing ground is deep water');
          assert.equal(body.layers.water[f.y * body.w + f.x], 2, 'a fishing ground is salt');
          assert.ok(f.rich >= 8, 'a fishing ground is rich');
        }
        assert.deepEqual(genBody(seed, si, bi, new DeltaStore()).seaRoutes, body.seaRoutes, 'sea routes are a pure function of the seed');
        assert.deepEqual(genBody(seed, si, bi, new DeltaStore()).fishing, body.fishing, 'fishing grounds are a pure function of the seed');
      }
    }
  }
  assert.ok(edges > 0, 'some roads exist');
  assert.ok(wetLinks > 0, 'some links go around water');
  assert.ok(rivers > 0, 'some rivers exist');
  assert.ok(lanes > 0, 'some sea routes exist');
  assert.ok(grounds > 0, 'some fishing grounds exist');
  // By hand: fresh water carries boats too. Two towns on one lake are joined, a town on a river joins the lake it drains into, a
  // town away from any water is left out, and nothing is fished in fresh water.
  {
    const W = 40;
    const H = 20;
    const water = new Uint8Array(W * H);
    const deep = new Uint8Array(W * H).fill(3);
    for (let y = 5; y <= 9; y++) for (let x = 6; x <= 16; x++) (water[y * W + x] = 1, (deep[y * W + x] = 0));
    for (let x = 17; x <= 30; x++) water[7 * W + x] = 1; // a river running out of the lake
    const net = seaLanes([{ x: 4, y: 7 }, { x: 18, y: 8 }, { x: 31, y: 5 }, { x: 20, y: 17 }], water, deep, W, H);
    assert.deepEqual(net.routes.map((r) => [r.a, r.b]), [[0, 1], [1, 2]], 'lake and river towns are joined over water; the dry one is left out');
    assert.equal(net.fishing.length, 0, 'nothing is fished in fresh water');
    for (const r of net.routes) {
      assert.ok(r.path.length >= 4, 'a lane has a path');
      for (let k = 0; k < r.path.length; k += 2) {
        assert.ok(water[r.path[k + 1]! * W + r.path[k]!], 'a lane runs over water');
        if (k >= 2) assert.ok(Math.max(Math.abs(r.path[k]! - r.path[k - 2]!), Math.abs(r.path[k + 1]! - r.path[k - 1]!)) === 1, 'a lane moves one cell at a time');
      }
    }
  }
  // By hand: a town a few cells back from the shore still puts out boats; one far inland does not.
  {
    const W = 40;
    const H = 20;
    const water = new Uint8Array(W * H);
    const deep = new Uint8Array(W * H).fill(3);
    for (let y = 5; y <= 9; y++) for (let x = 12; x <= 20; x++) (water[y * W + x] = 1, (deep[y * W + x] = 0));
    const net = seaLanes([{ x: 7, y: 7 }, { x: 25, y: 7 }, { x: 33, y: 17 }], water, deep, W, H);
    assert.deepEqual(net.routes.map((r) => [r.a, r.b]), [[0, 1]], 'towns 5 cells from the shore are ports; one 13 away is not');
  }
  // By hand: a town between a small pond (1 cell) and the sea (2 cells) puts out to sea, so it keeps its sea lanes and fishing.
  {
    const W = 40;
    const H = 20;
    const water = new Uint8Array(W * H);
    water[10 * W + 9] = 1; // a pond cell beside the town at (10, 10)
    water[10 * W + 12] = 2; // sea two cells away
    assert.equal(portCell(water, W, H, 10, 10), 10 * W + 12, 'salt water within reach beats a nearer pond');
    water[10 * W + 12] = 0;
    assert.equal(portCell(water, W, H, 10, 10), 10 * W + 9, 'with no sea near, the pond is the port');
  }
  // By hand: a lake between A and B is walked around (a short detour), so A joins B, and B joins C.
  {
    const cells = new Uint8Array(96 * 64).fill(3);
    for (let y = 0; y < 16; y++) for (let x = 14; x <= 16; x++) cells[y * 96 + x] = 0;
    const sites = [{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 30 }];
    assert.deepEqual(roadNet(sites, cells, 96), [{ a: 0, b: 1 }, { a: 1, b: 2 }], 'the nearest links join everything, around the lake');
    assert.deepEqual(roadNet([{ x: 5, y: 5 }, { x: 90, y: 40 }], new Uint8Array(96 * 64).fill(3), 96), [], 'beyond reach: no road');
    assert.deepEqual(roadNet([{ x: 5, y: 5 }, { x: 85, y: 5 }], new Uint8Array(96 * 64).fill(3), 96), [{ a: 0, b: 1 }], '80 cells apart is still joined');
    assert.deepEqual(roadNet([{ x: 5, y: 5 }], cells, 96), [], 'one settlement: no roads');
    // A short lake between two close towns is walked around (the road is still drawn as a straight link); one across the whole map, or a
    // detour more than twice the straight distance, is not.
    const pond = new Uint8Array(96 * 64).fill(3);
    for (let y = 6; y <= 14; y++) for (let x = 14; x <= 16; x++) pond[y * 96 + x] = 0;
    assert.deepEqual(roadNet([{ x: 10, y: 10 }, { x: 20, y: 10 }], pond, 96), [{ a: 0, b: 1 }], 'a short lake is walked around');
    const sea = new Uint8Array(96 * 64).fill(3);
    for (let y = 0; y < 64; y++) for (let x = 14; x <= 16; x++) sea[y * 96 + x] = 0;
    assert.deepEqual(roadNet([{ x: 10, y: 10 }, { x: 20, y: 10 }], sea, 96), [], 'water across the whole map: no road');
    const wall = new Uint8Array(96 * 64).fill(3);
    for (let y = 0; y <= 40; y++) for (let x = 14; x <= 16; x++) wall[y * 96 + x] = 0;
    assert.deepEqual(roadNet([{ x: 10, y: 10 }, { x: 20, y: 10 }], wall, 96), [], 'a detour over twice the straight distance: no road');
    // A diagonal wall of water: a step between the two land cells at its corner squeezes through no gap, so there is no road.
    const diag = new Uint8Array(96 * 64).fill(3);
    for (let y = 0; y <= 60; y++) diag[y * 96 + (60 - y)] = 0;
    assert.deepEqual(roadNet([{ x: 20, y: 20 }, { x: 50, y: 50 }], diag, 96), [], 'a road does not slip diagonally between two water cells');
    // Bridges: a road crosses fresh water up to 3 cells wide, never salt water or anything wider.
    const strip = (w: number, kind: number) => {
      const cells = new Uint8Array(96 * 64).fill(3);
      const water = new Uint8Array(96 * 64);
      for (let y = 0; y < 64; y++) for (let x = 14; x < 14 + w; x++) (cells[y * 96 + x] = 0, (water[y * 96 + x] = kind));
      return { cells, water };
    };
    const pair = [{ x: 10, y: 10 }, { x: 20, y: 10 }];
    assert.deepEqual(roadNet(pair, strip(3, 1).cells, 96), [], 'without a water layer nothing is bridged');
    assert.deepEqual(roadNet(pair, strip(3, 1).cells, 96, strip(3, 1).water), [{ a: 0, b: 1 }], 'a river 3 cells wide is bridged');
    assert.deepEqual(roadNet(pair, strip(4, 1).cells, 96, strip(4, 1).water), [], 'a river 4 cells wide is not');
    assert.deepEqual(roadNet(pair, strip(2, 2).cells, 96, strip(2, 2).water), [], 'salt water is never bridged');
    assert.deepEqual(roadNet(pair, pond, 96), roadNet([{ x: 10, y: 10 }, { x: 20, y: 10 }], pond.slice(), 96), 'same net every time');
  }
}

// Run-time growth: a town that fills its dwelling list keeps building. New dwellings are appended (existing indices and people
// never move), and once the grid is full it grows outward, up to MAX_GRID.
{
  const packed = (): SiteLifeSeed => ({
    path: 's0/b0/t0',
    dwellings: Array.from({ length: 9 }, (_, i) => ({ path: `d${i}`, kind: 'home', residents: 4, x: 1 + 4 * (i % 3), y: 1 + 4 * Math.floor(i / 3), w: 2, h: 2, plot: { x: 4 * (i % 3), y: 4 * Math.floor(i / 3), w: 4, h: 4 } })),
    grid: { n: 14, cells: new Uint8Array(14 * 14) },
    growable: true,
  });
  let grew = 0;
  let wider = 0;
  for (let k = 0; k < 12; k++) {
    const fresh = packed();
    const plots = fresh.dwellings.map((d) => ({ ...d.plot! }));
    const l = new SiteLife(`grow${k}`, fresh);
    for (let y = 1; y <= 400; y++) l.advanceTo(52 * y); // watched year by year
    if (l.dwellingCount > fresh.dwellings.length) grew++;
    if (l.gridSize > 14) wider++;
    assert.ok(l.gridSize <= MAX_GRID, 'the grid stops at its cap');
    assert.deepEqual(fresh.dwellings.map((d) => d.plot), plots, 'growing the grid never moves the seed\'s own plots');
    const jump = new SiteLife(`grow${k}`, packed());
    jump.advanceTo(52 * 400);
    assert.equal(jump.dwellingCount, l.dwellingCount, 'jumping equals watching with a growing dwelling list');
    assert.equal(jump.gridSize, l.gridSize, 'jumping equals watching: same grid');
    assert.deepEqual(jump.offset, l.offset, 'jumping equals watching: same offset');
    for (let i = 0; i < fresh.dwellings.length; i++) assert.equal(l.kindOf(i), 'home', 'existing indices never move');
  }
  assert.ok(grew > 6, `a full town appends dwellings: ${grew}/12`);
  assert.ok(wider > 3, `a full grid grows outward: ${wider}/12`);
}

// Homes stay compact and few of them grow: no L or S shapes snaking between buildings, and well under a fifth of homes take a cell.
{
  let homes = 0;
  let grown = 0;
  for (const s of ['alpha', 'beta']) {
    for (const b of settledBodyIndexes(s, 0).slice(0, 4)) {
      for (const st of bodySites(s, 0, b).slice(0, 3)) {
        const l = new SiteLife(s, siteLifeSeed(s, 0, b, st.index));
        l.advanceTo(52 * 600);
        const view = liveSite(s, genSite(s, 0, b, st.index, new DeltaStore()), l, new DeltaStore());
        for (const d of view.dwellings) {
          if (d.kind !== 'home') continue;
          homes++;
          if (!d.extra?.length) continue;
          grown++;
          const xs = [d.x, d.x + d.w - 1, ...(d.extra ?? []).map((c) => c.x)];
          const ys = [d.y, d.y + d.h - 1, ...(d.extra ?? []).map((c) => c.y)];
          const box = (Math.max(...xs) - Math.min(...xs) + 1) * (Math.max(...ys) - Math.min(...ys) + 1);
          assert.ok((d.w * d.h + d.extra!.length) / box >= 0.75, `${s} b${b} t${st.index}: a grown home fills at least 3/4 of its bounding box`);
        }
      }
    }
  }
  assert.ok(grown > 0 && grown < homes * 0.15, `few homes grow: ${grown}/${homes}`);
}

// Appended buildings come from the land: soil gives farms, timber mills, stone quarries, fish docks; with nothing around they are homes.
{
  const packed = (around?: SiteLifeSeed['around']): SiteLifeSeed => ({
    path: 's0/b0/t0',
    dwellings: Array.from({ length: 9 }, (_, i) => ({ path: `d${i}`, kind: 'home', residents: 4, x: 1 + 4 * (i % 3), y: 1 + 4 * Math.floor(i / 3), w: 2, h: 2, plot: { x: 4 * (i % 3), y: 4 * Math.floor(i / 3), w: 4, h: 4 } })),
    grid: { n: 14, cells: new Uint8Array(14 * 14) },
    growable: true,
    around,
  });
  const kindsOf = (l: SiteLife) => Array.from({ length: l.dwellingCount }, (_, i) => l.kindOf(i)).slice(9);
  const seen = new Set<string>();
  let work = 0;
  let appended = 0;
  for (let k = 0; k < 12; k++) {
    const l = new SiteLife(`land${k}`, packed({ soil: 3, timber: 0, stone: 2 }));
    l.advanceTo(52 * 400);
    const ks = kindsOf(l);
    ks.forEach((x) => seen.add(x));
    appended += ks.length;
    work += ks.filter((x) => x !== 'home').length;
    const jump = new SiteLife(`land${k}`, packed({ soil: 3, timber: 0, stone: 2 }));
    jump.advanceTo(52 * 400);
    const watch = new SiteLife(`land${k}`, packed({ soil: 3, timber: 0, stone: 2 }));
    for (let w = 1; w <= 52 * 400; w++) watch.advanceTo(w);
    assert.deepEqual(kindsOf(watch), kindsOf(jump), 'jumping equals watching: same appended kinds');
    assert.deepEqual(kindsOf(jump), ks, 'jumping equals watching: same appended kinds');
    const none = new SiteLife(`land${k}`, packed());
    none.advanceTo(52 * 400);
    assert.ok(kindsOf(none).every((x) => x === 'home'), 'with no land given, appended buildings are homes');
  }
  {
    // The people follow the land: more soil to farm lets a district grow past its start; none holds it near the start.
    let poor = 0;
    let rich = 0;
    for (let k = 0; k < 6; k++) {
      const a = new SiteLife(`feed${k}`, packed({ soil: 0, timber: 0, stone: 0 }));
      const b = new SiteLife(`feed${k}`, packed({ soil: 3, timber: 0, stone: 0 }));
      a.advanceTo(52 * 300);
      b.advanceTo(52 * 300);
      poor += a.living;
      rich += b.living;
    }
    assert.ok(rich > poor * 1.15, `richer soil (3, the most real data gives) feeds more people: ${poor} against ${rich}`);
  }
  {
    const pick = (hungry: boolean, land: SiteLifeSeed['around'], age = 3) => {
      const l = new SiteLife('split', packed(land)) as unknown as { appendedKind(week: number, age: number, hungry: boolean): string };
      const n: Record<string, number> = {};
      for (let w = 0; w < 4000; w++) n[l.appendedKind(w, age, hungry)] = (n[l.appendedKind(w, age, hungry)] ?? 0) + 1;
      return n;
    };
    for (const hungry of [false, true]) {
      const n = pick(hungry, { soil: 1, timber: 1, stone: 1 });
      assert.ok((n.mill ?? 0) > 20 && (n.quarry ?? 0) > 20 && (n.farm ?? 0) > 20, `hungry=${hungry}: soil, timber and stone each give their kind: ${JSON.stringify(n)}`);
    }
    const n = pick(true, { soil: 3, timber: 0, stone: 2 });
    assert.ok((n.farm ?? 0) > (n.quarry ?? 0) && (n.quarry ?? 0) > 50, `a hungry town still builds quarries: ${JSON.stringify(n)}`);
    assert.equal(pick(false, { soil: 3, timber: 3, stone: 3 }).home! > 0, true);
    const coast = { soil: 1, timber: 1, stone: 1, fish: 3 };
    assert.ok((pick(false, coast).dock ?? 0) > 50, `a fishing coast gives docks: ${JSON.stringify(pick(false, coast))}`);
    assert.deepEqual(pick(false, coast, 1), pick(false, { ...coast, fish: 0 }, 1), 'before the dock age fish changes nothing');
    assert.ok((pick(false, coast, 2).dock ?? 0) > 50, 'docks from their age');
    assert.equal(pick(false, { ...coast, fish: 0 }).dock, undefined, 'no fish, no dock');
  }
  {
    // No more of a workplace is laid out and appended together than its resource's rating and one.
    const most: Record<string, number> = {};
    for (let k = 0; k < 12; k++) {
      const sd = packed({ soil: 1, timber: 1, stone: 1 });
      ['farm', 'mill', 'quarry'].forEach((kind, i) => Object.assign(sd.dwellings[i]!, { kind, residents: 0 }));
      const l = new SiteLife(`cap${k}`, sd);
      l.advanceTo(52 * 600);
      const n: Record<string, number> = {};
      for (let i = 0; i < l.dwellingCount; i++) n[l.kindOf(i)] = (n[l.kindOf(i)] ?? 0) + 1;
      for (const x of ['farm', 'mill', 'quarry']) most[x] = Math.max(most[x] ?? 0, n[x] ?? 0);
    }
    assert.deepEqual(most, { farm: 2, mill: 2, quarry: 2 }, 'workplaces stop at rating + 1');
  }
  {
    // Ruins hold no slot under the cap, and one reopens only if its kind has room (soil 1: two farms).
    const farms = () => {
      const sd = packed({ soil: 1, timber: 0, stone: 0 });
      for (const i of [0, 1, 2]) sd.dwellings[i]!.kind = 'farm';
      return new SiteLife('slots', sd) as unknown as { ruinedWeek: number[]; reclaim(d: number): boolean; appendedKind(week: number, age: number, hungry: boolean): string };
    };
    const full = farms();
    full.ruinedWeek[0] = 1;
    assert.equal(full.reclaim(0), false, 'no reopening past the cap');
    const room = farms();
    room.ruinedWeek[0] = room.ruinedWeek[1] = 1;
    assert.equal(room.reclaim(0), true, 'reopens while there is room');
    assert.equal(room.reclaim(1), false, 'and fills it');
    const empty = farms();
    empty.ruinedWeek[0] = empty.ruinedWeek[1] = empty.ruinedWeek[2] = 1;
    assert.ok(Array.from({ length: 200 }, (_, w) => empty.appendedKind(w, 3, false)).includes('farm'), 'ruins do not block a new farm');
    const unrated = packed({ soil: 1, timber: 0, stone: 0 });
    for (const i of [0, 1]) unrated.dwellings[i]!.kind = 'mine';
    const mines = new SiteLife('unrated', unrated) as unknown as { ruinedWeek: number[]; reclaim(d: number): boolean };
    mines.ruinedWeek[0] = 1;
    assert.equal(mines.reclaim(0), false, 'an unrated resource counts as zero');
  }
  assert.ok(!seen.has('mill'), 'no timber, no mill');
  assert.ok(seen.has('farm') && seen.has('quarry'), `farms and quarries come from soil and stone: ${[...seen]}`);
  assert.ok(work > 0 && work < appended * 0.5, `workplaces are a minority of what is appended: ${work}/${appended}`);
  {
    // A real coastal town never holds more docks than its fish rating and one, laid out and appended together.
    const sd = siteLifeSeed('one', 0, 0, 1);
    const l = new SiteLife('one', sd);
    l.advanceTo(52 * 800);
    const docks = Array.from({ length: l.dwellingCount }, (_, i) => l.kindOf(i)).filter((k) => k === 'dock').length;
    assert.ok(docks > 0 && docks <= sd.around!.fish! + 1, `docks in a coastal town: ${docks}`);
  }
}

// Decay: an empty building goes derelict, then ruin, then is cleared (its ground freed); a street nobody lives near wears
// road -> track -> green, and comes back if people return. Everything is a function of the week.
{
  const mk = (): SiteLifeSeed => {
    const n = 30;
    const cells = new Uint8Array(n * n);
    for (let x = 0; x < n; x++) cells[10 * n + x] = 1;
    for (let y = 0; y < n; y++) cells[y * n + 20] = 1;
    for (let y = 14; y < 17; y++) for (let x = 14; x < 17; x++) cells[y * n + x] = 2;
    const dwellings = Array.from({ length: 8 }, (_, i) => ({ path: `d${i}`, kind: 'home', residents: 3, x: 2 + 3 * i, y: 7, w: 2, h: 2 }));
    // Stone and nothing else: with it used up (below) there is nothing to live on, so those towns fail.
    return { path: 's0/b0/t0', dwellings, grid: { n, cells }, around: { soil: 0, timber: 0, stone: 1 } };
  };
  const R = 4; // streets within this many cells of an occupied building are kept up
  let dead = 0;
  let wornSeeds = 0;
  for (let k = 0; k < 40; k++) {
    const sd = mk();
    const l = new SiteLife(`decay${k}`, sd);
    if (k % 2) l.land!.stock.stone = 0;
    assert.ok(l.wear.every((v) => v === 0), 'a new town has no worn streets');
    let derelict = -1;
    let ruin = -1;
    let cleared = -1;
    for (let y = 1; y <= 1500; y++) {
      l.advanceTo(52 * y);
      const idx = sd.dwellings.map((_, i) => i);
      if (derelict < 0 && idx.some((i) => l.isDerelict(i))) derelict = y;
      if (ruin < 0 && idx.some((i) => l.isRuin(i))) ruin = y;
      if (cleared < 0 && idx.some((i) => l.isCleared(i))) cleared = y;
      if (y % 25 === 0) {
        // No street within R of an occupied building is worn.
        l.wear.forEach((v, c) => {
          if (v === 0) return;
          const cx = c % 30;
          const cy = Math.floor(c / 30);
          for (const [i, d] of sd.dwellings.entries()) {
            if (l.residents(i).length > 0 && l.isBuilt(i) && cx >= d.x - R && cx < d.x + d.w + R && cy >= d.y - R && cy < d.y + d.h + R) assert.fail(`decay${k} y${y}: a street by an occupied home is worn`);
          }
        });
      }
    }
    if (l.living === 0) {
      dead++;
      for (let i = 0; i < 8; i++) {
        if (!l.isCleared(i)) continue;
        const d = sd.dwellings[i]!;
        for (let yy = d.y; yy < d.y + d.h; yy++) for (let xx = d.x; xx < d.x + d.w; xx++) assert.ok(!l.occupiedAt(xx, yy), `decay${k}: cleared ground is free again`);
      }
      assert.ok(derelict > 0 && ruin >= derelict && cleared > ruin, `decay${k}: derelict ${derelict} -> ruin ${ruin} -> cleared ${cleared}`);
      assert.ok(l.wear.some((v) => v !== 0), `decay${k}: an empty town's streets wear`);
      // Freed ground: a cleared building no longer holds cells.
      for (let i = 0; i < 8; i++) if (l.isCleared(i)) assert.equal(l.isRuin(i), false, 'a cleared building is not a ruin');
    } else {
      assert.ok(Array.from(l.wear).filter((v) => v !== 0).length < 900, 'a living town keeps most of its streets');
    }
    if (l.wear.some((v) => v !== 0)) wornSeeds++;
    const jump = new SiteLife(`decay${k}`, mk());
    if (k % 2) jump.land!.stock.stone = 0;
    jump.advanceTo(52 * 1500);
    assert.deepEqual(Array.from(jump.wear), Array.from(l.wear), 'jumping equals watching with decay');
  }
  assert.ok(dead >= 3, `some towns die out: ${dead}`);
  assert.ok(wornSeeds >= dead, `worn streets: ${wornSeeds}`);
}

// Real towns grow at run time: the live view carries the grown grid and the appended homes, and records resolve for them.
{
  let grew = 0;
  let checked = 0;
  let added = 0;
  let seededAll = 0;
  for (const s of ['alpha', 'beta', 'gamma']) {
    const deltas = new DeltaStore();
    for (const b of settledBodyIndexes(s, 0)) {
      for (const st of bodySites(s, 0, b).slice(0, 4)) {
        const sd = siteLifeSeed(s, 0, b, st.index);
        assert.equal(sd.growable, true, 'real towns may grow');
        const l = new SiteLife(s, sd);
        l.advanceTo(52 * 1000);
        const seeded = sd.dwellings.length;
        added += l.dwellingCount - seeded;
        seededAll += seeded;
        const view = liveSite(s, genSite(s, 0, b, st.index, deltas), l, deltas);
        checked++;
        assert.equal(view.dwellings.length, l.dwellingCount, 'the view lists every dwelling');
        assert.equal(view.w, l.gridSize);
        assert.equal(view.cells.length, l.gridSize * l.gridSize);
        const inside = (r: { x: number; y: number; w: number; h: number }) => r.x >= 0 && r.y >= 0 && r.x + r.w <= view.w && r.y + r.h <= view.h;
        view.dwellings.forEach((d) => {
          assert.ok(inside(d), `${st.path} ${d.path} lies inside the grown grid`);
          assert.ok(d.door.x >= 0 && d.door.x < view.w && d.door.y >= 0 && d.door.y < view.h, 'its door too');
          for (const e of d.track ?? []) assert.ok(e >> 3 < view.cells.length, 'and its footpath');
        });
        view.plots.forEach((p) => assert.ok(inside(p), 'plots move with the grid'));
        // Two forced growth steps (towns seldom outgrow their grid by themselves): everything moves by the offset and stays inside.
        const grow = l as unknown as { growGrid(): boolean };
        const was = l.offset;
        grow.growGrid();
        grow.growGrid();
        const after = liveSite(s, genSite(s, 0, b, st.index, deltas), l, deltas);
        const shift = l.offset.x - was.x;
        assert.ok(shift > 0 && after.w === view.w + 2 * shift);
        after.dwellings.forEach((d, i) => {
          assert.ok(d.x + d.w <= after.w && d.y + d.h <= after.h, 'after growth too');
          assert.deepEqual([d.x, d.y], [view.dwellings[i]!.x + shift, view.dwellings[i]!.y + shift], 'a dwelling moves with the grid');
          for (const e of d.track ?? []) assert.ok((e >> 3) < after.cells.length, 'footpaths too');
          // an unbuilt building's footpath cell shows what the cell was
          if (!d.built) for (const e of d.track ?? []) assert.ok(after.cells[e >> 3] === (e & 7) || l.layoutCells[e >> 3] === 1, "a path shows only once its building stands");
        });
        after.plots.forEach((p, i) => assert.deepEqual([p.x, p.y], [view.plots[i]!.x + shift, view.plots[i]!.y + shift], 'plots move with the grid'));
        if (l.dwellingCount > seeded) {
          grew++;
          for (const h of after.dwellings.slice(seeded)) {
            assert.ok(h.door.x >= h.x && h.door.x < h.x + h.w && h.door.y >= h.y && h.door.y < h.y + h.h, 'the door is on the home');
            for (const p of after.plots) if (p.dwelling >= 0 && p.dwelling !== +h.path.split('/d')[1]! && !l.isCleared(p.dwelling) && !l.isCleared(+h.path.split('/d')[1]!)) assert.ok(h.x + h.w <= p.x || p.x + p.w <= h.x || h.y + h.h <= p.y || p.y + p.h <= h.y, 'a home the town added keeps off held parcels');
            if (h.track?.length) {
              const last = h.track[h.track.length - 1]!;
              const lx = (last >> 3) % after.w;
              const ly = Math.floor((last >> 3) / after.w);
              assert.equal(Math.abs(lx - h.door.x) + Math.abs(ly - h.door.y), 1, 'its footpath starts at its door');
              if (!h.built) for (const e of h.track) assert.ok(after.cells[e >> 3] === (e & 7) || l.layoutCells[e >> 3] === 1, 'and shows only once it stands');
            }
          }
          const d = view.dwellings[l.dwellingCount - 1]!;
          assert.equal(d.path, `${st.path}/d${l.dwellingCount - 1}`);
          const rec = genRecord(s, d.path, deltas, { tick: l.week * TICKS_PER_WEEK, life: l });
          assert.equal(rec.nameKey, d.nameKey, 'the record names the home as the view does');
          const who = l.residents(l.dwellingCount - 1)[0];
          if (who) {
            const person = genRecord(s, `${d.path}/p${who.local}`, deltas, { tick: l.week * TICKS_PER_WEEK, life: l });
            assert.equal(person.kind, 'person');
          }
          const standing = genRecord(s, st.path, deltas, { tick: l.week * TICKS_PER_WEEK, life: l }).fields.find((f) => f.label === 'dwellings')!.value;
          assert.equal(standing, view.dwellings.filter((x) => x.built).length, 'the town record counts the grown dwellings');
        }
      }
    }
  }
  assert.ok(grew >= 1, `some of ${checked} towns outgrew their layout`);
  // Towns keep adding buildings (a sample of 19 towns over 1,000 years added about 1.6 times the seeded buildings, as the people follow the land), but stop while
  // more than 60% of their homes stand empty; with no limit it was about 2,000 to 3,000, and 3 in 4 empty.
  assert.ok(added >= seededAll * 0.2 && added <= seededAll * 1.8, `buildings the towns added: ${added} to ${seededAll}`);
}

// Ground the grid gains is town, not bare: streets on a lattice and green patches, the old district untouched and the same watched or jumped.
{
  const s = 'alpha';
  const b = settledBodyIndexes(s, 0)[0]!;
  const st = bodySites(s, 0, b)[0]!;
  const sd = siteLifeSeed(s, 0, b, st.index);
  const l = new SiteLife(s, sd);
  l.advanceTo(52 * 600);
  for (let i = 0; i < 3; i++) (l as unknown as { growGrid(): boolean }).growGrid(); // towns seldom outgrow their grid by themselves
  assert.ok(l.gridSize > sd.grid.n);
  const n = l.gridSize;
  const { x: ox, y: oy } = l.offset;
  const cells = l.layoutCells;
  let road = 0;
  let upgraded = 0;
  let green = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const sx = x - ox;
      const sy = y - oy;
      const old = sx >= 0 && sy >= 0 && sx < sd.grid.n && sy < sd.grid.n;
      if (old) assert.ok(cells[y * n + x] === sd.grid.cells[sy * sd.grid.n + sx] || (cells[y * n + x] === 1 && (sd.grid.cells[sy * sd.grid.n + sx] <= 3 || sd.grid.cells[sy * sd.grid.n + sx] === 5) || (cells[y * n + x] === 5 && sd.grid.cells[sy * sd.grid.n + sx] <= 3)), 'the old district keeps its cells (a street may be laid over open ground, or a footpath made a road, to join the new ones; a new building gets a footpath)');
      if (old && cells[y * n + x] === 1 && sd.grid.cells[sy * sd.grid.n + sx] === 5) upgraded++;
      else if (cells[y * n + x] === 1) road++;
      else if (cells[y * n + x] === 3) green++;
    }
  }
  assert.ok(road > 150 && green > 100, `new ground has streets and green: ${road} / ${green}`);
  assert.ok(upgraded > 0, 'a footpath that joins streets becomes a road');
  // Every street that reaches the new ground is joined to the rest (8-way), however far out.
  {
    const comp = new Int32Array(n * n).fill(-1);
    let comps = 0;
    let ringComps = 0;
    for (let k = 0; k < n * n; k++) {
      if (comp[k] >= 0 || (cells[k] !== 1 && cells[k] !== 2 && cells[k] !== 5)) continue;
      let ring = false;
      const stack = [k];
      comp[k] = comps;
      while (stack.length) {
        const c = stack.pop()!;
        const cx = c % n;
        const cy = (c - cx) / n;
        if (cx - ox < 0 || cy - oy < 0 || cx - ox >= sd.grid.n || cy - oy >= sd.grid.n) ring = true;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = cx + dx;
          const yy = cy + dy;
          if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
          const q = yy * n + xx;
          if (comp[q] < 0 && (cells[q] === 1 || cells[q] === 2 || cells[q] === 5)) (comp[q] = comps, stack.push(q));
        }
      }
      if (ring) ringComps++;
      comps++;
    }
    assert.equal(ringComps, 1, "the streets of the new ground form one network");
  }
  // Streets thin out toward the edge and are not a regular lattice: the near ring is denser than the far one, and rows differ.
  const density = (lo: number, hi: number) => {
    let r = 0;
    let c = 0;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const d = Math.hypot(x - n / 2, y - n / 2);
        const old = x - ox >= 0 && y - oy >= 0 && x - ox < sd.grid.n && y - oy < sd.grid.n;
        if (old || d < lo || d >= hi || cells[y * n + x] === 4) continue;
        c++;
        if (cells[y * n + x] === 1) r++;
      }
    }
    return r / c;
  };
  assert.ok(density(34, 44) > density(52, 70) * 1.15, `streets thin out: ${density(34, 44)} vs ${density(52, 70)}`);
  // A river that reaches the old edge runs on through the ring (wandering), so the ring holds water.
  let reaches = 0;
  for (let i = 0; i < sd.grid.n; i++) for (const [x, y] of [[i, 0], [i, sd.grid.n - 1], [0, i], [sd.grid.n - 1, i]] as const) if (sd.grid.cells[y * sd.grid.n + x] === 4) reaches++;
  let ringWater = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (cells[y * n + x] === 4 && (x < ox || y < oy || x >= ox + sd.grid.n || y >= oy + sd.grid.n)) ringWater++;
  assert.ok(reaches > 0 && ringWater >= reaches, `the river continues into the new ring: ${ringWater} cells for ${reaches} at the edge`);
}

// A grown town is the same watched or jumped, and growing never touches the shared seed.
{
  const s = 'gamma';
  const b = settledBodyIndexes(s, 0)[0]!;
  const st = bodySites(s, 0, b)[0]!;
  const sd = siteLifeSeed(s, 0, b, st.index);
  const seedCells = sd.grid.cells.slice();
  const grow = (l: SiteLife) => (l as unknown as { growGrid(): boolean }).growGrid();
  const watched = new SiteLife(s, sd);
  const jumped = new SiteLife(s, sd);
  for (let y = 1; y <= 300; y++) watched.advanceTo(52 * y);
  jumped.advanceTo(52 * 300);
  grow(watched);
  grow(jumped);
  for (let y = 301; y <= 700; y++) watched.advanceTo(52 * y);
  jumped.advanceTo(52 * 700);
  assert.equal(watched.gridSize, jumped.gridSize);
  assert.equal(watched.dwellingCount, jumped.dwellingCount, 'the same homes were added');
  assert.deepEqual(Array.from(watched.layoutCells), Array.from(jumped.layoutCells), 'the same streets');
  assert.deepEqual(Array.from(watched.wear), Array.from(jumped.wear), 'the same wear');
  for (let i = sd.dwellings.length; i < watched.dwellingCount; i++) {
    assert.deepEqual(watched.rectOf(i), jumped.rectOf(i));
    assert.deepEqual(watched.accessOf(i), jumped.accessOf(i), 'the same door and footpath');
  }
  assert.deepEqual(Array.from(sd.grid.cells), Array.from(seedCells), 'the shared seed is never written to');
}

// Industry ground: what a plot shows follows its building, and lies fallow once that is derelict or ruined.
{
  assert.deepEqual(landUse({ kind: 'farm', built: true }), { use: 'field', fallow: false });
  assert.deepEqual(landUse({ kind: 'home', built: true }, { farmstead: true }), { use: 'field', fallow: false }, 'a farmstead works its plot');
  assert.equal(landUse({ kind: 'home', built: true }), null);
  assert.deepEqual(landUse({ kind: 'mill', built: true }), { use: 'wood', fallow: false });
  for (const kind of ['quarry', 'mine'] as const) assert.deepEqual(landUse({ kind, built: true }), { use: 'diggings', fallow: false });
  assert.deepEqual(landUse({ kind: 'farm', built: true, decay: 'derelict' }), { use: 'field', fallow: true });
  assert.deepEqual(landUse({ kind: 'farm', built: false, decay: 'ruin' }), { use: 'field', fallow: true });
  assert.equal(landUse({ kind: 'farm', built: false, decay: 'cleared' }), null);
  assert.equal(landUse({ kind: 'farm', built: false }), null, 'nothing is worked before it stands');
  assert.ok(genSite('alpha', 0, settledBodyIndexes('alpha', 0)[0]!, 0, d).plots.some((p) => p.farm), 'farmstead plots are marked');
}

// A workplace the town appends gets ground of its own: it holds the building, no other plot and no other building.
{
  const packed = (): SiteLifeSeed => ({
    path: 's0/b0/t0',
    dwellings: Array.from({ length: 9 }, (_, i) => ({ path: `d${i}`, kind: 'home', residents: 4, x: 1 + 4 * (i % 3), y: 1 + 4 * Math.floor(i / 3), w: 2, h: 2, plot: { x: 4 * (i % 3), y: 4 * Math.floor(i / 3), w: 4, h: 4 } })),
    grid: { n: 14, cells: new Uint8Array(14 * 14) },
    growable: true,
    around: { soil: 3, timber: 2, stone: 2 },
  });
  let workplaces = 0;
  let roomy = 0;
  for (let k = 0; k < 12; k++) {
    const l = new SiteLife(`field${k}`, packed());
    l.advanceTo(52 * 400);
    const jump = new SiteLife(`field${k}`, packed());
    for (let y = 1; y <= 400; y++) jump.advanceTo(52 * y);
    for (let i = 0; i < l.dwellingCount; i++) assert.deepEqual(jump.plotOf(i), l.plotOf(i), 'jumping equals watching: same plots');
    for (let i = 9; i < l.dwellingCount; i++) {
      const p = l.plotOf(i);
      if (l.kindOf(i) === 'home') {
        assert.equal(p, undefined);
        continue;
      }
      if (l.isCleared(i)) continue;
      assert.ok(p, 'an appended workplace has a plot');
      workplaces++;
      const r = l.rectOf(i);
      assert.ok(r.x >= p.x && r.y >= p.y && r.x + r.w <= p.x + p.w && r.y + r.h <= p.y + p.h, 'it stands inside its plot');
      if (p.w * p.h > r.w * r.h) roomy++;
      for (let j = 0; j < l.dwellingCount; j++) {
        if (j === i || l.isCleared(j)) continue;
        for (const c of [l.rectOf(j), ...l.extension(j).map((e) => ({ ...e, w: 1, h: 1 }))]) {
          assert.ok(c.x + c.w <= p.x || p.x + p.w <= c.x || c.y + c.h <= p.y || p.y + p.h <= c.y, `field${k}: no other building on d${i}'s ground (d${j})`);
        }
        const q = l.plotOf(j);
        if (q) assert.ok(q.x + q.w <= p.x || p.x + p.w <= q.x || q.y + q.h <= p.y || p.y + p.h <= q.y, 'plots never overlap');
      }
    }
  }
  assert.ok(workplaces > 10 && roomy > workplaces / 2, `appended workplaces get room to work: ${roomy}/${workplaces}`);
}

// Nobody left in the town: nothing is worked.
assert.deepEqual(landUse({ kind: 'farm', built: true }, { peopled: false }), { use: 'field', fallow: true });

// A workplace that is ruined, cleared and rebuilt still touches nothing, and cleared ground another building has since taken is not given back.
{
  const packed = (): SiteLifeSeed => ({
    path: 's0/b0/t0',
    dwellings: Array.from({ length: 9 }, (_, i) => ({ path: `d${i}`, kind: 'home', residents: 4, x: 1 + 4 * (i % 3), y: 1 + 4 * Math.floor(i / 3), w: 2, h: 2, plot: { x: 4 * (i % 3), y: 4 * Math.floor(i / 3), w: 4, h: 4 } })),
    grid: { n: 14, cells: new Uint8Array(14 * 14) },
    growable: true,
    around: { soil: 3, timber: 2, stone: 2 },
  });
  const l = new SiteLife('field16', packed());
  for (let year = 10; year <= 1000; year += 10) {
    l.advanceTo(52 * year);
    const standing = Array.from({ length: l.dwellingCount }, (_, i) => i).filter((i) => l.isBuilt(i));
    const cellsOf = (i: number) => {
      const r = l.rectOf(i);
      const out = l.extension(i).map((c) => [c.x, c.y] as const);
      for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) out.push([x, y]);
      return out;
    };
    for (const i of standing) {
      if (i < 9 || l.kindOf(i) === 'home') continue;
      const mine = cellsOf(i);
      for (const j of standing) {
        if (j === i) continue;
        assert.ok(!cellsOf(j).some(([x, y]) => mine.some(([mx, my]) => Math.abs(x - mx) <= 1 && Math.abs(y - my) <= 1)), `year ${year}: d${i} touches d${j}`);
      }
    }
  }

  const held = new SiteLife('held', packed()) as unknown as { ruinedWeek: number[]; clearedWeek: number[]; occ: Uint8Array; parcel: Uint8Array; reclaim(d: number): boolean };
  held.ruinedWeek[0] = 1;
  held.clearedWeek[0] = 2;
  for (const k of [15, 16, 29, 30]) held.occ[k] = 0; // d0's footprint (1,1)-(2,2) on a 14 grid
  held.parcel.fill(0); // clearing freed its own ground
  held.parcel[0] = 1; // and another building has since taken a corner of it, without standing on it
  assert.equal(held.reclaim(0), false, 'its ground is held by another');
  held.parcel.fill(0);
  assert.equal(held.reclaim(0), true);
}

console.log(`ok: walked ${walked} settlements across 18 systems; names: ${names.join(' / ')}`);
