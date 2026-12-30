import { cloudStreaming, connectors, CloudStreamingError } from '@roboflow/inference-sdk';

const $ = (selector) => document.querySelector(selector);
const status = $('#status');
const source = $('#source');
let active;
let config;

async function init() {
  config = await (await fetch('/api/config')).json();
  if (!config.configured) {
    status.textContent = 'Set ROBOFLOW_API_KEY, ROBOFLOW_WORKSPACE and WORKFLOW_SLUG in .env and restart.';
    return;
  }
  if (config.camera) source.add(new Option('Connected camera', config.camera));
  $('#workflow').textContent = 'Workflow · ' + config.workflow;
  if (!config.videoOutput) $('#videoTitle').textContent = 'Set IMAGE_OUTPUT to enable video playback';
  status.textContent = 'Ready';
  $('#start').disabled = false;
}

async function start() {
  const controller = new AbortController();
  active = controller;
  $('#start').disabled = source.disabled = $('#transport').disabled = true;
  $('#stop').disabled = false;
  $('#count').textContent = '0';
  $('pre').textContent = 'Waiting for results';
  status.textContent = 'Connecting…';
  try {
    const input = source.value || (await navigator.mediaDevices.getUserMedia({ video: true }));
    const session = await cloudStreaming.useStream({
      source: input,
      workflow: config.workflow,
      connector: connectors.withProxyUrl('/api/cloud-streaming'),
      resultsTransport: $('#transport').value,
      signal: controller.signal,
      video: Boolean(config.videoOutput),
      onData(outputs) {
        $('#count').textContent = String(Number($('#count').textContent) + 1);
        $('pre').textContent = JSON.stringify(outputs, null, 2);
      },
      onGap(from, to) {
        status.textContent = `Missed predictions ${from}–${to}`;
      },
    });
    $('video').srcObject = session.remoteStream() ?? null;
    status.textContent = 'Live';
    await session.done;
    status.textContent = 'Stopped';
  } catch (error) {
    status.textContent =
      error.name === 'AbortError'
        ? 'Stopped'
        : error instanceof CloudStreamingError
          ? error.message
          : 'Preview failed. Check camera permissions, the proxy configuration and the job in Cloud Streaming.';
  } finally {
    $('video').srcObject = null;
    active = undefined;
    $('#start').disabled = source.disabled = $('#transport').disabled = false;
    $('#stop').disabled = true;
  }
}

$('#start').onclick = start;
$('#stop').onclick = () => {
  status.textContent = 'Stopping…';
  active?.abort();
};
window.addEventListener('pagehide', () => active?.abort());
init().catch(() => {
  status.textContent = 'Could not load the proxy configuration.';
});
