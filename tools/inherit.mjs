import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runCli} from '../skills/lemmafield/scripts/inherit.mjs';
export {inherit} from '../skills/lemmafield/scripts/inherit.mjs';

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  await runCli(process.argv.slice(2));
}
