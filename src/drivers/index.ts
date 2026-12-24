import type { Platform } from '../core/types.js';
import type { Driver } from './base.js';
import { DeviceDriver } from './device.js';
import { DryDriver } from './dry.js';
import { PageDriver } from './page.js';

export function createDriver(platform: Platform, opts: { dryRun?: boolean } = {}): Driver {
  if (opts.dryRun) return new DryDriver(platform);
  switch (platform) {
    case 'web':
    case 'electron':
      return new PageDriver(platform);
    case 'android':
    case 'ios':
    case 'desktop':
      return new DeviceDriver(platform);
  }
}
