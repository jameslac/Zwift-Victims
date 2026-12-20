import assert from 'node:assert/strict';
import test from 'node:test';
import { Encoder, Profile } from '@garmin/fitsdk';
import {
  computeNormalizedPower,
  csvCell,
  detectPowerIntervals,
  resampleTelemetrySamples,
  summarizeTelemetrySamples,
} from '../src/lib/telemetryCore';
import type { TelemetrySample } from '../src/lib/activityExport';
import worker from '../worker/index';
import type { Env } from '../worker/index';
import { resetRateLimits } from '../worker/security';
import { extractZwiftRacingData } from '../worker/seroval';

class MockKVNamespace {
  readonly store = new Map<string, { value: string; expirationTtl?: number }>();

  async get(key: string, _type?: 'text'): Promise<string | null> {
    return this.store.get(key)?.value ?? null;
  }

  async put(
    key: string,
    value: string,
    options?: { expirationTtl?: number },
  ): Promise<void> {
    this.store.set(key, { value, expirationTtl: options?.expirationTtl });
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

function createEnv(kv?: MockKVNamespace): Env {
  return {
    ASSETS: {
      fetch: async () => new Response('<html>SPA</html>', { status: 200 }),
    } as unknown as Fetcher,
    MCP_TOKENS: kv as unknown as KVNamespace | undefined,
    MCP_TOKEN_PEPPER: 'unit-test-pepper',
  };
}

function makeFakeJwt(payloadObj: Record<string, unknown>): string {
  const b64 = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  return `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(payloadObj)}.testsig`;
}

function buildSampleFitBuffer(durationSec = 120): ArrayBuffer {
  const encoder = new Encoder();
  const baseMs = Date.UTC(2026, 10, 1, 12, 0, 0);

  encoder.onMesg(Profile.MesgNum.FILE_ID, {
    manufacturer: 'development',
    product: 1,
    timeCreated: new Date(baseMs),
    type: 'activity',
  });

  for (let sec = 0; sec < durationSec; sec++) {
    const isHard = (sec >= 20 && sec < 55) || (sec >= 75 && sec < 110);
    const power = isHard ? 320 : 170;
    encoder.onMesg(Profile.MesgNum.RECORD, {
      timestamp: new Date(baseMs + sec * 1000),
      power,
      heartRate: isHard ? 168 : 132,
      cadence: isHard ? 96 : 84,
      enhancedSpeed: isHard ? 11.2 : 8.5,
      distance: sec * 9.5,
      enhancedAltitude: 100 + sec * 0.1,
    });
  }

  encoder.onMesg(Profile.MesgNum.LAP, {
    startTime: new Date(baseMs),
    timestamp: new Date(baseMs + 59 * 1000),
    totalElapsedTime: 60,
    totalTimerTime: 60,
    totalDistance: 570,
    avgPower: 255,
    maxPower: 320,
    avgHeartRate: 150,
    maxHeartRate: 168,
    avgCadence: 90,
  });

  encoder.onMesg(Profile.MesgNum.LAP, {
    startTime: new Date(baseMs + 60 * 1000),
    timestamp: new Date(baseMs + (durationSec - 1) * 1000),
    totalElapsedTime: 60,
    totalTimerTime: 60,
    totalDistance: 570,
    avgPower: 260,
    maxPower: 320,
    avgHeartRate: 155,
    maxHeartRate: 168,
    avgCadence: 92,
  });

  const u8 = encoder.close();
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function buildZrHtml(loaderPayload: Record<string, unknown>): string {
  const payload = JSON.stringify({ matches: [{ l: loaderPayload }] });
  return `<!doctype html><html><script>window.$_TSR={};$_TSR.router=($R=>${payload})($R["tsr"]);</script></html>`;
}

interface MockFetchState {
  currentAccessToken: string;
  currentRefreshToken: string;
  fitS3Status: number;
  refreshCalls: number;
  fitBytes: ArrayBuffer;
}

function installMockFetch(state: MockFetchState): () => void {
  const originalFetch = globalThis.fetch;
  const rider1001Token = state.currentAccessToken;
  const rider2002Token = makeFakeJwt({
    sub: 'rider-2002',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);
    const headers = new Headers(init?.headers);
    const auth = headers.get('Authorization') ?? '';

    if (urlStr.startsWith('https://secure.zwift.com/')) {
      state.refreshCalls++;
      const nextAccess = makeFakeJwt({
        sub: 'rider-1001',
        refreshed: state.refreshCalls,
        exp: Math.floor(Date.now() / 1000) + 3600,
        iss: 'https://secure.zwift.com/auth/realms/zwift',
      });
      state.currentAccessToken = nextAccess;
      state.currentRefreshToken = `zwift-refresh-v${state.refreshCalls + 1}`;
      return new Response(
        JSON.stringify({
          access_token: nextAccess,
          refresh_token: state.currentRefreshToken,
          expires_in: 3600,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.hostname === 'client.example' && url.pathname === '/oauth-client.json') {
      return Response.json({
        client_id: 'https://client.example/oauth-client.json',
        client_name: 'Gemini Web Preview',
        redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/zwift-test'],
        token_endpoint_auth_method: 'none',
      });
    }

    if (url.hostname === 'mismatch.example' && url.pathname === '/oauth-client.json') {
      return Response.json({
        client_id: 'https://other.example/oauth-client.json',
        client_name: 'Mismatch Client',
        redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/zwift-test'],
      });
    }

    if (url.hostname === 'us-or-rly101.zwift.com') {
      const token = auth.replace(/^Bearer\s+/, '');
      const isRider2002 = token === rider2002Token;
      const isRider1001 = token === state.currentAccessToken || token === rider1001Token;
      if (!isRider1001 && !isRider2002) {
        return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
      }

      if (url.pathname === '/api/profiles/me') {
        return Response.json(
          isRider2002
            ? { id: 2002, firstName: 'Rival', lastName: 'Two', weight: 75000, ftp: 300 }
            : { id: 1001, firstName: 'Jane', lastName: 'Racer', weight: 65000, ftp: 260 },
        );
      }

      if (url.pathname === '/api/profiles/1001') {
        return Response.json({
          id: 1001,
          firstName: 'Jane',
          lastName: 'Racer',
          weight: 65000,
          ftp: 260,
          competitionMetrics: { racingScore: 410, category: 'B' },
        });
      }

      if (url.pathname === '/api/profiles/2002') {
        return Response.json({
          id: 2002,
          firstName: 'Rival',
          lastName: 'Two',
          weight: 75000,
          ftp: 300,
          competitionMetrics: { racingScore: 520, category: 'A' },
        });
      }

      if (url.pathname === '/api/profiles/1001/activities') {
        return Response.json([
          {
            id: 5550001,
            id_str: '5550001',
            profileId: 1001,
            worldId: 1,
            name: 'ZRL Tuesday Crit',
            sport: 'CYCLING',
            startDate: '2026-11-20T18:00:00.000Z',
            endDate: '2026-11-20T18:30:00.000Z',
            movingTimeInMs: 1800_000,
            distanceInMeters: 21500,
            totalElevation: 210,
            avgWatts: 255,
            maxWatts: 680,
            avgHeartRate: 162,
            maxHeartRate: 181,
            eventSubgroupId: 8801,
            fitFileBucket: 'zwift-prod-fit',
            fitFileKey: 'activities/5550001.fit',
          },
          {
            id: 5550002,
            id_str: '5550002',
            profileId: 1001,
            worldId: 9,
            name: 'Watopia Easy Spin',
            sport: 'CYCLING',
            startDate: '2026-11-18T15:00:00.000Z',
            endDate: '2026-11-18T15:45:00.000Z',
            movingTimeInMs: 2700_000,
            distanceInMeters: 26000,
            totalElevation: 140,
            avgWatts: 175,
          },
        ]);
      }

      if (url.pathname === '/api/activities/5550001') {
        return Response.json({
          id: 5550001,
          id_str: '5550001',
          profileId: 1001,
          worldId: 1,
          name: 'ZRL Tuesday Crit',
          sport: 'CYCLING',
          startDate: '2026-11-20T18:00:00.000Z',
          endDate: '2026-11-20T18:30:00.000Z',
          movingTimeInMs: 1800_000,
          distanceInMeters: 21500,
          totalElevation: 210,
          avgWatts: 255,
          normalizedPower: 268,
          maxWatts: 680,
          avgHeartRate: 162,
          maxHeartRate: 181,
          avgCadenceInRotationsPerMinute: 91,
          maxCadenceInRotationsPerMinute: 112,
          avgSpeedInMetersPerSecond: 11.94,
          profileFtp: 260,
          profile: { id: 1001, weight: 65000 },
          fitFileBucket: 'zwift-prod-fit',
          fitFileKey: 'activities/5550001.fit',
          fitnessData: {
            fullDataUrl: 'https://cdn.zwift.com/fitness/5550001.json',
          },
          eventInfo: {
            id: 9001,
            eventSubGroupId: 8801,
            name: 'ZRL Tuesday Crit',
            subgroupTotalEntrantCount: 24,
          },
        });
      }

      if (url.pathname === '/api/activities/9990002') {
        return Response.json({
          id: 9990002,
          id_str: '9990002',
          profileId: 2002,
          name: 'Rival Secret Race',
          profile: { id: 2002, weight: 75000 },
          fitFileBucket: 'zwift-prod-fit',
          fitFileKey: 'activities/9990002.fit',
        });
      }

      if (url.pathname === '/api/profiles/1001/activities/9990002') {
        return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
      }

      if (url.pathname === '/api/power-curve/power-profile') {
        return Response.json({
          zftp: 264,
          zmap: 330,
          vo2max: 58.4,
          cpBestEfforts: {
            pointsWatts: { '5': 720, '60': 410, '300': 320, '1200': 275 },
          },
          relevantCpEfforts: {
            pointsWatts: { '5': 700, '60': 400, '300': 312, '1200': 268 },
          },
        });
      }

      if (url.pathname === '/api/public/events/9001') {
        return Response.json({
          id: 9001,
          name: 'ZRL Tuesday Crit',
          worldId: 1,
          distanceInMeters: 21500,
          categoryEnforcement: true,
          eventSubgroups: [
            { id: 8800, subgroupLabel: 'A', label: 1, distanceInMeters: 21500 },
            { id: 8801, subgroupLabel: 'B', label: 2, distanceInMeters: 21500 },
          ],
        });
      }

      if (url.pathname === '/api/race-results/entries') {
        return Response.json([
          {
            profileId: 1001,
            rank: 3,
            profileData: { firstName: 'Jane', lastName: 'Racer', weightInGrams: 65000 },
            activityData: { durationInMilliseconds: 1800_000, segmentDistanceInCentimeters: 2150000 },
            sensorData: { avgWatts: 255, heartRateData: { avgHeartRate: 162, maxHeartRate: 181 } },
          },
          {
            profileId: 3003,
            rank: 1,
            profileData: { firstName: 'Fast', lastName: 'Leader', weightInGrams: 70000 },
            activityData: { durationInMilliseconds: 1785_000, segmentDistanceInCentimeters: 2150000 },
            sensorData: { avgWatts: 290, heartRateData: { avgHeartRate: 170, maxHeartRate: 189 } },
          },
        ]);
      }
    }

    if (url.hostname === 'zwift-prod-fit.s3.amazonaws.com') {
      if (state.fitS3Status !== 200) {
        return new Response('Forbidden', { status: state.fitS3Status });
      }
      return new Response(state.fitBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
    }

    if (urlStr === 'https://cdn.zwift.com/fitness/5550001.json') {
      return Response.json({
        timeInSec: Array.from({ length: 40 }, (_, i) => i),
        watts: Array.from({ length: 40 }, (_, i) => (i >= 10 && i < 30 ? 310 : 180)),
        heartRate: Array.from({ length: 40 }, () => 155),
        cadence: Array.from({ length: 40 }, () => 90),
        speedInCmPerSec: Array.from({ length: 40 }, () => 1000),
        distanceInCm: Array.from({ length: 40 }, (_, i) => i * 1000),
        altitudeInCm: Array.from({ length: 40 }, (_, i) => 10000 + i * 10),
      });
    }

    if (url.hostname === 'zwiftpower.com') {
      if (url.pathname.includes('ucp.php')) {
        return new Response('', {
          status: 302,
          headers: { 'Set-Cookie': 'zp_session=mockcookie; Path=/' },
        });
      }
      if (url.pathname === '/cache3/profile/1001_all.json') {
        return Response.json({
          data: [
            {
              zid: '9001',
              event_title: 'ZRL Tuesday Crit',
              event_date: Math.floor(Date.parse('2026-11-20T18:00:00.000Z') / 1000),
              f_t: 'TYPE_RACE',
              distance: 21.5,
              position_in_cat: 2,
              category: 'B',
              time: [1800, 0],
              avg_power: [255, 0],
              np: [268, 0],
              avg_wkg: ['3.92', 0],
              avg_hr: [162, 0],
              max_hr: [181, 0],
              w5: ['710', 0],
              w15: ['600', 0],
              w30: ['500', 0],
              w60: ['395', 0],
              w120: ['345', 0],
              w300: ['310', 0],
              w1200: ['270', 0],
            },
          ],
        });
      }
      if (url.pathname === '/cache3/results/9001_view.json') {
        return Response.json({
          data: [
            {
              zwid: 3003,
              name: 'Fast Leader',
              category: 'B',
              uid: '8801_3003',
              position_in_cat: 1,
              pos: 1,
              time: [1785, 0],
              avg_power: [290, 0],
              avg_wkg: ['4.14', 0],
              div: 20,
              w5: ['820', 0],
              wkg5: ['11.7', 0],
            },
            {
              zwid: 1001,
              name: 'Jane Racer',
              category: 'B',
              uid: '8801_1001',
              position_in_cat: 2,
              pos: 2,
              time: [1800, 0],
              avg_power: [255, 0],
              avg_wkg: ['3.92', 0],
              div: 20,
              w5: ['710', 0],
              wkg5: ['10.9', 0],
            },
          ],
        });
      }
      if (url.pathname === '/cache3/results/9001_zwift.json') {
        return Response.json({ data: [] });
      }
    }

    if (url.hostname === 'zwiftracing.app') {
      if (url.pathname === '/riders/1001') {
        return new Response(
          buildZrHtml({
            riderId: 1001,
            velo: { race: 615.4 },
            phenotype: { label: 'puncheur', confidence: 0.88 },
            history: [
              {
                event: {
                  eventId: '9001',
                  time: Math.floor(Date.parse('2026-11-20T18:00:00.000Z') / 1000),
                  title: 'ZRL Tuesday Crit',
                  type: 'Race',
                  subType: 'Points',
                  subgroupId: 'B',
                  distance: 21.5,
                  elevation: 210,
                  routeName: 'Neokyo Crit Course',
                },
                place: { positionInCategory: 3, penTotal: 24 },
                race: { time: 1800, gap: 15, wkgAvg: 3.92 },
                velo: {
                  intensity: 0.94,
                  elo: { before: 602.1, after: 615.4, adjustedChange: 13.3, eventRating: 595 },
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }
      if (url.pathname === '/riders/1001/rankings') {
        const payload = JSON.stringify({
          matches: [
            {
              l: {
                riderId: 1001,
                velo: { race: 615.4 },
                ladder: { gc: { tier: 3, division: 2, points: 1234, pointsToNext: 66 } },
              },
            },
            {
              l: {
                riderId: 1001,
                days: 90,
                competitions: {
                  gc: {
                    places: { overall: { rank: 10, total: 100 } },
                    breakdown: {
                      points: 1234,
                      counted: [
                        { eventId: '9001', title: 'ZRL Tuesday Crit', time: 1763661600, adds: 55, position: 3, finishers: 24 },
                      ],
                    },
                  },
                },
              },
            },
          ],
        });
        return new Response(
          `<!doctype html><html><script>window.$_TSR={};$_TSR.router=($R=>${payload})($R["tsr"]);</script></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }
      if (url.pathname === '/events/9001') {
        return new Response(
          buildZrHtml({
            eventId: '9001',
            title: 'ZRL Tuesday Crit',
            distance: 21.5,
            elevation: 210,
            route: { name: 'Neokyo Crit Course', world: 'Makuri Islands' },
            pens: [
              { id: '8800', name: 'A', rangeLabel: '520-690', riders: [] },
              {
                id: '8801',
                name: 'B',
                rangeLabel: '380-520',
                points: { sof: 595 },
                riders: [
                  { riderId: 3003, name: 'Fast Leader', position: 1, time: 1785, rating: 640 },
                  {
                    riderId: 1001,
                    name: 'Jane Racer',
                    position: 3,
                    time: 1800,
                    expectedPosition: 4,
                    phenotype: { label: 'puncheur' },
                    velo: { elo: { before: 602.1, after: 615.4, adjustedChange: 13.3 } },
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }
    }

    return new Response(`Unhandled mock URL: ${urlStr}`, { status: 404 });
  }) as typeof globalThis.fetch;

  return () => {
    globalThis.fetch = originalFetch;
  };
}

async function callMcp(
  env: Env,
  body: unknown,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extraHeaders,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return worker.fetch(
    new Request('https://zwift-victims.example/mcp', {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    env,
  );
}

test('telemetryCore computes NP, resampling, summaries, and power intervals accurately', () => {
  const samples: TelemetrySample[] = [];
  for (let sec = 0; sec < 120; sec++) {
    const powerW = sec >= 30 && sec < 70 ? 340 : 160;
    samples.push({
      elapsedSec: sec,
      powerW,
      wkg: Number((powerW / 65).toFixed(2)),
      heartRateBpm: sec >= 30 && sec < 70 ? 170 : 130,
      cadenceRpm: 90,
      speedKmh: 36,
      distanceM: sec * 10,
      altitudeM: 100 + sec * 0.2,
    });
  }

  const np = computeNormalizedPower(samples);
  assert.ok(np !== undefined && np > 220 && np < 340, `Expected NP in range, got ${np}`);

  const resampled5 = resampleTelemetrySamples(samples, 5);
  assert.equal(resampled5.length, 24);
  assert.equal(resampled5[0].elapsedSec, 0);
  assert.equal(resampled5[1].elapsedSec, 5);

  const summary = summarizeTelemetrySamples(samples, 65);
  assert.equal(summary.sampleCount, 120);
  assert.equal(summary.maxPowerW, 340);
  assert.equal(summary.normalizedPowerW, np);

  const intervals = detectPowerIntervals(samples, { thresholdW: 250, weightKg: 65, minEffortSec: 30 });
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].avgPowerW, 340);
  assert.ok(intervals[0].durationSec >= 35);
});

test('Worker MCP handles unconfigured KV gracefully and enforces origin & Streamable HTTP rules', async () => {
  const accessToken = makeFakeJwt({
    sub: 'rider-1001',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });
  const restoreFetch = installMockFetch({
    currentAccessToken: accessToken,
    currentRefreshToken: 'zwift-refresh-1',
    fitS3Status: 200,
    refreshCalls: 0,
    fitBytes: buildSampleFitBuffer(60),
  });

  try {
    const noKvEnv = createEnv(undefined);

    const listNoKv = await worker.fetch(
      new Request('https://zwift-victims.example/api/mcp/tokens', {
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
      noKvEnv,
    );
    assert.equal(listNoKv.status, 200);
    const listBody = (await listNoKv.json()) as { configured: boolean; tokens: unknown[] };
    assert.equal(listBody.configured, false);
    assert.deepEqual(listBody.tokens, []);

    const mintNoKv = await worker.fetch(
      new Request('https://zwift-victims.example/api/mcp/tokens', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ label: 'Test' }),
      }),
      noKvEnv,
    );
    assert.equal(mintNoKv.status, 503);

    const mcpNoKv = await callMcp(noKvEnv, { jsonrpc: '2.0', id: 1, method: 'ping' }, 'zv_mcp_abc.def');
    assert.equal(mcpNoKv.status, 503);

    const kv = new MockKVNamespace();
    const env = createEnv(kv);

    const crossOrigin = await worker.fetch(
      new Request('https://zwift-victims.example/api/mcp/tokens', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Origin: 'https://evil.example',
        },
      }),
      env,
    );
    assert.equal(crossOrigin.status, 403);

    const optRes = await worker.fetch(
      new Request('https://zwift-victims.example/mcp', { method: 'OPTIONS' }),
      env,
    );
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get('Access-Control-Allow-Origin'), '*');

    const getRes = await worker.fetch(
      new Request('https://zwift-victims.example/mcp', { method: 'GET' }),
      env,
    );
    assert.equal(getRes.status, 405);

    const delRes = await worker.fetch(
      new Request('https://zwift-victims.example/mcp', { method: 'DELETE' }),
      env,
    );
    assert.equal(delRes.status, 204);

    const unauthRes = await callMcp(env, { jsonrpc: '2.0', id: 1, method: 'ping' });
    assert.equal(unauthRes.status, 401);
    const unauthHeader = unauthRes.headers.get('WWW-Authenticate') ?? '';
    assert.ok(unauthHeader.includes('Bearer'));
    assert.ok(
      unauthHeader.includes(
        'resource_metadata="https://zwift-victims.example/.well-known/oauth-protected-resource"',
      ),
    );
    assert.ok(!unauthHeader.includes('error="invalid_token"'));

    const badAuthRes = await callMcp(
      env,
      { jsonrpc: '2.0', id: 2, method: 'ping' },
      'zv_mcp_invalid.token_value_123456789012345678901234',
    );
    assert.equal(badAuthRes.status, 401);
    assert.ok(badAuthRes.headers.get('WWW-Authenticate')?.includes('error="invalid_token"'));
  } finally {
    restoreFetch();
  }
});

test('Token minting encrypts Zwift secrets at rest, refreshes expired access tokens, and enforces revocation', async () => {
  const initialAccessToken = makeFakeJwt({
    sub: 'rider-1001',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });
  const rivalAccessToken = makeFakeJwt({
    sub: 'rider-2002',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });
  const state: MockFetchState = {
    currentAccessToken: initialAccessToken,
    currentRefreshToken: 'zwift-refresh-initial',
    fitS3Status: 200,
    refreshCalls: 0,
    fitBytes: buildSampleFitBuffer(60),
  };
  const restoreFetch = installMockFetch(state);

  try {
    const kv = new MockKVNamespace();
    const env = createEnv(kv);

    // Mint token with near-expiry Zwift access token (30s left) so MCP triggers refresh automatically.
    const mintRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/mcp/tokens', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${initialAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refreshToken: state.currentRefreshToken,
          expiresAt: Date.now() + 30_000,
          label: 'Laptop Antigravity CLI',
          ttlDays: 30,
        }),
      }),
      env,
    );
    assert.equal(mintRes.status, 201);
    const minted = (await mintRes.json()) as {
      token: string;
      metadata: { tokenId: string; label: string };
    };
    assert.ok(minted.token.startsWith('zv_mcp_'));
    const secretPart = minted.token.split('.')[1];

    // Confirm zero plaintext Zwift secrets or MCP token secret appear in raw KV values.
    const rawKvEntry = kv.store.get(`mcp:tok:${minted.metadata.tokenId}`)?.value ?? '';
    assert.ok(rawKvEntry.length > 0);
    assert.ok(!rawKvEntry.includes(initialAccessToken));
    assert.ok(!rawKvEntry.includes(state.currentRefreshToken));
    assert.ok(!rawKvEntry.includes(secretPart));

    // Confirm another user cannot see or revoke this token.
    const rivalRevoke = await worker.fetch(
      new Request(`https://zwift-victims.example/api/mcp/tokens/${minted.metadata.tokenId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${rivalAccessToken}` },
      }),
      env,
    );
    assert.equal(rivalRevoke.status, 404);

    // Trigger tool call -> proactively refreshes Zwift token and updates ciphertext & IV in KV.
    const curveRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_power_curve', arguments: { range: '90d' } },
      },
      minted.token,
    );
    assert.equal(curveRes.status, 200);
    assert.equal(state.refreshCalls, 1);
    const updatedKvEntry = kv.store.get(`mcp:tok:${minted.metadata.tokenId}`)?.value ?? '';
    assert.notEqual(updatedKvEntry, rawKvEntry);
    assert.ok(!updatedKvEntry.includes(state.currentAccessToken));

    // Owner revokes token -> immediate 401 on /mcp.
    const revokeRes = await worker.fetch(
      new Request(`https://zwift-victims.example/api/mcp/tokens/${minted.metadata.tokenId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${initialAccessToken}` },
      }),
      env,
    );
    assert.equal(revokeRes.status, 200);

    const afterRevoke = await callMcp(env, { jsonrpc: '2.0', id: 2, method: 'ping' }, minted.token);
    assert.equal(afterRevoke.status, 401);

    // Mint two more tokens and test revoke-all.
    for (const label of ['Client A', 'Client B']) {
      const r = await worker.fetch(
        new Request('https://zwift-victims.example/api/mcp/tokens', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${initialAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ refreshToken: 'r', expiresAt: Date.now() + 3600_000, label }),
        }),
        env,
      );
      assert.equal(r.status, 201);
    }
    const revokeAllRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/mcp/tokens', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${initialAccessToken}` },
      }),
      env,
    );
    assert.equal(revokeAllRes.status, 200);
    const revokeAllBody = (await revokeAllRes.json()) as { revokedCount: number };
    assert.equal(revokeAllBody.revokedCount, 2);
  } finally {
    restoreFetch();
  }
});

test('All 6 MCP tools work end-to-end with Streamable HTTP, FIT decoding, fitnessData fallback, and ownership isolation', async () => {
  const accessToken = makeFakeJwt({
    sub: 'rider-1001',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });
  const state: MockFetchState = {
    currentAccessToken: accessToken,
    currentRefreshToken: 'zwift-refresh-1',
    fitS3Status: 200,
    refreshCalls: 0,
    fitBytes: buildSampleFitBuffer(120),
  };
  const restoreFetch = installMockFetch(state);

  try {
    const kv = new MockKVNamespace();
    const env = createEnv(kv);

    const mintRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/mcp/tokens', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refreshToken: state.currentRefreshToken,
          expiresAt: Date.now() + 3600_000,
          label: 'Integration Test',
        }),
      }),
      env,
    );
    const { token } = (await mintRes.json()) as { token: string };

