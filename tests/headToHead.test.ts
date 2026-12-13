import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DNF_MIN_COMPLETION_RATIO,
  computeDnfCompletionRatio,
  computeHeadToHead,
  isDidNotFinish,
  isDisqualified,
  isDqOrDnf,
} from '../src/lib/headToHead';
import type { MergedRace } from '../src/lib/rideHistory';

interface MakeRaceOpts {
  eventId: string;
  date?: number;
  title?: string;
  subgroupId?: string;
  zpCategory?: string;
  truePlace?: number;
  zpPlace?: number;
  didNotFinish?: boolean;
  disqualified?: boolean;
  penalty?: string;
  eventDistanceKm?: number;
  raceDistanceKm?: number;
  zpDistanceKm?: number;
  raceTimeSec?: number;
  zpTimeSec?: number;
  zpTimeGunSec?: number;
  zpTags?: string;
  zrType?: string;
  zrSubType?: string;
}

function makeRace(opts: MakeRaceOpts): MergedRace {
  const hasZp =
    opts.zpPlace != null ||
    opts.zpCategory != null ||
    opts.penalty != null ||
    opts.zpDistanceKm != null ||
    opts.zpTimeSec != null ||
    opts.zpTimeGunSec != null ||
    opts.zpTags != null;

  return {
    key: `race-${opts.eventId}`,
    eventId: opts.eventId,
    activityType: 'race',
    activityTypeLabel: 'Race',
    date: opts.date ?? 1_797_000_000,
    title: opts.title ?? `Event ${opts.eventId}`,
    truePlace: opts.didNotFinish || opts.disqualified ? opts.truePlace : opts.truePlace,
    zpPlace: opts.zpPlace,
    zp: hasZp
      ? {
          zid: opts.eventId,
          event_title: opts.title ?? `Event ${opts.eventId}`,
          event_date: opts.date ?? 1_797_000_000,
          category: opts.zpCategory,
          position_in_cat: opts.zpPlace,
          penalty: opts.penalty,
          distance: opts.zpDistanceKm,
          time: opts.zpTimeSec != null ? [opts.zpTimeSec, 0] : undefined,
          time_gun: opts.zpTimeGunSec,
          f_t: opts.zpTags,
        }
      : undefined,
    zr: {
      event: {
        eventId: opts.eventId,
        time: opts.date ?? 1_797_000_000,
        title: opts.title ?? `Event ${opts.eventId}`,
        subgroupId: opts.subgroupId ?? 'D',
        distance: opts.eventDistanceKm,
        type: opts.zrType ?? 'Race',
        subType: opts.zrSubType ?? 'Scratch',
      },
      place: {
        positionInCategory: opts.truePlace,
        didNotFinish: opts.didNotFinish ?? false,
        disqualified: opts.disqualified ?? false,
      },
      race: {
        distance: opts.raceDistanceKm,
        time: opts.raceTimeSec,
      },
    },
  };
}

test('DEFAULT_DNF_MIN_COMPLETION_RATIO is 0.25', () => {
  assert.equal(DEFAULT_DNF_MIN_COMPLETION_RATIO, 0.25);
});

