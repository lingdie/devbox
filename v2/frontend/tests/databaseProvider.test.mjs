import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { createRequire } from 'node:module';

import ts from 'typescript';

function loadDbInitModule(provider) {
  const sourcePath = path.join(process.cwd(), 'services/db/init.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbox-db-provider-'));
  const moduleDir = path.join(tempDir, 'node_modules/prisma/generated');
  fs.mkdirSync(moduleDir, { recursive: true });
  fs.writeFileSync(
    path.join(moduleDir, 'client.js'),
    "class PrismaClient { constructor() { this.provider = 'cockroachdb'; } } module.exports = { PrismaClient };"
  );
  fs.writeFileSync(
    path.join(moduleDir, 'postgresql-client.js'),
    "class PrismaClient { constructor() { this.provider = 'postgresql'; } } module.exports = { PrismaClient };"
  );

  const tempPath = path.join(tempDir, 'init.cjs');
  fs.writeFileSync(tempPath, compiled.outputText);

  const previousProvider = process.env.DATABASE_PROVIDER;
  const previousNodeEnv = process.env.NODE_ENV;
  delete globalThis.prisma;
  process.env.NODE_ENV = 'production';
  if (provider === undefined) {
    delete process.env.DATABASE_PROVIDER;
  } else {
    process.env.DATABASE_PROVIDER = provider;
  }

  try {
    return createRequire(import.meta.url)(tempPath);
  } finally {
    if (previousProvider === undefined) {
      delete process.env.DATABASE_PROVIDER;
    } else {
      process.env.DATABASE_PROVIDER = previousProvider;
    }
    if (previousNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = previousNodeEnv;
    }
    delete globalThis.prisma;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

test('devboxDB defaults to the CockroachDB Prisma client', () => {
  const { devboxDB } = loadDbInitModule();

  assert.equal(devboxDB.provider, 'cockroachdb');
});

test('devboxDB accepts the PostgreSQL provider', () => {
  const { devboxDB } = loadDbInitModule('postgresql');

  assert.equal(devboxDB.provider, 'postgresql');
});

test('devboxDB only accepts full provider names', () => {
  for (const provider of ['postgres', 'pg', 'cockroach', 'crdb']) {
    assert.throws(
      () => loadDbInitModule(provider),
      new RegExp(`Unsupported DATABASE_PROVIDER "${provider}"`)
    );
  }
});

test('devboxDB rejects unsupported database providers', () => {
  assert.throws(
    () => loadDbInitModule('mongodb'),
    /Unsupported DATABASE_PROVIDER "mongodb"/
  );
});

test('install.sh does not infer database provider from DATABASE_URL', () => {
  const installScript = fs.readFileSync(
    path.join(process.cwd(), '../deploy/install.sh'),
    'utf8'
  );

  assert.doesNotMatch(installScript, /infer_database_provider_from_url/);
  assert.doesNotMatch(installScript, /read_global_database_provider/);
  assert.doesNotMatch(installScript, /postgres:\/\/\*|postgresql:\/\/\*/);
  assert.doesNotMatch(installScript, /cockroach:\/\/\*|cockroachdb:\/\/\*/);
  assert.doesNotMatch(
    installScript,
    /elif \[ -n "\$\{explicit_database_url\}" \]/
  );
  assert.match(
    installScript,
    /explicit_database_provider=.*\n\s*if \[ -n "\$\{explicit_database_provider\}" \]; then\n\s*database_provider="\$\(normalize_database_provider "\$\{explicit_database_provider\}"\)"\n\s*else\n\s*database_provider=""/
  );
});

function renderFrontendTemplate(provider, options = {}) {
  const args = [
    'template',
    'devbox-v2',
    '../deploy/charts/devbox-v2',
    '--set-string',
    `platform.databaseUrl=${
      options.databaseUrl || 'postgresql://user:pass@postgres:5432/devbox'
    }`
  ];

  if (provider !== undefined) {
    args.push('--set-string', `platform.databaseProvider=${provider}`);
  }

  const rendered = execFileSync('helm', args, {
    cwd: process.cwd(),
    encoding: 'utf8'
  });
  const initStart = rendered.indexOf('      - name: devbox-frontend-init');
  const appStart = rendered.indexOf('      containers:', initStart);

  assert.notEqual(initStart, -1);
  assert.notEqual(appStart, -1);

  return rendered.slice(initStart, appStart);
}

function extractInitShellScript(initContainer) {
  const shellStart = initContainer.indexOf('          set -eu');
  assert.notEqual(shellStart, -1);

  return initContainer
    .slice(shellStart)
    .split('\n')
    .filter((line) => line.startsWith('          '))
    .map((line) => line.slice(10))
    .join('\n')
    .replace(/^cd \/app$/m, 'cd "$MOCK_APP_DIR"');
}

function extractCaseBranch(script, branchName) {
  const start = script.indexOf(`            ${branchName})`);
  assert.notEqual(start, -1);

  const end = script.indexOf('              ;;', start);
  assert.notEqual(end, -1);

  return script.slice(start, end);
}

test('CockroachDB init path does not run PostgreSQL compatibility probes', () => {
  const initContainer = renderFrontendTemplate();
  const cockroachBranch = extractCaseBranch(initContainer, 'cockroachdb');

  assert.match(initContainer, /value: "cockroachdb"/);
  assert.match(
    initContainer,
    /prisma migrate deploy --schema "\$SCHEMA_PATH"/
  );
  assert.doesNotMatch(cockroachBranch, /pg_enum/);
  assert.doesNotMatch(cockroachBranch, /_prisma_migrations/);
  assert.doesNotMatch(cockroachBranch, /prisma migrate resolve/);
});

test('postgres URL does not infer PostgreSQL provider', () => {
  const initContainer = renderFrontendTemplate(undefined, {
    databaseUrl: 'postgres://user:pass@postgres:5432/devbox'
  });

  assert.match(initContainer, /value: "postgres:\/\/user:pass@postgres:5432\/devbox"/);
  assert.match(initContainer, /value: "cockroachdb"/);
});

test('PostgreSQL init path keeps compatibility probes before migrate deploy', () => {
  const initContainer = renderFrontendTemplate('postgresql');
  const postgresqlBranch = extractCaseBranch(initContainer, 'postgresql');

  assert.match(initContainer, /value: "postgresql"/);
  assert.match(postgresqlBranch, /pg_enum/);
  assert.match(postgresqlBranch, /_prisma_migrations/);
  assert.match(postgresqlBranch, /prisma migrate resolve/);
});

test('Helm render normalizes full database provider case', () => {
  const initContainer = renderFrontendTemplate('PostgreSQL');

  assert.match(initContainer, /value: "postgresql"/);
});

test('Helm render rejects database provider aliases and unsupported providers', () => {
  for (const provider of ['postgres', 'pg', 'mongodb']) {
    assert.throws(
      () => renderFrontendTemplate(provider),
      /platform\.databaseProvider must be one of cockroachdb or postgresql/
    );
  }
});

function normalizeOutput(value) {
  if (value === undefined || value === null) {
    return '';
  }

  return Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
}

function runInitShellWithMockedCommands(provider, options = {}) {
  const initContainer = renderFrontendTemplate(provider);
  const shellScript = extractInitShellScript(initContainer);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbox-init-shell-'));
  const binDir = path.join(tempDir, 'bin');
  const appDir = path.join(tempDir, 'app');
  const callLog = path.join(tempDir, 'calls.log');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(appDir, { recursive: true });

  fs.writeFileSync(
    path.join(binDir, 'tr'),
    `#!/bin/sh
exec /usr/bin/tr "$@"
`
  );

  if (options.psqlPresent !== false) {
    fs.writeFileSync(
      path.join(binDir, 'psql'),
      `#!/bin/sh
printf 'psql %s\\n' "$*" >> "$CALL_LOG"
if [ "$MOCK_PSQL_EXIT_CODE" != "0" ]; then
  exit "$MOCK_PSQL_EXIT_CODE"
fi
if [ -n "$MOCK_PSQL_FAIL_PATTERN" ]; then
  case "$*" in
    *"$MOCK_PSQL_FAIL_PATTERN"*) exit "$MOCK_PSQL_FAIL_EXIT_CODE" ;;
  esac
fi
case "$*" in
  *gen_random_uuid*) echo "$MOCK_HAS_UUID_FN" ;;
  *to_regclass*) echo "$MOCK_HAS_MIGRATION_TABLE" ;;
  *_prisma_migrations*) echo "$MOCK_HAS_MIGRATION" ;;
  *pg_enum*) echo "$MOCK_HAS_ENUM" ;;
esac
`
    );
  }
  fs.writeFileSync(
    path.join(binDir, 'prisma'),
    `#!/bin/sh
printf 'prisma %s\\n' "$*" >> "$CALL_LOG"
exit "$MOCK_PRISMA_EXIT_CODE"
`
  );
  fs.chmodSync(path.join(binDir, 'tr'), 0o755);
  if (options.psqlPresent !== false) {
    fs.chmodSync(path.join(binDir, 'psql'), 0o755);
  }
  fs.chmodSync(path.join(binDir, 'prisma'), 0o755);

  const result = {
    status: 0,
    stdout: '',
    stderr: '',
    calls: ''
  };

  try {
    result.stdout = execFileSync('sh', ['-c', shellScript], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        CALL_LOG: callLog,
        DATABASE_PROVIDER: provider === undefined ? 'cockroachdb' : provider,
        DATABASE_URL:
          options.databaseUrl === undefined
            ? 'postgresql://user:pass@postgres:5432/devbox'
            : options.databaseUrl,
        MOCK_HAS_UUID_FN: options.hasUuidFn === undefined ? '1' : options.hasUuidFn,
        MOCK_HAS_MIGRATION_TABLE:
          options.hasMigrationTable === undefined ? 't' : options.hasMigrationTable,
        MOCK_HAS_MIGRATION:
          options.hasMigration === undefined ? '' : options.hasMigration,
        MOCK_HAS_ENUM: options.hasEnum === undefined ? '1' : options.hasEnum,
        MOCK_PRISMA_EXIT_CODE:
          options.prismaExitCode === undefined
            ? '0'
            : String(options.prismaExitCode),
        MOCK_PSQL_EXIT_CODE:
          options.psqlExitCode === undefined ? '0' : String(options.psqlExitCode),
        MOCK_PSQL_FAIL_PATTERN: options.psqlFailPattern || '',
        MOCK_PSQL_FAIL_EXIT_CODE:
          options.psqlFailExitCode === undefined
            ? '2'
            : String(options.psqlFailExitCode),
        MOCK_APP_DIR: appDir,
        PATH:
          options.psqlPresent === false
            ? binDir
            : `${binDir}:${process.env.PATH}`
      },
      encoding: 'utf8'
    });
  } catch (error) {
    result.status = error.status ?? 1;
    result.stdout = normalizeOutput(error.stdout);
    result.stderr = normalizeOutput(error.stderr);
  } finally {
    result.calls = fs.existsSync(callLog) ? fs.readFileSync(callLog, 'utf8') : '';
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  return result;
}

