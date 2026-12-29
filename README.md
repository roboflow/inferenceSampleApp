# Self-hosted video with the Roboflow JavaScript SDK

Run a webcam through a Workflow on your own Inference Server. For managed live cameras, use [Cloud Streaming](https://docs.roboflow.com/deployment/roboflow-cloud/cloud-streaming/quickstart). The former hosted Serverless Video Streaming API is deprecated.

## Run locally

1. [Start your Inference Server](https://docs.roboflow.com/deployment/self-hosted/inference-server) with WebRTC enabled.
2. Copy `.env.example` to `.env` and set `ROBOFLOW_API_KEY`. The backend connects to `http://localhost:9001` unless you set `ROBOFLOW_SERVER_URL` to your own server.
3. Run `npm ci && npm run dev` and open http://127.0.0.1:3000.

The backend forwards the browser's offer to your server. Video travels over the peer connection. The proxy listens only on IPv4 loopback and accepts browser API requests from the app origin. Use the printed URL, including the port. Run it only on a trusted machine because local processes can still make requests. Remote access requires a separate authenticated deployment that restricts permitted Workflows.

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

