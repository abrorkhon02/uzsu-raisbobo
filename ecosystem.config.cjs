// PM2 process definition. Exactly one instance: Telegram long polling allows
// one consumer per bot token, and the in-memory conversation history and
// rate limits assume a single process.
module.exports = {
  apps: [
    {
      name: 'uzsu-raisbobo',
      cwd: __dirname,
      script: 'dist/main.js',
      node_args: ['--env-file=.env'],
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      max_restarts: 10,
      restart_delay: 5000,
      // Time for bot.stop(), answers in progress and the database disconnect on SIGINT.
      kill_timeout: 30000,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