test('rendered CockroachDB init shell only runs CockroachDB migrate deploy', () => {
  const { calls, status } = runInitShellWithMockedCommands();

  assert.equal(status, 0);
  assert.doesNotMatch(calls, /^psql /m);
  assert.match(
    calls,
    /^prisma migrate deploy --schema \.\/prisma\/cockroach\/schema\.prisma$/m
  );
});

test('rendered init shell keeps CockroachDB default for postgres URLs', () => {
  const { calls, status } = runInitShellWithMockedCommands(undefined, {
    databaseUrl: 'postgres://user:pass@postgres:5432/devbox'
  });

  assert.equal(status, 0);
  assert.doesNotMatch(calls, /^psql /m);
  assert.match(
    calls,
    /^prisma migrate deploy --schema \.\/prisma\/cockroach\/schema\.prisma$/m
  );
});

test('rendered PostgreSQL init shell runs compatibility probes before migrate deploy', () => {
  const { calls, status } = runInitShellWithMockedCommands('postgresql');

  assert.equal(status, 0);
  assert.match(calls, /^psql .*gen_random_uuid/m);
  assert.match(calls, /^psql .*to_regclass/m);
  assert.match(calls, /^psql .*_prisma_migrations/m);
  assert.match(calls, /^psql .*pg_enum/m);
  assert.match(
    calls,
    /^prisma migrate resolve --schema \.\/prisma\/postgresql\/schema\.prisma --applied 20260125094114_add_template_repository_kind$/m
  );
  assert.match(
    calls,
    /^prisma migrate deploy --schema \.\/prisma\/postgresql\/schema\.prisma$/m
  );
});

