import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { TelemetryEvent, TelemetryDocument } from './telemetry.schema';

@Injectable()
export class TelemetryService {
  constructor(
    @InjectModel(TelemetryEvent.name)
    private readonly events: Model<TelemetryDocument>,
  ) {}

  async track(input: {
    type: TelemetryEvent['type'];
    region?: string;
    serverId?: string;
    durationMs?: number;
    reason?: string;
    premium?: boolean;
  }) {
    await this.events.create(input);
  }

  /** Connect stats for one server: last 24h / 7d totals + a 7-day daily series. */
  async serverStats(serverId: string) {
    const DAY = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const since7d = new Date(now - 7 * DAY);
    const rows = await this.events
      .find({ serverId, createdAt: { $gte: since7d } } as Record<
        string,
        unknown
      >)
      .select({ type: 1, durationMs: 1, createdAt: 1 })
      .lean<
        Array<{
          type: TelemetryEvent['type'];
          durationMs?: number;
          createdAt: Date;
        }>
      >()
      .exec();

    const summarize = (list: typeof rows) => {
      const success = list.filter((r) => r.type === 'connect_success').length;
      const fail = list.filter((r) => r.type === 'connect_fail').length;
      const timed = list.filter(
        (r) => r.type === 'connect_success' && typeof r.durationMs === 'number',
      );
      return {
        connects: success,
        failures: fail,
        successRate: success + fail ? success / (success + fail) : null,
        avgConnectMs: timed.length
          ? Math.round(
              timed.reduce((a, r) => a + (r.durationMs ?? 0), 0) / timed.length,
            )
          : null,
        failovers: list.filter((r) => r.type === 'failover').length,
      };
    };

    const last24h = rows.filter(
      (r) => new Date(r.createdAt).getTime() >= now - DAY,
    );

    // Oldest → newest, one bucket per UTC day.
    const daily = Array.from({ length: 7 }, (_, i) => {
      const start = new Date(now - (6 - i) * DAY);
      start.setUTCHours(0, 0, 0, 0);
      const end = start.getTime() + DAY;
      const inDay = rows.filter((r) => {
        const t = new Date(r.createdAt).getTime();
        return t >= start.getTime() && t < end;
      });
      return {
        date: start.toISOString().slice(0, 10),
        connects: inDay.filter((r) => r.type === 'connect_success').length,
        failures: inDay.filter((r) => r.type === 'connect_fail').length,
      };
    });

    return { last24h: summarize(last24h), last7d: summarize(rows), daily };
  }

  async recentSummary() {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const rows = await this.events
      .find({ createdAt: { $gte: since } } as Record<string, unknown>)
      .lean()
      .exec();
    const success = rows.filter((r) => r.type === 'connect_success').length;
    const fail = rows.filter((r) => r.type === 'connect_fail').length;
    const total = success + fail;
    const avgMs =
      rows
        .filter((r) => typeof r.durationMs === 'number')
        .reduce((a, r) => a + (r.durationMs || 0), 0) /
      Math.max(1, rows.filter((r) => typeof r.durationMs === 'number').length);

    return {
      windowHours: 24,
      connectSuccessRate: total ? success / total : 1,
      connectAttempts: total,
      avgConnectMs: Math.round(avgMs),
      failovers: rows.filter((r) => r.type === 'failover').length,
      multihops: rows.filter((r) => r.type === 'multihop').length,
    };
  }
}
