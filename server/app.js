import { createRuntimeHealth } from './services/runtime-health.js';
import { createPolicyStore } from './services/backup-policy.js';
import express from 'express';
import { MAX_PRODUCTION_RECORD_BYTES } from '../lib/production-records.js';
import {
  authenticateSession,
  enforceOrigin,
  requireAuth
} from './auth/middleware.js';
import { createAuthRouter } from './routes/auth.js';
import { createAiRouter } from './routes/ai.js';
import { createBackupRouter } from './routes/backup.js';
import { createEmailRouter } from './routes/email.js';
import { createHealthRouter } from './routes/health.js';
import { createPushRouter } from './routes/push.js';
import { createRecycleBinRouter } from './routes/recycle-bin.js';
import { createResourceRouter } from './routes/resources.js';
import { createUploadsRouter, verifyRestorableUploads } from './routes/uploads.js';
import { createMailService } from './services/mail.js';
import { createBackupCatalog } from './services/backup-catalog.js';
import { createMaintenanceQueue } from './services/maintenance-jobs.js';
import { createNotificationDispatcher } from './services/notification-events.js';
import { createPushService } from './services/push.js';

export function createApp({ pool, config, pushService = createPushService() }) {
  if (!pool) throw new Error('pool is required');
  if (!config) throw new Error('config is required');

  const app = express();
  const health = createRuntimeHealth();
  app.use(health.observe);
  const notificationDispatcher = createNotificationDispatcher({
    pool,
    health,
    pushService
  });
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy || 1);
  const parseJson = express.json({ limit: '2mb' });
  const parseProductionJson = express.json({ limit: MAX_PRODUCTION_RECORD_BYTES });
  const isProductionWrite = req => /^(POST|PUT)$/.test(req.method) && /^\/production(?:\/|$)/i.test(req.path);
  app.use((req, res, next) => {
    if (isProductionWrite(req)) return next();
    return parseJson(req, res, next);
  });
  app.use(createHealthRouter({ pool }));
  app.use(authenticateSession({ pool }));
  app.use(enforceOrigin({ publicOrigins: config.publicOrigins }));
  app.use((req, res, next) => {
    if (!isProductionWrite(req)) return next();
    return requireAuth(req, res, () => parseProductionJson(req, res, next));
  });
  app.use('/auth', createAuthRouter({ pool }));
  if (config.ai) {
    app.use(createAiRouter({
      pool,
      providers: config.ai.providers,
      gatewayConfig: config.ai,
      secretEncryptionKey: config.secretEncryptionKey
    }));
  }
  if (config.uploads) {
    app.use(createUploadsRouter({
      ...config.uploads,
      pool
    }));
  }
  if (config.mail) {
    app.use(createEmailRouter({
      pool,
      mailService: createMailService(config.mail)
    }));
  }
  app.use(createPushRouter({ pushService }));
  const backupCatalog = config.maintenance
    ? createBackupCatalog({ backupRoot: config.maintenance.backupRoot })
    : null;
  const maintenanceQueue = config.maintenance
    ? createMaintenanceQueue({
        pool,
        queueRoot: config.maintenance.queueRoot,
        secret: config.maintenance.secret
      })
    : null;
  const policyStore = config.maintenance ? createPolicyStore(config.maintenance) : null;
  app.use(createBackupRouter({ health, backupCatalog, maintenanceQueue, policyStore, pool }));
  app.use(createRecycleBinRouter({
    pool,
    verifyUploads: config.uploads
      ? (resource, record, links) => verifyRestorableUploads(config.uploads.directory, resource, record, links)
      : undefined
  }));
  app.use(createResourceRouter({
    pool,
    onRecordSaved: notificationDispatcher
  }));
  return app;
}
