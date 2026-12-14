/* Optional Apps Script entry point. Uses no Google or network service. */
function simulateScheduler() {
  let now = 1900000000000;
  let visible = false;
  let posts = 0;
  let serial = 0;
  const props = {ENABLED: 'true', MODE: 'PROBE', GH_TOKEN: 'synthetic-only'};
  const io = {
    now: () => now,
    uuid: () => 'synthetic-request-' + (++serial),
    get: key => props[key] || null,
    set: (key, value) => { props[key] = value; },
    decode: () => { throw new Error('unexpected_content'); },
    mail: () => { throw new Error('mail_forbidden'); },
    log: () => {},
    fetch: (url, options) => {
      let data;
      if (options.method === 'post') { posts++; return {status: 204, headers: {}, body: ''}; }
      if (url.includes('&status=')) data = {total_count: 0, workflow_runs: []};
      else if (url.includes('/jobs?')) data = {total_count: 1, jobs: [{conclusion: 'success', steps: [
        {name: 'Valider le planificateur sans publication', conclusion: 'success'}]}]};
      else if (url.includes('/runs?')) data = {total_count: visible ? 1 : 0, workflow_runs: visible ? [{
        id: 1, run_attempt: 1, head_branch: 'main', event: 'workflow_dispatch', status: 'completed',
        conclusion: 'success', display_title: 'Scheduler synthetic-request-1', updated_at: new Date(now).toISOString()
      }] : []};
      else data = {state: 'active'};
      return {status: 200, headers: {}, body: JSON.stringify(data)};
    }
  };
  const first = newsSchedulerTick(io);
  now += 5 * 60000;
  const uncertain = newsSchedulerTick(io);
  if (posts !== 1 || uncertain !== 'awaiting_dispatch') throw new Error('simulation_failed');
  visible = true;
  now += 5 * 60000;
  const recovered = newsSchedulerTick(io);
  const journal = JSON.parse(props.JOURNAL);
  if (journal.probeVersion !== NEWS_SCHEDULER_VERSION) throw new Error('simulation_failed');
  const result = {first: first, uncertain: uncertain, recovered: recovered,
    syntheticPosts: posts, realNetworkCalls: 0, realEmails: 0, telegramMessages: 0};
  console.log(JSON.stringify(result));
  return result;
}
