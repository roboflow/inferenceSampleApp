# Browser video inference with Roboflow

Run a saved Workflow on a browser webcam or a connected camera. The browser publishes and plays video directly with Roboflow. An Express proxy keeps the workspace API key on the server. The former hosted Serverless Video Streaming API is deprecated.

## Run Cloud Streaming locally

1. Install Node.js 22 and run `npm ci`.
2. Copy `.env.example` to `.env`. Set `ROBOFLOW_API_KEY` to a server-side workspace key, `ROBOFLOW_WORKSPACE` to the workspace slug and `WORKFLOW_SLUG` to a saved Workflow with an image input. Folder-scoped keys cannot publish a temporary webcam.
3. Optionally set `SOURCE_ID` to a [connected camera ID](https://docs.roboflow.com/deployment/roboflow-cloud/cloud-streaming/connect-a-source#list-registered-sources) and `IMAGE_OUTPUT` to a visualization output name. Without an image output the example shows predictions only.
4. Run `npm run dev` and open http://127.0.0.1:3000. Choose the source and WebSocket or HTTP polling. Starting a preview uses credits and can trigger Workflow sinks. Click Stop when finished.

The [browser](src/cloud.js) uses `cloudStreaming.useStream()` and `connectors.withProxyUrl()`. The [server](preview.js) calls `CloudStreamingClient.createPreview()` for the configured Workflow. A browser webcam gets a temporary WHIP publishing grant. A connected camera uses its existing ID. The browser receives a scoped results grant and optional WHEP video grant. Stopping cancels only the example preview and releases its temporary webcam. An idle timer also cleans up if the page disappears. If cancellation fails, keep the server running. It retries after five seconds, doubling the delay up to one minute. New previews wait for cleanup to succeed.

The server binds to IPv4 loopback and permits one active preview. Run it on a trusted computer. The origin checks and random session IDs do not authenticate users. Before deploying a shared app, authenticate users, authorize their sources and Workflows, store handles per user, limit usage and expire abandoned previews. Never log session IDs, grants or camera URLs.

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

