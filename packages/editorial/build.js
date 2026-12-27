/**
 * Build pipeline for @natal/editorial.
 *
 * Compiles JSON files under `entries/`, runs strict schema validation, taxonomy check,
 * mechanical style linter, and mechanical Gene Keys IP wall, then emits:
 * - `packages/editorial/dist/corpus.json`
 * - `packages/editorial/dist/corpus.js`
 *
 * Run via: `npm --workspace=packages/editorial run build`
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LICENSE, normalizeEntry, validateEntry } from './schema.js';
import { lintEntry } from './lint.js';
import { TAXONOMY_COUNTS, isKnownTaxonomyId } from './taxonomy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_CORPUS_VERSION = 'editorial@2026.12.0';
export const DEFAULT_ENTRIES_DIR = path.join(__dirname, 'entries');
export const DEFAULT_OUT_JSON = path.join(__dirname, 'dist', 'corpus.json');
export const DEFAULT_OUT_JS = path.join(__dirname, 'dist', 'corpus.js');

/**
 * Recursively collect all `.json` file paths in deterministic sorted order.
 * @param {string} dir
 * @returns {string[]}
 */
export function findEntryFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  const walk = (current) => {
    const dirents = fs.readdirSync(current, { withFileTypes: true });
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      const full = path.join(current, d.name);
      if (d.isDirectory()) {
        walk(full);
      } else if (d.isFile() && d.name.endsWith('.json')) {
        results.push(full);
      }
    }
  };
  walk(dir);
  return results;
}

/**
 * Compile, validate, lint, IP-check, and emit the editorial corpus.
 *
 * @param {{
 *   entriesDir?: string,
 *   outJsonPath?: string | null,
 *   outJsPath?: string | null,
 *   version?: string,
 *   strictTaxonomy?: boolean,
 *   write?: boolean
 * }} [options]
 */
export function buildCorpus(options = {}) {
  const {
    entriesDir = DEFAULT_ENTRIES_DIR,
    outJsonPath = DEFAULT_OUT_JSON,
    outJsPath = DEFAULT_OUT_JS,
    version = DEFAULT_CORPUS_VERSION,
    strictTaxonomy = true,
    write = true
  } = options;

  const files = findEntryFiles(entriesDir);
  const errors = [];
  const warnings = [];
  const byId = new Map();
  const sourceFileById = new Map();

  for (const filePath of files) {
    const relPath = path.relative(entriesDir, filePath).split(path.sep).join('/');
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      errors.push({
        file: relPath,
        entryId: '<parse-error>',
        field: '$',
        code: 'BUILD_JSON_PARSE',
        severity: 'error',
        message: `Failed to parse JSON in ${relPath}: ${err.message}`
      });
      continue;
    }

    const rawEntries = Array.isArray(parsed) ? parsed : [parsed];
    for (const raw of rawEntries) {
      const schemaRes = validateEntry(raw);
      for (const e of schemaRes.errors) {
        errors.push({ file: relPath, ...e, severity: 'error' });
      }

      const normalized = normalizeEntry(raw);
      const id =
        normalized && typeof normalized === 'object' && typeof normalized.id === 'string'
          ? normalized.id
          : '<unknown>';

      if (id !== '<unknown>') {
        if (byId.has(id)) {
          errors.push({
            file: relPath,
            entryId: id,
            field: 'id',
            code: 'BUILD_DUPLICATE_ID',
            severity: 'error',
            message: `Duplicate entry id "${id}" (already defined in ${sourceFileById.get(id)}).`
          });
          continue;
        }
        if (strictTaxonomy && !isKnownTaxonomyId(id)) {
          errors.push({
            file: relPath,
            entryId: id,
            field: 'id',
            code: 'BUILD_UNKNOWN_TAXONOMY_ID',
            severity: 'error',
            message: `Entry id "${id}" is not in the ${TAXONOMY_COUNTS.total}-entry canonical taxonomy.`
          });
        }
      }

      const lintRes = lintEntry(normalized);
      for (const e of lintRes.errors) {
        errors.push({ file: relPath, ...e });
      }
      for (const w of lintRes.warnings) {
        warnings.push({ file: relPath, ...w });
      }

      if (id !== '<unknown>') {
        byId.set(id, normalized);
        sourceFileById.set(id, relPath);
      }
    }
  }

  if (errors.length > 0) {
    const summary = errors
      .map((e) => {
        const termPart = e.term ? ` [term: "${e.term}"]` : '';
        return `  - [${e.code}] ${e.file} :: ${e.entryId} (${e.field})${termPart}: ${e.message}`;
      })
      .join('\n');
    const err = new Error(`Editorial build failed with ${errors.length} error(s):\n${summary}`);
    err.errors = errors;
    err.warnings = warnings;
    throw err;
  }

  const sortedIds = Array.from(byId.keys()).sort((a, b) => a.localeCompare(b));
  const entries = {};
  const counts = {
    total: sortedIds.length,
    draft: 0,
    reviewed: 0,
    approved: 0,
    taxonomyTotal: TAXONOMY_COUNTS.total
  };

  for (const id of sortedIds) {
    const entry = byId.get(id);
    entries[id] = entry;
    if (entry.status in counts) {
      counts[entry.status] += 1;
    }
  }

  const corpus = {
    version,
    license: LICENSE,
    counts,
    entries
  };

  if (write) {
    if (outJsonPath) {
      fs.mkdirSync(path.dirname(outJsonPath), { recursive: true });
      fs.writeFileSync(outJsonPath, `${JSON.stringify(corpus, null, 2)}\n`, 'utf8');
    }
    if (outJsPath) {
      fs.mkdirSync(path.dirname(outJsPath), { recursive: true });
      const jsContent =
        `// Auto-generated by packages/editorial/build.js — do not edit by hand.\n` +
        `export const corpus = ${JSON.stringify(corpus, null, 2)};\n` +
        `export default corpus;\n`;
      fs.writeFileSync(outJsPath, jsContent, 'utf8');
    }
  }

  return {
    corpus,
    filesCount: files.length,
    warnings
  };
}

// Execute when run directly via CLI (`node packages/editorial/build.js`)
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  try {
    const { corpus, filesCount, warnings } = buildCorpus();
    console.log(
      `Built editorial corpus (${corpus.version}): ${corpus.counts.total} entries from ${filesCount} file(s) ` +
        `[approved=${corpus.counts.approved}, reviewed=${corpus.counts.reviewed}, draft=${corpus.counts.draft}] ` +
        `-> ${path.relative(process.cwd(), DEFAULT_OUT_JSON)}`
    );
    if (warnings.length > 0) {
      console.warn(`Warnings (${warnings.length}):`);
      for (const w of warnings) {
        console.warn(`  - [${w.code}] ${w.file} :: ${w.entryId} (${w.field}): ${w.message}`);
      }
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
