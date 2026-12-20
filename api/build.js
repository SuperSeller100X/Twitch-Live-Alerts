// Cloud APK build API for the tla-apk-builder Vercel project.
// Docs: https://twitch-live-alerts-apk.vercel.app/ and APK-BUILDER.md
//
//   POST /api/build                 start a build
//   GET  /api/build?id=dpl_xxx      poll a build (optional &name=my.apk)
//
// Operator setup (one time): set VERCEL_TOKEN on this Vercel project
// (Vercel → Account Settings → Tokens). Optionally set APK_BUILDER_KEY to
// require an `x-builder-key` header on every request.

const VERCEL_API = 'https://api.vercel.com';

const BUILDER = {
  projectId: process.env.BUILDER_PROJECT_ID || 'prj_ansu0jgj59lHYaOfJ9YYO4O931KS',
  teamId: process.env.BUILDER_TEAM_ID || 'team_Uscru0bVm8osBHrwRewyXRSt',
  repoId: process.env.BUILDER_REPO_ID || '1503784964',
  ref: process.env.BUILDER_REF || 'arena/bb159b4d-twitch-live-alerts',
};

const ALLOWED_SOURCE_HOSTS = new Set([
  'github.com',
  'codeload.github.com',
  'raw.githubusercontent.com',
  'gitlab.com',
  'bitbucket.org',
]);

const RE = {
  id: /^dpl_[A-Za-z0-9]+$/,
  androidDir: /^[A-Za-z0-9_][A-Za-z0-9_.\-/]*$/,
  outputName: /^[A-Za-z0-9][A-Za-z0-9_.-]*\.apk$/,
  gradleTask: /^[A-Za-z0-9]+$/,
  appName: /^[A-Za-z0-9 _.-]{1,80}$/,
};

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-builder-key');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
}

function json(res, status, body) {
  res.status(status).json(body);
}

function usage() {
  return {
    service: 'Twitch Live Alerts cloud APK builder',
    docs: 'https://twitch-live-alerts-apk.vercel.app/',
    endpoints: {
      'POST /api/build': {
        content_type: 'application/json',
        body: {
          source_url: 'required — https zip of the project (github.com, gitlab.com, bitbucket.org)',
          android_dir: 'optional — Android project dir inside the zip (default: android-app)',
          output_name: 'optional — published APK name, must end in .apk (default: app-debug.apk)',
          gradle_task: 'optional — Gradle task (default: assembleDebug)',
          app_name: 'optional — display name on the download page',
          google_services_json: 'optional — Firebase config object (or base64 string)',
        },
        response: '{ ok, build_id, state, poll_url, site_url, apk_url }',
      },
      'GET /api/build?id=dpl_xxx&name=my.apk': {
        response: '{ ok, id, state, url, apk_url } — state: QUEUED|INITIALIZING|BUILDING|READY|ERROR|CANCELED',
      },
    },
  };
}

function normalizeGoogleServices(value) {
  if (value == null) return null;
  let obj = null;
  if (typeof value === 'object') obj = value;
  else if (typeof value === 'string') {
    try {
      obj = JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
    } catch {
      return { error: 'google_services_json string is not valid base64 JSON' };
    }
  } else {
    return { error: 'google_services_json must be an object or base64 string' };
  }
  if (!obj || typeof obj !== 'object' || !obj.project_info || !obj.client) {
    return { error: 'google_services_json is not a firebase google-services.json (missing project_info/client)' };
  }
  const raw = JSON.stringify(obj);
  if (raw.length > 20000) return { error: 'google_services_json too large' };
  return { b64: Buffer.from(raw, 'utf8').toString('base64') };
}

async function createBuild(params, token) {
  const paramsB64 = Buffer.from(JSON.stringify(params), 'utf8').toString('base64');
  const body = {
    name: 'tla-apk-builder',
    project: BUILDER.projectId,
    target: 'production',
    gitSource: { type: 'github', repoId: BUILDER.repoId, ref: BUILDER.ref },
    projectSettings: {
      framework: 'vite',
      buildCommand: `APK_PARAMS_B64=${paramsB64} bash build.sh`,
      installCommand: 'echo no-install',
      outputDirectory: 'public',
      devCommand: null,
      rootDirectory: null,
    },
  };
  const url = `${VERCEL_API}/v13/deployments?teamId=${BUILDER.teamId}&forceNew=1&skipAutoDetectionConfirmation=1`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    return { status: r.status, body: { ok: false, error: 'vercel_api_error', detail: (d.error && d.error.message) || `HTTP ${r.status}` } };
  }
  const host = d.url ? `https://${d.url}` : null;
  return {
    status: 201,
    body: {
      ok: true,
      build_id: d.id,
      state: d.readyState || 'INITIALIZING',
      poll_url: `/api/build?id=${d.id}&name=${encodeURIComponent(params.output_name)}`,
      site_url: host ? `${host}/` : null,
      apk_url: host ? `${host}/${params.output_name}` : null,
    },
  };
}

