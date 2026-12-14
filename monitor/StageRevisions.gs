// Called only inside dryRunPoll's script lock. No web app or inbound credential.
// A completed, owner-approved job is the handoff. Never infer approval from main.
function syncLionLogRevisions(now, day, token, props, environment) {
  const api = path => readGithub(path, token);
  const valid = (ok) => requireEvidence(ok, 'Staging evidence invalid');
  const receiver = 'LIONLOG_MONITOR_RECEIVER_SHA';
  const production = 'LIONLOG_MONITOR_PRODUCTION_SHA';
  const receipt = 'LIONLOG_MONITOR_LAST_STAGE';
  const branch = 'production/daily-menus';
  valid(/^[1-9]\d*$/.test(environment) && props.getProperty('LIONLOG_MONITOR_PRODUCTION_BRANCH') === branch);
  const listing = api('actions/workflows/stage-revisions.yml/runs?event=workflow_dispatch&branch=main&per_page=1');
  valid(Number.isSafeInteger(listing.total_count) && listing.total_count >= 0
    && Array.isArray(listing.workflow_runs) && listing.workflow_runs.length === Math.min(1, listing.total_count));
  if (!listing.total_count) {
    valid(!props.getProperty(receipt));
    return null;
  }
  const item = listing.workflow_runs[0];
  valid(llMonitorPositive(item.id) && Number.isFinite(Date.parse(item.updated_at)));
  const prior = JSON.parse(props.getProperty(receipt) || 'null');
  // Never let a previous success conceal a newer failed or uncertain write.
  valid(!prior || (llMonitorPositive(prior.run) && prior.run <= item.id));
  valid(item.run_attempt === 1);
  if (['requested', 'pending', 'waiting', 'queued', 'in_progress'].includes(item.status)) return null;
  valid(item.status === 'completed' && item.conclusion === 'success');
  if (prior && prior.run === item.id) {
    valid(prior.nextReceiver === props.getProperty(receiver) && prior.nextProduction === props.getProperty(production));
    return prior.run;
  }
  valid(dayOf(Date.parse(item.updated_at)) === day);
  const path = 'actions/runs/' + item.id;
  const run = api(path);
  valid(run.id === item.id && run.repository?.id === 1346360244 && run.repository.full_name === LL_MONITOR_REPO
    && run.path === '.github/workflows/stage-revisions.yml' && run.event === 'workflow_dispatch'
    && run.run_attempt === 1 && run.head_branch === 'main' && /^[a-f0-9]{40}$/.test(run.head_sha)
    && run.status === 'completed' && run.conclusion === 'success' && run.updated_at === item.updated_at
    && now >= Date.parse(run.updated_at) && now - Date.parse(run.updated_at) < 3600000
    && (!prior || (llMonitorPositive(prior.run) && prior.run < run.id)));
  const reviews = api(path + '/approvals');
  valid(Array.isArray(reviews) && reviews.length === 1 && reviews[0].state === 'approved'
    && reviews[0].user?.id === 296610507 && reviews[0].environments?.length === 1
    && reviews[0].environments[0].id === Number(environment)
    && reviews[0].environments[0].name === 'lionlog-staging');
  const jobs = api(path + '/attempts/1/jobs?per_page=100');
  valid(jobs.total_count === 2 && jobs.jobs.length === 2 && jobs.jobs.every(job =>
    job.run_id === run.id && job.run_attempt === 1 && job.head_sha === run.head_sha
    && job.status === 'completed' && job.conclusion === 'success'));
  const stage = jobs.jobs.find(job => job.name !== 'preview');
  const match = /^Stage (receiver|release) from ([a-f0-9]{40}) ([a-f0-9]{40})$/.exec(stage?.name || '');
  valid(match && jobs.jobs.some(job => job.name === 'preview') && stage.steps.some(step =>
    step.name === 'Advance pins and verify readback' && step.status === 'completed' && step.conclusion === 'success'));
  const next = match[1] === 'release' ? run.head_sha : match[3];
  for (const [name, expected] of [['main', run.head_sha], [branch, next]]) {
    const ref = api('git/ref/heads/' + name);
    valid(ref.ref === 'refs/heads/' + name && ref.object?.type === 'commit' && ref.object.sha === expected);
  }
  valid(props.getProperty(receiver) === match[2] && props.getProperty(production) === match[3]);
  // Keep the completed service day's original pins, even across two afternoon stages.
  const record = { day, run: run.id, nextReceiver: run.head_sha, nextProduction: next,
    receiver: prior?.day === day ? prior.receiver : match[2],
    production: prior?.day === day ? prior.production : match[3] };
  const changes = { [receiver]: run.head_sha, [production]: next, [receipt]: JSON.stringify(record) };
  props.setProperties(changes, false);
  valid(Object.keys(changes).every(key => props.getProperty(key) === changes[key]));
  return run.id;
}
