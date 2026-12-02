import { getStore } from '@edgeone/pages-blob';
import { makeAnalytics, publicOrigin } from '../../../server/analytics.mjs';
import { adminHash } from '../../../server/analytics-config.mjs';

export default async function onRequest({ request, env = {} }) {
  // Preview acceptance data must never contaminate the production dashboard.
  const production = publicOrigin(request) === 'https://tools.auspex-ai.cn';
  return makeAnalytics(getStore(production ? 'toolbox-analytics-v1' : 'toolbox-analytics-preview-v1'), {
    adminHash: env.ANALYTICS_ADMIN_HASH || process.env.ANALYTICS_ADMIN_HASH || adminHash,
  })(request);
}