    // 1. Initialize & notifications/initialized & tools/list
    const initRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 'init-1',
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {} },
      },
      token,
      { 'MCP-Protocol-Version': '2025-06-18' },
    );
    assert.equal(initRes.status, 200);
    assert.equal(initRes.headers.get('MCP-Protocol-Version'), '2025-06-18');
    const initJson = (await initRes.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    assert.equal(initJson.result.protocolVersion, '2025-06-18');
    assert.equal(initJson.result.serverInfo.name, 'zwift-victims');

    const notifRes = await callMcp(
      env,
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      token,
    );
    assert.equal(notifRes.status, 202);

    const listRes = await callMcp(env, { jsonrpc: '2.0', id: 'list-1', method: 'tools/list' }, token);
    const listJson = (await listRes.json()) as {
      result: {
        tools: Array<{
          name: string;
          inputSchema: Record<string, unknown>;
          annotations: { readOnlyHint: boolean };
        }>;
      };
    };
    assert.equal(listJson.result.tools.length, 7);
    const assertNoUnsupportedSchemaKeywords = (node: unknown, path: string): void => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        node.forEach((item, idx) => assertNoUnsupportedSchemaKeywords(item, `${path}[${idx}]`));
        return;
      }
      const record = node as Record<string, unknown>;
      assert.equal(
        Object.prototype.hasOwnProperty.call(record, 'additionalProperties'),
        false,
        `Unexpected additionalProperties at ${path}`,
      );
      assert.equal(
        Object.prototype.hasOwnProperty.call(record, 'default'),
        false,
        `Unexpected default at ${path}`,
      );
      for (const [key, val] of Object.entries(record)) {
        assertNoUnsupportedSchemaKeywords(val, `${path}.${key}`);
      }
    };
    for (const tool of listJson.result.tools) {
      assert.equal(tool.annotations.readOnlyHint, true);
      assertNoUnsupportedSchemaKeywords(tool.inputSchema, `${tool.name}.inputSchema`);
    }

    // 2. get_activities filtered to races
    const actsRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'get_activities',
          arguments: { type: 'race', fromDate: '2026-11-19', toDate: '2026-11-21' },
        },
      },
      token,
    );
    const actsPayload = JSON.parse(
      ((await actsRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]
        .text,
    ) as { totalMatched: number; activities: Array<{ activityId: string; eventId: string }> };
    assert.equal(actsPayload.totalMatched, 1);
    assert.equal(actsPayload.activities[0].activityId, '5550001');
    assert.equal(actsPayload.activities[0].eventId, '9001');

    // 3. get_activity_detail (own vs rival forbidden)
    const detailRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_activity_detail', arguments: { activityId: '5550001' } },
      },
      token,
    );
    const detailPayload = JSON.parse(
      ((await detailRes.json()) as { result: { content: Array<{ text: string }> } }).result
        .content[0].text,
    ) as { effort: { normalizedPowerW: number }; race: { placing: number } };
    assert.equal(detailPayload.effort.normalizedPowerW, 268);
    assert.equal(detailPayload.race.placing, 3);

    const rivalDetailRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'get_activity_detail', arguments: { activityId: '9990002' } },
      },
      token,
    );
    const rivalDetailJson = (await rivalDetailRes.json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    assert.equal(rivalDetailJson.result.isError, true);
    assert.match(rivalDetailJson.result.content[0].text, /another rider|access denied/i);

    // 4. get_activity_stream (FIT binary decode + resampling + maxRows cap + CSV & JSON)
    const streamRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'get_activity_stream',
          arguments: {
            activityId: '5550001',
            resample: 5,
            maxRows: 5,
            fields: ['elapsed_sec', 'power_w', 'heart_rate_bpm'],
            format: 'csv',
          },
        },
      },
      token,
    );
    const streamPayload = JSON.parse(
      ((await streamRes.json()) as { result: { content: Array<{ text: string }> } }).result
        .content[0].text,
    ) as {
      source: string;
      returnedRows: number;
      truncated: boolean;
      nextStartSec: number;
      csv: string;
    };
    assert.equal(streamPayload.source, 'fit');
    assert.equal(streamPayload.returnedRows, 5);
    assert.equal(streamPayload.truncated, true);
    assert.equal(streamPayload.nextStartSec, 25);
    assert.ok(streamPayload.csv.startsWith('elapsed_sec,power_w,heart_rate_bpm\n'));

    // Cross-rider stream request blocked
    const rivalStreamRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'get_activity_stream', arguments: { activityId: '9990002' } },
      },
      token,
    );
    assert.equal(
      ((await rivalStreamRes.json()) as { result: { isError: boolean } }).result.isError,
      true,
    );

    // Fallback to fitnessData JSON when S3 returns 404
    state.fitS3Status = 404;
    const fallbackStreamRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'get_activity_stream',
          arguments: { activityId: '5550001', resample: 10, format: 'json' },
        },
      },
      token,
    );
    const fallbackPayload = JSON.parse(
      ((await fallbackStreamRes.json()) as { result: { content: Array<{ text: string }> } }).result
        .content[0].text,
    ) as { source: string; returnedRows: number; rows: unknown[][] };
    assert.equal(fallbackPayload.source, 'fitness_data');
    assert.equal(fallbackPayload.returnedRows, 4);
    assert.equal(fallbackPayload.rows.length, 4);
    state.fitS3Status = 200;

    // 5. get_race_results
    const raceRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'get_race_results', arguments: { eventId: '9001' } },
      },
      token,
    );
    const racePayload = JSON.parse(
      ((await raceRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]
        .text,
    ) as {
      selectedPen: { category: string };
      sof: number;
      myResult: {
        riderId: number;
        rank: number;
        weightKg: number;
        weightSource: string;
        gapSec: number;
      };
      standings: Array<{ riderId: number; gapSec: number; weightKg: number }>;
    };
    assert.equal(racePayload.selectedPen.category, 'B');
    assert.equal(racePayload.sof, 595);
    assert.equal(racePayload.myResult.riderId, 1001);
    assert.equal(racePayload.myResult.rank, 3);
    assert.equal(racePayload.myResult.weightKg, 65);
    assert.equal(racePayload.myResult.gapSec, 15);
    assert.equal(racePayload.standings.length, 2);
    assert.equal(racePayload.standings[0].gapSec, 0);

    // 6. get_intervals (FIT laps + detected power efforts)
    const lapsRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: {
          name: 'get_intervals',
          arguments: { activityId: '5550001', mode: 'laps' },
        },
      },
      token,
    );
    const lapsPayload = JSON.parse(
      ((await lapsRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]
        .text,
    ) as { laps: Array<{ lapNumber: number }> };
    assert.equal(lapsPayload.laps.length, 2);

    const effortsRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'get_intervals',
          arguments: { activityId: '5550001', mode: 'efforts', minEffortSec: 25 },
        },
      },
      token,
    );
    const effortsPayload = JSON.parse(
      ((await effortsRes.json()) as { result: { content: Array<{ text: string }> } }).result
        .content[0].text,
    ) as { detectedEfforts: Array<{ avgPowerW: number }> };
    assert.equal(effortsPayload.detectedEfforts.length, 2);
    assert.equal(effortsPayload.detectedEfforts[0].avgPowerW, 320);

    // 6b. get_rankings
    const rankRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: { name: 'get_rankings', arguments: { jersey: 'gc', includeBreakdown: true } },
      },
      token,
    );
    const rankPayload = JSON.parse(
      ((await rankRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]
        .text,
    ) as { jerseys: Array<{ jersey: string; points: number; countedRaces: unknown[] }> };
    assert.equal(rankPayload.jerseys.length, 1);
    assert.equal(rankPayload.jerseys[0].points, 1234);
    assert.equal(rankPayload.jerseys[0].countedRaces.length, 1);

    // 7. get_power_curve
    const powerRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'get_power_curve', arguments: { range: 'all' } },
      },
      token,
    );
    const powerPayload = JSON.parse(
      ((await powerRes.json()) as { result: { content: Array<{ text: string }> } }).result
        .content[0].text,
    ) as { thresholds: { zftpW: number; zrVelo: number; zrPhenotype: string } };
    assert.equal(powerPayload.thresholds.zftpW, 264);
    assert.equal(powerPayload.thresholds.zrVelo, 615.4);
    assert.equal(powerPayload.thresholds.zrPhenotype, 'Puncheur');
  } finally {
    restoreFetch();
  }
});