test('Case 3 (5835707): friend mid-race DNF at 73.4% counts as a win and ignores trailing positionInCategory', () => {
  const profileRaces = [
    makeRace({
      eventId: '5835707',
      date: 1_797_091_800,
      title: "Stage 1 - ZRacing - Halo Series - WhatYumeziWe'reLost?",
      subgroupId: 'D',
      truePlace: 20,
      eventDistanceKm: 17.541468643188498,
      raceDistanceKm: 17.541,
      raceTimeSec: 2182.329,
    }),
  ];
  const friendRaces = [
    makeRace({
      eventId: '5835707',
      date: 1_797_091_800,
      title: "Stage 1 - ZRacing - Halo Series - WhatYumeziWe'reLost?",
      subgroupId: 'D',
      truePlace: 34, // ZR still assigns a trailing positionInCategory on DNF entries
      didNotFinish: true,
      eventDistanceKm: 17.541468643188498,
      raceDistanceKm: 12.88,
      raceTimeSec: 1396,
    }),
  ];

  const summary = computeHeadToHead(profileRaces, friendRaces);
  assert.equal(summary.wins, 1);
  assert.equal(summary.losses, 0);
  assert.equal(summary.ties, 0);
  assert.equal(summary.races.length, 1);

  const race = summary.races[0];
  assert.equal(race.eventId, '5835707');
  assert.equal(race.outcome, 'win');
  assert.equal(race.profilePlace, 20);
  assert.equal(race.profileStatus, '20th');
  assert.equal(race.friendPlace, undefined);
  assert.equal(race.friendStatus, 'DNF (73%)');
  assert.equal(race.profileDnf, false);
  assert.equal(race.friendDnf, true);
  assert.equal(race.profileUsedTruePlace, true);
  assert.equal(race.friendUsedTruePlace, false);
  assert.ok(race.dnfCompletionRatio != null && Math.abs(race.dnfCompletionRatio - 12.88 / 17.541468643188498) < 1e-6);
});

test('Case 2 (5662347): early mechanical DNF at 13.5% (<25%) is excluded', () => {
  const profileRaces = [
    makeRace({
      eventId: '5662347',
      date: 1_788_477_000,
      title: 'Stage 4 - Makuri Madness - Twilight Crit',
      subgroupId: 'D',
      truePlace: 20,
      didNotFinish: true,
      eventDistanceKm: 21.357553588867102,
      raceDistanceKm: 2.887,
      raceTimeSec: 316,
    }),
  ];
  const friendRaces = [
    makeRace({
      eventId: '5662347',
      date: 1_788_477_000,
      title: 'Stage 4 - Makuri Madness - Twilight Crit',
      subgroupId: 'D',
      truePlace: 2,
      eventDistanceKm: 21.357553588867102,
      raceDistanceKm: 21.355,
      raceTimeSec: 2091.344,
    }),
  ];

  const summary = computeHeadToHead(profileRaces, friendRaces);
  assert.equal(summary.wins, 0);
  assert.equal(summary.losses, 0);
  assert.equal(summary.ties, 0);
  assert.deepEqual(summary.races, []);
});

test('Case 1 (Tiny Races): clean Race 1 counts, absent Race 2 DNS skipped, series DQs in Races 3 & 4 stay excluded', () => {
  const profileRaces = [
    makeRace({
      eventId: '5771027',
      date: 1_794_067_200,
      title: 'Tiny Race (1 of 4) by Zwift Insider',
      subgroupId: 'D',
      truePlace: 31,
      eventDistanceKm: 6.2709,
      raceDistanceKm: 6.271,
      raceTimeSec: 603.321,
    }),
    makeRace({
      eventId: '5771032',
      date: 1_794_068_100,
      title: 'Tiny Race (2 of 4) by Zwift Insider',
      subgroupId: 'D',
      truePlace: 33,
      eventDistanceKm: 5.9648759536742,
      raceDistanceKm: 5.961,
      raceTimeSec: 585.261,
    }),
    makeRace({
      eventId: '5771037',
      date: 1_794_069_000,
      title: 'Tiny Race (3 of 4) by Zwift Insider',
      subgroupId: 'D',
      truePlace: 26,
      eventDistanceKm: 5.9900218200685,
      raceDistanceKm: 5.898,
      raceTimeSec: 542.945,
    }),
    makeRace({
      eventId: '5771040',
      date: 1_794_069_900,
      title: 'Tiny Race (4 of 4) by Zwift Insider',
      subgroupId: 'D',
      truePlace: 30,
      eventDistanceKm: 4.66,
      raceDistanceKm: 4.66,
      raceTimeSec: 486.584,
    }),
  ];

  // Ferg missed Race 2 (DNS, so absent from friendRaces) and was series-DQ'd in Races 3 & 4.
  const fergRaces = [
    makeRace({
      eventId: '5771027',
      date: 1_794_067_200,
      title: 'Tiny Race (1 of 4) by Zwift Insider',
      subgroupId: 'D',
      truePlace: 3,
      eventDistanceKm: 6.2709,
      raceDistanceKm: 6.271,
      raceTimeSec: 598.019,
    }),
    makeRace({
      eventId: '5771037',
      date: 1_794_069_000,
      title: 'Tiny Race (3 of 4) by Zwift Insider',
      subgroupId: 'D',
      truePlace: 7,
      didNotFinish: false,
      disqualified: true,
      eventDistanceKm: 5.9900218200685,
      raceDistanceKm: 5.898,
      raceTimeSec: 537.062,
    }),
    makeRace({
      eventId: '5771040',
      date: 1_794_069_900,
      title: 'Tiny Race (4 of 4) by Zwift Insider',
      subgroupId: 'D',
      truePlace: 11,
      didNotFinish: false,
      disqualified: true,
      eventDistanceKm: 4.66,
      raceDistanceKm: 4.66,
      raceTimeSec: 455.394,
    }),
  ];

  const summary = computeHeadToHead(profileRaces, fergRaces);
  assert.equal(summary.wins, 0);
  assert.equal(summary.losses, 1);
  assert.equal(summary.races.length, 1);
  assert.equal(summary.races[0].eventId, '5771027');
});

