import { handleWatch } from './index.ts';
import assert from 'node:assert/strict';

Deno.test('Strava OAuth, account isolation, refresh, activity filtering and disconnect', async () => {
  const original = globalThis.fetch;
  const config: Record<string,string> = { SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'fake', STRAVA_CLIENT_ID: '123', STRAVA_CLIENT_SECRET: 'test', STRAVA_TOKEN_KEY:btoa('t'.repeat(32)) };
  const old = Object.keys(config).map(k => [k,Deno.env.get(k)] as const);
  let row: Record<string,unknown> | null = null;
  let exchanges = 0;
  let revokeCalls = 0;
  try {
    for (const [k,v] of Object.entries(config)) Deno.env.set(k,v);
    globalThis.fetch = async (input, options) => {
      const request = new Request(input, options);
      const path = new URL(request.url).pathname;
      if (path === '/auth/v1/user') return Response.json({id:'user'});
      if (path === '/rest/v1/watch_strava_tokens') {
        if (request.method === 'GET') return Response.json(row ? [row] : []);
        if (request.method === 'DELETE') row = null;
        else {
          const patch = await request.json();
          if (request.method === 'PATCH' && (new URL(request.url).searchParams.get('revision') !== 'eq.'+row?.revision ||
            Number(row?.lease_until) > Date.now()/1000 && patch.lease_until > 0)) return Response.json([]);
          row = {...row,...patch};
          assert.ok(!JSON.stringify(row).includes('private'));
          assert.ok(!request.url.includes('refresh_token'));
          if (patch.lease_until > 0) return Response.json([row]);
        }
        return Response.json(row);
      }
      if (path === '/oauth/revoke') throw new Error('Strava has no /oauth/revoke endpoint');
      if (path === '/oauth/deauthorize') {
        revokeCalls++;
        assert.equal(request.method,'POST');
        assert.ok(request.headers.get('authorization')?.startsWith('Bearer private'));
        if (revokeCalls === 1) return new Response(null,{status:503});
        return new Response(null,{status:200});
      }
      if (path === '/oauth/token') {
        const grant = await request.json();
        assert.equal(grant.grant_type, exchanges ? 'refresh_token' : 'authorization_code');
        exchanges++;
        return Response.json({ access_token:'private'+exchanges, refresh_token:'refresh', expires_at:1 });
      }
      assert.equal(path,'/api/v3/athlete/activities');
      assert.equal(request.headers.get('Authorization'),'Bearer private2');
      return Response.json([{id:42, start_latlng:[1,2]}]);
    };
    const call = async (action:string,userId='user') => (await handleWatch(new Request('https://example.test/', {
      method:'POST', headers:{ Authorization:'Bearer fake' }, body:JSON.stringify({action,userId,page:1,code:'code'}),
    }))).json();
    assert.ok((await call('connect','other')).error);
    assert.deepEqual(await call('connect'),{connected:true});
    assert.deepEqual(await call('status'),{connected:true,clientId:'123'});
    const results = await Promise.all([call('sync'),call('sync')]);
    assert.deepEqual(results.find(r=>r.activities),{activities:[{id:42}]});
    assert.ok(results.some(r=>r.error));
    assert.equal(exchanges,2);
    assert.ok((await call('disconnect')).error);
    assert.equal((row as Record<string,unknown>|null)?.lease_until,0);
    assert.deepEqual(await call('disconnect'),{connected:false,revoked:true});
    assert.equal(revokeCalls,2);
    assert.equal(row,null);
  } finally {
    globalThis.fetch = original;
    for (const [k,v] of old) if (v === undefined) Deno.env.delete(k); else Deno.env.set(k,v);
  }
});
