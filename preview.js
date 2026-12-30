import { CloudStreamingClient, CloudStreamingError } from '@roboflow/inference-sdk';

// This loopback demo permits one preview at a time. A deployed service must
// authenticate users and bind each handle and resource policy to its owner.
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
  let active;

  async function close(entry) {
    clearTimeout(entry.timer);
    if (!entry.closing) {
      entry.closing = entry.preview
        .close()
        .then(() => {
          if (active === entry) active = undefined;
        })
        .catch((error) => {
          entry.closing = undefined;
          // Keep ownership until cancellation succeeds, even after a long outage.
          entry.retryDelay = Math.min(entry.retryDelay * 2 || 5000, 60000);
          expire(entry, entry.retryDelay);
          throw error;
        });
    }
    await entry.closing;
    return {};
  }

  function expire(entry, ms = 90000) {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      close(entry).catch(() => console.error('Preview cleanup failed. Check Cloud Streaming.'));
    }, ms);
    entry.timer.unref();
  }

  app.get('/api/config', (_req, res) => {
    res.json({ workflow, camera, videoOutput, configured: Boolean(client) });
  });
  app.post('/api/cloud-streaming', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { sessionId, action, sourceId } = req.body ?? {};
    if (typeof sessionId !== 'string' || !/^[a-f0-9-]{36}$/.test(sessionId)) return res.sendStatus(400);
    if (!client) return res.sendStatus(503);
    if (action === 'open') {
      if (active) return res.sendStatus(409);
      if (req.body.workflow !== workflow || (sourceId !== undefined && (!camera || sourceId !== camera))) {
        return res.sendStatus(403);
      }
      active = { sessionId, retryDelay: 0, preview: client.createPreview({ workflow, sourceId, videoOutput }) };
    }
    const entry = active;
    if (!entry || entry.sessionId !== sessionId) {
      if (action === 'close') return res.json({});
      return res.sendStatus(404);
    }
    if (action === 'close') {
      try {
        return res.json(await close(entry));
      } catch {
        return res.sendStatus(502);
      }
    }
    if (entry.closing || entry.retryDelay) return res.sendStatus(409);
    if (!['open', 'start', 'results', 'hold', 'watch'].includes(action)) return res.sendStatus(400);
    expire(entry);
    try {
      const data = await entry.preview[action]();
      if (res.destroyed && (action === 'open' || action === 'start')) await close(entry);
      else res.json(data);
    } catch (error) {
      if (action === 'open' || action === 'start') await close(entry).catch(() => {});
      res.sendStatus(error instanceof CloudStreamingError ? error.status : 502);
    }
  });
}