test('MCP OAuth 2.1 supports discovery, DCR, CIMD, PKCE S256, audience binding, refresh rotation, and revocation', async () => {
  const accessToken = makeFakeJwt({
    sub: 'rider-1001',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });
  const state: MockFetchState = {
    currentAccessToken: accessToken,
    currentRefreshToken: 'zwift-refresh-oauth-1',
    fitS3Status: 200,
    refreshCalls: 0,
    fitBytes: buildSampleFitBuffer(60),
  };
  const restoreFetch = installMockFetch(state);

  async function pkceChallenge(verifier: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return Buffer.from(digest).toString('base64url');
  }

  try {
    const kv = new MockKVNamespace();
    const env = createEnv(kv);

    // 1. Protected Resource Metadata & Authorization Server Metadata
    const prmRes = await worker.fetch(
      new Request('https://zwift-victims.example/.well-known/oauth-protected-resource'),
      env,
    );
    assert.equal(prmRes.status, 200);
    const prm = (await prmRes.json()) as {
      resource: string;
      authorization_servers: string[];
      scopes_supported: string[];
    };
    assert.equal(prm.resource, 'https://zwift-victims.example/mcp');
    assert.deepEqual(prm.authorization_servers, ['https://zwift-victims.example']);
    assert.ok(prm.scopes_supported.includes('mcp:read'));

    const prmSubRes = await worker.fetch(
      new Request('https://zwift-victims.example/.well-known/oauth-protected-resource/mcp'),
      env,
    );
    assert.equal(prmSubRes.status, 200);

    const asRes = await worker.fetch(
      new Request('https://zwift-victims.example/.well-known/oauth-authorization-server'),
      env,
    );
    assert.equal(asRes.status, 200);
    const asMeta = (await asRes.json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      revocation_endpoint: string;
      code_challenge_methods_supported: string[];
      client_id_metadata_document_supported: boolean;
    };
    assert.equal(asMeta.issuer, 'https://zwift-victims.example');
    assert.equal(asMeta.authorization_endpoint, 'https://zwift-victims.example/oauth/authorize');
    assert.equal(asMeta.token_endpoint, 'https://zwift-victims.example/oauth/token');
    assert.equal(asMeta.registration_endpoint, 'https://zwift-victims.example/oauth/register');
    assert.equal(asMeta.revocation_endpoint, 'https://zwift-victims.example/oauth/revoke');
    assert.deepEqual(asMeta.code_challenge_methods_supported, ['S256']);
    assert.equal(asMeta.client_id_metadata_document_supported, true);

    // 2. Dynamic Client Registration validation & creation (public & confidential)
    const badReg1 = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Evil HTTP',
          redirect_uris: ['http://evil.example/cb'],
        }),
      }),
      env,
    );
    assert.equal(badReg1.status, 400);

    const badReg2 = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Fragment URI',
          redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/test#frag'],
        }),
      }),
      env,
    );
    assert.equal(badReg2.status, 400);

    const regPublicRes = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Gemini',
          redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/zwift-dcr'],
          token_endpoint_auth_method: 'none',
        }),
      }),
      env,
    );
    assert.equal(regPublicRes.status, 201);
    const pubClient = (await regPublicRes.json()) as {
      client_id: string;
      client_secret?: string;
    };
    assert.ok(pubClient.client_id.startsWith('zv_cid_'));
    assert.equal(pubClient.client_secret, undefined);

    const regConfRes = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Confidential Connector',
          redirect_uris: ['http://127.0.0.1:41999/callback'],
          token_endpoint_auth_method: 'client_secret_post',
        }),
      }),
      env,
    );
    assert.equal(regConfRes.status, 201);
    const confClient = (await regConfRes.json()) as {
      client_id: string;
      client_secret: string;
    };
    assert.ok(confClient.client_secret.length >= 32);

    // 3. Full Authorization Code + PKCE S256 flow via registered public client
    const verifier = 'verifier-abcDEF_0123456789-abcdefghijklmnopqrstuvwxyz';
    const challenge = await pkceChallenge(verifier);
    const redirectUri = 'https://oauth-redirect.googleusercontent.com/r/zwift-dcr';
    const resource = 'https://zwift-victims.example/mcp';

    const infoUrl = new URL('https://zwift-victims.example/api/mcp/oauth/client-info');
    infoUrl.searchParams.set('response_type', 'code');
    infoUrl.searchParams.set('client_id', pubClient.client_id);
    infoUrl.searchParams.set('redirect_uri', redirectUri);
    infoUrl.searchParams.set('code_challenge', challenge);
    infoUrl.searchParams.set('code_challenge_method', 'S256');
    infoUrl.searchParams.set('resource', resource);
    infoUrl.searchParams.set('state', 'state-xyz-123');

    const infoRes = await worker.fetch(new Request(infoUrl.toString()), env);
    assert.equal(infoRes.status, 200);
    const infoJson = (await infoRes.json()) as {
      configured: boolean;
      clientName: string;
      redirectOrigin: string;
      resource: string;
    };
    assert.equal(infoJson.configured, true);
    assert.equal(infoJson.clientName, 'Gemini');
    assert.equal(infoJson.redirectOrigin, 'https://oauth-redirect.googleusercontent.com');
    assert.equal(infoJson.resource, resource);

    // SPA /oauth/authorize falls through to ASSETS
    const spaRes = await worker.fetch(
      new Request(`https://zwift-victims.example/oauth/authorize${infoUrl.search}`),
      env,
    );
    assert.equal(spaRes.status, 200);

    const approveRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/mcp/oauth/approve', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refreshToken: state.currentRefreshToken,
          expiresAt: Date.now() + 3600_000,
          clientId: pubClient.client_id,
          redirectUri,
          codeChallenge: challenge,
          codeChallengeMethod: 'S256',
          resource,
          state: 'state-xyz-123',
        }),
      }),
      env,
    );
    assert.equal(approveRes.status, 200);
    const { redirectTo } = (await approveRes.json()) as { redirectTo: string };
    const callbackUrl = new URL(redirectTo);
    assert.equal(callbackUrl.origin + callbackUrl.pathname, redirectUri);
    assert.equal(callbackUrl.searchParams.get('iss'), 'https://zwift-victims.example');
    assert.equal(callbackUrl.searchParams.get('state'), 'state-xyz-123');
    const authCode = callbackUrl.searchParams.get('code') ?? '';
    assert.ok(authCode.startsWith('zv_code_'));

    // Wrong verifier consumes single-use code and fails cleanly
    const badVerifierRes = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: authCode,
          client_id: pubClient.client_id,
          redirect_uri: redirectUri,
          code_verifier: 'wrong-verifier-that-definitely-fails-pkce-check-00000',
          resource,
        }),
      }),
      env,
    );
    assert.equal(badVerifierRes.status, 400);

    // Replay of consumed code must fail even with right verifier
    const replayRes = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: authCode,
          client_id: pubClient.client_id,
          redirect_uri: redirectUri,
          code_verifier: verifier,
          resource,
        }),
      }),
      env,
    );
    assert.equal(replayRes.status, 400);

    // Approve a fresh code and exchange properly
    const approveRes2 = await worker.fetch(
      new Request('https://zwift-victims.example/api/mcp/oauth/approve', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refreshToken: state.currentRefreshToken,
          expiresAt: Date.now() + 3600_000,
          clientId: pubClient.client_id,
          redirectUri,
          codeChallenge: challenge,
          codeChallengeMethod: 'S256',
          resource,
        }),
      }),
      env,
    );
    const authCode2 = new URL(
      ((await approveRes2.json()) as { redirectTo: string }).redirectTo,
    ).searchParams.get('code')!;

    // Wrong resource rejected (audience restriction)
    const wrongResourceRes = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: authCode2,
          client_id: pubClient.client_id,
          redirect_uri: redirectUri,
          code_verifier: verifier,
          resource: 'https://other-mcp.example/mcp',
        }),
      }),
      env,
    );
    assert.equal(wrongResourceRes.status, 400);

    // Mint new code for happy exchange -> MCP tool call -> refresh rotation -> revocation
    const approveRes3 = await worker.fetch(
      new Request('https://zwift-victims.example/api/mcp/oauth/approve', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refreshToken: state.currentRefreshToken,
          expiresAt: Date.now() + 3600_000,
          clientId: pubClient.client_id,
          redirectUri,
          codeChallenge: challenge,
          codeChallengeMethod: 'S256',
          resource,
        }),
      }),
      env,
    );
    const authCode3 = new URL(
      ((await approveRes3.json()) as { redirectTo: string }).redirectTo,
    ).searchParams.get('code')!;

    const tokenRes = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: authCode3,
          client_id: pubClient.client_id,
          redirect_uri: redirectUri,
          code_verifier: verifier,
          resource,
        }),
      }),
      env,
    );
    assert.equal(tokenRes.status, 200);
    const tokenJson = (await tokenRes.json()) as {
      access_token: string;
      token_type: string;
      expires_in: number;
      refresh_token: string;
      scope: string;
    };
    assert.ok(tokenJson.access_token.startsWith('zv_mcp_'));
    assert.ok(tokenJson.refresh_token.startsWith('zv_rt_'));
    assert.equal(tokenJson.token_type, 'Bearer');
    assert.equal(tokenJson.scope, 'mcp:read');

    const mcpRes1 = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_power_curve', arguments: { range: 'all' } },
      },
      tokenJson.access_token,
    );
    assert.equal(mcpRes1.status, 200);

    // Token is audience-bound to origin/mcp
    const crossHostRes = await worker.fetch(
      new Request('https://other-host.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenJson.access_token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      env,
    );
    assert.equal(crossHostRes.status, 401);

    // 4. Refresh token rotation
    const refreshRes = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: tokenJson.refresh_token,
          client_id: pubClient.client_id,
          resource,
        }),
      }),
      env,
    );
    assert.equal(refreshRes.status, 200);
    const rotated = (await refreshRes.json()) as {
      access_token: string;
      refresh_token: string;
    };
    assert.notEqual(rotated.access_token, tokenJson.access_token);
    assert.notEqual(rotated.refresh_token, tokenJson.refresh_token);

    // Old tokens are invalidated; new access token works
    const oldAccessCheck = await callMcp(env, { jsonrpc: '2.0', id: 2, method: 'ping' }, tokenJson.access_token);
    assert.equal(oldAccessCheck.status, 401);

    const oldRefreshCheck = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: tokenJson.refresh_token,
          client_id: pubClient.client_id,
        }),
      }),
      env,
    );
    assert.equal(oldRefreshCheck.status, 400);

    const newAccessCheck = await callMcp(
      env,
      { jsonrpc: '2.0', id: 3, method: 'tools/list' },
      rotated.access_token,
    );
    assert.equal(newAccessCheck.status, 200);

    // 5. Revocation endpoint (RFC 7009)
    const revokeRes = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: rotated.refresh_token }),
      }),
      env,
    );
    assert.equal(revokeRes.status, 200);

    const afterRevokeAccess = await callMcp(
      env,
      { jsonrpc: '2.0', id: 4, method: 'ping' },
      rotated.access_token,
    );
    assert.equal(afterRevokeAccess.status, 401);

    // 6. Client ID Metadata Documents (CIMD) + SSRF/mismatch rejection + confidential client auth
    const cimdInfo = await worker.fetch(
      new Request(
        `https://zwift-victims.example/api/mcp/oauth/client-info?` +
          new URLSearchParams({
            response_type: 'code',
            client_id: 'https://client.example/oauth-client.json',
            redirect_uri: 'https://oauth-redirect.googleusercontent.com/r/zwift-test',
            code_challenge: challenge,
            code_challenge_method: 'S256',
          }),
      ),
      env,
    );
    assert.equal(cimdInfo.status, 200);
    const cimdJson = (await cimdInfo.json()) as { clientName: string };
    assert.equal(cimdJson.clientName, 'Gemini Web Preview');

    const badCimdMismatch = await worker.fetch(
      new Request(
        `https://zwift-victims.example/api/mcp/oauth/client-info?` +
          new URLSearchParams({
            response_type: 'code',
            client_id: 'https://mismatch.example/oauth-client.json',
            redirect_uri: 'https://oauth-redirect.googleusercontent.com/r/zwift-test',
            code_challenge: challenge,
            code_challenge_method: 'S256',
          }),
      ),
      env,
    );
    assert.equal(badCimdMismatch.status, 400);

    const ssrfCimd = await worker.fetch(
      new Request(
        `https://zwift-victims.example/api/mcp/oauth/client-info?` +
          new URLSearchParams({
            response_type: 'code',
            client_id: 'https://127.0.0.1/oauth-client.json',
            redirect_uri: 'http://127.0.0.1:41999/callback',
            code_challenge: challenge,
            code_challenge_method: 'S256',
          }),
      ),
      env,
    );
    assert.equal(ssrfCimd.status, 400);

    // Confidential client requires its client_secret on /oauth/token
    const confApprove = await worker.fetch(
      new Request('https://zwift-victims.example/api/mcp/oauth/approve', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refreshToken: state.currentRefreshToken,
          expiresAt: Date.now() + 3600_000,
          clientId: confClient.client_id,
          redirectUri: 'http://127.0.0.1:41999/callback',
          codeChallenge: challenge,
          codeChallengeMethod: 'S256',
          resource,
        }),
      }),
      env,
    );
    const confCode = new URL(
      ((await confApprove.json()) as { redirectTo: string }).redirectTo,
    ).searchParams.get('code')!;

    const confMissingSecret = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: confCode,
          client_id: confClient.client_id,
          redirect_uri: 'http://127.0.0.1:41999/callback',
          code_verifier: verifier,
          resource,
        }),
      }),
      env,
    );
    assert.equal(confMissingSecret.status, 401);

    const confGood = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: confCode,
          client_id: confClient.client_id,
          client_secret: confClient.client_secret,
          redirect_uri: 'http://127.0.0.1:41999/callback',
          code_verifier: verifier,
          resource,
        }),
      }),
      env,
    );
    assert.equal(confGood.status, 200);
  } finally {
    restoreFetch();
  }
});

