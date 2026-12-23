import { prisma } from '../db/prisma.js';
import { repo } from '../db/repositories/index.js';
import { Device } from '../types/index.js';
import { appAtLeast } from '../utils/appVersion.js';

/**
 * Restarting a customer's phone.
 *
 * The request waits as its own REBOOT row in the device timeline, and
 * `deviceAck` on that row means the phone came back after restarting for it.
 * The phone remembers the last request it restarted for, so handing it the
 * same one again can never restart it twice.
 */

/** The first handset app that restarts the phone when asked. */
export const RESTART_SINCE_APP = '1.9.3';

/** After this the request is dropped: a phone must not restart out of the blue hours later. */
export const RESTART_VALID_MINUTES = 10;

export class DeviceRestarts {
  static supported(device: Device): boolean {
    return appAtLeast(device.dpcVersion, RESTART_SINCE_APP);
  }

  /** The restart the phone has not confirmed yet, if it is still recent enough to carry out. */
  static async waiting(device: Device): Promise<{ id: string } | null> {
    if (!this.supported(device)) return null;
    const [row] = await repo.deviceActionLogs.findMany({
      where: {
        deviceId: device.id,
        action: 'REBOOT',
        deviceAck: false,
        createdAt: { gte: new Date(Date.now() - RESTART_VALID_MINUTES * 60_000) },
      },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    return row ? { id: row.id } : null;
  }

  /** The phone is back after this restart, however long that took. Only its own request can be confirmed. */
  static async confirm(device: Device, id: string): Promise<boolean> {
    const result = await prisma.deviceActionLog.updateMany({
      where: { id, deviceId: device.id, action: 'REBOOT', deviceAck: false },
      data: { deviceAck: true },
    });
    return result.count > 0;
  }
}