test('rendered PostgreSQL init shell handles a fresh database', () => {
  const { calls, status } = runInitShellWithMockedCommands('postgresql', {
    hasMigrationTable: 'f',
    hasEnum: ''
  });

  assert.equal(status, 0);
  assert.match(calls, /^psql .*gen_random_uuid/m);
  assert.match(calls, /^psql .*to_regclass/m);
  assert.doesNotMatch(calls, /^psql .*SELECT 1 FROM _prisma_migrations/m);
  assert.match(calls, /^psql .*pg_enum/m);
  assert.doesNotMatch(calls, /^prisma migrate resolve/m);
  assert.match(
    calls,
    /^prisma migrate deploy --schema \.\/prisma\/postgresql\/schema\.prisma$/m
  );
});

test('rendered init shell requires DATABASE_URL before migrations', () => {
  const { calls, status, stderr } = runInitShellWithMockedCommands(undefined, {
    databaseUrl: ''
  });

  assert.notEqual(status, 0);
  assert.equal(calls, '');
  assert.match(stderr, /DATABASE_URL is required/);
});

test('rendered PostgreSQL init shell stops when psql checks fail', () => {
  const { calls, status, stderr } = runInitShellWithMockedCommands('postgresql', {
    psqlExitCode: 2
  });

  assert.notEqual(status, 0);
  assert.match(calls, /^psql .*gen_random_uuid/m);
  assert.doesNotMatch(calls, /^prisma /m);
  assert.match(stderr, /Failed to check PostgreSQL gen_random_uuid/);
});