test('Symmetry: profile mid-race DNF at 60% vs friend clean finish counts as a loss', () => {
  const profileRaces = [
    makeRace({
      eventId: 'sym-1',
      subgroupId: 'C',
      truePlace: 41,
      didNotFinish: true,
      eventDistanceKm: 20,
      raceDistanceKm: 12,
      raceTimeSec: 1100,
    }),
  ];
  const friendRaces = [
    makeRace({
      eventId: 'sym-1',
      subgroupId: 'C',
      truePlace: 12,
      eventDistanceKm: 20,
      raceDistanceKm: 20,
      raceTimeSec: 1800,
    }),
  ];

  const summary = computeHeadToHead(profileRaces, friendRaces);
  assert.equal(summary.wins, 0);
  assert.equal(summary.losses, 1);
  assert.equal(summary.races.length, 1);
  assert.equal(summary.races[0].outcome, 'loss');
  assert.equal(summary.races[0].profilePlace, undefined);
  assert.equal(summary.races[0].profileStatus, 'DNF (60%)');
  assert.equal(summary.races[0].profileDnf, true);
  assert.equal(summary.races[0].friendPlace, 12);
  assert.equal(summary.races[0].friendStatus, '12th');
  assert.equal(summary.races[0].friendDnf, false);
});

test('Double DNF (both riders didNotFinish) is excluded even above 25%', () => {
  const profileRaces = [
    makeRace({
      eventId: 'double-dnf',
      didNotFinish: true,
      eventDistanceKm: 20,
      raceDistanceKm: 14,
      raceTimeSec: 1200,
    }),
  ];
  const friendRaces = [
    makeRace({
      eventId: 'double-dnf',
      didNotFinish: true,
      eventDistanceKm: 20,
      raceDistanceKm: 16,
      raceTimeSec: 1300,
    }),
  ];

  const summary = computeHeadToHead(profileRaces, friendRaces);
  assert.equal(summary.races.length, 0);
});

