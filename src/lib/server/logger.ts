/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import type { ServerLoggingConfig } from './loggingManager';
import {
  DEFAULT_SERVER_LOGGING_CONFIG,
  getTransformedLoggingConfig,
  readServerLoggingConfig,
} from './loggingManager';
import { buildLogMeta, redactText } from './logRedaction';
import type { LogLevel } from '$lib/logging';

function escapeLineBreaks(text: string): string {
  return text.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
}

class ServerLogger {
  private winston: winston.Logger;
  private config: ServerLoggingConfig;

  constructor() {
    this.config = DEFAULT_SERVER_LOGGING_CONFIG;
    this.winston = this.createWinstonLogger(this.config);
    this.loadConfigAsync();
  }

  private async loadConfigAsync(): Promise<void> {
    try {
      this.applyConfig(await readServerLoggingConfig());
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[ServerLogger] Failed to load config from database:', error);
    }
  }

  private applyConfig(config: ServerLoggingConfig): void {
    const previous = this.winston;
    this.winston = this.createWinstonLogger(config);
    this.config = config;
    previous.close();
  }

  private createWinstonLogger(config: ServerLoggingConfig): winston.Logger {
    const transports: winston.transport[] = [];

    // Console transport
    if (config.consoleEnabled) {
      transports.push(
        new winston.transports.Console({
          format:
            config.format === 'simple'
              ? winston.format.combine(
                  winston.format.colorize(),
                  winston.format.timestamp(),
                  winston.format.printf(({ timestamp, level, message, ...meta }) => {
                    const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
                    return `${timestamp} [${level}] ${escapeLineBreaks(`${message}${metaStr}`)}`;
                  }),
                )
              : winston.format.combine(winston.format.timestamp(), winston.format.json()),
        }),
      );
    }

    // File transport
    if (config.fileEnabled) {
      transports.push(
        new DailyRotateFile({
          filename: `${config.fileDirectory}/gdluxx-%DATE%.log`,
          datePattern: 'YYYY-MM-DD',
          maxSize: config.fileMaxSize,
          maxFiles: config.fileMaxFiles,
          format: winston.format.combine(winston.format.timestamp(), winston.format.json()),
        }),
      );
    }

    return winston.createLogger({
      level: config.level,
      transports,
      exitOnError: false,
    });
  }

  private write(level: LogLevel, message: string, args: unknown[]): void {
    if (!this.config.enabled) {
      return;
    }
    this.winston.log({ ...buildLogMeta(args), level, message: redactText(String(message)) });
  }

  debug(message: string, ...args: unknown[]): void {
    this.write('debug', message, args);
  }

  info(message: string, ...args: unknown[]): void {
    this.write('info', message, args);
  }

  warn(message: string, ...args: unknown[]): void {
    this.write('warn', message, args);
  }

  error(message: string, ...args: unknown[]): void {
    this.write('error', message, args);
  }

  // Performance log utilities
  logSlowOperation(operation: string, duration: number, threshold?: number): void {
    const actualThreshold = threshold || this.config.slowQueryThreshold;
    if (duration > actualThreshold) {
      this.warn(`Slow operation detected: ${operation} took ${duration}ms`);
    }
  }

  // Job specific logging
  logJobStart(jobId: string, urls: string[]): void {
    this.info(`Job started`, { jobId, urlCount: urls.length, urls: urls.slice(0, 3) });
  }

  logJobProgress(jobId: string, status: string, output?: string): void {
    this.debug(`Job progress`, { jobId, status, output: output?.slice(0, 200) });
  }

  logJobComplete(jobId: string, success: boolean, duration?: number): void {
    this.info(`Job completed`, { jobId, success, duration });
  }

  // Config management
  async updateConfig(newConfig: Partial<ServerLoggingConfig>): Promise<void> {
    this.applyConfig(getTransformedLoggingConfig({ ...this.config, ...newConfig }));
    this.info('Server logger configuration updated', { config: this.config });
  }

  getConfig(): ServerLoggingConfig {
    return { ...this.config };
  }
}

// Singleton instance
export const serverLogger = new ServerLogger();
