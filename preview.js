import { randomBytes } from 'node:crypto';
import { CloudStreamingClient } from '@roboflow/inference-sdk';

// Loopback demo only. In a shared service, authenticate every request and
// derive ownerId from the authenticated user, never from the request body.
export function installPreviewProxy(app, env) {
  const workflow = env.WORKFLOW_SLUG;
  const camera = env.SOURCE_ID;
  const videoOutput = env.IMAGE_OUTPUT?.trim() || undefined;
  const client =
    env.ROBOFLOW_API_KEY && env.ROBOFLOW_WORKSPACE && workflow
      ? new CloudStreamingClient({
          apiKey: env.ROBOFLOW_API_KEY,
          workspace: env.ROBOFLOW_WORKSPACE,
          apiBaseUrl: env.ROBOFLOW_REGION === 'eu' ? 'https://api.roboflow.eu' : undefined,
        })
      : null;
  const handle = client?.createPreviewHandler({
    // Local fallback only. Configure the same dedicated secret on every replica.
    sessionSecret: env.SESSION_SECRET || randomBytes(32).toString('base64url'),
    authorize(request) {
      if (request.workflow !== workflow) return null;
      if (request.sourceId !== undefined && request.sourceId !== camera) return null;
      return { workflow, sourceId: request.sourceId, videoOutput };
    },
  });

  app.get('/api/config', (_req, res) => {
    res.json({ workflow, camera, videoOutput, configured: Boolean(handle) });
  });
  app.post('/api/cloud-streaming', async (req, res) => {
    if (!handle) return res.sendStatus(503);
    const controller = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    const { status, headers, body } = await handle(req.body, {
      ownerId: 'loopback-demo',
      signal: controller.signal,
    });
    if (!res.destroyed) res.set(headers).status(status).json(body);
  });
}
