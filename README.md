# Browser video inference with Roboflow

Run a saved Workflow on a browser webcam or a connected camera. The browser publishes and plays video directly with Roboflow. An Express proxy keeps the workspace API key on the server. The former hosted Serverless Video Streaming API is deprecated.

## Run Cloud Streaming locally

1. Install Node.js 22 and run `npm ci`.
2. Copy `.env.example` to `.env`. Set `ROBOFLOW_API_KEY` to a server-side workspace key, `ROBOFLOW_WORKSPACE` to the workspace slug and `WORKFLOW_SLUG` to a saved Workflow with an image input. Folder-scoped keys cannot publish a temporary webcam.
3. Optionally set `SOURCE_ID` to a [connected camera ID](https://docs.roboflow.com/deployment/roboflow-cloud/cloud-streaming/connect-a-source#list-registered-sources) and `IMAGE_OUTPUT` to a visualization output name. Without an image output the example shows predictions only.
4. Run `npm run dev` and open http://127.0.0.1:3000. Choose the source and WebSocket or HTTP polling. Starting a preview uses credits and can trigger Workflow sinks. Click Stop when finished.

Open **http://127.0.0.1:3000** exactly. The server checks Host and Origin to protect the loopback demo. The `localhost` alias returns 403. Use a browser with WebRTC and `AbortSignal.any()`.

The [browser](src/cloud.js) uses `cloudStreaming.useStream()` and `connectors.withProxyUrl()`. The [server](preview.js) delegates request routing, signed session tokens and cleanup to `CloudStreamingClient.createPreviewHandler()`. A webcam publishes directly with WHIP. A connected camera uses its existing ID. The browser receives scoped prediction and optional WHEP grants.

Stop cancels the preview and releases its temporary webcam. The SDK retries transient cleanup failures. If cancellation fails, check the job in Cloud Streaming. Abandoned previews can incur charges until their leases expire. Connected-camera previews without playback may expire after about ten minutes.

### Adapting the loopback demo

Run this demo only on a trusted machine. The fixed demo owner and origin check do not authenticate users. Before deploying:

- Authenticate every request and replace `loopback-demo` with the signed-in user's tenant-scoped ID. Check their Workflow and camera permissions in `authorize`. Enforce CSRF protection and usage limits in the application.
- Generate a dedicated `SESSION_SECRET` with `openssl rand -hex 32`. Keep it separate from your workspace API key. Share it across instances of the same app. Without it, the local example generates a temporary secret that changes on restart.
- Never log session tokens, grants or camera URLs. The proxy is stateless. Use shared application storage if you require immediate revocation or strict per-user concurrency limits.

## Self-hosted WebRTC

Start an [Inference Server](https://docs.roboflow.com/deployment/self-hosted/inference-server) and set `ROBOFLOW_API_KEY` in `.env`. The backend uses `http://localhost:9001` unless you set `ROBOFLOW_SERVER_URL` to your own server. Run `npm run dev` and open http://127.0.0.1:3000/local.html. The following examples apply to that self-hosted page.

## Integrate the client

### 1. Install the client library

```bash
npm install @roboflow/inference-sdk
```

### 2. Frontend: Connect to your webcam and start streaming

```javascript
import { connectors, webrtc, streams } from '@roboflow/inference-sdk';

// Define your workflow specification
const workflowSpec = {
  version: "1.0",
  inputs: [{ type: "InferenceImage", name: "image" }],
  steps: [
    {
      type: "roboflow_core/roboflow_instance_segmentation_model@v2",
      name: "model",
      images: "$inputs.image",
      model_id: "your-model-id"
    }
  ],
  outputs: [
    {
      type: "JsonField",
      name: "output_image",
      selector: "$steps.model.predictions"
    }
  ]
};

// Create a connector pointing to your backend proxy
const connector = connectors.withProxyUrl('/api/init-webrtc');

// Start the stream
const connection = await webrtc.useStream({
  source: await streams.useCamera({ video: true, audio: false }),
  connector: connector,
  wrtcParams: {
    workflowSpec: workflowSpec,
    imageInputName: "image",
    streamOutputNames: ["output_image"],
    dataOutputNames: ["your_data_output"]  // Optional: for receiving data outputs
  },
  onData: (data) => {
    // Handle data outputs from your workflow (e.g., detection counts, metrics)
    console.log("Received data:", data);
  }
});

// Display the processed video
const remoteStream = await connection.remoteStream();
videoElement.srcObject = remoteStream;
```

### 3. Backend: Create a proxy endpoint

Your backend needs to proxy the WebRTC initialization request to the Roboflow inference server while keeping your API key secure.

```javascript
import { InferenceHTTPClient } from '@roboflow/inference-sdk';

// Register this route after the origin checks and JSON parser in server.js.

app.post('/api/init-webrtc', async (req, res) => {
  const { offer, wrtcParams } = req.body;

  // Initialize client with your API key (stored securely on the server)
  const client = InferenceHTTPClient.init({
    apiKey: process.env.ROBOFLOW_API_KEY,
    serverUrl: process.env.ROBOFLOW_SERVER_URL || "http://localhost:9001"
  });

  // Forward the request to your Inference Server
  const answer = await client.initializeWebrtcWorker({
    offer,
    workflowSpec: wrtcParams.workflowSpec,
    config: {
      imageInputName: wrtcParams.imageInputName,
      streamOutputNames: wrtcParams.streamOutputNames
    }
  });

  res.json(answer);
});
```

That's it! Your frontend will now stream video through your custom workflows and display the processed results.