async function getStatus(id, name, token) {
  const r = await fetch(`${VERCEL_API}/v13/deployments/${encodeURIComponent(id)}?teamId=${BUILDER.teamId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    return { status: r.status, body: { ok: false, error: 'vercel_api_error', detail: (d.error && d.error.message) || `HTTP ${r.status}` } };
  }
  const state = d.readyState || 'QUEUED';
  const host = d.url ? `https://${d.url}` : null;
  return {
    status: 200,
    body: {
      ok: true,
      id: d.id || id,
      state,
      url: host,
      apk_url: state === 'READY' && host ? `${host}/${name}` : null,
    },
  };
}

module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  const requiredKey = process.env.APK_BUILDER_KEY;
  if (requiredKey && req.headers['x-builder-key'] !== requiredKey) {
    return json(res, 401, { ok: false, error: 'invalid_or_missing_x-builder-key' });
  }

  const token = process.env.VERCEL_TOKEN;

  if (req.method === 'GET') {
    const id = String(req.query.id || '');
    if (!id) return json(res, 200, { ok: true, service: 'tla-apk-builder', builder_configured: Boolean(token), usage: usage() });
    if (!RE.id.test(id)) return json(res, 400, { ok: false, error: 'invalid_id' });
    if (!token) return json(res, 503, { ok: false, error: 'builder_not_configured', hint: 'The operator must set VERCEL_TOKEN on the tla-apk-builder Vercel project.' });
    const name = String(req.query.name || 'app-debug.apk');
    if (!RE.outputName.test(name)) return json(res, 400, { ok: false, error: 'invalid_name' });
    try {
      const out = await getStatus(id, name, token);
      return json(res, out.status, out.body);
    } catch {
      return json(res, 502, { ok: false, error: 'vercel_api_unreachable' });
    }
  }

  if (req.method === 'POST') {
    const size = Number(req.headers['content-length'] || 0);
    if (size > 100_000) return json(res, 413, { ok: false, error: 'body_too_large' });

    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { body = null; }
    }
    if (!body || typeof body !== 'object') return json(res, 400, { ok: false, error: 'invalid_json_body', usage: usage() });

    const sourceUrl = String(body.source_url || '');
    let host = '';
    try { host = new URL(sourceUrl).hostname; } catch { /* fallthrough */ }
    if (!sourceUrl.startsWith('https://') || !ALLOWED_SOURCE_HOSTS.has(host)) {
      return json(res, 400, { ok: false, error: 'invalid_source_url', detail: 'must be https on github.com, gitlab.com or bitbucket.org' });
    }

    const androidDir = String(body.android_dir ?? 'android-app');
    const outputName = String(body.output_name ?? 'app-debug.apk');
    const gradleTask = String(body.gradle_task ?? 'assembleDebug');
    const appName = String(body.app_name ?? 'Android APK');
    if (!RE.androidDir.test(androidDir) || androidDir.includes('..')) return json(res, 400, { ok: false, error: 'invalid_android_dir' });
    if (!RE.outputName.test(outputName)) return json(res, 400, { ok: false, error: 'invalid_output_name' });
    if (!RE.gradleTask.test(gradleTask)) return json(res, 400, { ok: false, error: 'invalid_gradle_task' });
    if (!RE.appName.test(appName)) return json(res, 400, { ok: false, error: 'invalid_app_name' });

    let googleB64 = null;
    if (body.google_services_json != null) {
      const gs = normalizeGoogleServices(body.google_services_json);
      if (gs.error) return json(res, 400, { ok: false, error: 'invalid_google_services_json', detail: gs.error });
      googleB64 = gs.b64;
    }

    if (!token) return json(res, 503, { ok: false, error: 'builder_not_configured', hint: 'The operator must set VERCEL_TOKEN on the tla-apk-builder Vercel project.' });

    const params = {
      source_url: sourceUrl,
      android_dir: androidDir,
      output_name: outputName,
      gradle_task: gradleTask,
      app_name: appName,
    };
    if (googleB64) params.google_services_json_b64 = googleB64;

    try {
      const out = await createBuild(params, token);
      return json(res, out.status, out.body);
    } catch {
      return json(res, 502, { ok: false, error: 'vercel_api_unreachable' });
    }
  }

  return json(res, 405, { ok: false, error: 'method_not_allowed' });
};