test('rendered PostgreSQL init shell stops when migration table checks fail', () => {
  const { calls, status, stderr } = runInitShellWithMockedCommands('postgresql', {
    psqlFailPattern: 'to_regclass'
  });

  assert.notEqual(status, 0);
  assert.match(calls, /^psql .*to_regclass/m);
  assert.doesNotMatch(calls, /^prisma /m);
  assert.match(stderr, /Failed to check Prisma migration table state/);
});

test('rendered PostgreSQL init shell stops when migration history checks fail', () => {
  const { calls, status, stderr } = runInitShellWithMockedCommands('postgresql', {
    psqlFailPattern: 'migration_name'
  });

  assert.notEqual(status, 0);
  assert.match(calls, /^psql .*SELECT 1 FROM _prisma_migrations/m);
  assert.doesNotMatch(calls, /^prisma /m);
  assert.match(stderr, /Failed to check Prisma migration history/);
});

test('rendered PostgreSQL init shell stops when enum checks fail', () => {
  const { calls, status, stderr } = runInitShellWithMockedCommands('postgresql', {
    psqlFailPattern: 'pg_enum'
  });

  assert.notEqual(status, 0);
  assert.match(calls, /^psql .*pg_enum/m);
  assert.doesNotMatch(calls, /^prisma migrate deploy/m);
  assert.match(stderr, /Failed to check PostgreSQL TemplateRepositoryKind enum/);
});

test('rendered PostgreSQL init shell propagates migrate deploy failures', () => {
  const { calls, status } = runInitShellWithMockedCommands('postgresql', {
    hasMigration: '1',
    prismaExitCode: 42
  });

  assert.equal(status, 42);
  assert.match(calls, /^psql .*gen_random_uuid/m);
  assert.match(calls, /^psql .*_prisma_migrations/m);
  assert.doesNotMatch(calls, /^psql .*pg_enum/m);
  assert.match(
    calls,
    /^prisma migrate deploy --schema \.\/prisma\/postgresql\/schema\.prisma$/m
  );
});
