import assert from 'node:assert/strict';
import test from 'node:test';
import type { ZwiftProfile, ZwiftRaceResultEntry } from '../src/api/zwiftCore';
import type { ZwiftPowerRaceEntry } from '../src/api/zwiftPower';
import type { ZwiftRacingEventResponse } from '../src/api/zwiftRacing';
import { makeSplit, mergePenStandings } from '../src/lib/raceStandings';
import type { PenOption } from '../src/lib/raceStandings';

const PEN_C: PenOption = {
  key: 'sg-300',
  subgroupId: 300,
  category: 'C',
  label: 'Pen C',
};

test('mergePenStandings derives monotonic gaps from canonical table timeSec across ZP and non-ZP riders', () => {
  const coreResults: ZwiftRaceResultEntry[] = [
    {
      profileId: 101,
      rank: 1,
      profileData: { firstName: 'Noa', lastName: 'Gauthier', weightInGrams: 0 },
      activityData: { durationInMilliseconds: 2015_000, segmentDistanceInCentimeters: 2200000 },
      sensorData: { avgWatts: 180 },
      criticalP: { criticalP1Minute: 211, criticalP5Minutes: 200, criticalP20Minutes: 182 },
    },
    {
      profileId: 102,
      rank: 2,
      profileData: { firstName: 'Kurt', lastName: 'Franz', weightInGrams: 79600 },
      activityData: { durationInMilliseconds: 2034_000, segmentDistanceInCentimeters: 2200000 },
      sensorData: { avgWatts: 239 },
    },
    {
      profileId: 103,
      rank: 3,
      profileData: { firstName: 'Craig', lastName: 'Wilson', weightInGrams: 83200 },
      activityData: { durationInMilliseconds: 2042_200, segmentDistanceInCentimeters: 2200000 },
      sensorData: { avgWatts: 258 },
    },
    {
      profileId: 104,
      rank: 4,
      profileData: { firstName: 'Adri', lastName: 'Winner', weightInGrams: 84100 },
      activityData: { durationInMilliseconds: 2045_300, segmentDistanceInCentimeters: 2200000 },
      sensorData: { avgWatts: 270 },
    },
  ];

  // Rider 101 & 104 are hidden on ZP; Kurt (102) is 1st on ZP with ZP gap = 0!
  const zpViewResults: ZwiftPowerRaceEntry[] = [
    {
      zwid: 102,
      uid: '300_102',
      category: 'C',
      position_in_cat: 1,
      pos: 18,
      name: 'Kurt Franz',
      time: [2034.0, 0],
      gap: 0,
      weight: ['79.6', 0],
      avg_power: [239, 0],
      np: [230, 0],
      avg_wkg: ['3.0', 0],
      div: 40,
    },
    {
      zwid: 103,
      uid: '300_103',
      category: 'C',
      position_in_cat: 2,
      pos: 21,
      name: 'Craig Wilson',
      time: [2042.2, 0],
      gap: 8.2,
      weight: ['83.2', 0],
      avg_power: [258, 0],
      np: [248, 0],
      avg_wkg: ['3.1', 0],
      div: 30,
    },
  ];

  const zrEvent: ZwiftRacingEventResponse = {
    eventId: '555',
    pens: [
      {
        id: '300',
        name: 'C',
        riders: [
          { riderId: 101, position: 1, time: 2015.0, gap: 0, wkgAvg: 3.91, wkg5: 5.2 },
          { riderId: 102, position: 2, time: 2034.0, gap: 19.0, weight: 79.6, wkgAvg: 3.0 },
          { riderId: 103, position: 3, time: 2042.2, gap: 27.2, weight: 83.2, wkgAvg: 3.1 },
          { riderId: 104, position: 4, time: 2045.3, gap: 30.3, weight: 84.1, wkgAvg: 3.21 },
        ],
      },
    ],
  };

  const riderProfiles = new Map<number, ZwiftProfile>([
    [101, { id: 101, firstName: 'Noa', lastName: 'Gauthier', weight: 46000 }],
  ]);

  const rows = mergePenStandings({
    selectedPen: PEN_C,
    totalPensCount: 4,
    coreResults,
    zrEvent,
    zpViewResults,
    zpZwiftResults: [],
    zpViewLoaded: true,
    targetRiderId: 102,
    riderProfiles,
  });

  assert.equal(rows.length, 4);
  assert.deepEqual(
    rows.map((r) => r.rank),
    [1, 2, 3, 4],
  );

  // Gaps are strictly monotonic relative to 1st place (2015.0s), never 0.0s for 2nd place
  assert.equal(rows[0].gapSec, 0);
  assert.ok(Math.abs((rows[1].gapSec ?? 0) - 19.0) < 0.01);
  assert.ok(Math.abs((rows[2].gapSec ?? 0) - 27.2) < 0.01);
  assert.ok(Math.abs((rows[3].gapSec ?? 0) - 30.3) < 0.01);

  // Rider 101 had weightInGrams: 0 in Core and no ZP/ZR weight -> falls back to Zwift profile weight (46000g)
  assert.equal(rows[0].weightGrams, 46000);
  assert.equal(rows[0].weightSource, 'profile');
  // 5s watts derived from ZR wkg5 (5.2) * canonical table weight (46kg) = 239W
  assert.equal(rows[0].splits.s5.w, Math.round(5.2 * 46));
  assert.equal(rows[0].hiddenOnZp, true);

  // Rider 102 & 103 derive true 2-decimal avgWkg from canonical avgWatts / weightKg instead of ZP's 1-decimal string
  assert.equal(rows[1].weightGrams, 79600);
  assert.equal(rows[1].weightSource, 'zp');
  assert.ok(Math.abs((rows[1].avgWkg ?? 0) - 239 / 79.6) < 1e-6);
  assert.ok(Math.abs((rows[2].avgWkg ?? 0) - 258 / 83.2) < 1e-6);

  // Speeds derived from consensus course distance / canonical timeSec are strictly monotonic
  assert.ok((rows[0].avgSpeedMps ?? 0) > (rows[1].avgSpeedMps ?? 0));
  assert.ok((rows[1].avgSpeedMps ?? 0) > (rows[2].avgSpeedMps ?? 0));
  assert.ok((rows[2].avgSpeedMps ?? 0) > (rows[3].avgSpeedMps ?? 0));
});

