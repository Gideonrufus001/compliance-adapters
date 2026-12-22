/**
 * Example: forwarding Horizon events to AWS SQS.
 *
 * This script shows how to plug an SQS forwarder into `createForwarder`.
 * It batches up to 10 messages per `SendMessageBatchCommand` call and
 * flushes/stops cleanly on SIGTERM.
 *
 * Usage:
 *   QUEUE_URL=https://sqs.us-east-1.amazonaws.com/123456789012/horizon-events \
 *   AWS_REGION=us-east-1 \
 *   npx ts-node examples/sqs-forwarder.ts
 *
 * Requires: @aws-sdk/client-sqs
 */

import { SQSClient, SendMessageBatchCommand } from '@aws-sdk/client-sqs';
import { createForwarder, type Forwarder, type ForwarderMessage } from '../src';

/** Maximum number of entries allowed by SQS SendMessageBatch. */
const MAX_BATCH_SIZE = 10;

/**
 * Minimal SQS client adapter. Wrapping the SDK client keeps the forwarder
 * easy to test and lets you swap in a different transport if needed.
 */
export interface SqsClientAdapter {
  sendMessageBatch(params: {
    QueueUrl: string;
    Entries: Array<{ Id: string; MessageBody: string }>;
  }): Promise<unknown>;
}

/** Adapter around the AWS SDK v3 SQS client. */
export function createSqsClientAdapter(client: SQSClient): SqsClientAdapter {
  return {
    async sendMessageBatch(params) {
      return client.send(new SendMessageBatchCommand(params));
    },
  };
}

export interface SqsForwarderOptions {
  queueUrl: string;
  client: SqsClientAdapter;
  /** Maximum messages per batch. Defaults to 10 (the SQS limit). */
  maxBatchSize?: number;
}

/**
 * Forwarder that delivers Horizon events to an SQS queue in batches.
 * Implements the same interface as the webhook forwarder.
 */
export class SqsForwarder implements Forwarder {
  private readonly queueUrl: string;
  private readonly client: SqsClientAdapter;
  private readonly maxBatchSize: number;
  private buffer: ForwarderMessage[] = [];
  private counter = 0;

  constructor(options: SqsForwarderOptions) {
    this.queueUrl = options.queueUrl;
    this.client = options.client;
    this.maxBatchSize = Math.min(options.maxBatchSize ?? MAX_BATCH_SIZE, MAX_BATCH_SIZE);
  }

  /** Buffer a message and flush once a full batch is available. */
  async forward(message: ForwarderMessage): Promise<void> {
    this.buffer.push(message);
    if (this.buffer.length >= this.maxBatchSize) {
      await this.flush();
    }
  }

  /** Send any buffered messages to SQS. */
  async flush(): Promise<void> {
    if (this.buffer.length === 0) return;

    const batch = this.buffer.splice(0, this.maxBatchSize);
    const entries = batch.map((message) => ({
      Id: String(this.counter++),
      MessageBody: JSON.stringify(message),
    }));

    await this.client.sendMessageBatch({
      QueueUrl: this.queueUrl,
      Entries: entries,
    });
  }

  /** Flush remaining messages and release resources. */
  async stop(): Promise<void> {
    await this.flush();
  }
}

async function main(): Promise<void> {
  const queueUrl = process.env.QUEUE_URL;
  if (!queueUrl) {
    throw new Error('QUEUE_URL environment variable is required');
  }

  const sqsClient = new SQSClient({ region: process.env.AWS_REGION ?? 'us-east-1' });
  const forwarder = new SqsForwarder({
    queueUrl,
    client: createSqsClientAdapter(sqsClient),
  });

  // Wire the forwarder into a listener. Replace `createListener` with the
  // listener factory exported by your Horizon setup.
  const listener = createForwarder({
    forwarder,
    // Example listener configuration; adjust to your environment.
    onEvent: async (event) => {
      await forwarder.forward(event);
    },
  });

  await listener.start();

  const shutdown = async (signal: string) => {
    console.log(`Received ${signal}, flushing and stopping...`);
    try {
      await forwarder.flush();
      await listener.stop();
    } finally {
      sqsClient.destroy();
      process.exit(0);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}