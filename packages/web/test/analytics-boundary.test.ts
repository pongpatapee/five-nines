/** Only src/analytics.ts may import posthog-js (AGENTS.md, "Analytics"). */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('../../..', import.meta.url));
const ALLOWED = 'packages/web/src/analytics.ts';
/** Static and dynamic imports, re-exports and requires of the package or any of its entry points. */
const POSTHOG_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]posthog-js(?:\/[^'"]*)?['"]/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:[cm]?[jt]sx?)$/.test(entry.name) ? [path] : [];
  });
}

describe('the analytics boundary', () => {
  it('has posthog-js imported by src/analytics.ts alone', () => {
    const files = sourceFiles(join(REPO, 'packages')).map((path) => relative(REPO, path).split('\\').join('/'));
    expect(files).toContain(ALLOWED);
    const importers = files.filter((file) => POSTHOG_IMPORT.test(readFileSync(join(REPO, file), 'utf8')));
    expect(importers).toEqual([ALLOWED]);
  });
});
