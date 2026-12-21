/* Phase 7. No bot imports, no Telegram endpoint, no repository writes. */
const NEWS_SCHEDULER_VERSION = 'phase7.1-5';
const NEWS_REPO = '/repos/Pince2Homard/news-telegram';
const NEWS_SAVE_STEP = "Sauvegarder l'état de la file d'attente";

function schedulerTick(e) {
  if (e && e.triggerUid) {
    const uid = String(e.triggerUid);
    console.log(JSON.stringify({event: 'timer_source',
      triggerUid: /^\d{1,40}$/.test(uid) ? uid : 'unrecognized'}));
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(250)) return;
  try {
    const properties = PropertiesService.getScriptProperties();
    const io = {
      now: () => Date.now(),
      uuid: () => Utilities.getUuid(),
      get: key => properties.getProperty(key),
      set: (key, value) => properties.setProperty(key, value),
      fetch: (url, options) => {
        const r = UrlFetchApp.fetch(url, options);
        return {status: r.getResponseCode(), headers: r.getAllHeaders(), body: r.getContentText()};
      },
      mail: (to, subject, body) => {
        if (MailApp.getRemainingDailyQuota() < 1) throw new Error('mail_quota');
        MailApp.sendEmail({to: to, subject: subject, body: body});
      },
      log: value => console.log(JSON.stringify(value))
    };
    if (!properties.getProperty('BACKUP_715_JOURNAL')) {
      const journal = properties.getProperty('JOURNAL');
      if (!journal) throw new Error('missing_journal');
      const config = {};
      ['MODE','ENABLED','PRODUCTION_APPROVED','VALIDATION_ONLY','ALERTS_ENABLED','ALERT_EMAIL']
        .forEach(k=>config[k]=properties.getProperty(k));
      properties.setProperties({BACKUP_715_JOURNAL:journal,BACKUP_715_CONFIG:JSON.stringify(config)});
      if (properties.getProperty('BACKUP_715_JOURNAL')!==journal) throw new Error('backup_failed');
    }
    return newsSchedulerTick(io);
  } finally { lock.releaseLock(); }
}

// Installs OBSERVE only: cannot arm production or send mail by accident.
function installObservation() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error('scheduler_busy');
  try {
    const p = PropertiesService.getScriptProperties();
    p.setProperties({ENABLED: 'true', MODE: 'OBSERVE', ALERTS_ENABLED: 'false', VALIDATION_ONLY: 'true'});
    const existing = ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'schedulerTick');
    if (!existing.length) ScriptApp.newTrigger('schedulerTick').timeBased().everyMinutes(5).create();
    existing.slice(1).forEach(t => ScriptApp.deleteTrigger(t));
  } finally { lock.releaseLock(); }
}

// Stop future dispatches first. Do not clear the uncertain-dispatch journal.
function stopScheduler() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error('scheduler_busy');
  try {
    PropertiesService.getScriptProperties().setProperty('ENABLED', 'false');
    ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'schedulerTick')
      .forEach(t => ScriptApp.deleteTrigger(t));
  } finally { lock.releaseLock(); }
}

// Safe diagnostic: never returns ScriptProperties or GH_TOKEN.
function validationStatus() {
  const p = PropertiesService.getScriptProperties();
  const s = JSON.parse(p.getProperty('JOURNAL') || '{}');
  const result = {version: NEWS_SCHEDULER_VERSION, mode: p.getProperty('MODE') || 'OBSERVE',
    enabled: p.getProperty('ENABLED') === 'true', validationOnly: p.getProperty('VALIDATION_ONLY') !== 'false',
    tokenConfigured: !!p.getProperty('GH_TOKEN'),
    triggerCount: ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'schedulerTick').length};
  ['ticks', 'calls', 'maxTickMs', 'totalTickMs', 'gapSamples', 'minGapMs', 'maxGapMs',
    'gapTotalMs', 'githubRemaining', 'githubResetAt', 'probeVerifiedAt', 'probeVersion',
    'lastTickAt', 'lastDispatchAt', 'lastCompletionAt', 'outcome', 'reason', 'failureSince', 'outcomes']
    .forEach(key => { if (s[key] !== undefined) result[key] = s[key]; });
  console.log(JSON.stringify(result));
  return result;
}

