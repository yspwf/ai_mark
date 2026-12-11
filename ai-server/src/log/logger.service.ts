import { LoggerService } from '@nestjs/common';
import * as winston from 'winston';
import 'winston-daily-rotate-file';
export class WinstonLoggerService implements LoggerService {
    private readonly logger: winston.Logger = winston.createLogger({
        level: 'info',
        defaultMeta: { service: 'wewe-rss-api' },
        format: winston.format.combine(
            winston.format.timestamp({format: 'YYYY-MM-DD HH:mm:ss'}),
            // winston.format.printf(({ timestamp, level, message, ...meta }) => {
            //     const metaString = Object.keys(meta).length ? JSON.stringify(meta) : '';
            //     return `${timestamp} [${level.toUpperCase()}]: ${message} ${metaString}`;
            // }),
            winston.format.errors({ stack: true }),
            // winston.format.splat(),
            winston.format.json()
        ),
        transports: [
            new winston.transports.DailyRotateFile({
                filename: 'logs/application-%DATE%.log',
                datePattern: 'YYYY-MM-DD',
                zippedArchive: true,
                maxSize: '20m',
                maxFiles: '14d',
                // level: 'info',
                level: 'warn',
                format: winston.format.combine(
                    winston.format.timestamp(),
                    winston.format.json(),
                )
            }),
            new winston.transports.Console({
                format: winston.format.combine(
                    winston.format.colorize(),
                    // winston.format.printf(({ level, message, timestamp, ...meta }) => {
                    //     const metaString = Object.keys(meta).length ? JSON.stringify(meta) : '';
                    //     return `${timestamp} [${level.toUpperCase()}]: ${message} ${metaString}`;
                    // })
                    winston.format.printf(({ timestamp, level, message, stack }) =>
                        `${timestamp} [${level}]: ${stack || message}`,
                    ),
                )
            }),
            // new winston.transports.File({ filename: 'logs/error.log', level: 'error', maxsize: 5 * 1024 * 1024, maxFiles: 5 }), // 5MB per file, keep last 5 files
            // new winston.transports.File({ filename: 'logs/combined.log', maxsize: 5 * 1024 * 1024, maxFiles: 5 }), // 5MB per file, keep last 5 files
        ]
    });

    log(message: any, ...optionalParams: any[]) {
        this.logger.info(message, ...optionalParams);
    }

    error(message: any, ...optionalParams: any[]) {
        this.logger.error(message, ...optionalParams);
    }

    warn(message: any, ...optionalParams: any[]) {
        this.logger.warn(message, ...optionalParams);
    }
}
