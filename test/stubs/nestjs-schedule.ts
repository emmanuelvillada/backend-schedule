// @nestjs/schedule v12 se publica solo como ESM y Jest (CommonJS) no puede
// cargarlo. En los tests se reemplaza por este stub (ver moduleNameMapper en
// package.json y test/jest-e2e.json): los crons no se registran ni corren.
import { Module } from '@nestjs/common';

export const Cron = (): MethodDecorator => () => undefined;

export enum CronExpression {
  EVERY_MINUTE = '0 * * * * *',
  EVERY_5_MINUTES = '0 */5 * * * *',
  EVERY_10_MINUTES = '0 */10 * * * *',
  EVERY_HOUR = '0 0 * * * *',
}

@Module({})
export class ScheduleModule {
  static forRoot() {
    return { module: ScheduleModule };
  }
}
