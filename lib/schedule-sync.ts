import { execFile } from 'child_process';
import path from 'path';
import { promisify } from 'util';
import { invalidateJobsCache } from '@/lib/jobs-cache';
import { invalidateOpsStateCache } from '@/lib/ops-state-cache';

const execFileAsync = promisify(execFile);

export type ScheduleSyncOutcome = {
  result: Record<string, unknown> | null;
  stdout: string;
  stderr: string;
};

// One sync at a time: the Sync button and the 30-minute timer share this, so
// a click during a timed run waits for that run instead of writing over it.
let running: Promise<ScheduleSyncOutcome> | null = null;

export function runScheduleSync(): Promise<ScheduleSyncOutcome> {
  if (!running) {
    running = runOnce().finally(() => {
      running = null;
    });
  }
  return running;
}

async function runOnce(): Promise<ScheduleSyncOutcome> {
  const scriptPath = path.join(process.cwd(), 'scripts', 'sync_google_schedule.py');
  // Railway's Linux image only ships python3 (see railpack.json); Windows
  // installs name it python
  const pythonBin = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
  const { stdout, stderr } = await execFileAsync(pythonBin, ['-u', scriptPath], {
    cwd: process.cwd(),
    timeout: 180_000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
  });

  // Next /api/jobs and /api/ops-state loads get the freshly synced data
  invalidateJobsCache();
  invalidateOpsStateCache();

  let result: Record<string, unknown> | null = null;
  const match = stdout.match(/Final Result:\s*(\{[\s\S]*?\})/);
  if (match) {
    try {
      result = JSON.parse(match[1]);
    } catch (e) {
      console.error('[Schedule Sync] Failed to parse final result JSON:', e);
    }
  }
  return { result, stdout, stderr };
}

const AUTO_SYNC_EVERY_MIN = 30;
const AUTO_SYNC_FIRST_HOUR = 8; // Malaysia time, inclusive
const AUTO_SYNC_LAST_HOUR = 20; // Malaysia time, inclusive (last run 20:00)

function malaysiaTime(now: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { hour: get('hour'), minute: get('minute') };
}

let autoSyncStarted = false;

// Pulls the Google Sheet every 30 minutes, on the hour and half hour, from
// 8am to 8pm Malaysia time. Only the server with AUTO_SCHEDULE_SYNC=1 runs it
// (the Scheduling-system service on Railway), so two copies never race.
export function startScheduleAutoSync() {
  if (autoSyncStarted) return;
  autoSyncStarted = true;

  const tick = async () => {
    const { hour, minute } = malaysiaTime(new Date());
    const inHours =
      hour >= AUTO_SYNC_FIRST_HOUR &&
      (hour < AUTO_SYNC_LAST_HOUR || (hour === AUTO_SYNC_LAST_HOUR && minute < AUTO_SYNC_EVERY_MIN));
    if (inHours) {
      try {
        const { result } = await runScheduleSync();
        console.log('[Schedule Auto-Sync] Done:', JSON.stringify(result));
      } catch (error) {
        console.error('[Schedule Auto-Sync] Failed:', (error as Error)?.message || error);
      }
    }
    scheduleNext();
  };

  const scheduleNext = () => {
    const stepMs = AUTO_SYNC_EVERY_MIN * 60_000;
    const waitMs = stepMs - (Date.now() % stepMs) + 5_000;
    setTimeout(tick, waitMs).unref?.();
  };

  console.log(`[Schedule Auto-Sync] On: every ${AUTO_SYNC_EVERY_MIN} min, ${AUTO_SYNC_FIRST_HOUR}:00-${AUTO_SYNC_LAST_HOUR}:00 MYT`);
  scheduleNext();
}
