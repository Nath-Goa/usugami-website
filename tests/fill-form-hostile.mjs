// Run by fill-form.test.mjs in a thread of its own, which it ends if this never finishes: reads
// a damaged PDF, answers each field offered, reads the copy again and flattens both.
import { parentPort, workerData } from 'node:worker_threads';
import { UserError } from '../site/app/js/core/errors.js';
import { fillForm, formDetails } from '../site/app/js/engine/fill-form.js';
import { flattenPdf } from '../site/app/js/engine/flatten.js';
import { picked, words } from '../site/app/js/engine/form/answers.js';

const outcomes = [];
/** The result of `run`, or null after noting an ordinary refusal; anything else is thrown. */
async function attempt(run) {
  try {
    const result = await run();
    outcomes.push('ok');
    return result;
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    outcomes.push(e.key);
    return null;
  }
}

const input = { bytes: workerData, name: 'damaged.pdf' };
try {
  const details = await attempt(() => formDetails(input));
  const fields = details?.fields ?? [];
  for (const field of fields) {
    const last = field.kind === 'text' ? words('x') : picked([field.options.length - 1]);
    const copy = await attempt(() => fillForm(input, { changes: new Map([[field.id, last]]) }));
    if (copy && field === fields[fields.length - 1]) {
      await attempt(() => formDetails(copy));
      await attempt(() => flattenPdf(copy));
    }
  }
  await attempt(() => flattenPdf(input));
  parentPort.postMessage({ labels: fields.map((f) => f.label), outcomes });
} catch (e) {
  parentPort.postMessage({ error: e?.stack ?? String(e), outcomes });
}
