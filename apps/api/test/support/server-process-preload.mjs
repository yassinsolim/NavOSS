// Loaded into the server process that server.test.ts starts.
import process from 'node:process';

// The server refreshes public feeds as soon as it listens. A test must not call them.
globalThis.fetch = () => Promise.reject(new Error('No network in tests.'));

// Windows cannot deliver SIGTERM to a process, so there the test sends the signal as a message.
if (process.platform === 'win32') process.on('message', (signal) => process.emit(signal));
