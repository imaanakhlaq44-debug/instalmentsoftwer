import { prisma } from '../db/prisma.js';
import { repo } from '../db/repositories/index.js';
import { Device, DeviceActionLog } from '../types/index.js';
import { appAtLeast } from '../utils/appVersion.js';

/**
 * Notices from the shop to a customer's phone.
 *
 * A message waits as its own SEND_MESSAGE row in the device timeline and
 * `deviceAck` on that row means the phone showed it. The phone collects waiting
 * messages at check-in and confirms each one, so the dashboard never says
 * "delivered" about something that never left this server.
 */

/** The first handset app that shows shop messages. */
export const MESSAGES_SINCE_APP = '1.9.1';

/** A notice older than this is stale ("pay by Friday") and is not shown any more. */
const KEEP_DAYS = 7;
const MAX_WAITING = 5;

export interface PhoneMessage {
  id: string;
  title: string;
  message: string;
  sentAt: string;
}

export class DeviceMessages {
  static supported(device: Device): boolean {
    return appAtLeast(device.dpcVersion, MESSAGES_SINCE_APP);
  }

  /** Messages the phone has not confirmed yet, oldest first. */
  static async waiting(device: Device): Promise<PhoneMessage[]> {
    if (!this.supported(device)) return [];
    const rows = await repo.deviceActionLogs.findMany({
      where: {
        deviceId: device.id,
        action: 'SEND_MESSAGE',
        deviceAck: false,
        createdAt: { gte: new Date(Date.now() - KEEP_DAYS * 86_400_000) },
      },
      orderBy: { createdAt: 'desc' },
      take: MAX_WAITING,
    });
    return rows.reverse().flatMap((row) => {
      const content = this.content(row);
      return content ? [{ id: row.id, ...content, sentAt: row.createdAt }] : [];
    });
  }

  /** The phone says it showed these. Only this phone's own messages can be confirmed. */
  static async confirm(device: Device, ids: string[]): Promise<number> {
    const result = await prisma.deviceActionLog.updateMany({
      where: { id: { in: ids }, deviceId: device.id, action: 'SEND_MESSAGE', deviceAck: false },
      data: { deviceAck: true },
    });
    return result.count;
  }

  private static content(row: DeviceActionLog): { title: string; message: string } | null {
    try {
      const { title, message } = JSON.parse(row.commandPayload ?? '') as { title?: unknown; message?: unknown };
      return typeof title === 'string' && typeof message === 'string' ? { title, message } : null;
    } catch {
      return null;
    }
  }
}