test('zero-valued ZwiftPower tuples and Core 0 fields never short-circuit fallbacks or render 0', () => {
  const coreResults: ZwiftRaceResultEntry[] = [
    {
      profileId: 201,
      rank: 1,
      profileData: { firstName: 'Zero', lastName: 'Guard', weightInGrams: 0 },
      activityData: { durationInMilliseconds: 1100_000, segmentDistanceInCentimeters: 1400000 },
      sensorData: {
        avgWatts: 250,
        heartRateData: { avgHeartRate: 164, maxHeartRate: 182 },
      },
      criticalP: {
        criticalP15Seconds: 420,
        criticalP1Minute: 330,
        criticalP5Minutes: 275,
      },
    },
  ];

  // ZP entry has [0, 0] for HR, NP, weight, and 20m split (race under 20 minutes)
  const zpViewResults: ZwiftPowerRaceEntry[] = [
    {
      zwid: 201,
      uid: '300_201',
      category: 'C',
      position_in_cat: 1,
      time: [1100, 0],
      weight: ['0', 0],
      avg_power: [0, 0],
      np: [0, 0],
      avg_hr: [0, 0],
      max_hr: [0, 0],
      w60: ['0', 0],
      wkg60: ['0.0', 0],
      w1200: ['0', 0],
      wkg1200: ['0.0', 0],
      div: 0,
    },
  ];

  const zpZwiftResults: ZwiftPowerRaceEntry[] = [
    {
      zwid: 201,
      label: '3',
      div: 30,
    },
  ];

  const zrEvent: ZwiftRacingEventResponse = {
    eventId: '556',
    pens: [
      {
        id: '300',
        name: 'C',
        riders: [
          {
            riderId: 201,
            position: 1,
            weight: 72.5,
            np: 262,
            velo: {
              elo: {
                before: 500,
                after: 500,
                rawChange: 4.8,
              },
            },
          },
        ],
      },
    ],
  };

  const rows = mergePenStandings({
    selectedPen: PEN_C,
    totalPensCount: 4,
    coreResults,
    zrEvent,
    zpViewResults,
    zpZwiftResults,
    zpViewLoaded: true,
    targetRiderId: 201,
  });

  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.weightGrams, 72500);
  assert.equal(r.weightSource, 'zr');
  assert.equal(r.avgWatts, 250);
  assert.equal(r.np, 262);
  assert.equal(r.avgHr, 164);
  assert.equal(r.maxHr, 182);
  assert.equal(r.riderCategory, 'C');
  assert.equal(r.splits.m1.w, 330);
  assert.ok(Math.abs((r.splits.m1.wkg ?? 0) - 330 / 72.5) < 1e-6);
  // 20m split was [0, 0] in ZP and absent in Core/ZR -> remains undefined instead of 0
  assert.equal(r.splits.m20.w, undefined);
  assert.equal(r.splits.m20.wkg, undefined);
  // vELO after === before -> 0 delta (does not leak unadjusted rawChange)
  assert.equal(r.veloDelta, 0);
});

