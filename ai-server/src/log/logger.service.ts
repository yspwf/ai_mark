import { LoggerService } from '@nestjs/common';
import { timestamp } from 'rxjs/internal/operators/timestamp';
import * as winston from 'winston';

export class WinstonLoggerService implements LoggerService {
    private readonly logger: winston.Logger = winston.createLogger({
        level: 'info',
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
            new winston.transports.File({ filename: 'logs/error.log', level: 'error', maxsize: 5 * 1024 * 1024, maxFiles: 5 }), // 5MB per file, keep last 5 files
            new winston.transports.File({ filename: 'logs/combined.log', maxsize: 5 * 1024 * 1024, maxFiles: 5 }), // 5MB per file, keep last 5 files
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
