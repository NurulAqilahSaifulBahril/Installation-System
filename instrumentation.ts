export async function register() {
  // The sheet sync spawns Python, so it can only run in the Node.js server,
  // and only where AUTO_SCHEDULE_SYNC=1 (the Scheduling-system service).
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.AUTO_SCHEDULE_SYNC === '1') {
    const { startScheduleAutoSync } = await import('./lib/schedule-sync');
    startScheduleAutoSync();
  }
}
