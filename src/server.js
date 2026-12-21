const app = require('./app');
const config = require('./config/config');
const logger = require('./utils/logger');
const connectDB = require('./config/database');

const temuSyncService = require('./services/temuSync.service');

connectDB().then(() => {
  temuSyncService.startTemuBackgroundSync();
  const temuReturnBotService = require('./services/temuReturnBot.service');
  temuReturnBotService.startBackgroundBot();
  const euComplianceService = require('./services/euCompliance.service');
  euComplianceService.startEuComplianceBackgroundMonitor();
});

const PORT = config.port || 3000;

const server = app.listen(PORT, () => {
  logger.info(`Server running in ${config.env} mode on port ${PORT}`);
  logger.info(`API Documentation: http://localhost:${PORT}/api-docs`);
});

process.on('unhandledRejection', (err) => {
  logger.error('UNHANDLED REJECTION! Shutting down...');
  logger.error(err.name, err.message);
  server.close(() => {
    process.exit(1);
  });
});

process.once('SIGUSR2', () => {
  logger.info('Nodemon restart signal received. Closing server...');
  server.close(() => {
    process.kill(process.pid, 'SIGUSR2');
  });
});

process.on('SIGINT', () => {
  logger.info('SIGINT received. Closing server...');
  server.close(() => {
    process.exit(0);
  });
});

process.on('SIGTERM', () => {
  logger.info('SIGTERM RECEIVED. Shutting down gracefully');
  server.close(() => {
    logger.info('Process terminated!');
  });
});

module.exports = server;
