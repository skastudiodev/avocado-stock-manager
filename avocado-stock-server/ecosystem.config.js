// ============================================================================
// PM2 process configuration for production deployment on Linux.
// ============================================================================

module.exports = {
  apps: [{
    name: 'avocado-stock-api',
    script: 'dist/main.js',
    instances: 1,
    autorestart: true,
    watch: false,
    max_memory_restart: '500M',
    env: {
      NODE_ENV: 'production',
    },
    error_file: '/var/log/avocado-stock/err.log',
    out_file: '/var/log/avocado-stock/out.log',
    log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    merge_logs: true,
    time: true,
  }],
};