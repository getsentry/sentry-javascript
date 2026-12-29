import * as Sentry from '@sentry/node';
import { waitForConnection } from '@sentry-internal/node-integration-tests';
import { Connection, Request, TYPES } from 'tedious';

const config = {
  server: '127.0.0.1',
  // tedious 2 reads the credentials from here.
  userName: 'sa',
  password: 'TESTing123',
  authentication: {
    type: 'default',
    options: {
      userName: 'sa',
      password: 'TESTing123',
    },
  },
  options: {
    port: 1433,
    encrypt: false,
    rowCollectionOnRequestCompletion: true,
  },
};

const PROCEDURE_NAME = '[dbo].[test_proced]';
const PREPARED_TABLE = '[dbo].[test_prepared]';
const BULK_TABLE = 'test_bulk';

function connect() {
  return new Promise((resolve, reject) => {
    const connection = new Connection(config);
    connection.on('connect', err => {
      if (err) {
        connection.close();
        reject(err);
      } else {
        resolve(connection);
      }
    });
    if (connection.state !== connection.STATE.CONNECTING) {
      connection.connect();
    }
  });
}

function query(connection, sql, method = 'execSql') {
  return new Promise((resolve, reject) => {
    const request = new Request(sql, err => (err ? reject(err) : resolve()));
    connection[method](request);
  });
}

function queryWithParameter(connection, sql, name, type, value) {
  return new Promise((resolve, reject) => {
    const request = new Request(sql, err => (err ? reject(err) : resolve()));
    request.addParameter(name, type, value);
    connection.execSql(request);
  });
}

function callProcedure(connection) {
  return new Promise((resolve, reject) => {
    const request = new Request(PROCEDURE_NAME, err => (err ? reject(err) : resolve()));
    request.addParameter('inputVal', TYPES.VarChar, 'hello world');
    request.addOutputParameter('outputCount', TYPES.Int);
    connection.callProcedure(request);
  });
}

function prepare(connection) {
  return new Promise((resolve, reject) => {
    const request = new Request(`INSERT INTO ${PREPARED_TABLE} VALUES (@val1, @val2)`, err => {
      if (err) reject(err);
    });
    request.addParameter('val1', TYPES.Int);
    request.addParameter('val2', TYPES.Int);
    request.on('prepared', () => resolve(request));
    connection.prepare(request);
  });
}

function execute(connection, request) {
  return new Promise((resolve, reject) => {
    request.on('error', reject);
    request.on('requestCompleted', () => resolve());
    connection.execute(request, { val1: 1, val2: 2 });
  });
}

function bulkLoad(connection) {
  return new Promise((resolve, reject) => {
    const request = connection.newBulkLoad(BULK_TABLE, { keepNulls: true }, err => (err ? reject(err) : resolve()));
    request.addColumn('c1', TYPES.Int, { nullable: true });
    request.addColumn('c2', TYPES.NVarChar, { length: 50, nullable: true });
    const rows = [{ c1: 1 }, { c1: 2, c2: 'hello' }];
    // Older versions take the rows from the request and ignore the second argument.
    if (request.addRow) {
      rows.forEach(row => request.addRow(row));
    }
    connection.execBulkLoad(request, rows);
  });
}

async function run() {
  // Gate on the DB actually accepting a connection before opening the span (see `waitForConnection`).
  // MSSQL is slow to start accepting connections even after the healthcheck passes, so retry a real connect.
  await waitForConnection(async () => {
    const probe = await connect();
    probe.close();
  });

  const connection = await connect();

  await Sentry.startSpan({ name: 'Test Transaction' }, async span => {
    await query(connection, 'SELECT 1 + 1 AS solution');
    await query(connection, 'SELECT 42; SELECT 42;', 'execSqlBatch');

    await query(connection, 'select !').catch(() => {});

    await query(
      connection,
      `CREATE OR ALTER PROCEDURE ${PROCEDURE_NAME} @inputVal varchar(30), @outputCount int OUTPUT AS set @outputCount = LEN(@inputVal);`,
    );
    await callProcedure(connection);

    await query(
      connection,
      `if object_id('${PREPARED_TABLE}') is null CREATE TABLE ${PREPARED_TABLE} (c1 int, c2 int)`,
    );
    const prepared = await prepare(connection);
    const { callback } = prepared;
    await execute(connection, prepared);
    span.setAttribute('test.callback_restored', prepared.callback === callback);

    await query(
      connection,
      `if object_id('[dbo].[${BULK_TABLE}]') is null CREATE TABLE [dbo].[${BULK_TABLE}] (c1 int, c2 varchar(30))`,
    );
    await bulkLoad(connection);

    // Reads against real tables: the single- and multi-table shapes a query summary has to resolve.
    await query(connection, `SELECT c1, c2 FROM ${PREPARED_TABLE}`);
    await query(connection, `SELECT p.c1 FROM ${PREPARED_TABLE} p INNER JOIN [dbo].[${BULK_TABLE}] b ON p.c1 = b.c1`);

    // An inlined literal, the same filter parameterized, and a string literal containing `from` — the
    // last one is why the statement is sanitized before it is summarized.
    await query(connection, `SELECT c1, c2 FROM ${PREPARED_TABLE} WHERE c1 = 42`);
    await queryWithParameter(connection, `SELECT c1, c2 FROM ${PREPARED_TABLE} WHERE c1 = @c1`, 'c1', TYPES.Int, 1);
    await query(connection, `SELECT c1, c2 FROM [dbo].[${BULK_TABLE}] WHERE c2 = 'hello from acme'`);
  });

  connection.close();
}

run();
