/* Prints a candidate to stdout; NEVER writes .github/workflows or calls GitHub. */
const fs = require('node:fs');
const path = require('node:path');
function prepare(source, cutover = false) {
  const cron = '  schedule:\n    # Essai 48 h : toutes les 15 minutes, en évitant :00.\n    - cron: "2/5 * * * *"\n';
  source = source.replace(/\r\n/g, '\n');
  if (!source.includes(cron) || !source.includes('  workflow_dispatch:\n') || source.includes('scheduler_request_id')) {
    throw Error('Workflow changed: review manually; no candidate generated');
  }
  let result = source.replace('name: Poster news\n',
    "name: Poster news\nrun-name: ${{ inputs.scheduler_request_id && format('Scheduler {0}', inputs.scheduler_request_id) || github.workflow }}\n");
  result = result.replace('  workflow_dispatch:\n', '  workflow_dispatch:\n    inputs:\n      scheduler_request_id:\n        description: Identifiant de rapprochement Apps Script (facultatif)\n        required: false\n        type: string\n');
  if (cutover) result = result.replace(cron, '');
  return result;
}
if (require.main === module) {
  const mode = process.argv[2];
  if (!['stage','cutover'].includes(mode)) throw Error('Usage: node prepare-workflow.cjs stage|cutover');
  const original = fs.readFileSync(path.join(__dirname, '../../.github/workflows/poster.yml'), 'utf8');
  process.stdout.write(prepare(original, mode === 'cutover'));
}
module.exports = {prepare};