test('DNF vs DQ (ZwiftPower penalty or ZwiftRacing disqualified) is excluded', () => {
  const profileZpDq = makeRace({
    eventId: 'dnf-vs-zp-dq',
    zpCategory: 'D',
    zpPlace: 4,
    penalty: 'UPG',
    eventDistanceKm: 20,
    raceDistanceKm: 20,
  });
  const friendDnf = makeRace({
    eventId: 'dnf-vs-zp-dq',
    subgroupId: 'D',
    didNotFinish: true,
    eventDistanceKm: 20,
    raceDistanceKm: 15,
  });

  const profileZrDq = makeRace({
    eventId: 'dnf-vs-zr-dq',
    subgroupId: 'D',
    truePlace: 3,
    disqualified: true,
    eventDistanceKm: 20,
    raceDistanceKm: 20,
  });
  const friendDnf2 = makeRace({
    eventId: 'dnf-vs-zr-dq',
    subgroupId: 'D',
    didNotFinish: true,
    eventDistanceKm: 20,
    raceDistanceKm: 15,
  });

  assert.equal(computeHeadToHead([profileZpDq], [friendDnf]).races.length, 0);
  assert.equal(computeHeadToHead([profileZrDq], [friendDnf2]).races.length, 0);
  assert.equal(isDisqualified(profileZpDq), true);
  assert.equal(isDisqualified(profileZrDq), true);
  assert.equal(isDidNotFinish(friendDnf), true);
  assert.equal(isDqOrDnf(profileZpDq), true);
  assert.equal(isDqOrDnf(friendDnf), true);
});

test('Threshold boundary: exactly 25.0% counts, 24.9% excluded, and custom dnfMinCompletionRatio works', () => {
  const profile = makeRace({
    eventId: 'boundary-25',
    truePlace: 5,
    eventDistanceKm: 20,
    raceDistanceKm: 20,
  });
  const friendExact25 = makeRace({
    eventId: 'boundary-25',
    didNotFinish: true,
    eventDistanceKm: 20,
    raceDistanceKm: 5.0,
  });
  const friendBelow25 = makeRace({
    eventId: 'boundary-25',
    didNotFinish: true,
    eventDistanceKm: 20,
    raceDistanceKm: 4.98, // 24.9%
  });

  const exactRes = computeHeadToHead([profile], [friendExact25]);
  assert.equal(exactRes.wins, 1);
  assert.equal(exactRes.races[0].friendStatus, 'DNF (25%)');

  const belowRes = computeHeadToHead([profile], [friendBelow25]);
  assert.equal(belowRes.races.length, 0);

  const friend40 = makeRace({
    eventId: 'boundary-25',
    didNotFinish: true,
    eventDistanceKm: 20,
    raceDistanceKm: 8.0,
  });
  const friend50 = makeRace({
    eventId: 'boundary-25',
    didNotFinish: true,
    eventDistanceKm: 20,
    raceDistanceKm: 10.0,
  });
  assert.equal(
    computeHeadToHead([profile], [friend40], { dnfMinCompletionRatio: 0.5 }).races.length,
    0,
  );
  const custom50 = computeHeadToHead([profile], [friend50], { dnfMinCompletionRatio: 0.5 });
  assert.equal(custom50.wins, 1);
  assert.equal(custom50.races[0].friendStatus, 'DNF (50%)');
});

test('Time-based fallback works when distance is missing on DNF/event', () => {
  const profile = makeRace({
    eventId: 'time-fallback',
    truePlace: 9,
    raceTimeSec: 2000,
  });
  const friend50 = makeRace({
    eventId: 'time-fallback',
    didNotFinish: true,
    raceTimeSec: 1000,
  });
  const friend10 = makeRace({
    eventId: 'time-fallback',
    didNotFinish: true,
    raceTimeSec: 200,
  });

  const counted = computeHeadToHead([profile], [friend50]);
  assert.equal(counted.wins, 1);
  assert.equal(counted.races[0].friendStatus, 'DNF (50%)');

  assert.equal(computeHeadToHead([profile], [friend10]).races.length, 0);
});

