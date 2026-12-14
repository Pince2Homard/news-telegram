/* Installer only: no network, email, token output or production activation. */
function installProbeValidation() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error('scheduler_busy');
  try {
    const p = PropertiesService.getScriptProperties();
    if (p.getProperty('VALIDATION_ONLY') !== 'true' || p.getProperty('MODE') !== 'PROBE') {
      throw new Error('probe_configuration_required');
    }
    if (!p.getProperty('GH_TOKEN')) throw new Error('missing_token');
    p.setProperty('ENABLED', 'false');
    const existing = ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'schedulerTick');
    if (!existing.length) ScriptApp.newTrigger('schedulerTick').timeBased().everyMinutes(5).create();
    existing.slice(1).forEach(t => ScriptApp.deleteTrigger(t));
    p.setProperties({MODE: 'PROBE', VALIDATION_ONLY: 'true', ALERTS_ENABLED: 'false', ENABLED: 'true'});
  } finally { lock.releaseLock(); }
}

// Read-only inventory, no properties or credentials accessed.
function validationTriggerInventory() {
  const triggers = ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'schedulerTick')
    .map(t => {
      const uid = String(t.getUniqueId());
      return {handler: 'schedulerTick', triggerUid: /^\d{1,40}$/.test(uid) ? uid : 'unrecognized'};
    });
  console.log(JSON.stringify({event: 'trigger_inventory', triggers: triggers}));
  return triggers;
}
