import { LoggerService } from '@nestjs/common';
import * as winston from 'winston';
import Transport, { TransportStreamOptions } from 'winston-transport';
const { AsyncClient, LogItem, LogGroup, Content, PutLogsRequest } = require('tencentcloud-cls-sdk-js');

const CLS_CONFIG = {
  enable: process.env.ENABLE_CLS_LOG === 'true',
  topicID: process.env.CLS_TOPIC_ID,
  endpoint: process.env.CLS_ENDPOINT,
  secretId: process.env.TENCENTCLOUD_SECRET_ID,
  secretKey: process.env.TENCENTCLOUD_SECRET_KEY,
  sourceIp: process.env.CLS_SOURCE_IP || '',
  retryTimes: Number(process.env.CLS_RETRY_TIMES ?? 10),
  batchSize: Number(process.env.CLS_BATCH_SIZE ?? 20),
};

class ClsTransport extends Transport {
  private client: any;
  private buffer: any[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private closing = false;

  constructor(opts: TransportStreamOptions) {
    super(opts);
    this.client = new AsyncClient({
      endpoint: CLS_CONFIG.endpoint,
      secretId: CLS_CONFIG.secretId,
      secretKey: CLS_CONFIG.secretKey,
      sourceIp: CLS_CONFIG.sourceIp,
      retry_times: CLS_CONFIG.retryTimes,
    });
  }

  log(info: any, callback: () => void) {
    if (this.closing) {
      callback();
      return;
    }
    setImmediate(() => this.emit('logged', info));
    this.buffer.push(info);

    if (this.buffer.length >= CLS_CONFIG.batchSize) {
      this.flush().catch((e) => this.emit('error', e));
    } else {
      if (!this.flushTimer) {
        this.flushTimer = setTimeout(() => this.flush().catch((e) => this.emit('error', e)), 2000);
      }
    }
    callback();
  }

  private async flush() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const items = [...this.buffer];
    this.buffer = [];
    if (items.length === 0) return;

    try {
      const logGroup = new LogGroup();
      for (const info of items) {
        const logItem = new LogItem();
        logItem.setTime(Math.floor(new Date(info.timestamp).getTime() / 1000));
        logItem.pushBack(new Content('level', info.level));
        logItem.pushBack(new Content('message', info.message ?? ''));
        logItem.pushBack(new Content('service', info.service ?? 'unknown'));
        if (info.stack) {
          logItem.pushBack(new Content('stack', info.stack));
        }
        const rest = { ...info };
        delete rest.level;
        delete rest.message;
        delete rest.timestamp;
        delete rest.service;
        delete rest.stack;
        if (Object.keys(rest).length > 0) {
          logItem.pushBack(new Content('meta', JSON.stringify(rest)));
        }
        logGroup.addLogs(logItem);
      }
      const req = new PutLogsRequest(CLS_CONFIG.topicID, logGroup);
      await this.client.PutLogs(req);
    } catch (err) {
      console.error('[ClsTransport] 上报腾讯CLS失败：', err);
      this.emit('error', err);
    }
  }

  async closeGracefully() {
    if (this.closing) return;
    this.closing = true;
    await this.flush();
  }
}

export class WinstonLoggerService implements LoggerService {
  private readonly logger: winston.Logger;
  private clsTransport: ClsTransport | null = null;
  private shuttingDown = false;

  constructor() {
    const transports: winston.transport[] = [];

    transports.push(
      new winston.transports.Console({
        format: winston.format.combine(
          winston.format.colorize(),
          winston.format.printf(({ timestamp, level, message, stack }) =>
            `${timestamp} [${level}]: ${stack || message}`,
          ),
        ),
      }),
    );

    transports.push(
      new winston.transports.File({
        filename: 'logs/error.log',
        level: 'error',
        maxsize: 5 * 1024 * 1024,
        maxFiles: 5,
      }),
      new winston.transports.File({
        filename: 'logs/combined.log',
        maxsize: 5 * 1024 * 1024,
        maxFiles: 5,
      }),
    );

    if (CLS_CONFIG.enable && CLS_CONFIG.topicID && CLS_CONFIG.endpoint) {
      this.clsTransport = new ClsTransport({
        level: 'info',
      });
      transports.push(this.clsTransport);
    }

    this.logger = winston.createLogger({
      level: 'info',
      defaultMeta: { service: 'wewe-rss-api' },
      format: winston.format.combine(
        winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
        winston.format.errors({ stack: true }),
        winston.format.json(),
      ),
      transports,
    });

    const gracefulShutdown = async (signal: string) => {
      if (this.shuttingDown) return;
      this.shuttingDown = true;
      this.logger.warn(`Received ${signal}, starting graceful shutdown, flush CLS logs...`);

      if (this.clsTransport) {
        await Promise.race([
          this.clsTransport.closeGracefully(),
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ]);
      }

      this.logger.warn('Graceful shutdown finished, exiting process');
      process.exit(0);
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  }

  log(message: any, ...optionalParams: any[]) {
    this.logger.info(message, ...optionalParams);
  }

  error(message: any, ...optionalParams: any[]) {
    this.logger.error(message, ...optionalParams);
  }

  warn(message: any, ...optionalParams: any[]) {
    this.logger.warn(message, ...optionalParams);
  }

  debug(message: any, ...optionalParams: any[]) {
    this.logger.debug(message, ...optionalParams);
  }

  verbose(message: any, ...optionalParams: any[]) {
    this.logger.verbose(message, ...optionalParams);
  }
}