test('Time-limited race where finisher rode <90% of nominal event route uses finisher distance as denominator', () => {
  const profile = makeRace({
    eventId: 'time-limited',
    truePlace: 2,
    eventDistanceKm: 19.43,
    raceDistanceKm: 14.37,
    raceTimeSec: 1493,
  });
  const friendDnf = makeRace({
    eventId: 'time-limited',
    didNotFinish: true,
    eventDistanceKm: 19.43,
    raceDistanceKm: 4.0, // 20.6% of nominal 19.43 km, but 27.8% of actual 14.37 km race
    raceTimeSec: 450,
  });

  const ratio = computeDnfCompletionRatio(friendDnf, profile);
  assert.ok(ratio != null && Math.abs(ratio - 4.0 / 14.37) < 1e-6);

  const summary = computeHeadToHead([profile], [friendDnf]);
  assert.equal(summary.wins, 1);
  assert.equal(summary.races[0].friendStatus, 'DNF (28%)');
});

test('DNF missing both distance and time (or 0) is excluded', () => {
  const profile = makeRace({
    eventId: 'missing-metrics',
    truePlace: 7,
    eventDistanceKm: 20,
    raceDistanceKm: 20,
    raceTimeSec: 1800,
  });
  const friendMissing = makeRace({
    eventId: 'missing-metrics',
    didNotFinish: true,
    eventDistanceKm: 20,
  });
  const friendZeros = makeRace({
    eventId: 'missing-metrics',
    didNotFinish: true,
    eventDistanceKm: 20,
    raceDistanceKm: 0,
    raceTimeSec: 0,
  });

  assert.equal(computeDnfCompletionRatio(friendMissing, profile), undefined);
  assert.equal(computeDnfCompletionRatio(friendZeros, profile), undefined);
  assert.equal(computeHeadToHead([profile], [friendMissing]).races.length, 0);
  assert.equal(computeHeadToHead([profile], [friendZeros]).races.length, 0);
});

test('Category mismatch and includeTeamEvents: false still exclude DNF matches', () => {
  const profileCatC = makeRace({
    eventId: 'cat-mismatch',
    subgroupId: 'C',
    truePlace: 10,
    eventDistanceKm: 20,
    raceDistanceKm: 20,
  });
  const friendCatDDnf = makeRace({
    eventId: 'cat-mismatch',
    subgroupId: 'D',
    didNotFinish: true,
    eventDistanceKm: 20,
    raceDistanceKm: 15,
  });
  assert.equal(computeHeadToHead([profileCatC], [friendCatDDnf]).races.length, 0);

  const profileTtt = makeRace({
    eventId: 'ttt-dnf',
    title: 'WTRL Team Time Trial',
    subgroupId: 'D',
    truePlace: 4,
    zrSubType: 'TTT',
    eventDistanceKm: 30,
    raceDistanceKm: 30,
  });
  const friendTttDnf = makeRace({
    eventId: 'ttt-dnf',
    title: 'WTRL Team Time Trial',
    subgroupId: 'D',
    didNotFinish: true,
    zrSubType: 'TTT',
    eventDistanceKm: 30,
    raceDistanceKm: 21,
  });
  assert.equal(computeHeadToHead([profileTtt], [friendTttDnf]).races.length, 0);
  const includedTtt = computeHeadToHead([profileTtt], [friendTttDnf], { includeTeamEvents: true });
  assert.equal(includedTtt.wins, 1);
  assert.equal(includedTtt.races[0].friendStatus, 'DNF (70%)');
});

test('Display clamping: DNF at 99.8% renders DNF (99%) rather than DNF (100%)', () => {
  const profile = makeRace({
    eventId: 'clamp-99',
    truePlace: 8,
    eventDistanceKm: 20,
    raceDistanceKm: 20,
  });
  const friendAlmostDone = makeRace({
    eventId: 'clamp-99',
    didNotFinish: true,
    eventDistanceKm: 20,
    raceDistanceKm: 19.96, // 99.8%
  });

  const summary = computeHeadToHead([profile], [friendAlmostDone]);
  assert.equal(summary.wins, 1);
  assert.equal(summary.races[0].friendStatus, 'DNF (99%)');
});
