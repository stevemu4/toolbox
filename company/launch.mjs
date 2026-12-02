import serveHotApi from './dist/index.js';

if (process.env.HOST !== '127.0.0.1' || process.env.PORT !== '6688') {
  throw new Error('DailyHotApi requires HOST=127.0.0.1 and PORT=6688');
}

const server = serveHotApi();
if (!server) throw new Error('DailyHotApi did not start');
server.once('error', (error) => {
  console.error(error.message);
  process.exit(1);
});
