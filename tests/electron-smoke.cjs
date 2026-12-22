// Run with: npx electron tests/electron-smoke.cjs
// Checks that node-pty loads and spawns a real PTY inside the Electron runtime.

const { app } = require('electron');
const pty = require('node-pty');

app.whenReady().then(() => {
  try {
    const isWin = process.platform === 'win32';
    const shell = isWin ? process.env.ComSpec || 'cmd.exe' : '/bin/sh';
    const args = isWin ? ['/d', '/s', '/c', 'echo ELECTRON_PTY_OK'] : ['-c', 'echo ELECTRON_PTY_OK'];

    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === 'string') env[key] = value;
    }

    const proc = pty.spawn(shell, args, {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: process.cwd(),
      env,
    });

    let output = '';
    let finished = false;

    const done = (code) => {
      if (finished) return;
      finished = true;
      app.exit(code);
    };

    proc.onData((data) => {
      output += data;
    });

    proc.onExit(({ exitCode }) => {
      const ok = /ELECTRON_PTY_OK/.test(output) && exitCode === 0;
      console.log(`${ok ? 'PASS' : 'FAIL'} electron node-pty output: ${JSON.stringify(output.trim())}`);
      console.log(`exitCode=${exitCode}`);
      done(ok ? 0 : 1);
    });

    setTimeout(() => {
      console.log('FAIL electron node-pty timed out');
      done(1);
    }, 8000);
  } catch (err) {
    console.log('FAIL electron node-pty: ' + (err && err.stack ? err.stack : String(err)));
    app.exit(1);
  }
});