function newsSchedulerTick(io) {
  const started = io.now();
  const minute = 60000;
  let state;
  try { state = JSON.parse(io.get('JOURNAL') || '{}'); }
  catch (_) { throw new Error('invalid_journal_do_not_reset'); }
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('invalid_journal_do_not_reset');
  let calls = 0, retry = null;
  if (state.lastMode==='ACTIVE' && state.activeVersion==='phase7.1-4' && !state.migrated715) {
    state.migrated715=started;
    if (state.alerted) state.incidents={queue:{cause:'high',sent:started-120*minute,since:state.failureSince}};
  }
  const mode = io.get('MODE') || 'OBSERVE';
  const workflow = mode === 'PROBE' ? 'scheduler-validation.yml' : 'poster.yml';
  const persist = () => io.set('JOURNAL', JSON.stringify(state));
  function fault(code, since) {
    state.failureSince = state.failureSince || since || started;
    state.reason = code;
    if (/^(run_|remote_processing|processing_or_persistence)/.test(code)) state.executionError = code;
  }
  function healthy() {
    state.failureSince = null;
    state.reason = null;
  }
  function api(method, path, body, raw) {
    if (++calls > 12 || io.now() - started > 20000) throw new Error('tick_budget');
    if (!path.startsWith(NEWS_REPO + '/')) throw new Error('api_path');
    const options = {method: method.toLowerCase(), muteHttpExceptions: true,
      followRedirects: false, validateHttpsCertificates: true, timeoutSeconds: 5,
      headers: {Authorization: 'Bearer ' + io.get('GH_TOKEN'), Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2026-03-10'}};
    if (body) { options.contentType = 'application/json'; options.payload = JSON.stringify(body); }
    let response;
    try { response = io.fetch('https://api.github.com' + path, options); }
    catch (_) { throw new Error('network_uncertain'); }
    const h = {};
    Object.keys(response.headers || {}).forEach(k => { h[k.toLowerCase()] = String(response.headers[k]); });
    if (h['x-ratelimit-remaining'] !== undefined && Number.isFinite(Number(h['x-ratelimit-remaining']))) {
      state.githubRemaining = Number(h['x-ratelimit-remaining']);
    }
    if (h['x-ratelimit-reset'] !== undefined && Number.isFinite(Number(h['x-ratelimit-reset']))) {
      state.githubResetAt = Number(h['x-ratelimit-reset']) * 1000;
    }
    if (response.status === 403 || response.status === 429) {
      const retry = Number(h['retry-after']);
      const reset = Number(h['x-ratelimit-reset']) * 1000;
      const backoff = Math.min(60 * minute, 5 * minute * Math.pow(2, state.rateFailures || 0));
      state.rateFailures = Math.min(4, (state.rateFailures || 0) + 1);
      state.notBefore = Math.max(started + backoff, Number.isFinite(retry) ? started + retry * 1000 : 0,
        h['x-ratelimit-remaining'] === '0' && Number.isFinite(reset) ? reset : 0);
      throw new Error('github_rate_or_permission');
    }
    if (response.status < 200 || response.status >= 300) throw new Error('github_http_' + response.status);
    if (response.status === 204) return {};
    if (raw) {
      if (typeof response.body !== 'string' || response.body.length > 10000000) throw new Error('content_too_large');
      return response.body;
    }
    try { return JSON.parse(response.body); } catch (_) { throw new Error('invalid_response'); }
  }
  function readContent(path) {
    // Raw media on the official API also handles state files larger than 1 MB.
    return api('GET', NEWS_REPO + '/contents/' + path + '?ref=main', null, true);
  }
  function assess(run, correlated) {
    if (!run || run.status !== 'completed') return false;
    if (run.conclusion !== 'success') { fault('run_' + String(run.conclusion)); return false; }
    const jobs = api('GET', NEWS_REPO + '/actions/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs?per_page=100');
    if (!Array.isArray(jobs.jobs) || jobs.total_count > 100) throw new Error('invalid_jobs');
    if (mode === 'PROBE') {
      const ok = jobs.jobs.some(j => j.conclusion === 'success' && (j.steps || []).some(
        s => s.name === 'Valider le planificateur sans publication' && s.conclusion === 'success'));
      if (!ok) { fault('probe_failed'); return false; }
      if (correlated) {
        state.probeVerifiedAt = started;
        state.probeVersion = NEWS_SCHEDULER_VERSION;
      }
      return true;
    }
    const job = jobs.jobs.find(j => j.name === 'poster' && j.conclusion === 'success');
    const publish = job && (job.steps || []).find(s => s.name === 'Publier les articles' && s.conclusion === 'success');
    const save = job && (job.steps || []).find(s => s.name === NEWS_SAVE_STEP && s.conclusion === 'success');
    if (!publish || !save) { fault('processing_or_persistence_missing'); return false; }
    const remote = JSON.parse(readContent('state.json'));
    const low = Date.parse(publish.started_at) - 2000;
    const high = Date.parse(publish.completed_at) + 2000;
    const metric = (remote.metrics_history || []).find(m => Number.isFinite(m.run_started_epoch) &&
      m.run_started_epoch * 1000 >= low && m.run_started_epoch * 1000 <= high);
    if (!metric || !Number.isFinite(metric.pending_total_final) || !Number.isFinite(metric.published)) {
      fault('remote_processing_unverified'); return false;
    }
    state.lastProcessingAt = metric.run_started_epoch * 1000;
    state.pending = metric.pending_total_final;
    state.published = metric.published;
    state.age = metric.oldest_pending_age_seconds;
    state.lastSend = Number(remote.last_successful_send_at || 0)*1000;
    delete state.executionError;
    // Pressure is an incident even when the run itself is green.
    if (metric.pending_total_final >= 500 || metric.oldest_pending_age_seconds > 1800) {
      fault('queue_pressure'); return false;
    }
    return true;
  }
  function work() {
    if (io.get('ENABLED') !== 'true') return 'disabled';
    if (!['OBSERVE', 'PROBE', 'ACTIVE'].includes(mode)) throw new Error('invalid_mode');
    if (mode === 'ACTIVE' && io.get('VALIDATION_ONLY') !== 'false') throw new Error('validation_only');
    if (!io.get('GH_TOKEN')) throw new Error('missing_token');
    if (state.notBefore > started) { fault('github_backoff'); return 'backoff'; }
    const info = api('GET', NEWS_REPO + '/actions/workflows/' + workflow);
    if (info.state !== 'active') throw new Error('workflow_not_active');
    // Repository-wide queries deliberately also block behind CI on main.
    let busy = null;
    for (const status of ['in_progress', 'queued', 'pending', 'waiting', 'requested']) {
      const path = NEWS_REPO + '/actions/runs?branch=main&status=' + status + '&per_page=1';
      let r = api('GET', path);
      if (r && Array.isArray(r.workflow_runs) && Number.isInteger(r.total_count) &&
          r.total_count > 0 && !r.workflow_runs[0]) {
        // GitHub can transiently return a count without a corresponding item.
        // Re-read this GET once; the global request/time budgets still apply.
        io.log({event: 'runs_recheck', status: status, totalCount: r.total_count, listLength: 0});
        r = api('GET', path);
      }
      if (!r || !Array.isArray(r.workflow_runs) || !Number.isInteger(r.total_count) ||
          r.total_count < 0 || (r.total_count > 0 && !r.workflow_runs[0])) {
        // Only schema diagnostics: never emit the response, headers or credentials.
        io.log({event: 'invalid_runs', status: status,
          totalCountType: typeof (r && r.total_count),
          totalCount: r && Number.isInteger(r.total_count) ? r.total_count : null,
          listLength: r && Array.isArray(r.workflow_runs) ? r.workflow_runs.length : null});
        throw new Error('invalid_runs');
      }
      if (r.total_count) { busy = r.workflow_runs[0]; break; }
    }
    const recent = api('GET', NEWS_REPO + '/actions/workflows/' + workflow + '/runs?branch=main&per_page=100');
    if (!Array.isArray(recent.workflow_runs)) throw new Error('invalid_runs');
    const runs = recent.workflow_runs.filter(r => r.head_branch === 'main');
    if (state.dispatch && state.dispatch.workflow !== workflow) throw new Error('pending_mode_change');
    if (state.dispatch) {
      const request = state.dispatch;
      const matches = runs.filter(r => r.display_title === 'Scheduler ' + request.id && r.event === 'workflow_dispatch');
      const age = started - request.at;
      if (!Number.isFinite(age) || age < 0 || !/^[a-zA-Z0-9-]{8,80}$/.test(request.id))
        throw new Error('invalid_intent');
      if (matches.length > 1 && !request.guarded) throw new Error('duplicate_dispatch_detected');
      if (!matches.length) {
        if (age >= 15 * minute) fault('dispatch_not_visible', request.at);
        const covered = recent.total_count === recent.workflow_runs.length ||
          runs.some(r => Date.parse(r.created_at) <= request.at - minute);
        const legacy = !request.phase && !request.runId &&
          state.activeVersion === 'phase7.1-4' &&
          request.at >= Date.parse('2026-12-15T20:08:00Z') &&
          request.at < Date.parse('2026-12-15T20:09:00Z') &&
          runs[0] && String(runs[0].id) === '49634703574' && runs[0].status === 'completed';
        if (busy || !covered || mode !== 'ACTIVE' || age < 15 * minute ||
            !(legacy || request.guarded)) return 'awaiting_dispatch';
        if (request.runId) {
          const known = api('GET', NEWS_REPO + '/actions/runs/' + request.runId);
          if (!known || known.display_title !== 'Scheduler ' + request.id ||
              known.status !== 'completed') return 'awaiting_dispatch';
          matches.push(known);
        } else {
          if (started - (request.sentAt || request.at) < 15 * minute) return 'awaiting_dispatch';
          if (legacy || request.phase === 'prepared') {
            if (!readContent('.github/workflows/poster.yml').includes('Claim scheduler request v715'))
              throw new Error('missing_execution_guard');
            state.previous = Object.assign({}, request, {phase:'abandoned', ended:started});
            delete state.dispatch;
            persist();
            io.log({event:'orphan_abandoned',ageMs:age});
            return 'reconciled';
          }
          retry = request; // Same logical ID, never a fresh ID for ambiguous delivery.
        }
      }
      if (!retry) {
      const matched = matches.find(r => r.id === request.runId) || matches[0];
      if (matches.some(r => r.status !== 'completed') && matches.length > 1) {
        if (age >= 20 * minute) fault('run_stuck',request.at);
        return 'awaiting_completion';
      }
      request.phase = 'confirmed';
      if (request.runId && request.runId !== matched.id) throw new Error('dispatch_id_mismatch');
      if (matched.status !== 'completed') {
        if (started - request.at >= 20 * minute) fault('run_stuck', request.at);
        return 'awaiting_completion';
      }
      const ok = assess(matched, true);
      if (ok) healthy();
      state.checked = String(matched.id) + ':' + matched.run_attempt;
      state.lastCompletionAt = Date.parse(matched.updated_at);
      state.previous = Object.assign({},request,{ended:started});
      delete state.dispatch;
      persist(); // Journal completion before any next POST.
    }
    }
    const latest = runs.find(r => r.status === 'completed');
    if (latest) {
      const key = String(latest.id) + ':' + latest.run_attempt;
      if (state.checked !== key) {
        if (assess(latest)) healthy();
        state.checked = key;
        state.lastCompletionAt = Date.parse(latest.updated_at);
      }
      if (started - state.lastCompletionAt > 30 * minute) fault('processing_stale', state.lastCompletionAt);
    } else { fault('no_completed_run'); }
    if (state.lastTickAt && started - state.lastTickAt > 10 * minute) fault('trigger_gap', state.lastTickAt);
    if (busy) {
      if (started - Date.parse(busy.created_at) > 20 * minute) fault('run_stuck', Date.parse(busy.created_at));
      return 'busy';
    }
    if (mode === 'OBSERVE') return 'would_dispatch';
    if (mode === 'ACTIVE') {
      if (io.get('ALERTS_ENABLED') !== 'true' || !/^[^\s,@]+@[^\s,@]+\.[^\s,@]+$/.test(io.get('ALERT_EMAIL') || '')) {
        throw new Error('alerts_not_configured');
      }
      const upgrade = state.activeVersion==='phase7.1-4' && state.lastMode==='ACTIVE' && state.migrated715;
      const needsValidation = !upgrade && ( state.lastMode !== 'ACTIVE' || state.activeVersion !== NEWS_SCHEDULER_VERSION);
      if (io.get('PRODUCTION_APPROVED') !== 'YES_AFTER_REVIEW' || (needsValidation &&
          (state.probeVersion !== NEWS_SCHEDULER_VERSION || !state.probeVerifiedAt ||
           started - state.probeVerifiedAt > 48 * 60 * minute))) throw new Error('activation_not_validated');
      const yaml = readContent('.github/workflows/poster.yml');
      if (/^\s*schedule\s*:/m.test(yaml)) throw new Error('native_cron_still_present');
      if (!yaml.includes('scheduler_request_id') || !yaml.includes('run-name:')) throw new Error('workflow_contract_missing');
      if (!yaml.includes('Claim scheduler request v715')) throw new Error('missing_execution_guard');
      state.activeVersion = NEWS_SCHEDULER_VERSION;
    }
    // Five-minute timers have jitter. A slightly early tick must not skip a whole
    // cycle. The 15-second tolerance changes neither the timer nor Telegram pacing.
    // The lock, unresolved-intent latch and repository-wide busy checks still apply.
    if (state.lastDispatchAt && started - state.lastDispatchAt < 5 * minute - 15000) return 'cooldown';
    function available() { return calls<12 && io.now()-started <= 14000; }
    if (!available()) throw new Error('tick_budget');
    const id = retry ? retry.id : io.uuid();
    if (!/^[a-zA-Z0-9-]{8,80}$/.test(id)) throw new Error('invalid_request_id');
    state.dispatch = retry || {id:id,at:started,workflow:workflow,phase:'prepared',guarded:mode==='ACTIVE'};
    persist();
    if (!available()) {
      if (!retry) {
        state.previous=Object.assign({},state.dispatch,{phase:'abandoned',ended:started});
        delete state.dispatch;
      }
      throw new Error('tick_budget');
    }
    state.dispatch.phase='uncertain';
    state.dispatch.sentAt=started;
    state.lastDispatchAt = started;
    persist(); // Write-ahead intent survives timeout, termination and lost response.
    const response = api('POST', NEWS_REPO + '/actions/workflows/' + workflow + '/dispatches',
      {ref: 'main', inputs: {scheduler_request_id: id}});
    state.dispatch.phase='transmitted';
    if (response.workflow_run_id) state.dispatch.runId = response.workflow_run_id;
    return 'dispatched';
  }
  let outcome;
  try { outcome = work(); if (outcome !== 'backoff') state.rateFailures = 0; }
  catch (error) {
    const code = /^[a-z0-9_]+$/.test(error.message || '') ? error.message : 'scheduler_error';
    fault(code);
    outcome = 'fault'; // Never log raw exception, response, article, URL or token.
  }
  state.firstTickAt = state.firstTickAt || started;
  if (state.lastTickAt && started >= state.lastTickAt) {
    const gap = started - state.lastTickAt;
    state.gapSamples = (state.gapSamples || 0) + 1;
    state.gapTotalMs = (state.gapTotalMs || 0) + gap;
    state.minGapMs = Math.min(state.minGapMs === undefined ? gap : state.minGapMs, gap);
    state.maxGapMs = Math.max(state.maxGapMs || 0, gap);
  }
  state.lastTickAt = started;
  state.ticks = (state.ticks || 0) + 1;
  state.calls = (state.calls || 0) + calls;
  if (state.lastMode !== mode) { state.modeSince = started; state.lastMode = mode; }
  state.observation48hComplete = started - state.modeSince >= 48 * 60 * minute;
  state.outcomes = state.outcomes || {};
  state.outcomes[outcome] = (state.outcomes[outcome] || 0) + 1;
  state.outcome = outcome;
  persist();
  const mailEnabled = io.get('ALERTS_ENABLED') === 'true';
  const email = io.get('ALERT_EMAIL') || '';
  if (mailEnabled && /^[^\s,@]+@[^\s,@]+\.[^\s,@]+$/.test(email)) {
    if (mode === 'ACTIVE') {
      const incidents = state.incidents || (state.incidents = {});
      const changes = [];
      function track(key, cause, since, delay, clear) {
        let rec = incidents[key];
        if (!cause) {
          if (rec && clear) {
            if (rec.sent) changes.push({key:key,recovery:true});
            else delete incidents[key];
          }
          return;
        }
        // Keep the start of a continuous episode across transient causes.
        if (rec && rec.transient && delay === 15 && key === 'scheduler') rec.cause = cause;
        if (!rec || rec.cause !== cause) {
          rec = incidents[key] = {cause:cause, since:since || started,
            immediate:!!(rec && rec.sent)};
        }
        if (key === 'scheduler') rec.transient = delay === 15;
        if ((!rec.sent && (rec.immediate || started-rec.since >= delay*minute)) ||
            (rec.sent && started-rec.sent >= 120*minute))
          changes.push({key:key,cause:cause,since:rec.since});
      }
      const fresh = state.lastProcessingAt && started-state.lastProcessingAt < 20*minute;
      const waiting = state.pending > 0;
      const issue = state.dispatch && started-state.dispatch.at >= 15*minute &&
        state.dispatch.phase !== 'confirmed';
      const pressure = state.pending >= 500 || state.age > 1800;
      track('dispatch',issue && 'dispatch_not_visible',issue && state.dispatch.at,15,
        outcome==='reconciled' || outcome==='awaiting_completion' || !!fresh);
      track('processing',waiting && !fresh && 'no_processing',state.lastProcessingAt,20,!!fresh);
      track('publication',waiting && (!state.lastSend || started-state.lastSend>=30*minute) && 'no_publication',
        state.lastSend || state.lastProcessingAt,30,!!fresh && (!waiting || started-state.lastSend<30*minute));
      track('queue',pressure && (state.pending>=950?'critical':state.pending>=800?'high':'pressure'),
        state.lastProcessingAt,30,!!fresh && !pressure);
      // Never defer an ambiguous dispatch, a degraded queue or an execution failure.
      const transientFault = outcome === 'fault' &&
        ['network_uncertain','tick_budget'].includes(state.reason) &&
        (!state.dispatch || state.dispatch.phase === 'confirmed') &&
        !pressure && !state.executionError && (!waiting || fresh);
      track('scheduler',outcome==='fault' || outcome==='backoff' ? state.reason :
        outcome==='awaiting_completion' && state.reason==='run_stuck' ? 'run_stuck' : null,
        started,transientFault ? 15 : 0,!!fresh && outcome!=='fault');
      track('execution',state.executionError,started,0,!!fresh && !state.executionError);
      if (changes.length && (!state.alertAttempt || started-state.alertAttempt>=5*minute)) {
        state.alertAttempt=started; persist();
        try {
          io.mail(email,'News Telegram : '+(changes.every(c=>c.recovery)?'rétablissement':'incident'),
            JSON.stringify({changes:changes,pending:state.pending,version:NEWS_SCHEDULER_VERSION}));
          changes.forEach(c=>{ if(c.recovery) delete incidents[c.key]; else incidents[c.key].sent=started; });
          delete state.alertAttempt;
        } catch (_) { io.log({event:'mail_failed'}); }
      }
    } else {
    const incident = state.failureSince && started - state.failureSince >= 30 * minute;
    const recovery = !state.failureSince && state.alerted;
    if ((incident && !state.alerted || recovery) && (!state.mailAttemptAt || started - state.mailAttemptAt >= 60 * minute)) {
      // Delivery may be ambiguous: retry no sooner than one hour, never every tick.
      state.mailAttemptAt = started;
      persist();
      try {
        io.mail(email, recovery ? 'News Telegram : rétablissement' : 'News Telegram : incident persistant',
          JSON.stringify({mode: mode, reason: state.reason, since: state.failureSince,
            checked: state.checked, pending: state.pending, version: NEWS_SCHEDULER_VERSION}));
        state.alerted = !recovery;
        state.mailAttemptAt = null;
        persist();
      } catch (_) { io.log({event: 'mail_failed'}); }
    }
  }
  }
  const duration = io.now() - started;
  state.maxTickMs = Math.max(state.maxTickMs || 0, duration);
  state.totalTickMs = (state.totalTickMs || 0) + duration;
  persist();
  io.log({event: outcome, mode: mode, calls: calls, durationMs: duration, reason: state.reason || null});
  return outcome;
}

if (typeof module !== 'undefined') module.exports = {newsSchedulerTick};