test('fallback rank normalization orders mixed zpView and zpZwift rows by timeSec when Core and ZR are absent', () => {
  const zpViewResults: ZwiftPowerRaceEntry[] = [
    {
      zwid: 302,
      category: 'C',
      position_in_cat: 1,
      pos: 45,
      name: 'ZP Winner',
      time: [1900, 0],
      gap: 0,
    },
  ];
  const zpZwiftResults: ZwiftPowerRaceEntry[] = [
    {
      zwid: 301,
      label: '3',
      pos: 40,
      name: 'Unfiltered Winner',
      race_time: [1880, 0],
    } as ZwiftPowerRaceEntry,
    {
      zwid: 302,
      label: '3',
      pos: 45,
      name: 'ZP Winner',
      race_time: [1900, 0],
    } as ZwiftPowerRaceEntry,
  ];

  const rows = mergePenStandings({
    selectedPen: PEN_C,
    totalPensCount: 4,
    coreResults: [],
    zrEvent: null,
    zpViewResults,
    zpZwiftResults,
    zpViewLoaded: true,
    targetRiderId: 302,
  });

  assert.equal(rows.length, 2);
  assert.equal(rows[0].riderId, 301);
  assert.equal(rows[0].rank, 1);
  assert.equal(rows[0].gapSec, 0);
  assert.equal(rows[1].riderId, 302);
  assert.equal(rows[1].rank, 2);
  assert.equal(rows[1].zpPlace, 1);
  assert.equal(rows[1].gapSec, 20);
});

test('empty zpViewResults does not flag every finisher as hiddenOnZp, and makeSplit handles canonical weight cleanly', () => {
  const rows = mergePenStandings({
    selectedPen: PEN_C,
    totalPensCount: 1,
    coreResults: [
      {
        profileId: 401,
        rank: 1,
        profileData: { firstName: 'Solo', lastName: 'Finisher', weightInGrams: 70000 },
        activityData: { durationInMilliseconds: 1500_000 },
        sensorData: { avgWatts: 210 },
      },
    ],
    zrEvent: null,
    zpViewResults: [],
    zpZwiftResults: [],
    zpViewLoaded: true,
    targetRiderId: 401,
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].hiddenOnZp, false);

  const fromWatts = makeSplit([300, 0], ['4.3', 0], 4.29, undefined, 70);
  assert.equal(fromWatts.w, 300);
  assert.ok(Math.abs((fromWatts.wkg ?? 0) - 300 / 70) < 1e-6);

  const fromZeroTuple = makeSplit([0, 0], ['0.0', 0], undefined, undefined, 70);
  assert.equal(fromZeroTuple.w, undefined);
  assert.equal(fromZeroTuple.wkg, undefined);
});
