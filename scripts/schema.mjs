// Writes the JSON schema of the profile, packages/core/profile.schema.json, from the types of
// packages/core/src/document.ts. `npm run schema` after a change of the profile's types; a test
// fails while the file is out of date.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const core = fileURLToPath(new URL('../packages/core/', import.meta.url));

/** The schema, as the generator gives it, with the title and version of the document. */
export function profileSchema() {
  const output = execFileSync(
    process.execPath,
    [
      fileURLToPath(
        new URL(
          '../node_modules/ts-json-schema-generator/bin/ts-json-schema-generator.js',
          import.meta.url,
        ),
      ),
      '--path',
      'src/document.ts',
      '--type',
      'ProfileDocument',
      '--tsconfig',
      'tsconfig.json',
      '--no-top-ref',
      // tsc -b checks the types; the generator's own TypeScript is older.
      '--no-type-check',
    ],
    { cwd: core, encoding: 'utf8' },
  );
  const schema = JSON.parse(output);
  return `${JSON.stringify({ title: 'apiprofiler profile, schema version 1', ...schema }, null, 2)}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(new URL('profile.schema.json', `file://${core}`), profileSchema());
  process.stdout.write('packages/core/profile.schema.json written.\n');
}
