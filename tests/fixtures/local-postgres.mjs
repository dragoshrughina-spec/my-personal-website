// Only ever create our own throwaway cluster. No connection string or existing server.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

async function localPort() {
  const socket = createServer();
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const { port } = socket.address();
      socket.close(() => resolve(port));
    });
  });
}

export async function withLocalPostgres(bin, driver, verify) {
  if (!bin || !driver || !isAbsolute(bin) || !isAbsolute(driver)) {
    throw Error('Expected absolute paths to PostgreSQL bin and the pg package directory');
  }
  for (const key of Object.keys(process.env)) {
    if (/^PG|^DATABASE_URL$/i.test(key)) delete process.env[key];
  }
  const { Client } = createRequire(import.meta.url)(driver);
  const port = await localPort();
  const root = mkdtempSync(join(tmpdir(), 'friends-pg-'));
  const data = join(root, 'data');
  const password = randomBytes(32).toString('hex');
  const pwfile = join(root, 'init.pass');
  const clients = [];
  let started = false;
  function run(name, args) {
    const exe = process.platform === 'win32' ? name + '.exe' : name;
    execFileSync(join(bin, exe), args, { windowsHide: true, stdio: ['ignore','ignore','inherit'] });
  }
  try {
    writeFileSync(pwfile, password + '\n', { flag: 'wx', mode: 0o600 });
    try {
      run('initdb', ['-D',data,'-U','qa42','--locale=C','-E','UTF8','--no-sync',
        '--auth=scram-sha-256','--pwfile=' + pwfile]);
    } finally {
      rmSync(pwfile, { force: true });
    }
    // Disable Unix sockets on Linux so tests have no dependency on /var/run/postgresql.
    const options = '-h 127.0.0.1 -p ' + port +
      (process.platform === 'win32' ? '' : ' -c unix_socket_directories=');
    run('pg_ctl', ['-D',data,'-l',join(root,'postgres.log'),'-o',options,'-w','start']);
    started = true;
    for (let i=0; i<3; i++) {
      const client = new Client({ host:'127.0.0.1', port, user:'qa42', database:'postgres',
        password, ssl:false, connectionTimeoutMillis:5000 });
      await client.connect();
      clients.push(client);
    }
    await verify(...clients);
  } finally {
    await Promise.allSettled(clients.map(c => c.end()));
    if (started) run('pg_ctl', ['-D',data,'-m','fast','-w','stop']);
    rmSync(root, { recursive:true, force:true, maxRetries:3 });
  }
}
