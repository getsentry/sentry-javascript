import { ConsoleLogger } from '@nestjs/common';

export const bootWarnings: string[] = [];

export class BootLogger extends ConsoleLogger {
  override warn(message: unknown, ...optionalParams: unknown[]): void {
    bootWarnings.push(String(message));
    super.warn(message, ...optionalParams);
  }
}