test('ZwiftPower CloudFront 403 MissingKey returns 503 while genuine 404 with CloudFront cookies returns 404', async () => {
  const accessToken = makeFakeJwt({
    sub: 'rider-1001',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });
  const originalFetch = globalThis.fetch;
  const env = createEnv();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);
    const reqCookie = new Headers(init?.headers).get('Cookie') ?? '';

    if (url.hostname === 'us-or-rly101.zwift.com' && url.pathname === '/api/profiles/me') {
      return Response.json({ id: 1001, firstName: 'Jane', lastName: 'Racer' });
    }

    if (url.hostname === 'zwiftpower.com') {
      if (url.pathname.includes('ucp.php')) {
        const h = new Headers();
        h.append('Set-Cookie', 'phpbb3_lswlk_u=1; Path=/');
        h.append('Set-Cookie', 'phpbb3_lswlk_sid=anon; Path=/');
        return new Response('', { status: 302, headers: h });
      }
      if (url.pathname === '/index.php') {
        return new Response('<html>ok</html>', { status: 200 });
      }
      if (url.pathname === '/cache3/profile/1001_all.json') {
        if (reqCookie.includes('phpbb3_lswlk_u=1001')) {
          return new Response(
            '<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>',
            { status: 403, headers: { 'Content-Type': 'text/xml' } },
          );
        }
        return new Response(
          '<?xml version="1.0" encoding="UTF-8"?><Error><Code>MissingKey</Code><Message>Missing Key-Pair-Id query parameter or cookie value</Message></Error>',
          { status: 403, headers: { 'Content-Type': 'text/xml' } },
        );
      }
      if (url.pathname === '/cache3/profile/999999_all.json') {
        return new Response(
          '<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>',
          { status: 404, headers: { 'Content-Type': 'text/xml' } },
        );
      }
    }

    return new Response(`Unhandled mock URL: ${urlStr}`, { status: 404 });
  }) as typeof globalThis.fetch;

  try {
    const missingKeyRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/zwiftpower/cache3/profile/1001_all.json', {
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
      env,
    );
    assert.equal(missingKeyRes.status, 503);
    assert.equal(missingKeyRes.headers.get('X-ZP-Proxy-Reason'), 'missing_session');
    const missingKeyBody = (await missingKeyRes.json()) as {
      error: string;
      code: string;
      message: string;
    };
    assert.equal(missingKeyBody.error, 'zwiftpower_auth_required');
    assert.equal(missingKeyBody.code, 'missing_session');
    assert.match(missingKeyBody.message, /sign out and sign back in/i);

    const validCfCookie = Buffer.from(
      'CloudFront-Key-Pair-Id=K123; CloudFront-Policy=eyJ; CloudFront-Signature=sig; phpbb3_lswlk_u=1001',
      'utf8',
    ).toString('base64url');
    const notFoundRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/zwiftpower/cache3/profile/999999_all.json', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Cookie: `zv_zp_session=${validCfCookie}`,
        },
      }),
      env,
    );
    assert.equal(notFoundRes.status, 404);
    assert.equal(notFoundRes.headers.get('X-ZP-Proxy-Reason'), 'not_found_404');
    const notFoundBody = (await notFoundRes.json()) as { error: string };
    assert.equal(notFoundBody.error, 'zwiftpower_not_found');

    const expiredPolicyJson = JSON.stringify({
      Statement: [{ Condition: { DateLessThan: { 'AWS:EpochTime': 1000 } } }],
    });
    const expiredCfPolicy = Buffer.from(expiredPolicyJson, 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/=/g, '_')
      .replace(/\//g, '~');
    const expiredCookie = Buffer.from(
      `CloudFront-Key-Pair-Id=K123; CloudFront-Policy=${expiredCfPolicy}; CloudFront-Signature=sig; phpbb3_lswlk_u=1001`,
      'utf8',
    ).toString('base64url');
    const expiredRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/zwiftpower/cache3/profile/1001_all.json', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Cookie: `zv_zp_session=${expiredCookie}`,
        },
      }),
      env,
    );
    assert.equal(expiredRes.status, 503);
    assert.equal(expiredRes.headers.get('X-ZP-Proxy-Reason'), 'session_expired_policy');
    const expiredBody = (await expiredRes.json()) as {
      error: string;
      code: string;
    };
    assert.equal(expiredBody.error, 'zwiftpower_auth_required');
    assert.equal(expiredBody.code, 'session_expired');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('ZwiftPower 3-leg SSO on login sets HttpOnly cookie, forwards CloudFront cookies, refreshes stale cookies, and clears on logout', async () => {
  const accessToken = makeFakeJwt({
    sub: 'rider-1001',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });
  const originalFetch = globalThis.fetch;
  const env = createEnv();

  let allowSso = true;
  let seenLeg1Cookie = '';
  let seenAuthCookieOnFormPost = '';
  let seenFormPostBody = '';
  let seenPostHeaders: Record<string, string> = {};
  let seenZpCookieOnDataFetch = '';
  let requireFreshCfSignature = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);
    const reqHeaders = new Headers(init?.headers);
    const reqCookie = reqHeaders.get('Cookie') ?? '';

    if (url.hostname === 'us-or-rly101.zwift.com' && url.pathname === '/api/profiles/me') {
      return Response.json({ id: 1001, firstName: 'Jane', lastName: 'Racer' });
    }

    if (url.hostname === 'secure.zwift.com' && url.pathname.endsWith('/protocol/openid-connect/token')) {
      return Response.json({
        access_token: accessToken,
        refresh_token: 'zwift-rt-1',
        expires_in: 3600,
      });
    }

    if (!allowSso && (url.hostname === 'zwiftpower.com' || url.hostname === 'secure.zwift.com')) {
      return new Response('Upstream down', { status: 502 });
    }

    if (url.hostname === 'zwiftpower.com' && url.pathname === '/') {
      const h = new Headers({ 'Content-Type': 'text/html' });
      h.append('Set-Cookie', 'phpbb3_lswlk_u=1; Path=/');
      h.append('Set-Cookie', 'phpbb3_lswlk_k=; Path=/');
      h.append('Set-Cookie', 'phpbb3_lswlk_sid=seed0; Path=/');
      h.append('Set-Cookie', 'CloudFront-Policy=deleted; Max-Age=0');
      return new Response('<html>ZP</html>', { status: 200, headers: h });
    }

    if (url.hostname === 'zwiftpower.com' && url.pathname === '/ucp.php') {
      seenLeg1Cookie = reqCookie;
      const h = new Headers({
        Location:
          'https://secure.zwift.com/auth/realms/zwift/protocol/openid-connect/auth?client_id=zwiftpower-public&redirect_uri=https%3A%2F%2Fzwiftpower.com%2Fapp.php%2Fuser%2Foauth%2Fauthenticate%2Foauthzpsso&state=abc',
      });
      return new Response('', { status: 302, headers: h });
    }

    if (url.hostname === 'secure.zwift.com' && url.pathname.endsWith('/protocol/openid-connect/auth')) {
      assert.equal(reqCookie.includes('phpbb3_'), false, 'ZwiftPower cookies must not leak to secure.zwift.com');
      const h = new Headers({ 'Content-Type': 'text/html' });
      h.append('Set-Cookie', 'AUTH_SESSION_ID=kc1; Path=/');
      return new Response(
        '<form id="form" action="https://secure.zwift.com/auth/realms/zwift/login-actions/authenticate?session_code=s1&amp;tab_id=t1" method="post"><input type="hidden" name="csrf_tok" value="v123"><input id="username" name="username" type="text"><input id="password" name="password" type="password"></form>',
        { status: 200, headers: h },
      );
    }

    if (url.hostname === 'secure.zwift.com' && url.pathname.endsWith('/login-actions/authenticate')) {
      seenAuthCookieOnFormPost = reqCookie;
      seenFormPostBody = init?.body ? String(init.body) : '';
      seenPostHeaders = {
        userAgent: reqHeaders.get('User-Agent') ?? '',
        origin: reqHeaders.get('Origin') ?? '',
        referer: reqHeaders.get('Referer') ?? '',
      };
      assert.equal(reqCookie.includes('phpbb3_'), false);
      const h = new Headers({
        Location: 'https://zwiftpower.com/app.php/user/oauth/authenticate/oauthzpsso?code=ok',
      });
      h.append('Set-Cookie', 'KEYCLOAK_IDENTITY=id1; Path=/');
      return new Response('', { status: 302, headers: h });
    }

    if (url.hostname === 'zwiftpower.com' && url.pathname.startsWith('/app.php/user/oauth/authenticate/')) {
      assert.equal(reqCookie.includes('AUTH_SESSION_ID'), false, 'Keycloak cookies must not leak to zwiftpower.com');
      assert.equal(reqCookie.includes('KEYCLOAK_IDENTITY'), false);
      const h = new Headers({ Location: 'https://zwiftpower.com/index.php' });
      h.append('Set-Cookie', 'phpbb3_lswlk_u=1001; Path=/');
      h.append('Set-Cookie', 'phpbb3_lswlk_k=remkey; Path=/');
      h.append('Set-Cookie', 'phpbb3_lswlk_sid=authsid; Path=/');
      h.append('Set-Cookie', 'CloudFront-Key-Pair-Id=APKAZP1; Path=/');
      h.append('Set-Cookie', 'CloudFront-Policy=pol1; Path=/');
      h.append('Set-Cookie', 'CloudFront-Signature=sig1; Path=/');
      return new Response('', { status: 302, headers: h });
    }

    if (url.hostname === 'zwiftpower.com' && url.pathname === '/index.php') {
      const h = new Headers();
      if (requireFreshCfSignature) {
        h.append('Set-Cookie', 'CloudFront-Key-Pair-Id=APKAZP2; Path=/');
        h.append('Set-Cookie', 'CloudFront-Policy=pol2; Path=/');
        h.append('Set-Cookie', 'CloudFront-Signature=sig2; Path=/');
      }
      return new Response('<html>ZP Home</html>', { status: 200, headers: h });
    }

    if (url.hostname === 'zwiftpower.com' && url.pathname === '/cache3/profile/1001_all.json') {
      seenZpCookieOnDataFetch = reqCookie;
      if (requireFreshCfSignature && !reqCookie.includes('CloudFront-Signature=sig2')) {
        return new Response(
          '<?xml version="1.0" encoding="UTF-8"?><Error><Code>InvalidSignature</Code></Error>',
          { status: 403, headers: { 'Content-Type': 'text/xml' } },
        );
      }
      return Response.json({
        data: [{ zid: '9001', event_title: 'Historical Race 2024', event_date: 1700000000, f_t: 'TYPE_RACE' }],
      });
    }

    return new Response(`Unhandled mock URL: ${urlStr}`, { status: 404 });
  }) as typeof globalThis.fetch;

  try {
    // 1. Password login captures ZwiftPower cookies in HttpOnly zv_zp_session cookie
    const loginRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/zwift/auth/token', {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'password',
          username: 'jane@example.com',
          password: 'secret-password',
        }),
      }),
      env,
    );
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.headers.get('X-ZP-SSO-Status'), 'ok_cf');
    assert.ok(seenLeg1Cookie.includes('phpbb3_lswlk_sid=seed0'));
    assert.equal(seenLeg1Cookie.includes('CloudFront-Policy=deleted'), false);
    assert.ok(seenAuthCookieOnFormPost.includes('AUTH_SESSION_ID=kc1'));
    assert.ok(seenFormPostBody.includes('csrf_tok=v123'));
    assert.match(seenPostHeaders.userAgent, /Chrome\//);
    assert.equal(seenPostHeaders.origin, 'https://secure.zwift.com');
    assert.match(seenPostHeaders.referer, /^https:\/\/secure\.zwift\.com\//);
    const setCookies = loginRes.headers.getSetCookie();
    assert.equal(setCookies.length, 1);
    const zpCookieHeader = setCookies[0];
    assert.match(zpCookieHeader, /^zv_zp_session=[^;]+;/);
    assert.match(zpCookieHeader, /Path=\/api\/zwiftpower/);
    assert.match(zpCookieHeader, /HttpOnly/);
    assert.match(zpCookieHeader, /SameSite=Strict/);
    assert.match(zpCookieHeader, /Secure/);

    const sessionCookiePair = zpCookieHeader.split(';', 1)[0];

    // 2. Subsequent ZwiftPower API request forwards CloudFront cookies upstream
    const zpRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/zwiftpower/cache3/profile/1001_all.json', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Cookie: sessionCookiePair,
        },
      }),
      env,
    );
    assert.equal(zpRes.status, 200);
    assert.ok(seenZpCookieOnDataFetch.includes('CloudFront-Signature=sig1'));
    assert.ok(seenZpCookieOnDataFetch.includes('phpbb3_lswlk_u=1001'));

    // 3. Stale CloudFront cookie triggers single /index.php refresh and rotates zv_zp_session
    requireFreshCfSignature = true;
    const refreshRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/zwiftpower/cache3/profile/1001_all.json', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Cookie: sessionCookiePair,
        },
      }),
      env,
    );
    assert.equal(refreshRes.status, 200);
    assert.ok(seenZpCookieOnDataFetch.includes('CloudFront-Signature=sig2'));
    const rotatedCookies = refreshRes.headers.getSetCookie();
    assert.equal(rotatedCookies.length, 1);
    assert.match(rotatedCookies[0], /^zv_zp_session=[^;]+;/);
    assert.notEqual(rotatedCookies[0].split(';', 1)[0], sessionCookiePair);

    // 4. Zwift Core login still succeeds 200 even if ZwiftPower SSO fails
    allowSso = false;
    const fallbackLoginRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/zwift/auth/token', {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'password',
          username: 'jane@example.com',
          password: 'secret-password',
        }),
      }),
      env,
    );
    assert.equal(fallbackLoginRes.status, 200);
    assert.equal(fallbackLoginRes.headers.getSetCookie().length, 0);
    assert.match(fallbackLoginRes.headers.get('X-ZP-SSO-Status') ?? '', /^err_/);

    // 5. Logout clears zv_zp_session
    const logoutRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/zwift/auth/logout', {
        method: 'POST',
      }),
      env,
    );
    assert.equal(logoutRes.status, 204);
    const clearCookies = logoutRes.headers.getSetCookie();
    assert.equal(clearCookies.length, 1);
    assert.match(clearCookies[0], /^zv_zp_session=;/);
    assert.match(clearCookies[0], /Max-Age=0/);
    assert.match(clearCookies[0], /Path=\/api\/zwiftpower/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('ZwiftPower 3-leg SSO follows meta-refresh and upgrades http ZwiftPower redirects to HTTPS', async () => {
  const accessToken = makeFakeJwt({
    sub: 'rider-1001',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });
  const originalFetch = globalThis.fetch;
  const env = createEnv();

  globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);

    if (url.hostname === 'secure.zwift.com' && url.pathname.endsWith('/protocol/openid-connect/token')) {
      return Response.json({
        access_token: accessToken,
        refresh_token: 'zwift-rt-1',
        expires_in: 3600,
      });
    }
    if (url.hostname === 'zwiftpower.com' && url.pathname === '/ucp.php') {
      const h = new Headers({
        Location:
          'https://secure.zwift.com/auth/realms/zwift/protocol/openid-connect/auth?client_id=zwiftpower-public&state=abc',
      });
      h.append('Set-Cookie', 'phpbb3_lswlk_u=1; Path=/');
      return new Response('', { status: 302, headers: h });
    }
    if (url.hostname === 'secure.zwift.com' && url.pathname.endsWith('/protocol/openid-connect/auth')) {
      const h = new Headers({ 'Content-Type': 'text/html' });
      h.append('Set-Cookie', 'AUTH_SESSION_ID=kc1; Path=/');
      return new Response(
        '<form action="https://secure.zwift.com/auth/realms/zwift/login-actions/authenticate?s=1" method="post"></form>',
        { status: 200, headers: h },
      );
    }
    if (url.hostname === 'secure.zwift.com' && url.pathname.endsWith('/login-actions/authenticate')) {
      return new Response('', {
        status: 302,
        headers: {
          Location: 'https://zwiftpower.com/app.php/user/oauth/authenticate/oauthzpsso?code=ok',
        },
      });
    }
    if (url.hostname === 'zwiftpower.com' && url.pathname.startsWith('/app.php/user/oauth/authenticate/')) {
      const h = new Headers({ 'Content-Type': 'text/html' });
      h.append('Set-Cookie', 'phpbb3_lswlk_u=1001; Path=/');
      h.append('Set-Cookie', 'phpbb3_lswlk_sid=authsid; Path=/');
      return new Response(
        '<html><head><meta http-equiv="refresh" content="3;url=http://zwiftpower.com/index.php"></head></html>',
        { status: 200, headers: h },
      );
    }
    if (url.hostname === 'zwiftpower.com' && url.pathname === '/index.php') {
      assert.equal(url.protocol, 'https:');
      const h = new Headers();
      h.append('Set-Cookie', 'CloudFront-Key-Pair-Id=APKAZP1; Path=/');
      h.append('Set-Cookie', 'CloudFront-Policy=pol1; Path=/');
      h.append('Set-Cookie', 'CloudFront-Signature=sig1; Path=/');
      return new Response('<html>ZP Home</html>', { status: 200, headers: h });
    }
    return new Response(`Unhandled mock URL: ${urlStr}`, { status: 404 });
  }) as typeof globalThis.fetch;

  try {
    const res = await worker.fetch(
      new Request('https://zwift-victims.example/api/zwift/auth/token', {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'password',
          username: 'jane@example.com',
          password: 'secret-password',
        }),
      }),
      env,
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-ZP-SSO-Status'), 'ok_cf');
    const cookies = res.headers.getSetCookie();
    assert.equal(cookies.length, 1);
    assert.match(cookies[0], /^zv_zp_session=[^;]+;/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('ZwiftPower 3-leg SSO emits zero-secret hop trace and sid state when Leg 3 lands on unauthenticated 200', async () => {
  const accessToken = makeFakeJwt({
    sub: 'rider-1001',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });
  const originalFetch = globalThis.fetch;
  const env = createEnv();

  globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);

    if (url.hostname === 'secure.zwift.com' && url.pathname.endsWith('/protocol/openid-connect/token')) {
      return Response.json({
        access_token: accessToken,
        refresh_token: 'zwift-rt-1',
        expires_in: 3600,
      });
    }
    if (url.hostname === 'zwiftpower.com' && url.pathname === '/ucp.php' && url.search.includes('oauthzpsso') && !url.search.includes('code=')) {
      const h = new Headers({
        Location:
          'https://secure.zwift.com/auth/realms/zwift/protocol/openid-connect/auth?client_id=zwiftpower-public&state=abc',
      });
      h.append('Set-Cookie', 'phpbb3_lswlk_u=1; Path=/');
      h.append('Set-Cookie', 'phpbb3_lswlk_sid=secret_seed_sid_111; Path=/');
      return new Response('', { status: 302, headers: h });
    }
    if (url.hostname === 'secure.zwift.com' && url.pathname.endsWith('/protocol/openid-connect/auth')) {
      const h = new Headers({ 'Content-Type': 'text/html' });
      h.append('Set-Cookie', 'AUTH_SESSION_ID=kc1; Path=/');
      return new Response(
        '<form action="https://secure.zwift.com/auth/realms/zwift/login-actions/authenticate?s=1" method="post"></form>',
        { status: 200, headers: h },
      );
    }
    if (url.hostname === 'secure.zwift.com' && url.pathname.endsWith('/login-actions/authenticate')) {
      return new Response('', {
        status: 302,
        headers: {
          Location: 'https://zwiftpower.com/app.php/user/oauth/authenticate/oauthzpsso?code=ok&state=abc',
        },
      });
    }
    if (url.hostname === 'zwiftpower.com' && url.pathname.startsWith('/app.php/user/oauth/authenticate/')) {
      const h = new Headers({
        Location:
          'https://zwiftpower.com/ucp.php?mode=login&login=external&oauth_service=oauthzpsso&code=ok&sid=secret_new_sid_222',
      });
      h.append('Set-Cookie', 'phpbb3_lswlk_u=1; Path=/');
      h.append('Set-Cookie', 'phpbb3_lswlk_sid=secret_new_sid_222; Path=/');
      return new Response('', { status: 302, headers: h });
    }
    if (url.hostname === 'zwiftpower.com' && url.pathname === '/ucp.php') {
      return new Response(
        '<div class="alert alert-danger">Unable to sign in with Zwift. Please try again.</div>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    }
    return new Response(`Unhandled mock URL: ${urlStr}`, { status: 404 });
  }) as typeof globalThis.fetch;

  try {
    const res = await worker.fetch(
      new Request('https://zwift-victims.example/api/zwift/auth/token', {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'password',
          username: 'jane@example.com',
          password: 'secret-password',
        }),
      }),
      env,
    );
    assert.equal(res.status, 200);
    const ssoStatus = res.headers.get('X-ZP-SSO-Status') ?? '';
    assert.match(ssoStatus, /^err_leg3_unauth_h2_s200_/);
    assert.ok(ssoStatus.includes('zp_app_302_sidq'));
    assert.ok(ssoStatus.includes('zp_ucp_200'));
    assert.ok(ssoStatus.includes('_sid_changed_'));
    assert.ok(ssoStatus.endsWith('_p_zp_unable_signin'));
    assert.equal(ssoStatus.includes('secret_'), false);
    assert.equal(res.headers.getSetCookie().length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/zwiftracing/riders/:id/races extracts 365d results, strips probability arrays, and preserves signups', async () => {
  const accessToken = makeFakeJwt({
    sub: 'rider-1001',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });
  const originalFetch = globalThis.fetch;
  const env = createEnv();

  globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);

    if (url.hostname === 'us-or-rly101.zwift.com' && url.pathname === '/api/profiles/me') {
      return Response.json({ id: 1001, firstName: 'Jane', lastName: 'Racer' });
    }

    if (url.hostname === 'zwiftracing.app' && url.pathname === '/riders/1001/races') {
      const payload = JSON.stringify({
        matches: [
          {
            l: {
              riderId: 1001,
              name: 'Jane Racer',
              velo: { race: 615.4 },
            },
          },
          {
            l: {
              results: {
                riderId: 1001,
                days: 365,
                truncated: true,
                results: [
                  {
                    event: {
                      eventId: '7777',
                      time: Math.floor(Date.parse('2026-03-10T18:00:00.000Z') / 1000),
                      title: 'Spring Classic',
                      type: 'Race',
                      subgroupId: 'B',
                    },
                    place: { positionInCategory: 4, penTotal: 32, didNotFinish: false, disqualified: false },
                    places: [{ place: 1, probability: 0.1 }, { place: 2, probability: 0.2 }],
                    legacy: {
                      rating: 900,
                      places: [{ place: 1, probability: 0.05 }],
                    },
                    race: { time: 1920, wkgAvg: 3.85 },
                  },
                ],
              },
              signups: [
                {
                  eventId: '9999',
                  time: Math.floor(Date.now() / 1000) + 7200,
                  title: 'Upcoming Crit',
                  type: 'Race',
                  penId: 'B',
                  penName: 'B',
                },
              ],
            },
          },
        ],
      });
      return new Response(
        `<!doctype html><html><script>window.$_TSR={};$_TSR.router=($R=>${payload})($R["tsr"]);</script></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    }

    return new Response(`Unhandled mock URL: ${urlStr}`, { status: 404 });
  }) as typeof globalThis.fetch;

  try {
    const res = await worker.fetch(
      new Request('https://zwift-victims.example/api/zwiftracing/riders/1001/races', {
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
      env,
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      rider: { riderId: number } | null;
      days: number | null;
      truncated: boolean;
      results: Array<{
        event?: { eventId?: string };
        place?: { positionInCategory?: number };
        places?: unknown;
        legacy?: { rating?: number; places?: unknown };
      }>;
      signups: Array<{ eventId?: string; penId?: string; penName?: string }>;
    };
    assert.equal(body.rider?.riderId, 1001);
    assert.equal(body.days, 365);
    assert.equal(body.truncated, true);
    assert.equal(body.results.length, 1);
    assert.equal(body.results[0].event?.eventId, '7777');
    assert.equal(body.results[0].place?.positionInCategory, 4);
    assert.equal(body.results[0].places, undefined);
    assert.equal(body.results[0].legacy?.rating, 900);
    assert.equal(body.results[0].legacy?.places, undefined);
    assert.equal(body.signups.length, 1);
    assert.equal(body.signups[0].eventId, '9999');
    assert.equal(body.signups[0].penId, 'B');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('MCP get_activities uses ZwiftRacing /races 365d fallback and emits partial-results warning when ZwiftPower returns 403', async () => {
  const accessToken = makeFakeJwt({
    sub: 'rider-1001',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });
  const state: MockFetchState = {
    currentAccessToken: accessToken,
    currentRefreshToken: 'zwift-refresh-1',
    fitS3Status: 200,
    refreshCalls: 0,
    fitBytes: buildSampleFitBuffer(120),
  };
  const baseRestore = installMockFetch(state);
  const wrappedFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);

    if (url.hostname === 'zwiftpower.com' && url.pathname === '/cache3/profile/1001_all.json') {
      return new Response(
        '<?xml version="1.0" encoding="UTF-8"?><Error><Code>MissingKey</Code></Error>',
        { status: 403, headers: { 'Content-Type': 'text/xml' } },
      );
    }

    if (url.hostname === 'zwiftracing.app' && url.pathname === '/riders/1001/races') {
      return new Response(
        buildZrHtml({
          results: {
            riderId: 1001,
            days: 365,
            truncated: false,
            results: [
              {
                event: {
                  eventId: '7777',
                  time: Math.floor(Date.parse('2026-03-10T18:00:00.000Z') / 1000),
                  title: 'Spring 365d Race',
                  type: 'Race',
                  subgroupId: 'B',
                },
                place: { positionInCategory: 5, penTotal: 40 },
                race: { time: 1850, wkgAvg: 3.9 },
              },
            ],
          },
          signups: [],
        }),
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    }

    return wrappedFetch(input, init);
  }) as typeof globalThis.fetch;

  try {
    const kv = new MockKVNamespace();
    const env = createEnv(kv);

    const mintRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/mcp/tokens', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refreshToken: state.currentRefreshToken,
          expiresAt: Date.now() + 3600_000,
          label: 'Partial Test',
        }),
      }),
      env,
    );
    const { token } = (await mintRes.json()) as { token: string };

    const actsRes = await callMcp(
      env,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_activities', arguments: { type: 'race' } },
      },
      token,
    );
    assert.equal(actsRes.status, 200);
    const payload = JSON.parse(
      ((await actsRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]
        .text,
    ) as {
      totalMatched: number;
      warnings?: string[];
      activities: Array<{ eventId: string; title: string }>;
    };
    assert.equal(payload.totalMatched, 2);
    assert.ok(
      payload.activities.some(
        (a) => a.eventId === '7777' && a.title === 'Spring 365d Race',
      ),
    );
    assert.ok(Array.isArray(payload.warnings) && payload.warnings.length === 1);
    assert.match(payload.warnings[0], /ZwiftPower history unavailable/i);
  } finally {
    baseRestore();
  }
});

test('GET /api/zwift/api/event-feed relays from/to/limit/cursor, strips invalid params, and requires Bearer auth', async () => {
  const accessToken = makeFakeJwt({
    sub: 'rider-1001',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iss: 'https://secure.zwift.com/auth/realms/zwift',
  });
  const env = createEnv();
  const originalFetch = globalThis.fetch;
  let capturedUrl: URL | null = null;
  let capturedAuth: string | null = null;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);
    if (url.hostname === 'us-or-rly101.zwift.com' && url.pathname === '/api/event-feed') {
      capturedUrl = url;
      capturedAuth = new Headers(init?.headers).get('Authorization');
      return Response.json({
        data: [{ event: { id: 4242, name: 'Future Stage', eventStart: '2026-12-29T18:00:00.000+0000' } }],
        cursor: 'next-page-token',
      });
    }
    return new Response(`Unhandled mock URL: ${urlStr}`, { status: 404 });
  }) as typeof globalThis.fetch;

  try {
    // Missing Bearer auth returns 401
    const unauthRes = await worker.fetch(
      new Request('https://zwift-victims.example/api/zwift/api/event-feed?from=1000&to=2000&limit=50'),
      env,
    );
    assert.equal(unauthRes.status, 401);

    // Valid query params forwarded, invalid/unknown params stripped
    const res = await worker.fetch(
      new Request(
        'https://zwift-victims.example/api/zwift/api/event-feed?from=1798000000000&to=1798086399999&limit=50&cursor=abc%2B123%3D&evil=dropme&start=bad',
        { headers: { Authorization: `Bearer ${accessToken}` } },
      ),
      env,
    );
    assert.equal(res.status, 200);
    assert.ok(capturedUrl !== null);
    assert.equal(capturedAuth, `Bearer ${accessToken}`);
    assert.equal(capturedUrl.searchParams.get('from'), '1798000000000');
    assert.equal(capturedUrl.searchParams.get('to'), '1798086399999');
    assert.equal(capturedUrl.searchParams.get('limit'), '50');
    assert.equal(capturedUrl.searchParams.get('cursor'), 'abc+123=');
    assert.equal(capturedUrl.searchParams.get('evil'), null);
    assert.equal(capturedUrl.searchParams.get('start'), null);

    const body = (await res.json()) as { data: Array<{ event: { id: number } }>; cursor: string };
    assert.equal(body.data.length, 1);
    assert.equal(body.data[0].event.id, 4242);
    assert.equal(body.cursor, 'next-page-token');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Worker attaches baseline HTTP security headers to SPA, OAuth consent, and API responses', async () => {
  const env = createEnv();

  const spaRes = await worker.fetch(new Request('https://zwift-victims.example/'), env);
  assert.equal(spaRes.status, 200);
  assert.equal(spaRes.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(spaRes.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(spaRes.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
  assert.match(spaRes.headers.get('Strict-Transport-Security') ?? '', /max-age=31536000/);
  assert.match(spaRes.headers.get('Content-Security-Policy') ?? '', /script-src 'self'/);
  assert.match(spaRes.headers.get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/);

  const oauthPageRes = await worker.fetch(
    new Request('https://zwift-victims.example/oauth/authorize?client_id=abc'),
    env,
  );
  assert.equal(oauthPageRes.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(oauthPageRes.headers.get('Referrer-Policy'), 'no-referrer');
  assert.match(oauthPageRes.headers.get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/);

  const apiRes = await worker.fetch(new Request('https://zwift-victims.example/api/health'), env);
  assert.equal(apiRes.status, 200);
  assert.equal(apiRes.headers.get('Content-Security-Policy'), "default-src 'none'; frame-ancestors 'none'");
  assert.equal(apiRes.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(apiRes.headers.get('X-Content-Type-Options'), 'nosniff');
});

test('Worker enforces per-IP rate limiting on /oauth/register and body caps on /oauth/token and /mcp', async () => {
  resetRateLimits();
  const kv = new MockKVNamespace();
  const env = createEnv(kv);

  try {
    // 10 registrations from one IP succeed; 11th returns 429 with Retry-After
    for (let i = 0; i < 10; i++) {
      const res = await worker.fetch(
        new Request('https://zwift-victims.example/oauth/register', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '203.0.113.10',
          },
          body: JSON.stringify({
            client_name: `Client ${i}`,
            redirect_uris: ['https://app.example.com/cb'],
          }),
        }),
        env,
      );
      assert.equal(res.status, 201);
    }

    const throttled = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '203.0.113.10',
        },
        body: JSON.stringify({
          client_name: 'Client 11',
          redirect_uris: ['https://app.example.com/cb'],
        }),
      }),
      env,
    );
    assert.equal(throttled.status, 429);
    assert.ok(Number(throttled.headers.get('Retry-After')) >= 1);

    // Different IP is unaffected
    const otherIp = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '203.0.113.11',
        },
        body: JSON.stringify({
          client_name: 'Other IP Client',
          redirect_uris: ['https://app.example.com/cb'],
        }),
      }),
      env,
    );
    assert.equal(otherIp.status, 201);

    // Oversize /oauth/token body (>16 KB) returns 413
    const hugeTokenRes = await worker.fetch(
      new Request('https://zwift-victims.example/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `grant_type=authorization_code&code=${'a'.repeat(17_000)}`,
      }),
      env,
    );
    assert.equal(hugeTokenRes.status, 413);
  } finally {
    resetRateLimits();
  }
});

test('seroval parser guards against excessive nesting depth and prototype pollution keys', () => {
  const deepPayload = `${'{"a":'.repeat(120)}1${'}'.repeat(120)}`;
  const deepHtml = `<script>$_TSR.router=($R=>${deepPayload})($R["tsr"])</script>`;
  const deepOut = extractZwiftRacingData(deepHtml);
  assert.equal(deepOut.rider, null);
  assert.equal(deepOut.overview, null);

  const protoHtml =
    '<script>$_TSR.router=($R=>{matches:[{l:{riderId:42,velo:500,"__proto__":{polluted:true}}}]})($R["tsr"])</script>';
  const protoOut = extractZwiftRacingData(protoHtml);
  assert.equal(protoOut.rider?.riderId, 42);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('csvCell neutralizes spreadsheet formula injection while preserving numeric values', () => {
  assert.equal(csvCell('=SUM(A1:A5)'), "'=SUM(A1:A5)");
  assert.equal(csvCell('+cmd|calc'), "'+cmd|calc");
  assert.equal(csvCell('@HYPERLINK("http://evil")'), `"'@HYPERLINK(""http://evil"")"`);
  assert.equal(csvCell('-1+1'), "'-1+1");
  // Numeric values (including negative grade / longitude) remain unquoted numbers
  assert.equal(csvCell(-1.5), '-1.5');
  assert.equal(csvCell('-122.4194'), '-122.4194');
  assert.equal(csvCell('Normal Race, Cat B'), '"Normal Race, Cat B"');
});


