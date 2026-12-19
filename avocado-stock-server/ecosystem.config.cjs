// ============================================================================
// PM2 process configuration for production deployment on Linux.
// ============================================================================

module.exports = {
  apps: [{
    name: 'avocado-stock-api',
    script: './node_modules/.bin/tsx',
    args: 'src/main.ts',
    instances: 1,
    autorestart: true,
    watch: false,
    max_memory_restart: '500M',
    env: {
      NODE_ENV: 'production',
    },
    error_file: '/home/skahmad936/avocado-stock/err.log',
    out_file: '/home/skahmad936/avocado-stock/out.log',
    log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    merge_logs: true,
    time: true,
  }],
};
