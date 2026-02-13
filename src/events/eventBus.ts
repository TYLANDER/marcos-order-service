import amqp, { Channel, ConsumeMessage, ChannelModel } from 'amqplib';
import { EventEmitter } from 'events';
import logger from '../utils/logger';

class EventBus extends EventEmitter {
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private exchange = 'marcos.events';

  async connect(): Promise<void> {
    try {
      const url = process.env.RABBITMQ_URL || 'amqp://localhost';
      this.connection = await amqp.connect(url);
      this.channel = await this.connection.createChannel();

      // Create exchange
      await this.channel.assertExchange(this.exchange, 'topic', {
        durable: true,
      });

      logger.info('Connected to RabbitMQ');

      // Handle connection events
      this.connection.on('error', (err: Error) => {
        logger.error('RabbitMQ connection error:', err);
      });

      this.connection.on('close', () => {
        logger.warn('RabbitMQ connection closed');
        setTimeout(() => this.connect(), 5000);
      });
    } catch (error) {
      logger.error('Failed to connect to RabbitMQ:', error);
      setTimeout(() => this.connect(), 5000);
    }
  }

  async publish(routingKey: string, data: unknown): Promise<void> {
    // If event bus is disabled, just log and return
    if (!this.channel) {
      logger.debug('Event bus disabled, skipping publish', { routingKey });
      return;
    }

    const message = Buffer.from(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        data,
      })
    );

    this.channel.publish(this.exchange, routingKey, message, { persistent: true });

    logger.debug('Event published', { routingKey, data });
  }

  async subscribe(pattern: string, handler: (data: unknown) => Promise<void>): Promise<void> {
    if (!this.channel) {
      throw new Error('EventBus not connected');
    }

    const q = await this.channel.assertQueue('', { exclusive: true });
    await this.channel.bindQueue(q.queue, this.exchange, pattern);

    this.channel.consume(q.queue, async (msg: ConsumeMessage | null) => {
      if (msg && this.channel) {
        try {
          const content = JSON.parse(msg.content.toString()) as { data: unknown };
          await handler(content.data);
          this.channel.ack(msg);
        } catch (error) {
          logger.error('Error handling message:', error);
          this.channel.nack(msg, false, false);
        }
      }
    });
  }
}

export const eventBus = new EventBus();

export const initializeEventBus = async (): Promise<void> => {
  if (process.env.ENABLE_EVENT_BUS === 'true') {
    await eventBus.connect();
  } else {
    logger.info('Event bus disabled (local events still work)');
  }
};

/**
 * Get the event bus instance
 * Used by WebSocket handler to subscribe to events
 */
export const getEventBus = (): EventBus => eventBus;

/**
 * Emit a local event (for WebSocket broadcast)
 * This works even if RabbitMQ is disabled
 */
export const emitLocalEvent = (eventName: string, data: unknown): void => {
  eventBus.emit(eventName, data);
  logger.debug('Local event emitted', { eventName });
};
